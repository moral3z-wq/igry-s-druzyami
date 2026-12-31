/** Очищает карту команд: только значения 0/1 и только для строковых id. */
export function sanitizeTeams(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object')
        return out;
    for (const [k, v] of Object.entries(raw)) {
        if (typeof k !== 'string' || k.length > 64)
            continue;
        if (v === 0 || v === 1)
            out[k] = v;
    }
    return out;
}
/** Определяет команду для нового игрока: в меньшую по числу участников. */
export function autoAssignTeam(teams, userIds, userId) {
    let a = 0;
    let b = 0;
    for (const id of userIds) {
        if (id === userId)
            continue;
        if (teams[id] === 1)
            b++;
        else
            a++;
    }
    return b < a ? 1 : 0;
}
