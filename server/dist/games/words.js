import { addLog, pauseTimer, playerName, resumeTimer } from './common.js';
import { resolvePool, sanitizeSelectedPacks } from './pool.js';
import { clampInt, shuffle } from '../pure.js';
import { sanitizeTeams } from './teams.js';
function teamMembers(room, team) {
    return room.players.filter((p) => (room.settings.teams?.[p.userId] ?? 0) === team).map((p) => p.userId);
}
function drawWord(state) {
    if (!state.deck.length) {
        state.deck = shuffle([...state.all]);
        state.reshuffles = (state.reshuffles || 0) + 1;
    }
    return state.deck.pop() ?? null;
}
function endGame(state, now, reason) {
    state.phase = 'ended';
    state.deadline = null;
    state.paused = false;
    state.pausedRemaining = null;
    state.word = null;
    addLog(state, reason, now);
}
function beginPick(state, room, team, now) {
    const other = 1 - team;
    let target = null;
    if (teamMembers(room, team).length > 0)
        target = team;
    else if (teamMembers(room, other).length > 0)
        target = other;
    if (target === null) {
        endGame(state, now, 'В комнате не осталось игроков для продолжения.');
        return;
    }
    state.phase = 'pick';
    state.team = target;
    state.explainerId = null;
    state.word = null;
    state.deadline = null;
    state.paused = false;
    state.pausedRemaining = null;
    if (target !== team)
        addLog(state, `Команда «${target === 0 ? 'Красные' : 'Синие'}» пропускает ход: в ней нет игроков.`, now);
}
function nextAfterTurn(state, room, now) {
    beginPick(state, room, 1 - state.team, now);
}
export const wordsGame = {
    id: 'words',
    minPlayers: 4,
    maxPlayers: 16,
    teamMode: true,
    supportsPause: true,
    defaultSettings: { turnSeconds: 60, goal: 15, packs: [] },
    sanitizeSettings(raw, prev) {
        const src = raw || {};
        const base = prev || {};
        const packs = 'packs' in src ? sanitizeSelectedPacks(src.packs, 80) : (base.packs || []);
        return {
            turnSeconds: clampInt(src.turnSeconds ?? base.turnSeconds, 20, 300, 60),
            goal: clampInt(src.goal ?? base.goal, 3, 60, 15),
            packs,
            teams: sanitizeTeams(src.teams ?? base.teams),
        };
    },
    validateStart(room) {
        const a = teamMembers(room, 0).length;
        const b = teamMembers(room, 1).length;
        if (a < 2 || b < 2)
            return 'Нужно минимум по 2 игрока в каждой команде';
        const pool = resolvePool(room, 'words', room.settings.packs, 80);
        if (!pool.length)
            return 'Выберите хотя бы один пак слов для игры';
        return null;
    },
    init(room, now) {
        const pool = resolvePool(room, 'words', room.settings.packs, 80);
        const state = {
            phase: 'pick',
            team: 0,
            explainerId: null,
            scores: [0, 0],
            all: pool,
            deck: shuffle([...pool]),
            word: null,
            deadline: null,
            paused: false,
            pausedRemaining: null,
            skips: 0,
            guessed: 0,
            reshuffles: 0,
            log: [],
        };
        addLog(state, `Игра «Слова» началась! В колоде ${pool.length} слов. Ведущий выбирает объясняющего.`, now);
        if (!teamMembers(room, 0).length)
            beginPick(state, room, 1, now);
        return state;
    },
    action(room, actorId, type, payload, now) {
        const state = room.state;
        const isHost = actorId === room.hostId;
        if (!state)
            return 'Игра ещё не началась';
        if (state.phase === 'ended') {
            if (type === 'pause' || type === 'resume')
                return null;
            return 'Игра уже завершена';
        }
        if (type === 'pause') {
            if (!isHost)
                return 'Только ведущий может ставить игру на паузу';
            if (pauseTimer(state, now))
                addLog(state, 'Игра поставлена на паузу.', now);
            return null;
        }
        if (type === 'resume') {
            if (!isHost)
                return 'Только ведущий может снять паузу';
            if (resumeTimer(state, now))
                addLog(state, 'Игра продолжается!', now);
            return null;
        }
        if (type === 'finish') {
            if (!isHost)
                return 'Только ведущий может завершить игру';
            endGame(state, now, 'Ведущий завершил игру досрочно.');
            return null;
        }
        if (state.paused)
            return 'Игра на паузе';
        if (type === 'pickExplainer') {
            if (!isHost)
                return 'Только ведущий выбирает объясняющего';
            if (state.phase !== 'pick')
                return 'Сейчас не время выбирать объясняющего';
            const userId = String(payload?.userId || '');
            if (!teamMembers(room, state.team).includes(userId))
                return 'Этот игрок не в команде, которая сейчас объясняет';
            state.explainerId = userId;
            state.phase = 'play';
            state.word = drawWord(state);
            state.deadline = now + room.settings.turnSeconds * 1000;
            addLog(state, `${playerName(room, userId)} объясняет слово. Время пошло!`, now);
            return null;
        }
        if (type === 'guessed') {
            if (state.phase !== 'play')
                return 'Сейчас нельзя засчитать слово';
            if (actorId !== state.explainerId)
                return 'Засчитывать слова может только объясняющий';
            state.scores[state.team]++;
            state.guessed++;
            addLog(state, `✅ Угадано: «${state.word}» (+1 ${state.team === 0 ? 'Красным' : 'Синим'})`, now);
            if (state.scores[state.team] >= room.settings.goal) {
                const winner = state.team === 0 ? 'Красные' : 'Синие';
                endGame(state, now, `Команда «${winner}» набрала ${room.settings.goal} очков и побеждает!`);
            }
            else {
                state.word = drawWord(state);
            }
            return null;
        }
        if (type === 'skip') {
            if (state.phase !== 'play')
                return 'Сейчас нельзя пропустить слово';
            if (actorId !== state.explainerId)
                return 'Пропускать слова может только объясняющий';
            state.skips++;
            addLog(state, `⏭ Пропущено: «${state.word}»`, now);
            state.word = drawWord(state);
            return null;
        }
        return 'Неизвестное действие';
    },
    onTimeout(room, now) {
        const state = room.state;
        if (!state || state.phase !== 'play' || state.paused || !state.deadline)
            return false;
        if (now < state.deadline)
            return false;
        addLog(state, `⏰ Время вышло! Слово «${state.word}» осталось неразгаданным.`, now);
        nextAfterTurn(state, room, now);
        return true;
    },
    view(room, viewerId, now) {
        const state = room.state;
        const playing = room.status === 'playing' || room.status === 'finished';
        const remainingMs = state.paused ? (state.pausedRemaining ?? null)
            : (state.deadline ? Math.max(0, state.deadline - now) : null);
        return {
            phase: state.phase,
            team: state.team,
            scores: state.scores,
            goal: room.settings.goal,
            turnSeconds: room.settings.turnSeconds,
            teams: room.settings.teams || {},
            teamNames: ['Красные', 'Синие'],
            explainerId: state.explainerId,
            explainerName: state.explainerId ? playerName(room, state.explainerId) : null,
            candidates: state.phase === 'pick' ? teamMembers(room, state.team) : [],
            word: state.phase === 'play' && viewerId === state.explainerId ? state.word : null,
            isExplainer: viewerId === state.explainerId,
            myTeam: room.settings.teams?.[viewerId] ?? null,
            deadline: state.deadline,
            paused: !!state.paused,
            remainingMs,
            remainingSeconds: remainingMs !== null ? Math.ceil(remainingMs / 1000) : null,
            deckLeft: state.deck.length,
            poolSize: state.all.length,
            skips: state.skips,
            guessed: state.guessed,
            reshuffles: state.reshuffles,
            winner: state.phase === 'ended' ? (state.scores[0] === state.scores[1] ? null : state.scores[0] > state.scores[1] ? 0 : 1) : null,
            log: state.log || [],
            playing,
        };
    },
    onPlayerRemoved(room, userId, now) {
        const state = room.state;
        if (!state || state.phase === 'ended')
            return;
        const wasExplainer = state.explainerId === userId;
        if (wasExplainer) {
            addLog(state, `${playerName(room, userId)} покинул игру — ход прерван.`, now);
            const nextTeam = state.team;
            if (!teamMembers(room, state.team).length) {
                endGame(state, now, 'Команда осталась без игроков. Игра завершена.');
                return;
            }
            // Если команда ещё есть — начинаем её ход заново (выбор объясняющего), иначе ход переходит соперникам.
            beginPick(state, room, nextTeam, now);
            return;
        }
        if (state.phase === 'pick' && !teamMembers(room, state.team).length) {
            if (!teamMembers(room, 1 - state.team).length)
                endGame(state, now, 'В комнате не осталось игроков.');
            else
                beginPick(state, room, 1 - state.team, now);
            return;
        }
        if (teamMembers(room, 0).length === 0 || teamMembers(room, 1).length === 0) {
            endGame(state, now, 'Одна из команд осталась без игроков. Игра завершена.');
        }
    },
};
