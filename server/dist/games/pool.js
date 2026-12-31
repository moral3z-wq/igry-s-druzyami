import { BUILTIN_PACKS } from '../data/builtin.js';
import { cleanText, uniqWords } from '../pure.js';
let cloudPackResolver = () => null;
export function setCloudPackResolver(fn) {
    cloudPackResolver = fn;
}
/** Возвращает облачный пак ведущего (или null, если резолвер не подключён / пак не найден). */
export function resolveCloudPack(hostId, packId) {
    return cloudPackResolver(hostId, packId) || null;
}
export const MAX_SELECTED_PACKS = 24;
export function sanitizeSelectedPacks(raw, maxLen = 80) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (const item of raw.slice(0, MAX_SELECTED_PACKS)) {
        if (!item || typeof item !== 'object')
            continue;
        const kind = item.kind;
        if (kind === 'builtin' || kind === 'cloud') {
            const id = cleanText(item.id, 80);
            if (id)
                out.push({ kind, id });
        }
        else if (kind === 'local') {
            const name = cleanText(item.name, 60) || 'Мой пак';
            // У «Бункера» длинные строки-разделы (maxLen 400), поэтому и лимит записей выше.
            const words = uniqWords(Array.isArray(item.words) ? item.words : [], maxLen, maxLen > 80 ? 5000 : 1000);
            if (words.length)
                out.push({ kind: 'local', name, words });
        }
    }
    return out.slice(0, MAX_SELECTED_PACKS);
}
/** Собирает пул слов/строк из выбранных паков с учётом прав (облачные паки — только владельца комнаты). */
export function resolvePool(room, game, selected, maxLen = 80) {
    const raw = [];
    for (const item of selected || []) {
        if (item.kind === 'builtin') {
            const pack = BUILTIN_PACKS.find((p) => p.id === item.id && p.game === game);
            if (pack)
                raw.push(...pack.words);
        }
        else if (item.kind === 'cloud' && item.id) {
            const pack = cloudPackResolver(room.hostId, item.id);
            if (pack && pack.game === game)
                raw.push(...pack.words);
        }
        else if (item.kind === 'local' && Array.isArray(item.words)) {
            raw.push(...item.words);
        }
    }
    return uniqWords(raw, maxLen, maxLen > 80 ? 9000 : 3000);
}
export function selectedPackSummary(selected) {
    const res = { count: 0, builtin: [], cloud: [], local: [] };
    for (const p of selected || []) {
        res.count++;
        if (p.kind === 'builtin' && p.id)
            res.builtin.push(p.id);
        else if (p.kind === 'cloud' && p.id)
            res.cloud.push(p.id);
        else
            res.local.push(p.name || 'Мой пак');
    }
    return res;
}
export function describePacks(selected) {
    const names = [];
    for (const p of selected || []) {
        if (p.kind === 'builtin')
            names.push(BUILTIN_PACKS.find((b) => b.id === p.id)?.name || 'Встроенный пак');
        else if (p.kind === 'local')
            names.push(p.name || 'Мой пак');
        else
            names.push('Облачный пак');
    }
    return names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '');
}
