import { skillsForProfession } from '../data/bunkerProfessions.js';
import { cleanText } from '../pure.js';
/** Перемешивание Фишера — Йетса с переданным генератором (удобно для тестов). */
function shuffled(list, rng) {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.min(arr.length - 1, Math.floor(rng() * (i + 1)));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}
const HEADER_RE = /^\[(.+)\]$/;
function normKey(value) {
    return value.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
}
function uniqueList(list, maxLen = 400) {
    const seen = new Set();
    const out = [];
    for (const raw of list) {
        const v = cleanText(raw, maxLen);
        if (!v)
            continue;
        const key = normKey(v);
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(v);
    }
    return out;
}
function mergeLists(base, extra, maxLen = 400) {
    return uniqueList([...base, ...extra], maxLen);
}
function cleanImageRef(raw) {
    const v = cleanText(raw, 300);
    // Заглушки вроде «[нужна ссылка на картинку]» не считаем картинкой.
    if (!v || /^\[.*\]$/.test(v))
        return '';
    return v;
}
/** Разбирает строку катастрофы: «Название :: Описание :: Срок в бункере :: Картинка». */
export function parseDisasterLine(line) {
    const parts = String(line || '').split('::').map((s) => s.trim());
    const title = cleanText(parts[0], 80);
    if (!title)
        return null;
    const text = cleanText(parts[1] ?? '', 600);
    const term = cleanText(parts[2] ?? '', 40);
    const image = cleanImageRef(parts[3]);
    const out = { title, text, term };
    if (image)
        out.image = image;
    return out;
}
/** Старый формат строки пака: «Название — Текст || Бункер: …» (без разделов). */
function parseLegacyDisaster(line) {
    let body = cleanText(line, 600);
    if (!body)
        return null;
    const bunkerIdx = body.indexOf('||');
    if (bunkerIdx >= 0)
        body = body.slice(0, bunkerIdx).trim();
    const m = body.match(/^(.{2,60}?)\s+[—–-]\s+(.+)$/);
    if (m)
        return { title: cleanText(m[1], 80), text: cleanText(m[2], 600), term: '' };
    const title = body.length > 42 ? `${body.slice(0, 42).trim()}…` : body;
    return { title, text: body, term: '' };
}
function abilityToSpecial(raw) {
    const parts = raw.split('::').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2)
        return `${parts[0]} — ${parts[1]}`;
    return parts[0] || '';
}
/**
 * Разбирает строки пака «Бункера» по разделам `[название]`.
 * Строки-комментарии (`#`) и пустые строки игнорируются, одинаковые заголовки объединяются.
 * Строки до первого заголовка считаются катастрофами старого формата.
 */
export function parseBunkerPackLines(lines) {
    const sections = new Map();
    const legacy = [];
    let current = null;
    for (const raw of lines || []) {
        const line = String(raw ?? '').trim();
        if (!line || line.startsWith('#'))
            continue;
        const header = line.match(HEADER_RE);
        if (header) {
            current = normKey(header[1]).slice(0, 60);
            if (!sections.has(current))
                sections.set(current, []);
            continue;
        }
        if (current === null)
            legacy.push(line);
        else
            sections.get(current).push(line);
    }
    const get = (name) => sections.get(normKey(name)) || [];
    const disasters = [];
    for (const line of get('катастрофа')) {
        const d = parseDisasterLine(line);
        if (d)
            disasters.push(d);
    }
    for (const line of legacy) {
        const d = parseLegacyDisaster(line);
        if (d)
            disasters.push(d);
    }
    const bigItems = uniqueList(get('инвентарь: большой'), 160);
    const smallItems = uniqueList(get('инвентарь: малый'), 160);
    const facts = uniqueList(get('факт'), 200);
    const abilities = uniqueList(get('способность'), 300).map(abilityToSpecial).filter(Boolean);
    return {
        name: cleanText(get('название')[0] ?? '', 60),
        disasters: dedupeDisasters(disasters),
        sizes: uniqueList(get('бункер: размер'), 80),
        descriptions: uniqueList(get('бункер: описание'), 400),
        foods: uniqueList(get('бункер: еда'), 200),
        inside: uniqueList(get('бункер: внутри'), 240),
        malfunctions: uniqueList(get('бункер: неполадки'), 300),
        features: uniqueList(get('бункер: особенности'), 300),
        professions: uniqueList(get('профессия'), 80),
        experiences: uniqueList(get('стаж'), 60),
        health: uniqueList(get('здоровье'), 160),
        hobbies: uniqueList(get('хобби'), 160),
        phobias: uniqueList(get('фобия'), 160),
        bigItems,
        smallItems,
        facts,
        abilities,
        events: uniqueList(get('событие'), 300),
    };
}
function dedupeDisasters(list) {
    const seen = new Set();
    const out = [];
    for (const d of list) {
        const key = normKey(d.title);
        if (!key || seen.has(key))
            continue;
        seen.add(key);
        out.push(d);
    }
    return out;
}
/** Собирает общий пул: встроенная база + выбранные паки (без повторов). */
export function collectBunkerContent(base, packLines) {
    const out = {
        disasters: [...base.disasters],
        sizes: [...base.sizes],
        descriptions: [...base.descriptions],
        foods: [...base.foods],
        inside: [...base.inside],
        malfunctions: [...base.malfunctions],
        features: [...base.features],
        professions: [...base.professions],
        experiences: [...base.experiences],
        health: [...base.health],
        hobbies: [...base.hobbies],
        phobias: [...base.phobias],
        inventory: [...base.inventory],
        specials: [...base.specials],
    };
    const allDisasters = [...out.disasters];
    for (const lines of packLines) {
        const p = parseBunkerPackLines(lines);
        allDisasters.push(...p.disasters);
        out.sizes = mergeLists(out.sizes, p.sizes, 80);
        out.descriptions = mergeLists(out.descriptions, p.descriptions, 400);
        out.foods = mergeLists(out.foods, p.foods, 200);
        out.inside = mergeLists(out.inside, p.inside, 240);
        out.malfunctions = mergeLists(out.malfunctions, p.malfunctions, 300);
        out.features = mergeLists(out.features, p.features, 300);
        out.professions = mergeLists(out.professions, p.professions, 80);
        out.experiences = mergeLists(out.experiences, p.experiences, 60);
        out.health = mergeLists(out.health, p.health, 160);
        out.hobbies = mergeLists(out.hobbies, p.hobbies, 160);
        out.phobias = mergeLists(out.phobias, p.phobias, 160);
        out.inventory = mergeLists(out.inventory, [...p.bigItems, ...p.smallItems], 160);
        out.specials = mergeLists(out.specials, [...p.facts, ...p.abilities], 240);
    }
    out.disasters = dedupeDisasters(allDisasters);
    return out;
}
function pick(list, rng, fallback) {
    if (!list.length)
        return fallback;
    const idx = Math.min(list.length - 1, Math.max(0, Math.floor(rng() * list.length)));
    return list[idx];
}
/**
 * Слоты бункера. Для каждого слота берём случайное число r от 0 до 1:
 *   r < malfunctionChance            → неполадка;
 *   r < malfunctionChance+featureChance → особенность;
 *   иначе                            → предмет из «внутри».
 * Шансы — в процентах (0–100); сумма больше 100 обрезается (особенность уступает неполадке).
 * Внутри каждой категории значения вытягиваются без повторов; если список исчерпан — берём из другой категории.
 */
