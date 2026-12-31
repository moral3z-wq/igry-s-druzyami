import { db } from './db.js';
import { GAME_MODULES } from './games/index.js';
import { addLog } from './games/common.js';
import { autoAssignTeam } from './games/teams.js';
import { hub } from './hub.js';
import { bus } from './bus.js';
import { BUILTIN_PACKS } from './data/builtin.js';
import { getUserPack } from './db.js';
import { cleanText, shuffle, uid } from './util.js';
export class UserError extends Error {
}
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rooms = new Map();
const ROOM_TTL_MS = 1000 * 60 * 60 * 24;
function moduleOf(room) {
    const mod = GAME_MODULES[room.game];
    if (!mod)
        throw new UserError('Неизвестная игра');
    return mod;
}
function makeCode() {
    for (let attempt = 0; attempt < 50; attempt++) {
        let code = '';
        for (let i = 0; i < 5; i++)
            code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
        if (rooms.has(code))
            continue;
        const exists = db.prepare(`SELECT 1 FROM rooms WHERE code = ?`).get(code);
        if (!exists)
            return code;
    }
    throw new Error('Не удалось сгенерировать код комнаты');
}
function scheduleTimer(room) {
    if (room.timer) {
        clearTimeout(room.timer);
        room.timer = null;
    }
    if (room.status !== 'playing' || !room.state)
        return;
    const deadline = room.state.deadline;
    if (typeof deadline !== 'number')
        return;
    const delay = Math.max(10, Math.min(deadline - Date.now(), 2_000_000_000));
    room.timer = setTimeout(() => handleTimeout(room.code), delay);
    if (room.timer && typeof room.timer.unref === 'function')
        room.timer.unref();
}
function handleTimeout(code) {
    const room = rooms.get(code);
    if (!room || room.status !== 'playing' || !room.state)
        return;
    const mod = moduleOf(room);
    const now = Date.now();
    let guard = 0;
    let changed = false;
    while (guard++ < 8 && room.state && typeof room.state.deadline === 'number' && now >= room.state.deadline) {
        const did = mod.onTimeout(room, now);
        if (!did)
            break;
        changed = true;
    }
    if (changed) {
        room.updatedAt = now;
        persistRoom(room);
        broadcastRoom(room);
    }
    scheduleTimer(room);
}
function loadRoom(code) {
    const cached = rooms.get(code);
    if (cached)
        return cached;
    const row = db.prepare(`SELECT * FROM rooms WHERE code = ?`).get(code);
    if (!row)
        return undefined;
    const playerRows = db.prepare(`SELECT * FROM room_players WHERE room_id = ? ORDER BY seat`).all(row.id);
    let settings = {};
    let state = null;
    try {
        settings = JSON.parse(row.settings_json || '{}');
    }
    catch {
        settings = {};
    }
    try {
        state = row.state_json ? JSON.parse(row.state_json) : null;
    }
    catch {
        state = null;
    }
    const players = playerRows.map((p) => ({
        userId: p.user_id, name: p.name, avatar: p.avatar, seat: p.seat, ready: !!p.ready, joinedAt: p.joined_at,
    }));
    const room = {
        id: row.id, code: row.code, game: row.game, hostId: row.host_id, status: row.status,
        settings, state, players,
        createdAt: row.created_at, updatedAt: row.updated_at, seatCounter: players.reduce((m, p) => Math.max(m, p.seat + 1), 0),
        timer: null, hostOfflineSince: null,
    };
    rooms.set(code, room);
    if (room.status === 'playing')
        scheduleTimer(room);
    return room;
}
function persistRoom(room) {
    room.updatedAt = Date.now();
    db.prepare(`
    INSERT INTO rooms (id, code, game, host_id, status, settings_json, state_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      host_id = excluded.host_id, status = excluded.status, settings_json = excluded.settings_json,
      state_json = excluded.state_json, updated_at = excluded.updated_at
  `).run(room.id, room.code, room.game, room.hostId, room.status, JSON.stringify(room.settings), room.state ? JSON.stringify(room.state) : null, room.createdAt, room.updatedAt);
    db.prepare(`DELETE FROM room_players WHERE room_id = ?`).run(room.id);
    const stmt = db.prepare(`INSERT INTO room_players (room_id, user_id, name, avatar, seat, ready, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const p of room.players)
        stmt.run(room.id, p.userId, p.name, p.avatar, p.seat, p.ready ? 1 : 0, p.joinedAt);
}
function deleteRoom(room) {
    if (room.timer) {
        clearTimeout(room.timer);
        room.timer = null;
    }
    rooms.delete(room.code);
    db.prepare(`DELETE FROM rooms WHERE id = ?`).run(room.id);
}
function ensureTeams(room) {
    const mod = moduleOf(room);
    if (!mod.teamMode)
        return;
    if (!room.settings.teams || typeof room.settings.teams !== 'object')
        room.settings.teams = {};
    const teams = room.settings.teams;
    const ids = new Set(room.players.map((p) => p.userId));
    for (const key of Object.keys(teams))
        if (!ids.has(key))
            delete teams[key];
    for (const p of room.players) {
        if (teams[p.userId] !== 0 && teams[p.userId] !== 1) {
            teams[p.userId] = autoAssignTeam(teams, room.players.map((x) => x.userId), p.userId);
        }
    }
}
function packNames(room) {
    const out = [];
    const list = Array.isArray(room.settings?.packs) ? room.settings.packs : [];
    for (const p of list) {
        if (!p || typeof p !== 'object')
            continue;
        if (p.kind === 'builtin')
            out.push(BUILTIN_PACKS.find((b) => b.id === p.id && b.game === room.game)?.name || 'Встроенный пак');
        else if (p.kind === 'cloud')
            out.push((p.id && getUserPack(room.hostId, p.id)?.name) || 'Облачный пак ведущего');
        else if (p.kind === 'local')
            out.push(p.name || 'Пак ведущего');
    }
    return out;
}
export function buildRoomView(room, userId) {
    const mod = moduleOf(room);
    const now = Date.now();
    const isPlaying = room.status === 'playing' && !!room.state;
    const teams = mod.teamMode ? (room.settings.teams || {}) : {};
    const startError = room.status === 'lobby' ? mod.validateStart(room) : null;
    return {
        code: room.code,
        game: room.game,
        hostId: room.hostId,
        status: room.status,
        settings: room.settings,
        packNames: packNames(room),
        createdAt: room.createdAt,
        now,
        players: room.players
            .slice()
            .sort((a, b) => a.seat - b.seat)
            .map((p) => ({
            id: p.userId, name: p.name, avatar: p.avatar, seat: p.seat, ready: p.ready,
            online: hub.isOnline(p.userId), isHost: p.userId === room.hostId,
            team: mod.teamMode ? (teams[p.userId] ?? 0) : null,
        })),
        you: { id: userId, isHost: userId === room.hostId },
        startError,
        canStart: room.status === 'lobby' && !startError,
        gameView: isPlaying ? mod.view(room, userId, now) : null,
    };
}
export function broadcastRoom(room) {
    for (const p of room.players) {
        const sockets = hub.socketsOf(p.userId).filter((s) => s.data?.roomCode === room.code);
        if (!sockets.length)
            continue;
        const view = buildRoomView(room, p.userId);
        for (const s of sockets)
            s.emit('room:state', view);
    }
}
export function broadcastCode(code) {
    const room = loadRoom(code);
    if (room)
        broadcastRoom(room);
}
export function getRoomForUser(code) {
    return loadRoom(code);
}
export function createRoom(user, game) {
    const mod = GAME_MODULES[game];
    if (!mod)
        throw new UserError('Такой игры пока нет');
    const now = Date.now();
    const settings = mod.sanitizeSettings({ ...mod.defaultSettings });
    if (!Array.isArray(settings.packs) || !settings.packs.length) {
        settings.packs = BUILTIN_PACKS.filter((p) => p.game === game).map((p) => ({ kind: 'builtin', id: p.id }));
    }
    const room = {
        id: uid('room_'), code: makeCode(), game, hostId: user.id, status: 'lobby', settings, state: null,
        players: [], createdAt: now, updatedAt: now, seatCounter: 0, timer: null, hostOfflineSince: null,
    };
    room.players.push({ userId: user.id, name: user.display_name, avatar: user.avatar, seat: room.seatCounter++, ready: false, joinedAt: now });
    ensureTeams(room);
    rooms.set(room.code, room);
    persistRoom(room);
    return room;
}
function addOrRefreshPlayer(room, user) {
    const existing = room.players.find((p) => p.userId === user.id);
    if (existing) {
        existing.name = user.display_name;
        existing.avatar = user.avatar;
        return false;
    }
    room.players.push({ userId: user.id, name: user.display_name, avatar: user.avatar, seat: room.seatCounter++, ready: false, joinedAt: Date.now() });
    return true;
}
export function joinRoom(code, user) {
    const room = loadRoom(code.toUpperCase());
    if (!room)
        throw new UserError('Комната не найдена — проверьте код или ссылку');
    if (room.players.some((p) => p.userId === user.id)) {
        // Возвращение участника (переподключение или повторный вход)
        const p = room.players.find((x) => x.userId === user.id);
        if (p.name !== user.display_name || p.avatar !== user.avatar) {
            p.name = user.display_name;
            p.avatar = user.avatar;
            persistRoom(room);
        }
        return room;
    }
    if (room.status !== 'lobby')
        throw new UserError('Игра уже началась — дождитесь следующей партии или попросите ведущего вернуть в лобби');
    const mod = moduleOf(room);
    if (room.players.length >= mod.maxPlayers)
        throw new UserError('Комната заполнена');
    addOrRefreshPlayer(room, user);
    ensureTeams(room);
    persistRoom(room);
    return room;
}
function transferHostInternal(room, newHostId) {
    const target = room.players.find((p) => p.userId === newHostId);
    if (!target)
        return;
    room.hostId = newHostId;
    room.hostOfflineSince = null;
    if (room.state)
        addLog(room.state, `👑 ${target.name} теперь ведущий.`, Date.now());
}
function pickNewHost(room, excludeId) {
    const candidates = room.players.filter((p) => p.userId !== excludeId);
    return candidates.find((p) => hub.isOnline(p.userId)) || candidates[0];
}
function removePlayerInternal(room, userId, now) {
    const mod = moduleOf(room);
    const idx = room.players.findIndex((p) => p.userId === userId);
    if (idx === -1)
        return;
    room.players.splice(idx, 1);
    if (room.settings?.teams)
        delete room.settings.teams[userId];
    if (room.status === 'playing' && room.state)
        mod.onPlayerRemoved(room, userId, now);
    if (room.players.length === 0) {
        deleteRoom(room);
        return;
    }
    if (room.hostId === userId) {
        const next = pickNewHost(room, userId);
        if (next)
            transferHostInternal(room, next.userId);
    }
    persistRoom(room);
    scheduleTimer(room);
    broadcastRoom(room);
}
export function leaveRoom(code, userId) {
    const room = loadRoom(code);
    if (!room)
        return;
    hub.emitInRoom(userId, code, 'room:left', { code, reason: 'left' });
    hub.detachRoom(userId, code);
    if (!room.players.some((p) => p.userId === userId))
        return;
    removePlayerInternal(room, userId, Date.now());
}
export function kickPlayer(code, hostId, targetId) {
    const room = loadRoom(code);
    if (!room)
        throw new UserError('Комната не найдена');
    if (room.hostId !== hostId)
        throw new UserError('Только ведущий может исключать игроков');
    if (targetId === hostId)
        throw new UserError('Нельзя исключить самого себя');
    if (!room.players.some((p) => p.userId === targetId))
        throw new UserError('Игрок не найден в комнате');
    const target = room.players.find((p) => p.userId === targetId);
    hub.emitInRoom(targetId, code, 'room:left', { code, reason: 'kicked' });
    hub.detachRoom(targetId, code);
    const now = Date.now();
    if (room.state)
        addLog(room.state, `${target.name} исключён(а) из комнаты ведущим.`, now);
    removePlayerInternal(room, targetId, now);
}
export function transferHost(code, hostId, targetId) {
    const room = loadRoom(code);
    if (!room)
        throw new UserError('Комната не найдена');
    if (room.hostId !== hostId)
        throw new UserError('Только ведущий может передать права');
    if (targetId === hostId)
        throw new UserError('Вы уже ведущий');
    if (!room.players.some((p) => p.userId === targetId))
        throw new UserError('Игрок не найден');
    transferHostInternal(room, targetId);
    persistRoom(room);
    broadcastRoom(room);
}
export function setReady(code, userId, ready) {
    const room = loadRoom(code);
    if (!room)
        throw new UserError('Комната не найдена');
    if (room.status !== 'lobby')
        throw new UserError('Отметить готовность можно только в лобби');
    const p = room.players.find((x) => x.userId === userId);
    if (!p)
        throw new UserError('Вы не в комнате');
    p.ready = !!ready;
    persistRoom(room);
    broadcastRoom(room);
}
export function setTeam(code, actorId, targetId, team) {
    const room = loadRoom(code);
    if (!room)
        throw new UserError('Комната не найдена');
    const mod = moduleOf(room);
    if (!mod.teamMode)
        throw new UserError('В этой игре нет команд');
    if (room.status !== 'lobby')
        throw new UserError('Менять команду можно только в лобби');
    const userId = targetId || actorId;
    if (userId !== actorId && room.hostId !== actorId)
        throw new UserError('Менять команду другим игрокам может только ведущий');
    if (!room.players.some((p) => p.userId === userId))
        throw new UserError('Вы не в комнате');
    if (team !== 0 && team !== 1)
        throw new UserError('Неверная команда');
    room.settings.teams = room.settings.teams || {};
    room.settings.teams[userId] = team;
    persistRoom(room);
    broadcastRoom(room);
}
export function balanceTeams(code, hostId) {
    const room = loadRoom(code);
    if (!room)
        throw new UserError('Комната не найдена');
    if (room.hostId !== hostId)
        throw new UserError('Только ведущий может уравновесить команды');
    const mod = moduleOf(room);
    if (!mod.teamMode)
        throw new UserError('В этой игре нет команд');
    if (room.status !== 'lobby')
        throw new UserError('Это можно сделать только в лобби');
    const shuffled = shuffle(room.players.map((p) => p.userId));
    const teams = {};
    shuffled.forEach((id, i) => { teams[id] = i % 2; });
    room.settings.teams = teams;
    persistRoom(room);
    broadcastRoom(room);
}
export function updateSettings(code, hostId, patch) {
    const room = loadRoom(code);
    if (!room)
        throw new UserError('Комната не найдена');
    if (room.hostId !== hostId)
        throw new UserError('Только ведущий может менять настройки');
    if (room.status !== 'lobby')
        throw new UserError('Настройки можно менять только в лобби');
    if (!patch || typeof patch !== 'object')
        throw new UserError('Неверные настройки');
    const mod = moduleOf(room);
    const merged = { ...room.settings, ...patch };
    // Команды меняются отдельными действиями; случайный патч не должен их ломать.
    delete merged.teams;
    room.settings = mod.sanitizeSettings(merged, room.settings);
    ensureTeams(room);
    persistRoom(room);
    broadcastRoom(room);
}
export function startGame(code, hostId) {
    const room = loadRoom(code);
    if (!room)
        throw new UserError('Комната не найдена');
    if (room.hostId !== hostId)
        throw new UserError('Только ведущий может начать игру');
    if (room.status !== 'lobby')
        throw new UserError('Игра уже идёт');
    const mod = moduleOf(room);
    ensureTeams(room);
    const error = mod.validateStart(room);
    if (error)
        throw new UserError(error);
    const now = Date.now();
    room.state = mod.init(room, now);
    room.status = 'playing';
    for (const p of room.players)
        p.ready = false;
    room.hostOfflineSince = null;
    persistRoom(room);
    scheduleTimer(room);
    broadcastRoom(room);
}
export function backToLobby(code, hostId) {
    const room = loadRoom(code);
    if (!room)
        throw new UserError('Комната не найдена');
    if (room.hostId !== hostId)
        throw new UserError('Только ведущий может вернуть комнату в лобби');
    if (room.status !== 'playing' || !room.state)
        throw new UserError('Игра ещё не начиналась');
    const mod = moduleOf(room);
    const phase = room.state.phase;
    const finished = phase === 'ended' || phase === 'finale';
    if (!finished)
        throw new UserError('Сначала завершите игру');
    room.status = 'lobby';
    room.state = null;
    for (const p of room.players)
        p.ready = false;
    if (room.timer) {
        clearTimeout(room.timer);
        room.timer = null;
    }
    ensureTeams(room);
    persistRoom(room);
    broadcastRoom(room);
}
export function gameAction(code, userId, type, payload) {
    const room = loadRoom(code);
    if (!room)
        throw new UserError('Комната не найдена');
    if (room.status !== 'playing' || !room.state)
        throw new UserError('Игра ещё не началась');
    if (!room.players.some((p) => p.userId === userId))
        throw new UserError('Вы не в комнате');
    const mod = moduleOf(room);
    const actionType = cleanText(type, 40);
    if (!actionType)
        throw new UserError('Неизвестное действие');
    const error = mod.action(room, userId, actionType, payload || {}, Date.now());
    if (error)
        throw new UserError(error);
    persistRoom(room);
    scheduleTimer(room);
    broadcastRoom(room);
}
export function roomStats() {
    return { rooms: rooms.size, players: [...rooms.values()].reduce((n, r) => n + r.players.length, 0) };
}
export function startRoomMaintenance() {
    const timer = setInterval(() => {
        const now = Date.now();
        for (const room of [...rooms.values()]) {
            if (!room.players.length) {
                deleteRoom(room);
                continue;
            }
            // Передача прав ведущего, если он давно не в сети.
            if (!hub.isOnline(room.hostId) && room.players.length > 1) {
                if (!room.hostOfflineSince)
                    room.hostOfflineSince = now;
                else if (now - room.hostOfflineSince > 45_000) {
                    const next = room.players.find((p) => p.userId !== room.hostId && hub.isOnline(p.userId));
                    if (next) {
                        if (room.state)
                            addLog(room.state, 'Ведущий не в сети — права переданы активному игроку.', now);
                        transferHostInternal(room, next.userId);
                        persistRoom(room);
                        broadcastRoom(room);
                    }
                }
            }
            else {
                room.hostOfflineSince = null;
            }
            // Удаление давно заброшенных комнат.
            if (!room.players.some((p) => hub.isOnline(p.userId)) && now - room.updatedAt > ROOM_TTL_MS) {
                deleteRoom(room);
            }
        }
    }, 15_000);
    if (typeof timer.unref === 'function')
        timer.unref();
    return timer;
}
// При смене имени обновляем комнаты в памяти и рассылаем новое состояние.
bus.on('user:renamed', (userId, name) => {
    for (const room of rooms.values()) {
        const p = room.players.find((x) => x.userId === userId);
        if (!p)
            continue;
        p.name = name;
        persistRoom(room);
        broadcastRoom(room);
    }
});
