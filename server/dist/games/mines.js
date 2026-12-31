import { addLog, pauseTimer, playerName, resumeTimer } from './common.js';
import { resolvePool, sanitizeSelectedPacks } from './pool.js';
import { clampInt, cleanText, norm, shuffle } from '../pure.js';
import { sanitizeTeams } from './teams.js';
function teamMembers(room, team) {
    return room.players
        .filter((p) => (room.settings.teams?.[p.userId] ?? 0) === team)
        .sort((a, b) => a.seat - b.seat)
        .map((p) => p.userId);
}
function allTeamIds(room, team) {
    const ids = [];
    for (const [id, t] of Object.entries(room.settings.teams || {}))
        if (t === team)
            ids.push(id);
    return ids;
}
function rivalsOf(room, team) {
    return room.players.filter((p) => (room.settings.teams?.[p.userId] ?? 0) !== team).map((p) => p.userId);
}
function drawWord(state) {
    if (!state.deck.length) {
        state.deck = shuffle([...state.all]);
        state.reshuffles = (state.reshuffles || 0) + 1;
    }
    return state.deck.pop();
}
function endGame(state, now, reason) {
    state.phase = 'ended';
    state.deadline = null;
    state.paused = false;
    state.pausedRemaining = null;
    addLog(state, reason, now);
}
function pickExplainer(room, state, team) {
    const members = teamMembers(room, team);
    if (!members.length)
        return null;
    const idx = (state.rotation?.[team] ?? 0) % members.length;
    state.rotation = state.rotation || [0, 0];
    state.rotation[team] = idx + 1;
    return members[idx];
}
function beginTurn(state, room, team, now) {
    const members = teamMembers(room, team);
    const rivals = rivalsOf(room, team);
    if (!members.length || !rivals.length) {
        endGame(state, now, 'В одной из команд не осталось игроков. Игра завершена.');
        return;
    }
    state.team = team;
    state.explainerId = pickExplainer(room, state, team);
    state.word = drawWord(state);
    state.mines = [];
    state.readyIds = [];
    state.phase = 'prep';
    state.deadline = null;
    state.paused = false;
    state.pausedRemaining = null;
    state.round = (state.round || 0) + 1;
    addLog(state, `Раунд ${state.round}. Объясняет ${playerName(room, state.explainerId)} (${team === 0 ? 'Красные' : 'Синие'}). Соперники расставляют мины (до ${room.settings.mineLimit}).`, now);
}
function finishTurn(state, room, now) {
    beginTurn(state, room, 1 - state.team, now);
}
export const minesGame = {
    id: 'mines',
    minPlayers: 4,
    maxPlayers: 16,
    teamMode: true,
    supportsPause: true,
    defaultSettings: { turnSeconds: 60, mineLimit: 5, mineBonus: 1, goal: 10, packs: [] },
    sanitizeSettings(raw, prev) {
        const src = raw || {};
        const base = prev || {};
        const packs = 'packs' in src ? sanitizeSelectedPacks(src.packs, 80) : (base.packs || []);
        return {
            turnSeconds: clampInt(src.turnSeconds ?? base.turnSeconds, 20, 300, 60),
            mineLimit: clampInt(src.mineLimit ?? base.mineLimit, 1, 10, 5),
            mineBonus: clampInt(src.mineBonus ?? base.mineBonus, 0, 3, 1),
            goal: clampInt(src.goal ?? base.goal, 3, 50, 10),
            packs,
            teams: sanitizeTeams(src.teams ?? base.teams),
        };
    },
    validateStart(room) {
        const a = teamMembers(room, 0).length;
        const b = teamMembers(room, 1).length;
        if (a < 2 || b < 2)
            return 'Нужно минимум по 2 игрока в каждой команде';
        const pool = resolvePool(room, 'mines', room.settings.packs, 80);
        if (!pool.length)
            return 'Выберите хотя бы один пак слов для игры';
        return null;
    },
    init(room, now) {
        const pool = resolvePool(room, 'mines', room.settings.packs, 80);
        const state = {
            phase: 'prep',
            team: 0,
            explainerId: null,
            word: null,
            mines: [],
            readyIds: [],
            all: pool,
            deck: shuffle([...pool]),
            scores: [0, 0],
            deadline: null,
            paused: false,
            pausedRemaining: null,
            round: 0,
            rotation: [0, 0],
            reshuffles: 0,
            log: [],
            winner: null,
        };
        addLog(state, `Игра «Слова-мины» началась! В колоде ${pool.length} слов.`, now);
        beginTurn(state, room, 0, now);
        return state;
    },
    action(room, actorId, type, payload, now) {
        const state = room.state;
        if (!state)
            return 'Игра ещё не началась';
        const isHost = actorId === room.hostId;
        if (type === 'pause') {
            if (!isHost)
                return 'Только ведущий может ставить игру на паузу';
            if (state.phase === 'ended')
                return 'Игра уже завершена';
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
            if (state.phase !== 'ended')
                endGame(state, now, 'Ведущий завершил игру досрочно.');
            return null;
        }
        if (state.phase === 'ended')
            return 'Игра уже завершена';
        if (state.paused)
            return 'Игра на паузе';
        const myTeam = room.settings.teams?.[actorId];
        const isRival = myTeam !== undefined && myTeam !== state.team;
        const isExplainer = actorId === state.explainerId;
        if (type === 'addMine') {
            if (state.phase !== 'prep')
                return 'Мины можно ставить только до начала объяснения';
            if (!isRival)
                return 'Мины придумывают только соперники объясняющей команды';
            const w = cleanText(payload?.word, 40);
            if (!w)
                return 'Введите слово-мину';
            if (state.mines.length >= room.settings.mineLimit)
                return 'Лимит мин исчерпан';
            if (norm(w) === norm(state.word))
                return 'Мина не может совпадать с загаданным словом';
            if (state.mines.some((m) => norm(m) === norm(w)))
                return 'Такая мина уже есть';
            state.mines.push(w);
            return null;
        }
        if (type === 'removeMine') {
            if (state.phase !== 'prep')
                return 'Убрать мину можно только до начала объяснения';
            if (!isRival)
                return 'Убирать мины могут только соперники';
            const w = cleanText(payload?.word, 40);
            state.mines = state.mines.filter((m) => norm(m) !== norm(w));
            return null;
        }
        if (type === 'ready') {
            if (state.phase !== 'prep')
                return 'Мины уже готовы';
            if (!isRival)
                return 'Готовность отмечают только соперники';
            if (!state.mines.length)
                return 'Поставьте хотя бы одну мину';
            if (!state.readyIds.includes(actorId))
                state.readyIds.push(actorId);
            const rivals = rivalsOf(room, state.team);
            if (rivals.every((id) => state.readyIds.includes(id))) {
                state.phase = 'ready';
                addLog(state, 'Мины расставлены! Объясняющий может начинать.', now);
            }
            return null;
        }
        if (type === 'unready') {
            if (state.phase !== 'prep' && state.phase !== 'ready')
                return 'Сейчас нельзя изменить готовность';
            if (!isRival)
                return 'Это действие доступно только соперникам';
            state.readyIds = state.readyIds.filter((id) => id !== actorId);
            if (state.phase === 'ready')
                state.phase = 'prep';
            return null;
        }
        if (type === 'forceReady') {
            if (!isHost)
                return 'Только ведущий может запустить объяснение';
            if (state.phase !== 'prep')
                return 'Мины уже готовы';
            if (!state.mines.length)
                return 'Соперники ещё не поставили ни одной мины';
            state.phase = 'ready';
            addLog(state, 'Ведущий объявил, что мины расставлены.', now);
            return null;
        }
        if (type === 'go') {
            if (state.phase !== 'ready')
                return 'Сейчас нельзя начать объяснение';
            if (!isExplainer && !isHost)
                return 'Начать объяснение может объясняющий или ведущий';
            state.phase = 'play';
            state.deadline = now + room.settings.turnSeconds * 1000;
            addLog(state, 'Объяснение началось! Слово-мина — табу.', now);
            return null;
        }
        if (type === 'got') {
            if (state.phase !== 'play')
                return 'Сейчас нельзя засчитать слово';
            if (!isRival && !isExplainer)
                return 'Засчитать слово могут объясняющий или соперники';
            state.scores[state.team]++;
            addLog(state, `✅ Угадано: «${state.word}» (+1 ${state.team === 0 ? 'Красным' : 'Синим'})`, now);
            if (state.scores[state.team] >= room.settings.goal) {
                state.winner = state.team;
                endGame(state, now, `Команда «${state.team === 0 ? 'Красные' : 'Синие'}» набрала ${room.settings.goal} очков и побеждает!`);
            }
            else {
                finishTurn(state, room, now);
            }
            return null;
        }
        if (type === 'boom') {
            if (state.phase !== 'play')
                return 'Сейчас нельзя объявить мину';
            if (!isRival)
                return 'Объявить мину могут только соперники';
            const miners = state.team === 0 ? 1 : 0;
            const bonus = room.settings.mineBonus ?? 1;
            state.scores[miners] += bonus;
            addLog(state, `💥 Мина! Слово «${state.word}» не засчитано, минёрам +${bonus}.`, now);
            if (state.scores[miners] >= room.settings.goal) {
                state.winner = miners;
                endGame(state, now, `Команда «${miners === 0 ? 'Красные' : 'Синие'}» набрала ${room.settings.goal} очков и побеждает!`);
            }
            else {
                finishTurn(state, room, now);
            }
            return null;
        }
        if (type === 'next') {
            if (!isHost)
                return 'Только ведущий может передать ход';
            if (state.phase !== 'play')
                return 'Передать ход можно только во время объяснения';
            addLog(state, 'Ведущий передал ход другой команде.', now);
            finishTurn(state, room, now);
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
        addLog(state, `⏰ Время вышло! Слово «${state.word}» не засчитано.`, now);
        finishTurn(state, room, now);
        return true;
    },
    view(room, viewerId, now) {
        const state = room.state;
        const myTeam = room.settings.teams?.[viewerId];
        const isRival = myTeam !== undefined && myTeam !== state.team;
        const isExplainer = viewerId === state.explainerId;
        const isTeammate = myTeam === state.team && !isExplainer;
        const remainingMs = state.paused ? (state.pausedRemaining ?? null)
            : (state.deadline ? Math.max(0, state.deadline - now) : null);
        let word = null;
        let mines = null;
        if (isRival) {
            word = state.word;
            mines = state.mines;
        }
        else if (isExplainer) {
            if (state.phase === 'ready' || state.phase === 'play')
                word = state.word;
            // Список мин объясняющему не показываем: он не должен знать запретные слова заранее.
        }
        const rivals = rivalsOf(room, state.team);
        return {
            phase: state.phase,
            team: state.team,
            teamNames: ['Красные', 'Синие'],
            scores: state.scores,
            goal: room.settings.goal,
            turnSeconds: room.settings.turnSeconds,
            mineLimit: room.settings.mineLimit,
            minesCount: state.mines.length,
            myMines: isRival && state.phase === 'prep' ? state.mines : null,
            readyIds: state.readyIds,
            rivalsTotal: rivals.length,
            rivalsReady: rivals.filter((id) => state.readyIds.includes(id)).length,
            amRival: isRival,
            amExplainer: isExplainer,
            amTeammate: isTeammate,
            myTeam: myTeam ?? null,
            explainerId: state.explainerId,
            explainerName: state.explainerId ? playerName(room, state.explainerId) : null,
            word,
            mines,
            wordHidden: word === null,
            deadline: state.deadline,
            paused: !!state.paused,
            remainingMs,
            remainingSeconds: remainingMs !== null ? Math.ceil(remainingMs / 1000) : null,
            round: state.round,
            deckLeft: state.deck.length,
            poolSize: state.all.length,
            winner: state.phase === 'ended' ? (state.scores[0] === state.scores[1] ? null : state.scores[0] > state.scores[1] ? 0 : 1) : null,
            log: state.log || [],
        };
    },
    onPlayerRemoved(room, userId, now) {
        const state = room.state;
        if (!state || state.phase === 'ended')
            return;
        const members0 = teamMembers(room, 0).length;
        const members1 = teamMembers(room, 1).length;
        if (!members0 || !members1) {
            endGame(state, now, 'Одна из команд осталась без игроков. Игра завершена.');
            return;
        }
        state.readyIds = (state.readyIds || []).filter((id) => id !== userId);
        if (state.explainerId === userId) {
            const nextExplainer = pickExplainer(room, state, state.team);
            if (!nextExplainer) {
                finishTurn(state, room, now);
                return;
            }
            state.explainerId = nextExplainer;
            addLog(state, `Объясняющий сменился: теперь объясняет ${playerName(room, nextExplainer)}.`, now);
            if (state.phase === 'play')
                state.deadline = now + room.settings.turnSeconds * 1000;
        }
        if (state.phase === 'prep') {
            const rivals = rivalsOf(room, state.team);
            if (rivals.length && rivals.every((id) => state.readyIds.includes(id)) && state.mines.length) {
                state.phase = 'ready';
                addLog(state, 'Мины расставлены! Объясняющий может начинать.', now);
            }
        }
    },
};