export function buildBunkerRoom(content, slotCount, malfunctionChance, featureChance, rng = Math.random) {
    const size = pick(content.sizes, rng, '80 м²');
    const description = pick(content.descriptions, rng, 'Надёжное убежище, способное пережить долгую изоляцию.');
    const food = pick(content.foods, rng, 'Запас консервов на 1 месяц');
    const queues = {
        item: shuffled(content.inside, rng),
        malfunction: shuffled(content.malfunctions, rng),
        feature: shuffled(content.features, rng),
    };
    const malfunction = Math.min(100, Math.max(0, malfunctionChance)) / 100;
    const feature = Math.min(100 - malfunction * 100, Math.max(0, featureChance)) / 100;
    const total = Math.max(0, Math.min(24, Math.round(slotCount)));
    const slots = [];
    const take = (kind) => {
        while (queues[kind].length) {
            const text = queues[kind].shift();
            if (text)
                return { kind, text };
        }
        return null;
    };
    const takeAny = (order) => {
        for (const kind of order) {
            const slot = take(kind);
            if (slot)
                return slot;
        }
        return null;
    };
    for (let i = 0; i < total; i++) {
        const r = rng();
        let slot;
        if (r < malfunction)
            slot = takeAny(['malfunction', 'feature', 'item']);
        else if (r < malfunction + feature)
            slot = takeAny(['feature', 'malfunction', 'item']);
        else
            slot = takeAny(['item', 'malfunction', 'feature']);
        if (!slot)
            break;
        slots.push(slot);
    }
    return { size, description, food, slots };
}
/** Раздаёт значения из пула без повторов; если пул меньше числа игроков — начинает заново. */
function deal(pool, count, rng) {
    const out = [];
    if (!pool.length)
        return out;
    let deck = [];
    while (out.length < count) {
        if (!deck.length)
            deck = shuffled(pool, rng);
        out.push(deck.shift());
    }
    return out;
}
/** Создаёт карточки персонажей: профессия и стаж независимы, навыки — из справочника профессии. */
export function buildBunkerCards(content, playerIds, rng = Math.random) {
    const n = playerIds.length;
    const professions = deal(content.professions.length ? content.professions : ['Инженер'], n, rng);
    const experiences = deal(content.experiences.length ? content.experiences : ['Опыт отсутствует'], n, rng);
    const health = deal(content.health.length ? content.health : ['Абсолютно здоров'], n, rng);
    const hobbies = deal(content.hobbies.length ? content.hobbies : ['Чтение'], n, rng);
    const phobias = deal(content.phobias.length ? content.phobias : ['Боязнь темноты'], n, rng);
    const inventory = deal(content.inventory.length ? content.inventory : ['Аптечка'], n, rng);
    const specials = deal(content.specials.length ? content.specials : ['Мастер на все руки'], n, rng);
    const cards = {};
    playerIds.forEach((id, i) => {
        const profession = professions[i] || 'Инженер';
        cards[id] = {
            profession,
            experience: experiences[i] || 'Опыт отсутствует',
            skills: skillsForProfession(profession),
            health: health[i] || 'Абсолютно здоров',
            hobby: hobbies[i] || 'Чтение',
            phobia: phobias[i] || 'Боязнь темноты',
            inventory: inventory[i] || 'Аптечка',
            special: specials[i] || 'Мастер на все руки',
        };
    });
    return cards;
}
/** Случайная катастрофа из общего пула. */
export function pickDisaster(content, rng = Math.random) {
    return pick(content.disasters, rng, { title: 'Неизвестная катастрофа', text: 'Мир изменился до неузнаваемости. Выжившие укрываются в бункере.', term: '' });
}
