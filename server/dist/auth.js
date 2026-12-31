import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { createDiscordUser, createGuest, createRegisteredUser, createSession, deleteSession, findUserByUsername, getUserByDiscordId, getUserById, getUserByToken, toPublicUser, updateDisplayName, verifyPassword, } from './db.js';
import { isValidUsername } from './validate.js';
import { cleanDisplayName } from './util.js';
import { bus } from './bus.js';
import { config, discordEnabled } from './config.js';
export function getToken(req) {
    const header = req.headers.authorization;
    if (header && header.startsWith('Bearer '))
        return header.slice(7).trim();
    return undefined;
}
export function attachUser(req, _res, next) {
    const token = getToken(req);
    const user = getUserByToken(token);
    if (user)
        req.user = user;
    next();
}
export function requireUser(req, res, next) {
    if (!req.user)
        return res.status(401).json({ error: 'Требуется вход в аккаунт' });
    next();
}
export function requireAccount(req, res, next) {
    const user = req.user;
    if (!user)
        return res.status(401).json({ error: 'Требуется вход в аккаунт' });
    if (user.kind !== 'user')
        return res.status(403).json({ error: 'Облачные паки доступны только зарегистрированным пользователям' });
    next();
}
const authStates = new Map();
export const authRouter = Router();
authRouter.post('/guest', (req, res) => {
    const user = createGuest(req.body?.displayName);
    const token = createSession(user.id);
    res.json({ token, user: toPublicUser(user) });
});
authRouter.post('/register', (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    if (!isValidUsername(username)) {
        return res.status(400).json({ error: 'Логин: 3–20 символов, латиница, цифры и _ . -' });
    }
    if (password.length < 6 || password.length > 100) {
        return res.status(400).json({ error: 'Пароль должен быть от 6 до 100 символов' });
    }
    if (findUserByUsername(username))
        return res.status(409).json({ error: 'Этот логин уже занят' });
    try {
        const user = createRegisteredUser(username, password, req.body?.displayName);
        const token = createSession(user.id);
        res.status(201).json({ token, user: toPublicUser(user) });
    }
    catch (e) {
        if (String(e?.message || '').includes('UNIQUE'))
            return res.status(409).json({ error: 'Этот логин уже занят' });
        throw e;
    }
});
authRouter.post('/login', (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const found = findUserByUsername(username);
    if (!found || !found.password_hash || !found.password_salt || !verifyPassword(password, found.password_salt, found.password_hash)) {
        return res.status(401).json({ error: 'Неверный логин или пароль' });
    }
    const token = createSession(found.id);
    res.json({ token, user: toPublicUser(found) });
});
authRouter.post('/logout', attachUser, (req, res) => {
    deleteSession(getToken(req));
    res.json({ ok: true });
});
authRouter.get('/me', attachUser, (req, res) => {
    const user = req.user;
    if (!user)
        return res.status(401).json({ error: 'Сессия не найдена' });
    res.json({ user: toPublicUser(user) });
});
authRouter.patch('/me', attachUser, requireUser, (req, res) => {
    const user = req.user;
    const displayName = cleanDisplayName(req.body?.displayName, '');
    if (!displayName)
        return res.status(400).json({ error: 'Имя не может быть пустым' });
    updateDisplayName(user.id, displayName);
    const fresh = getUserById(user.id);
    bus.emit('user:renamed', fresh.id, fresh.display_name);
    res.json({ user: toPublicUser(fresh) });
});
authRouter.get('/discord', (_req, res) => {
    if (!discordEnabled()) {
        return res.status(503).json({ error: 'Вход через Discord не настроен: задайте DISCORD_CLIENT_ID и DISCORD_CLIENT_SECRET на сервере' });
    }
    const state = randomBytes(16).toString('hex');
    authStates.set(state, Date.now() + 10 * 60 * 1000);
    for (const [k, exp] of authStates)
        if (exp < Date.now())
            authStates.delete(k);
    const url = new URL('https://discord.com/oauth2/authorize');
    url.searchParams.set('client_id', config.discord.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', config.discord.redirectUri);
    url.searchParams.set('scope', 'identify');
    url.searchParams.set('state', state);
    res.redirect(url.toString());
});
authRouter.get('/discord/callback', async (req, res) => {
    const fail = (reason) => res.redirect(`${config.clientUrl}/auth/callback?error=${encodeURIComponent(reason)}`);
    try {
        if (!discordEnabled())
            return fail('discord_not_configured');
        const state = String(req.query.state || '');
        const stateExp = authStates.get(state);
        authStates.delete(state);
        if (!stateExp || stateExp < Date.now())
            return fail('discord_state');
        const code = String(req.query.code || '');
        if (!code)
            return fail('discord_denied');
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: config.discord.clientId,
                client_secret: config.discord.clientSecret,
                grant_type: 'authorization_code',
                code,
                redirect_uri: config.discord.redirectUri,
            }),
        });
        if (!tokenRes.ok)
            return fail('discord_token');
        const tokenJson = await tokenRes.json();
        const meRes = await fetch('https://discord.com/api/users/@me', {
            headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        });
        if (!meRes.ok)
            return fail('discord_user');
        const me = await meRes.json();
        let user = getUserByDiscordId(String(me.id));
        if (!user)
            user = createDiscordUser(String(me.id), String(me.username || 'discord'), String(me.global_name || me.username || 'Игрок'));
        const token = createSession(user.id);
        res.redirect(`${config.clientUrl}/auth/callback?token=${encodeURIComponent(token)}`);
    }
    catch (e) {
        console.error('Discord OAuth error:', e);
        fail('discord_error');
    }
});
