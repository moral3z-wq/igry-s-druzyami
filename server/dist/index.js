import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, discordEnabled } from './config.js';
import { authRouter, attachUser } from './auth.js';
import { packsRouter } from './packs.js';
import { attachSocketServer } from './socket.js';
import { roomStats, startRoomMaintenance } from './rooms.js';
import { GAME_MODULES } from './games/index.js';
import { getUserPack } from './db.js';
import { setCloudPackResolver } from './games/pool.js';
// Чистый игровой слой (games/*, pool.ts) не знает о SQLite: доступ к облачным пакам подключаем здесь.
setCloudPackResolver((hostId, packId) => {
    const pack = getUserPack(hostId, packId);
    return pack ? { game: pack.game, words: pack.words } : null;
});
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(__dirname, '../../client/dist');
export const app = express();
app.disable('x-powered-by');
// Публичные API-запросы используют bearer-токены, поэтому cookies не нужны.
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
    if (req.method === 'OPTIONS')
        return res.sendStatus(204);
    next();
});
app.use(express.json({ limit: '1.5mb' }));
app.use(attachUser);
app.get('/api/health', (_req, res) => {
    res.json({ ok: true, version: config.version, time: Date.now(), ...roomStats(), games: Object.keys(GAME_MODULES) });
});
app.get('/api/config', (_req, res) => {
    res.json({
        version: config.version,
        discordEnabled: discordEnabled(),
        games: Object.keys(GAME_MODULES),
    });
});
app.use('/api/auth', authRouter);
app.use('/api/packs', packsRouter);
app.use('/api', (_req, res) => res.status(404).json({ error: 'API-метод не найден' }));
if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
        if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/socket.io'))
            return next();
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(path.join(clientDist, 'index.html'));
    });
}
else {
    app.get('/', (_req, res) => {
        res.status(200).type('text/plain; charset=utf-8').send('Клиент ещё не собран. Выполните: npm run build (или npm run dev для разработки).');
    });
}
app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed')
        return res.status(400).json({ error: 'Некорректный JSON в запросе' });
    console.error('[http] error:', err);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});
const server = http.createServer(app);
const io = attachSocketServer(server);
const maintenance = startRoomMaintenance();
server.listen(config.port, () => {
    console.log(`🎲 Игры с друзьями: сервер запущен на http://localhost:${config.port}`);
    console.log(`   Клиент (dev): ${config.clientUrl} · Discord OAuth: ${discordEnabled() ? 'включён' : 'не настроен'}`);
});
function shutdown() {
    clearInterval(maintenance);
    io.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
export { server, io };
