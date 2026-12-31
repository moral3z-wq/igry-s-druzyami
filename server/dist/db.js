import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { cleanDisplayName, uid } from './util.js';
const dataDir = path.resolve(process.cwd(), 'data');
export const DB_PATH = process.env.DATABASE_PATH || path.join(dataDir, 'app.db');
if (DB_PATH !== ':memory:')
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    username TEXT,
    username_lower TEXT UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT,
    password_salt TEXT,
    discord_id TEXT UNIQUE,
    avatar INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS packs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    game TEXT NOT NULL,
    words_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_packs_user ON packs(user_id);
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    game TEXT NOT NULL,
    host_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'lobby',
    settings_json TEXT NOT NULL,
    state_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS room_players (
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    avatar INTEGER NOT NULL DEFAULT 0,
    seat INTEGER NOT NULL,
    ready INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, user_id)
  );
`);
export function toPublicUser(row) {
    return {
        id: row.id,
        kind: row.kind,
        username: row.username,
        displayName: row.display_name,
        avatar: row.avatar,
        createdAt: row.created_at,
        discordLinked: !!row.discord_id,
    };
}
export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
    const hash = scryptSync(password, salt, 64).toString('hex');
    return { hash, salt };
}
export function verifyPassword(password, salt, expectedHash) {
    try {
        const actual = scryptSync(password, salt, 64);
        const expected = Buffer.from(expectedHash, 'hex');
        return actual.length === expected.length && timingSafeEqual(actual, expected);
    }
    catch {
        return false;
    }
}
const randomAvatar = () => Math.floor(Math.random() * 8);
export function createGuest(displayName) {
    const id = uid('u_');
    const name = cleanDisplayName(displayName, `Игрок-${id.slice(-3).toUpperCase()}`);
    const row = {
        id, kind: 'guest', username: null, username_lower: null, display_name: name,
        password_hash: null, password_salt: null, discord_id: null, avatar: randomAvatar(), created_at: Date.now(),
    };
    db.prepare(`INSERT INTO users (id, kind, username, username_lower, display_name, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(row.id, row.kind, row.username, row.username_lower, row.display_name, row.avatar, row.created_at);
    return row;
}
export function createRegisteredUser(username, password, displayName) {
    const id = uid('u_');
    const { hash, salt } = hashPassword(password);
    const name = cleanDisplayName(displayName || username, username);
    const row = {
        id, kind: 'user', username, username_lower: username.toLowerCase(), display_name: name,
        password_hash: hash, password_salt: salt, discord_id: null, avatar: randomAvatar(), created_at: Date.now(),
    };
    db.prepare(`INSERT INTO users (id, kind, username, username_lower, display_name, password_hash, password_salt, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.id, row.kind, row.username, row.username_lower, row.display_name, row.password_hash, row.password_salt, row.avatar, row.created_at);
    return row;
}
export function findUserByUsername(username) {
    return db.prepare(`SELECT * FROM users WHERE username_lower = ?`).get(username.toLowerCase());
}
export function getUserById(id) {
    return db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
}
export function getUserByDiscordId(discordId) {
    return db.prepare(`SELECT * FROM users WHERE discord_id = ?`).get(discordId);
}
export function createDiscordUser(discordId, username, displayName) {
    const id = uid('u_');
    const base = (username || 'discord').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 16) || 'discord';
    let candidate = base;
    let i = 2;
    while (findUserByUsername(candidate))
        candidate = `${base}${i++}`;
    const row = {
        id, kind: 'user', username: candidate, username_lower: candidate.toLowerCase(),
        display_name: cleanDisplayName(displayName || username, candidate),
        password_hash: null, password_salt: null, discord_id: discordId, avatar: randomAvatar(), created_at: Date.now(),
    };
    db.prepare(`INSERT INTO users (id, kind, username, username_lower, display_name, password_hash, password_salt, discord_id, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.id, row.kind, row.username, row.username_lower, row.display_name, row.password_hash, row.password_salt, row.discord_id, row.avatar, row.created_at);
    return row;
}
export function updateDisplayName(userId, displayName) {
    db.prepare(`UPDATE users SET display_name = ? WHERE id = ?`).run(displayName, userId);
    db.prepare(`UPDATE room_players SET name = ? WHERE user_id = ?`).run(displayName, userId);
}
const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const SESSION_TTL = 1000 * 60 * 60 * 24 * 30;
export function createSession(userId) {
    const token = randomBytes(32).toString('hex');
    const now = Date.now();
    db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`)
        .run(hashToken(token), userId, now, now + SESSION_TTL);
    return token;
}
export function getUserByToken(token) {
    if (!token)
        return undefined;
    const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`)
        .get(hashToken(token), Date.now());
    return row;
}
export function deleteSession(token) {
    if (!token)
        return;
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(token));
}
export function rowToPack(row) {
    let words = [];
    try {
        words = JSON.parse(row.words_json);
    }
    catch {
        words = [];
    }
    return { id: row.id, name: row.name, description: row.description, game: row.game, words, createdAt: row.created_at, updatedAt: row.updated_at };
}
export function listUserPacks(userId) {
    const rows = db.prepare(`SELECT * FROM packs WHERE user_id = ? ORDER BY updated_at DESC`).all(userId);
    return rows.map(rowToPack);
}
export function getUserPack(userId, packId) {
    const row = db.prepare(`SELECT * FROM packs WHERE id = ? AND user_id = ?`).get(packId, userId);
    return row ? rowToPack(row) : undefined;
}
export function insertPack(userId, pack) {
    const now = Date.now();
    const id = uid('p_');
    db.prepare(`INSERT INTO packs (id, user_id, name, description, game, words_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, userId, pack.name, pack.description, pack.game, JSON.stringify(pack.words), now, now);
    return { id, ...pack, createdAt: now, updatedAt: now };
}
export function updatePack(userId, packId, pack) {
    const now = Date.now();
    const res = db.prepare(`UPDATE packs SET name = ?, description = ?, game = ?, words_json = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
        .run(pack.name, pack.description, pack.game, JSON.stringify(pack.words), now, packId, userId);
    if (!res.changes)
        return undefined;
    return getUserPack(userId, packId);
}
export function deletePack(userId, packId) {
    const res = db.prepare(`DELETE FROM packs WHERE id = ? AND user_id = ?`).run(packId, userId);
    return !!res.changes;
}
