export function cleanText(value, maxLen = 80) {
    return String(value ?? '')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}
/** Нормализация слова для сравнения: нижний регистр, ё → е, без лишних пробелов. */
export function norm(value) {
    return cleanText(value, 300).toLowerCase().replace(/ё/g, 'е');
}
export function normalizeWord(raw, maxLen = 80) {
    return cleanText(raw, maxLen);
}
/** Убирает пустые значения и дубликаты без учёта регистра, сохраняя порядок. */
export function uniqWords(list, maxLen = 80, limit = 1000) {
    const seen = new Set();
    const out = [];
    for (const raw of list) {
        const w = normalizeWord(raw, maxLen);
        if (!w)
            continue;
        const key = w.toLowerCase().replace(/ё/g, 'е');
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(w);
        if (out.length >= limit)
            break;
    }
    return out;
}
export function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}
export function pickRandom(arr) {
    if (!arr.length)
        return undefined;
    return arr[Math.floor(Math.random() * arr.length)];
}
export function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}
/** Простая эвристика «однокоренные слова» — используется только для подсказки игрокам. */
export function sharesRoot(a, b) {
    const na = norm(a).replace(/[^a-zа-я0-9]/g, '');
    const nb = norm(b).replace(/[^a-zа-я0-9]/g, '');
    if (!na || !nb)
        return false;
    const endings = [
        'иями', 'ями', 'ами', 'ией', 'иях', 'ием', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими',
        'ия', 'ья', 'ье', 'ии', 'ий', 'ый', 'ой', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ов', 'ев',
        'ам', 'ям', 'ах', 'ях', 'ом', 'ем', 'ей', 'ую', 'юю', 'у', 'ю', 'а', 'я', 'ы', 'и', 'о', 'е', 'ь', 'й',
    ];
    const stem = (s) => {
        for (const e of endings) {
            if (s.length - e.length >= 4 && s.endsWith(e))
                return s.slice(0, s.length - e.length);
        }
        return s;
    };
    const sa = stem(na);
    const sb = stem(nb);
    if (sa.length < 4 || sb.length < 4)
        return false;
    const minLen = Math.min(sa.length, sb.length);
    let same = 0;
    while (same < minLen && sa[same] === sb[same])
        same++;
    return same >= Math.min(5, minLen);
}
export function cleanDisplayName(raw, fallback = 'Игрок') {
    const name = cleanText(raw, 24).replace(/[<>{}]/g, '');
    return name || fallback;
}
