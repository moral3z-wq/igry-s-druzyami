# Сервер «Игры с друзьями» (v2.3.0)

Полностью синхронизированная папка `server/` для онлайн-версии сайта (`igry-s-druzyami-RELEASE.html`).

## Что внутри
- `package.json` — зависимости (`express`, `socket.io`, `cors`), Node.js >= 18.
- `index.js` — HTTP API (`/api/*`), Socket.IO комнаты и события, раздача `index.html`.
- `engine.js` — актуальный движок всех 4 игр (`words`, `whoami`, `mines`, `bunker`) со всеми исправлениями:
  - нормализация названий предметов (`надувную моторную лодку` → `Надувная моторная лодка`),
  - приватные `secret_peek`, `reveal`, `gain_big_1`, `steal_stat`, блокировка способностей,
  - проверка точного числа игроков при старте (`maxPlayers`),
  - автоматическая загрузка микро-ивентов из GitHub (`Events/Bunker`).
- `store.js` — регистрация/вход/гости и облачные паки с сохранением в `data/store.json`.
- `render.yaml` — конфиг для запуска на Render.com.

## Как обновить на GitHub и Render.com
1. Полностью замените старую папку `server/` в вашем репозитории содержимым этого архива.
2. В корне репозитория (рядом с папкой `server/`) положите `igry-s-druzyami-RELEASE.html`, переименовав его в **`index.html`**.
3. На **Render.com**:
   - **Root Directory**: `server`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
4. Нажмите **Manual Deploy → Clear build cache & deploy**.
5. Проверка: откройте `https://<ваш-домен>.onrender.com/api/health` — должно вернуть `"ok": true, "version": "2.1.0"` и количество загруженных микро-ивентов `eventsLoaded`.

## Локальный запуск
```bash
cd server
npm install
npm start
```
Сервер запустится на `http://localhost:3000`.
