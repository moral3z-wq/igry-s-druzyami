"use strict";

const http = require("http");
const path = require("path");
const fs = require("fs");
const express = require("express");
const cors = require("cors");
const { Server } = require("socket.io");

const engine = require("./engine");
const store = require("./store");

const PORT = Number(process.env.PORT || 3000);
const SERVER_VERSION = "2.3.0";
const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_ROOM_PLAYERS = 16;

// Связываем облачные паки из хранилища с игровым движком
engine.setCloudPackResolver((hostId, packId) => store.getUserPack(hostId, packId));

// Загружаем микро-ивенты Бункера из GitHub при старте и обновляем раз в 10 минут
engine.loadGitHubEvents(true).catch(() => {});
engine.loadGitHubPacks(true).catch(() => {});
setInterval(() => {
  engine.loadGitHubEvents(true).catch(() => {});
  engine.loadGitHubPacks(true).catch(() => {});
}, 10 * 60 * 1000).unref();

const app = express();
app.set("trust proxy", 1);

const allowedOriginsEnv = (process.env.ALLOWED_ORIGINS || "").trim();
const allowedOrigins = allowedOriginsEnv
  ? allowedOriginsEnv.split(",").map(s => s.trim()).filter(Boolean)
  : null;

const corsOptions = {
  origin(origin, cb) {
    if (!origin || !allowedOrigins || origin === "null" || allowedOrigins.includes(origin)) {
      return cb(null, true);
    }
    return cb(null, true); // fallback open for personal party games
  },
  credentials: true,
};

app.use(cors(corsOptions));
app.use(express.json({ limit: "10mb" }));

// Извлечение Bearer-токена
function extractToken(req) {
  const hdr = req.headers.authorization || "";
  if (hdr.startsWith("Bearer ")) return hdr.slice(7).trim();
  return "";
}

function requireAuth(req, res) {
  const token = extractToken(req);
  const user = store.getUserByToken(token);
  if (!user) {
    res.status(401).json({ error: "Сессия не найдена" });
    return null;
  }
  return { token, user };
}

// ---------------------------------------------------------------------------
// REST API
// ---------------------------------------------------------------------------

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    version: SERVER_VERSION,
    time: Date.now(),
    games: store.VALID_GAMES,
    rooms: rooms.size,
    eventsLoaded: engine.getLoadedEventsCount(),
    bunkerPack: engine.getLoadedPackStats(),
  });
});

app.get("/api/config", (req, res) => {
  res.json({
    version: SERVER_VERSION,
    discordEnabled: false,
    games: [...store.VALID_GAMES],
  });
});

app.post("/api/auth/guest", (req, res) => {
  const { displayName, bot } = req.body || {};
  const { token, user } = store.createGuest(displayName, bot === true);
  res.json({ token, user: store.publicUser(user) });
});

app.post("/api/auth/register", (req, res) => {
  const { username, password, displayName } = req.body || {};
  const result = store.registerUser(username, password, displayName);
  if (!result.ok) return res.status(400).json({ error: result.error });
  res.json({ token: result.token, user: store.publicUser(result.user) });
});

app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body || {};
  const result = store.loginUser(username, password);
  if (!result.ok) return res.status(401).json({ error: result.error });
  res.json({ token: result.token, user: store.publicUser(result.user) });
});

app.post("/api/auth/logout", (req, res) => {
  const token = extractToken(req);
  if (token) store.revokeToken(token);
  res.json({ ok: true });
});

app.get("/api/auth/me", (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  res.json({ user: store.publicUser(auth.user) });
});

app.patch("/api/auth/me", (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const updated = store.updateDisplayName(auth.user.id, req.body?.displayName);
  if (!updated) return res.status(400).json({ error: "Имя не может быть пустым" });
  updatePlayerNameInRooms(updated.id, updated.displayName);
  res.json({ user: store.publicUser(updated) });
});

app.get("/api/auth/discord", (req, res) => {
  res.status(400).json({ error: "Вход через Discord на этом сервере не настроен" });
});

