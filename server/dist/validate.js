import { uniqWords, cleanText } from './util.js';
export const GAME_IDS = ['words', 'whoami', 'mines', 'bunker'];
export const UPCOMING_GAME_IDS = ['contest', 'codenames', 'citadel', 'spy'];
export function sanitizePackInput(body) {
    const name = cleanText(body?.name, 60);
    if (!name)
        return { ok: false, error: 'Укажите название пака' };
    const description = cleanText(body?.description, 200);
    const game = String(body?.game || '');
    if (!GAME_IDS.includes(game))
        return { ok: false, error: 'Неизвестная игра для пака' };
    const raw = Array.isArray(body?.words) ? body.words : [];
    const maxLen = game === 'bunker' ? 400 : 80;
    const words = uniqWords(raw, maxLen, game === 'bunker' ? 5000 : 1000);
    if (!words.length)
        return { ok: false, error: 'Добавьте хотя бы одно слово или пункт' };
    return { ok: true, pack: { name, description, game, words } };
}
export function isValidUsername(value) {
    return /^[a-zA-Z0-9_.-]{3,20}$/.test(String(value || ''));
}
