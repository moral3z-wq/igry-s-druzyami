import { Router } from 'express';
import { attachUser, requireAccount } from './auth.js';
import { BUILTIN_PACKS } from './data/builtin.js';
import { deletePack, getUserPack, insertPack, listUserPacks, updatePack } from './db.js';
import { GAME_IDS, sanitizePackInput } from './validate.js';
export const packsRouter = Router();
packsRouter.use(attachUser);
/** Встроенные паки + облачные паки пользователя (для гостя — только встроенные). */
packsRouter.get('/', (req, res) => {
    const game = String(req.query.game || '');
    const user = req.user;
    const builtin = BUILTIN_PACKS.filter((p) => !game || p.game === game);
    const cloud = user && user.kind === 'user' ? listUserPacks(user.id).filter((p) => !game || p.game === game) : [];
    res.json({ builtin, cloud });
});
packsRouter.post('/', requireAccount, (req, res) => {
    const user = req.user;
    const parsed = sanitizePackInput(req.body);
    if (!parsed.ok)
        return res.status(400).json({ error: parsed.error });
    const own = listUserPacks(user.id);
    if (own.length >= 200)
        return res.status(400).json({ error: 'Достигнут лимит 200 паков' });
    const pack = insertPack(user.id, parsed.pack);
    res.status(201).json({ pack });
});
packsRouter.put('/:id', requireAccount, (req, res) => {
    const user = req.user;
    const parsed = sanitizePackInput(req.body);
    if (!parsed.ok)
        return res.status(400).json({ error: parsed.error });
    const pack = updatePack(user.id, String(req.params.id), parsed.pack);
    if (!pack)
        return res.status(404).json({ error: 'Пак не найден' });
    res.json({ pack });
});
packsRouter.delete('/:id', requireAccount, (req, res) => {
    const user = req.user;
    if (!deletePack(user.id, String(req.params.id)))
        return res.status(404).json({ error: 'Пак не найден' });
    res.json({ ok: true });
});
/** Массовый импорт (перенос гостевых паков в аккаунт, импорт JSON). */
packsRouter.post('/import', requireAccount, (req, res) => {
    const user = req.user;
    const input = Array.isArray(req.body?.packs) ? req.body.packs : [];
    const created = [];
    const errors = [];
    const own = listUserPacks(user.id);
    if (own.length + input.length > 220)
        return res.status(400).json({ error: 'Слишком много паков для импорта' });
    for (let i = 0; i < input.length; i++) {
        const parsed = sanitizePackInput(input[i]);
        if (!parsed.ok) {
            errors.push(`Пак №${i + 1}: ${parsed.error}`);
            continue;
        }
        if (!GAME_IDS.includes(parsed.pack.game)) {
            errors.push(`Пак №${i + 1}: неизвестная игра`);
            continue;
        }
        created.push(insertPack(user.id, parsed.pack));
    }
    res.json({ packs: created, created: created.length, errors });
});
packsRouter.get('/:id', requireAccount, (req, res) => {
    const user = req.user;
    const pack = getUserPack(user.id, String(req.params.id));
    if (!pack)
        return res.status(404).json({ error: 'Пак не найден' });
    res.json({ pack });
});