app.get("/api/packs", (req, res) => {
  const token = extractToken(req);
  const user = store.getUserByToken(token);
  const gameFilter = String(req.query.game || "").trim();
  const builtin = engine.BUILTIN_PACKS.filter(p => !gameFilter || p.game === gameFilter);
  const cloud = user ? store.listUserPacks(user.id, gameFilter) : [];
  res.json({ builtin, cloud });
});

app.post("/api/packs", (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const norm = store.normalizePackInput(req.body);
  if (!norm.ok) return res.status(400).json({ error: norm.error });
  if (store.listUserPacks(auth.user.id).length >= store.MAX_PACKS_PER_USER) {
    return res.status(400).json({ error: `Достигнут лимит ${store.MAX_PACKS_PER_USER} паков` });
  }
  const pack = store.createUserPack(auth.user.id, norm.pack);
  res.json({ pack });
});

app.post("/api/packs/import", (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const items = Array.isArray(req.body?.packs) ? req.body.packs : [];
  const existingCount = store.listUserPacks(auth.user.id).length;
  if (existingCount + items.length > store.MAX_IMPORT_LIMIT) {
    return res.status(400).json({ error: "Слишком много паков для импорта" });
  }
  const createdPacks = [];
  const errors = [];
  for (let i = 0; i < items.length; i++) {
    const norm = store.normalizePackInput(items[i]);
    if (!norm.ok) {
      errors.push(`Пак №${i + 1}: ${norm.error}`);
      continue;
    }
    createdPacks.push(store.createUserPack(auth.user.id, norm.pack));
  }
  res.json({ packs: createdPacks, created: createdPacks.length, errors });
});

app.get("/api/packs/:id", (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const pack = store.getUserPack(auth.user.id, req.params.id);
  if (!pack) return res.status(404).json({ error: "Пак не найден" });
  res.json({ pack });
});

function handleUpdatePack(req, res) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const norm = store.normalizePackInput(req.body);
  if (!norm.ok) return res.status(400).json({ error: norm.error });
  const updated = store.updateUserPack(auth.user.id, req.params.id, norm.pack);
  if (!updated) return res.status(404).json({ error: "Пак не найден" });
  res.json({ pack: updated });
}

app.put("/api/packs/:id", handleUpdatePack);
app.patch("/api/packs/:id", handleUpdatePack);

app.delete("/api/packs/:id", (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!store.deleteUserPack(auth.user.id, req.params.id)) {
    return res.status(404).json({ error: "Пак не найден" });
  }
  res.json({ ok: true });
});

// Ручное обновление микро-ивентов из GitHub
app.post("/api/events/refresh", async (req, res) => {
  const [events, professions] = await Promise.all([engine.loadGitHubEvents(true), engine.loadGitHubPacks(true)]);
  res.json({ ok: true, events, professions });
});

// Раздача статики (index.html из корня репозитория или ./public)
const publicDir = fs.existsSync(path.join(__dirname, "public", "index.html"))
  ? path.join(__dirname, "public")
  : path.join(__dirname, "..");

if (fs.existsSync(path.join(publicDir, "index.html"))) {
  app.use(express.static(publicDir, { index: "index.html", maxAge: "0" }));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/") || req.path.startsWith("/socket.io")) return next();
    res.sendFile(path.join(publicDir, "index.html"));
  });
} else {
  app.get("/", (req, res) => {
    res.json({ ok: true, service: "igry-s-druzyami-server", version: SERVER_VERSION });
  });
}

// ---------------------------------------------------------------------------
// Комнаты и Socket.IO
// ---------------------------------------------------------------------------

class RoomError extends Error {}

const rooms = new Map();
const userSockets = new Map(); // userId -> Set<Socket>
let idSeq = 0;

function nextId(prefix = "") {
  return prefix + Date.now().toString(36) + (++idSeq).toString(36) + Math.floor(Math.random() * 1e6).toString(36);
}

