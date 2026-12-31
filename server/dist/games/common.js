export function addLog(state, text, now) {
    if (!Array.isArray(state.log))
        state.log = [];
    state.log.unshift({ t: now, text });
    if (state.log.length > 40)
        state.log.length = 40;
}
/** Пауза таймера: запоминает оставшееся время и снимает дедлайн. */
export function pauseTimer(state, now) {
    if (state.paused)
        return false;
    state.paused = true;
    if (typeof state.deadline === 'number') {
        state.pausedRemaining = Math.max(0, state.deadline - now);
        state.deadline = null;
    }
    return true;
}
export function resumeTimer(state, now) {
    if (!state.paused)
        return false;
    state.paused = false;
    if (typeof state.pausedRemaining === 'number') {
        state.deadline = now + state.pausedRemaining;
        state.pausedRemaining = null;
    }
    return true;
}
export function playerName(room, userId) {
    if (!userId)
        return '—';
    return room.players.find((p) => p.userId === userId)?.name || 'Игрок';
}
export function alivePlayers(room, ids) {
    const set = new Set(room.players.map((p) => p.userId));
    return ids.filter((id) => set.has(id));
}
