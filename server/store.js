"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { sanitizeText, sanitizeWordList } = require("./engine");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const STORE_FILE = path.join(DATA_DIR, "store.json");
const VALID_GAMES = ["words", "whoami", "mines", "bunker"];
const MAX_PACKS_PER_USER = 200;
const MAX_IMPORT_LIMIT = 220;

let store = { users: {}, tokens: {}, packs: {} };
let saveTimer = null;

function ensureDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (e) {
    console.warn("[store] mkdir failed:", e.message);
  }
}

function loadStore() {
  ensureDir();
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        store = {
          users: parsed.users && typeof parsed.users === "object" ? parsed.users : {},
          tokens: parsed.tokens && typeof parsed.tokens === "object" ? parsed.tokens : {},
          packs: parsed.packs && typeof parsed.packs === "object" ? parsed.packs : {},
        };
      }
    }
  } catch (e) {
    console.warn("[store] load failed, starting fresh:", e.message);
  }
  return store;
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      ensureDir();
      const tmp = STORE_FILE + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(store), "utf8");
      fs.renameSync(tmp, STORE_FILE);
    } catch (e) {
      console.warn("[store] save failed:", e.message);
    }
  }, 400);
}

function randomHex(bytes = 24) {
  return crypto.randomBytes(bytes).toString("hex");
}

function hashPassword(password, salt = randomHex(16)) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, key] = stored.split(":");
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    kind: u.kind || "guest",
    username: u.username || null,
    displayName: u.displayName || "Игрок",
    avatar: typeof u.avatar === "number" ? u.avatar : 0,
    createdAt: u.createdAt || Date.now(),
    discordLinked: false,
  };
}

function createTokenForUser(userId) {
  const token = randomHex(24);
  store.tokens[token] = userId;
  scheduleSave();
  return token;
}

function getUserByToken(token) {
  if (!token) return null;
  const userId = store.tokens[token];
  if (!userId) return null;
  return store.users[userId] || null;
}

function getUserById(userId) {
  if (!userId) return null;
  return store.users[userId] || null;
}

function createGuest(displayName, isBot = false) {
  const now = Date.now();
  const id = (isBot ? "bot_" : "gst_") + randomHex(8);
  const cleanName = sanitizeText(displayName, 24) || (isBot ? "Бот" : "");
  const user = {
    id,
    kind: "guest",
    username: null,
    displayName: cleanName || "Гость",
    avatar: Math.floor(Math.random() * 8),
    createdAt: now,
    isBot: !!isBot,
  };
  store.users[id] = user;
  const token = createTokenForUser(id);
  return { token, user };
}

function registerUser(username, password, displayName) {
  const cleanUsername = sanitizeText(username, 32).toLowerCase().replace(/[^a-z0-9_.-]/g, "");
  if (cleanUsername.length < 3) return { ok: false, error: "Логин должен быть от 3 символов (латиница, цифры, _.-)" };
  if (String(password || "").length < 4) return { ok: false, error: "Пароль должен быть не короче 4 символов" };
  for (const u of Object.values(store.users)) {
    if (u.kind === "user" && u.username === cleanUsername) {
      return { ok: false, error: "Этот логин уже занят" };
    }
  }
  const now = Date.now();
  const id = "usr_" + randomHex(8);
  const user = {
    id,
    kind: "user",
    username: cleanUsername,
    passwordHash: hashPassword(password),
    displayName: sanitizeText(displayName, 24) || cleanUsername,
    avatar: Math.floor(Math.random() * 8),
    createdAt: now,
  };
  store.users[id] = user;
  const token = createTokenForUser(id);
  return { ok: true, token, user };
}

function loginUser(username, password) {
  const cleanUsername = sanitizeText(username, 32).toLowerCase();
  const user = Object.values(store.users).find(u => u.kind === "user" && u.username === cleanUsername);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return { ok: false, error: "Неверный логин или пароль" };
  }
  const token = createTokenForUser(user.id);
  return { ok: true, token, user };
}

function revokeToken(token) {
  if (token && store.tokens[token]) {
    delete store.tokens[token];
    scheduleSave();
  }
}

function updateDisplayName(userId, displayName) {
  const user = store.users[userId];
  if (!user) return null;
  const clean = sanitizeText(displayName, 24);
  if (!clean) return null;
  user.displayName = clean;
  scheduleSave();
  return user;
}

function normalizePackInput(raw) {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Неверные данные пака" };
  const game = String(raw.game || "").trim();
  if (!VALID_GAMES.includes(game)) return { ok: false, error: "Неизвестная игра" };
  const name = sanitizeText(raw.name, 60);
  if (!name) return { ok: false, error: "Укажите название пака" };
  const description = sanitizeText(raw.description || "", 200);
  const maxLen = game === "bunker" ? 400 : 80;
  const maxCount = game === "bunker" ? 5000 : 1000;
  const rawWords = Array.isArray(raw.words)
    ? raw.words
    : typeof raw.words === "string"
      ? raw.words.split(/\r?\n/)
      : [];
  const words = sanitizeWordList(rawWords, maxLen, maxCount);
  if (!words.length) return { ok: false, error: "Список слов/записей пуст" };
  return { ok: true, pack: { name, description, game, words } };
}

function listUserPacks(userId, gameFilter = "") {
  const list = Array.isArray(store.packs[userId]) ? store.packs[userId] : [];
  return gameFilter ? list.filter(p => p.game === gameFilter) : list;
}

function getUserPack(userId, packId) {
  const list = Array.isArray(store.packs[userId]) ? store.packs[userId] : [];
  return list.find(p => p.id === packId) || null;
}

function createUserPack(userId, packData) {
  const now = Date.now();
  const list = Array.isArray(store.packs[userId]) ? store.packs[userId] : [];
  const pack = {
    id: "pack_" + randomHex(8),
    ...packData,
    ownerId: userId,
    createdAt: now,
    updatedAt: now,
  };
  list.push(pack);
  store.packs[userId] = list;
  scheduleSave();
  return pack;
}

function updateUserPack(userId, packId, packData) {
  const list = Array.isArray(store.packs[userId]) ? store.packs[userId] : [];
  const idx = list.findIndex(p => p.id === packId);
  if (idx === -1) return null;
  const updated = {
    ...list[idx],
    ...packData,
    id: packId,
    ownerId: userId,
    createdAt: list[idx].createdAt,
    updatedAt: Date.now(),
  };
  list[idx] = updated;
  store.packs[userId] = list;
  scheduleSave();
  return updated;
}

function deleteUserPack(userId, packId) {
  const list = Array.isArray(store.packs[userId]) ? store.packs[userId] : [];
  const next = list.filter(p => p.id !== packId);
  if (next.length === list.length) return false;
  store.packs[userId] = next;
  scheduleSave();
  return true;
}

loadStore();

module.exports = {
  VALID_GAMES,
  MAX_PACKS_PER_USER,
  MAX_IMPORT_LIMIT,
  publicUser,
  getUserByToken,
  getUserById,
  createGuest,
  registerUser,
  loginUser,
  revokeToken,
  updateDisplayName,
  normalizePackInput,
  listUserPacks,
  getUserPack,
  createUserPack,
  updateUserPack,
  deleteUserPack,
};