function addSocket(userId, socket) {
  let set = userSockets.get(userId);
  if (!set) {
    set = new Set();
    userSockets.set(userId, set);
  }
  set.add(socket);
}

function removeSocket(userId, socket) {
  const set = userSockets.get(userId);
  if (!set) return;
  set.delete(socket);
  if (!set.size) userSockets.delete(userId);
}

function isUserOnline(userId) {
  return (userSockets.get(userId)?.size || 0) > 0;
}

function socketsOf(userId) {
  return [...(userSockets.get(userId) || [])];
}

function emitToUserInRoom(userId, roomCode, event, payload) {
  for (const s of userSockets.get(userId) || []) {
    if (s.data.roomCode === roomCode) s.emit(event, payload);
  }
}

function detachUserFromRoom(userId, roomCode) {
  for (const s of userSockets.get(userId) || []) {
    if (s.data.roomCode === roomCode) s.data.roomCode = null;
  }
}

function getGame(room) {
  const game = engine.GAMES[room.game];
  if (!game) throw new RoomError("Неизвестная игра");
  return game;
}

function genRoomCode() {
  for (let i = 0; i < 60; i++) {
    let code = "";
    for (let j = 0; j < 5; j++) {
      code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  throw new RoomError("Не удалось создать код комнаты");
}

function balanceTeamsIfNeeded(room) {
  const game = getGame(room);
  if (!game.teamMode) return;
  if (!room.settings.teams || typeof room.settings.teams !== "object") {
    room.settings.teams = {};
  }
  const teams = room.settings.teams;
  const ids = new Set(room.players.map(p => p.userId));
  for (const uid of Object.keys(teams)) {
    if (!ids.has(uid)) delete teams[uid];
  }
  for (const p of room.players) {
    if (teams[p.userId] !== 0 && teams[p.userId] !== 1) {
      let c0 = 0, c1 = 0;
      for (const id of ids) {
        if (teams[id] === 0) c0++;
        else if (teams[id] === 1) c1++;
      }
      teams[p.userId] = c0 <= c1 ? 0 : 1;
    }
  }
}

function buildRoomView(room, userId) {
  const game = getGame(room);
  const now = Date.now();
  const playing = room.status === "playing" && !!room.state;
  const teams = game.teamMode ? (room.settings.teams || {}) : {};
  const startError = room.status === "lobby" ? game.validateStart(room) : null;
  return {
    code: room.code,
    game: room.game,
    hostId: room.hostId,
    status: room.status,
    settings: room.settings,
    packNames: engine.getPackNames(room),
    createdAt: room.createdAt,
    now,
    players: room.players
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map(p => ({
        id: p.userId,
        name: p.name,
        avatar: p.avatar,
        seat: p.seat,
        ready: !!p.ready,
        online: isUserOnline(p.userId),
        isHost: p.userId === room.hostId,
        team: game.teamMode ? (teams[p.userId] ?? 0) : null,
      })),
    you: { id: userId, isHost: userId === room.hostId },
    startError,
    canStart: room.status === "lobby" && !startError,
    gameView: playing ? game.view(room, userId, now) : null,
  };
}

function scheduleTimer(room) {
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
  if (room.status !== "playing" || !room.state) return;
  const game = getGame(room);
  if (typeof game.onTimeout !== "function") return;
  const dl = room.state.deadline;
  if (room.state.paused || typeof dl !== "number") return;
  const delay = Math.max(50, dl - Date.now() + 50);
  room.timer = setTimeout(() => {
    room.timer = null;
    try {
      if (rooms.get(room.code) !== room) return;
      if (game.onTimeout(room, Date.now())) {
        scheduleTimer(room);
        broadcastRoom(room);
      }
    } catch (e) {
      console.error("[timer] error in room", room.code, e);
    }
  }, delay);
  if (typeof room.timer.unref === "function") room.timer.unref();
}

function broadcastRoom(room) {
  room.updatedAt = Date.now();
  for (const p of room.players) {
    const sockets = socketsOf(p.userId).filter(s => s.data.roomCode === room.code);
    if (!sockets.length) continue;
    const view = buildRoomView(room, p.userId);
    for (const s of sockets) s.emit("room:state", view);
  }
  scheduleTimer(room);
}

function updatePlayerNameInRooms(userId, displayName) {
  for (const room of rooms.values()) {
    const p = room.players.find(pl => pl.userId === userId);
    if (p) {
      p.name = displayName;
      broadcastRoom(room);
    }
  }
}

function createRoom(user, gameId) {
  const game = engine.GAMES[gameId];
  if (!game) throw new RoomError("Такой игры пока нет");
  const now = Date.now();
  const settings = game.sanitizeSettings({ ...game.defaultSettings });
  if (!Array.isArray(settings.packs) || !settings.packs.length) {
    settings.packs = engine.BUILTIN_PACKS
      .filter(p => p.game === gameId)
      .map(p => ({ kind: "builtin", id: p.id }));
  }
  const room = {
    id: nextId("room_"),
    code: genRoomCode(),
    game: gameId,
    hostId: user.id,
    status: "lobby",
    settings,
    state: null,
    players: [
      {
        userId: user.id,
        name: user.displayName,
        avatar: user.avatar,
        seat: 0,
        ready: false,
        joinedAt: now,
      },
    ],
    createdAt: now,
    updatedAt: now,
    seatCounter: 1,
    timer: null,
    cleanupTimer: null,
  };
  balanceTeamsIfNeeded(room);
  rooms.set(room.code, room);
  return room;
}

function leaveRoom(code, userId) {
  const room = rooms.get(code);
  if (!room) return;
  const idx = room.players.findIndex(p => p.userId === userId);
  if (idx === -1) return;
  const wasPlaying = room.status === "playing" && !!room.state;
  const game = getGame(room);
  room.players.splice(idx, 1);

  if (room.players.length === 0) {
    if (room.timer) clearTimeout(room.timer);
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    rooms.delete(code);
    return;
  }

  if (room.hostId === userId) {
    room.hostId = room.players[0].userId;
  }

  if (wasPlaying && typeof game.onPlayerLeave === "function") {
    try {
      game.onPlayerLeave(room, userId, Date.now());
    } catch (e) {
      console.warn("[leave] onPlayerLeave error:", e.message);
    }
  } else {
    balanceTeamsIfNeeded(room);
  }
  broadcastRoom(room);
}

// Периодическая очистка пустых / заброшенных комнат (раз в 10 мин)
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    const anyOnline = room.players.some(p => isUserOnline(p.userId));
    const maxIdle = anyOnline ? 6 * 3600 * 1000 : 30 * 60 * 1000;
    if (now - room.updatedAt > maxIdle) {
      if (room.timer) clearTimeout(room.timer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000).unref();

const server = http.createServer(app);
const io = new Server(server, {
  cors: corsOptions,
  maxHttpBufferSize: 10 * 1024 * 1024, // 10 MB для больших паков Бункера
  pingTimeout: 25000,
  pingInterval: 10000,
});

io.use((socket, next) => {
  const token = socket.handshake?.auth?.token || "";
  const user = store.getUserByToken(token);
  if (!user) return next(new Error("Сессия не найдена"));
  socket.data.userId = user.id;
  socket.data.roomCode = null;
  next();
});

io.on("connection", (socket) => {
  const userId = socket.data.userId;
  addSocket(userId, socket);
  socket.emit("ready", { userId });

  function currentUser() {
    const u = store.getUserById(userId);
    if (!u) throw new RoomError("Сессия не найдена");
    return u;
  }

  function currentRoomCode() {
    if (!socket.data.roomCode) throw new RoomError("Вы не находитесь в комнате");
    return socket.data.roomCode;
  }

  function leaveCurrentExcept(targetCode = null) {
    const prev = socket.data.roomCode;
    if (prev && prev !== targetCode) {
      socket.data.roomCode = null;
      leaveRoom(prev, userId);
    }
  }

  function handle(eventName, fn) {
    socket.on(eventName, async (payload, ack) => {
      if (typeof payload === "function") {
        ack = payload;
        payload = {};
      }
      try {
        const res = await fn(payload || {});
        if (typeof ack === "function") ack({ ok: true, ...(res || {}) });
      } catch (err) {
        const msg = err instanceof RoomError ? err.message : "Внутренняя ошибка сервера";
        if (!(err instanceof RoomError)) {
          console.error(`[socket] ${eventName} error:`, err);
        }
        if (typeof ack === "function") ack({ ok: false, error: msg });
      }
    });
  }

  handle("room:create", (data) => {
    const gameId = String(data?.game || "");
    leaveCurrentExcept();
    const room = createRoom(currentUser(), gameId);
    socket.data.roomCode = room.code;
    broadcastRoom(room);
    return { code: room.code };
  });

  handle("room:join", (data) => {
    const code = String(data?.code || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{3,8}$/.test(code)) throw new RoomError("Неверный код комнаты");
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    const user = currentUser();
    const existing = room.players.find(p => p.userId === user.id);
    if (existing) {
      existing.name = user.displayName;
      existing.avatar = user.avatar;
    } else {
      if (room.status !== "lobby") throw new RoomError("Игра уже началась");
      const gDef = engine.GAMES[room.game];
      const gMin = gDef ? gDef.minPlayers : 2;
      const gMax = gDef ? gDef.maxPlayers : MAX_ROOM_PLAYERS;
      const maxP = Math.max(gMin, Math.min(gMax, Number(room.settings?.maxPlayers ?? gMax)));
      if (room.players.length >= maxP) throw new RoomError("Комната заполнена");
      room.players.push({
        userId: user.id,
        name: user.displayName,
        avatar: user.avatar,
        seat: room.seatCounter++,
        ready: false,
        joinedAt: Date.now(),
      });
      balanceTeamsIfNeeded(room);
    }
    leaveCurrentExcept(room.code);
    socket.data.roomCode = room.code;
    broadcastRoom(room);
    return { code: room.code };
  });

  handle("room:leave", () => {
    const prev = socket.data.roomCode;
    socket.data.roomCode = null;
    if (prev) leaveRoom(prev, userId);
    return {};
  });

  handle("room:kick", (data) => {
    const code = currentRoomCode();
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    if (room.hostId !== userId) throw new RoomError("Только ведущий может исключать игроков");
    const targetId = String(data?.userId || "");
    if (!targetId || targetId === userId) throw new RoomError("Нельзя исключить себя");
    if (!room.players.some(p => p.userId === targetId)) throw new RoomError("Игрок не найден");
    emitToUserInRoom(targetId, code, "room:left", { reason: "kicked" });
    detachUserFromRoom(targetId, code);
    leaveRoom(code, targetId);
    return {};
  });

  handle("room:transferHost", (data) => {
    const code = currentRoomCode();
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    if (room.hostId !== userId) throw new RoomError("Только ведущий может передать права");
    const targetId = String(data?.userId || "");
    if (!room.players.some(p => p.userId === targetId)) throw new RoomError("Игрок не найден");
    room.hostId = targetId;
    broadcastRoom(room);
    return {};
  });

  handle("room:ready", (data) => {
    const code = currentRoomCode();
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    const p = room.players.find(pl => pl.userId === userId);
    if (!p) throw new RoomError("Вы не в комнате");
    p.ready = !!data?.ready;
    broadcastRoom(room);
    return {};
  });

  handle("room:setTeam", (data) => {
    const code = currentRoomCode();
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    const game = getGame(room);
    if (!game.teamMode) return {};
    if (room.status !== "lobby") throw new RoomError("Нельзя менять команды во время игры");
    const targetId = String(data?.userId || userId);
    if (targetId !== userId && room.hostId !== userId) {
      throw new RoomError("Только ведущий может переводить других игроков");
    }
    if (!room.players.some(p => p.userId === targetId)) throw new RoomError("Игрок не найден");
    const team = Number(data?.team);
    if (team !== 0 && team !== 1) throw new RoomError("Неверная команда");
    if (!room.settings.teams) room.settings.teams = {};
    room.settings.teams[targetId] = team;
    broadcastRoom(room);
    return {};
  });

  handle("room:balanceTeams", () => {
    const code = currentRoomCode();
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    if (room.hostId !== userId) throw new RoomError("Только ведущий может распределять команды");
    const game = getGame(room);
    if (!game.teamMode) return {};
    if (room.status !== "lobby") throw new RoomError("Нельзя менять команды во время игры");
    const shuffled = room.players.slice().sort(() => Math.random() - 0.5);
    const teams = {};
    shuffled.forEach((p, idx) => { teams[p.userId] = idx % 2; });
    room.settings.teams = teams;
    broadcastRoom(room);
    return {};
  });

  handle("room:updateSettings", (data) => {
    const code = currentRoomCode();
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    if (room.hostId !== userId) throw new RoomError("Только ведущий может менять настройки");
    if (room.status !== "lobby") throw new RoomError("Нельзя менять настройки во время игры");
    if (!data?.settings || typeof data.settings !== "object") throw new RoomError("Неверные настройки");
    const game = getGame(room);
    const merged = { ...room.settings, ...data.settings };
    delete merged.teams;
    room.settings = game.sanitizeSettings(merged, room.settings);
    balanceTeamsIfNeeded(room);
    broadcastRoom(room);
    return {};
  });

  handle("room:start", async () => {
    const code = currentRoomCode();
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    if (room.hostId !== userId) throw new RoomError("Только ведущий может начать игру");
    if (room.status !== "lobby") throw new RoomError("Игра уже идёт");
    const game = getGame(room);
    balanceTeamsIfNeeded(room);
    const err = game.validateStart(room);
    if (err) throw new RoomError(err);

    if (room.game === "bunker") {
      await Promise.all([engine.loadGitHubEvents(false).catch(() => {}), engine.loadGitHubPacks(false).catch(() => {})]);
    }

    room.state = game.init(room, Date.now());
    room.status = "playing";
    for (const p of room.players) p.ready = false;
    broadcastRoom(room);
    return {};
  });

  handle("room:backToLobby", () => {
    const code = currentRoomCode();
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    if (room.hostId !== userId) throw new RoomError("Только ведущий может вернуть комнату в лобби");
    if (room.status !== "playing" || !room.state) throw new RoomError("Игра ещё не начиналась");
    const phase = room.state.phase;
    if (phase !== "ended" && phase !== "finale") throw new RoomError("Сначала завершите игру");
    room.status = "lobby";
    room.state = null;
    for (const p of room.players) p.ready = false;
    if (room.timer) {
      clearTimeout(room.timer);
      room.timer = null;
    }
    balanceTeamsIfNeeded(room);
    broadcastRoom(room);
    return {};
  });

  handle("game:action", (data) => {
    const code = currentRoomCode();
    const room = rooms.get(code);
    if (!room) throw new RoomError("Комната не найдена");
    if (room.status !== "playing" || !room.state) throw new RoomError("Игра ещё не началась");
    if (!room.players.some(p => p.userId === userId)) throw new RoomError("Вы не в комнате");
    const game = getGame(room);
    const actionType = engine.sanitizeText(data?.type, 40);
    if (!actionType) throw new RoomError("Неизвестное действие");
    const err = game.action(room, userId, actionType, data?.payload || {}, Date.now());
    if (err) throw new RoomError(err);
    broadcastRoom(room);
    return {};
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    removeSocket(userId, socket);
    socket.data.roomCode = null;
    if (code) {
      const room = rooms.get(code);
      if (room) broadcastRoom(room);
    }
  });
});

server.listen(PORT, () => {
  console.log(`[server] Игры с друзьями v${SERVER_VERSION} запущен на порту ${PORT}`);
  console.log(`[server] Раздача статики из: ${publicDir}`);
});
