import { addLog, pauseTimer, playerName, resumeTimer } from './common.js';
import { resolvePool, sanitizeSelectedPacks } from './pool.js';
import { clampInt, cleanText, norm, shuffle } from '../pure.js';
function currentTurnId(state) {
    return state.order[state.turnIdx] ?? null;
}
function normalizeTokens(s) {
    return norm(s)
        .replace(/[^a-zа-я0-9]+/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
}
/** Прощает регистр, ё/е, знаки препинания и позволяет угадать персонажа по имени или фамилии. */
export function guessMatches(guess, character) {
    const g = normalizeTokens(guess);
    const c = normalizeTokens(character);
    if (!g.length || !c.length)
        return false;
    const gs = g.join(' ');
    const cs = c.join(' ');
    if (gs === cs)
        return true;
    if (g.length >= 1 && g.every((t) => t.length >= 3 || g.length === c.length) && g.every((t) => c.includes(t)))
        return true;
    return false;
}
function drawCharacter(state, avoid) {
    const bad = avoid ? norm(avoid) : null;
    for (let attempt = 0; attempt < 3; attempt++) {
        const available = state.deck.filter((c) => !bad || norm(c) !== bad);
        if (available.length)
            return available[Math.floor(Math.random() * available.length)];
        state.deck = shuffle(state.all.filter((c) => !bad || norm(c) !== bad));
        if (!state.deck.length)
            break;
    }
    return state.deck.pop() || state.all[0];
}
function nextTurn(state, room, now, prefix) {
    if (state.order.length < 2) {
        endGame(state, room, now, 'В игре осталось меньше двух участников.');
        return;
    }
    state.turnIdx = (state.turnIdx + 1) % state.order.length;
    state.pending = false;
    state.questionsLeft = room.settings.questionsPerTurn;
    state.askedThisTurn = 0;
    const next = currentTurnId(state);
    addLog(state, `${prefix ? prefix + ' ' : ''}Ход переходит к ${playerName(room, next)}.`, now);
}
function endGame(state, room, now, reason) {
    state.phase = 'ended';
    state.pending = false;
    state.paused = false;
    const ids = Object.keys(state.scores);
    let best = 0;
    for (const id of ids)
        best = Math.max(best, state.scores[id] || 0);
    const leaders = ids.filter((id) => (state.scores[id] || 0) === best);
    state.winnerIds = best > 0 ? leaders : [];
    addLog(state, reason, now);
    if (state.winnerIds.length === 1)
        addLog(state, `🏆 Побеждает ${playerName(room, state.winnerIds[0])} — ${best} очк.!`, now);
    else if (state.winnerIds.length > 1)
        addLog(state, `🏆 Ничья: ${state.winnerIds.map((id) => playerName(room, id)).join(', ')} — по ${best} очк.!`, now);
}
export const whoamiGame = {
    id: 'whoami',
    minPlayers: 2,
    maxPlayers: 12,
    teamMode: false,
    supportsPause: true,
    defaultSettings: { questionsPerTurn: 2, goal: 3, packs: [] },
    sanitizeSettings(raw, prev) {
        const src = raw || {};
        const base = prev || {};
        const packs = 'packs' in src ? sanitizeSelectedPacks(src.packs, 60) : (base.packs || []);
        return {
            questionsPerTurn: clampInt(src.questionsPerTurn ?? base.questionsPerTurn, 1, 10, 2),
            goal: clampInt(src.goal ?? base.goal, 1, 20, 3),
            packs,
        };
    },
    validateStart(room) {
        const players = room.players;
        if (players.length < 2)
            return 'Нужно минимум 2 игрока';
        if (players.length > 12)
            return 'Максимум 12 игроков';
        const pool = resolvePool(room, 'whoami', room.settings.packs, 60);
        if (!pool.length)
            return 'Выберите хотя бы один пак персонажей';
        if (pool.length < players.length)
            return `В выбранных паках ${pool.length} персонаж(ей), а игроков ${players.length}. Добавьте паки.`;
        return null;
    },
    init(room, now) {
        const pool = resolvePool(room, 'whoami', room.settings.packs, 60);
        const shuffled = shuffle([...pool]);
        const order = shuffle(room.players.map((p) => p.userId));
        const deck = [...shuffled];
        const characters = {};
        const scores = {};
        for (const id of order) {
            characters[id] = deck.pop();
            scores[id] = 0;
        }
        const state = {
            phase: 'play',
            order,
            turnIdx: 0,
            all: shuffled,
            deck,
            characters,
            scores,
            pending: false,
            questionsLeft: room.settings.questionsPerTurn,
            askedThisTurn: 0,
            paused: false,
            winnerIds: [],
            log: [],
        };
        addLog(state, `Игра «Кто я?» началась! Каждый видит персонажей других, но не своего. Первым ходит ${playerName(room, order[0])}.`, now);
        return state;
    },
    action(room, actorId, type, payload, now) {
        const state = room.state;
        if (!state)
            return 'Игра ещё не началась';
        const isHost = actorId === room.hostId;
        if (type === 'pause') {
            if (!isHost)
                return 'Только ведущий может поставить игру на паузу';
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
                endGame(state, room, now, 'Ведущий завершил игру досрочно.');
            return null;
        }
        if (state.phase === 'ended')
            return 'Игра уже завершена';
        if (state.paused)
            return 'Игра на паузе';
        const turnId = currentTurnId(state);
        if (!state.order.includes(actorId))
            return 'Вы не участвуете в этой партии';
        const isTurn = actorId === turnId;
        if (type === 'ask') {
            if (!isTurn)
                return 'Вопросы задаёт только тот, чей сейчас ход';
            if (state.pending)
                return 'Сначала дождитесь ответа на предыдущий вопрос';
            if (state.questionsLeft <= 0)
                return 'Вопросы на этот ход закончились — попробуйте угадать персонажа или завершите ход';
            state.pending = true;
            state.questionsLeft--;
            state.askedThisTurn++;
            addLog(state, `${playerName(room, actorId)} задаёт вопрос вслух. Осталось вопросов: ${state.questionsLeft}.`, now);
            return null;
        }
        if (type === 'answer') {
            if (!state.pending)
                return 'Сейчас нет активного вопроса';
            if (isTurn)
                return 'Отвечают другие игроки, а не автор вопроса';
            const value = String(payload?.value || '');
            if (!['yes', 'no', 'unknown'].includes(value))
                return 'Недопустимый ответ';
            state.pending = false;
            const text = value === 'yes' ? 'Да' : value === 'no' ? 'Нет' : 'Не знаю';
            addLog(state, `${playerName(room, actorId)} отвечает: «${text}».`, now);
            if (state.questionsLeft <= 0)
                addLog(state, 'Вопросы на ход закончились. Можно угадать персонажа или завершить ход.', now);
            return null;
        }
        if (type === 'guess') {
            if (!isTurn)
                return 'Угадывать персонажа может только тот, чей сейчас ход';
            if (state.pending)
                return 'Сначала дождитесь ответа на вопрос';
            const guess = cleanText(payload?.character, 60);
            if (!guess)
                return 'Введите имя персонажа';
            const own = state.characters[actorId];
            if (guessMatches(guess, own)) {
                state.scores[actorId] = (state.scores[actorId] || 0) + 1;
                addLog(state, `🎉 ${playerName(room, actorId)} угадал(а): это был(а) «${own}»! +1 очко.`, now);
                if (state.scores[actorId] >= room.settings.goal) {
                    endGame(state, room, now, `${playerName(room, actorId)} набрал(а) ${room.settings.goal} очк. и побеждает!`);
                    return null;
                }
                state.characters[actorId] = drawCharacter(state, own);
                nextTurn(state, room, now);
            }
            else {
                addLog(state, `❌ ${playerName(room, actorId)} попытался угадать, но это не его персонаж. Ход переходит дальше.`, now);
                nextTurn(state, room, now);
            }
            return null;
        }
        if (type === 'endTurn') {
            if (!isTurn)
                return 'Завершить ход может только тот, чей сейчас ход';
            if (state.pending)
                return 'Сначала дождитесь ответа на вопрос';
            nextTurn(state, room, now, `${playerName(room, actorId)} завершает ход.`);
            return null;
        }
        if (type === 'skipTurn') {
            if (!isHost)
                return 'Только ведущий может передать ход';
            state.pending = false;
            nextTurn(state, room, now, 'Ведущий передаёт ход.');
            return null;
        }
        return 'Неизвестное действие';
    },
    onTimeout() {
        return false;
    },
    view(room, viewerId, now) {
        const state = room.state;
        const turnId = currentTurnId(state);
        const ended = state.phase === 'ended';
        const visibleCharacters = {};
        for (const [id, character] of Object.entries(state.characters)) {
            if (ended || id !== viewerId)
                visibleCharacters[id] = character;
        }
        return {
            phase: state.phase,
            order: state.order,
            turnId,
            turnName: turnId ? playerName(room, turnId) : null,
            isMyTurn: turnId === viewerId,
            iAmPlaying: state.order.includes(viewerId),
            scores: state.scores,
            goal: room.settings.goal,
            questionsPerTurn: room.settings.questionsPerTurn,
            questionsLeft: state.questionsLeft,
            askedThisTurn: state.askedThisTurn,
            pending: state.pending,
            visibleCharacters,
            iCanAnswer: state.pending && viewerId !== turnId && state.order.includes(viewerId),
            paused: !!state.paused,
            winnerIds: ended ? (state.winnerIds || []) : [],
            log: state.log || [],
        };
    },
    onPlayerRemoved(room, userId, now) {
        const state = room.state;
        if (!state || state.phase === 'ended')
            return;
        const oldTurn = currentTurnId(state);
        const idx = state.order.indexOf(userId);
        if (idx === -1)
            return;
        state.order = state.order.filter((id) => id !== userId);
        if (state.order.length < 2) {
            endGame(state, room, now, 'В игре осталось меньше двух участников.');
            return;
        }
        if (oldTurn === userId) {
            state.turnIdx = state.turnIdx % state.order.length;
            state.pending = false;
            state.questionsLeft = room.settings.questionsPerTurn;
            state.askedThisTurn = 0;
            addLog(state, `Ход переходит к ${playerName(room, currentTurnId(state))}.`, now);
        }
        else {
            const newIdx = state.order.indexOf(oldTurn);
            state.turnIdx = newIdx >= 0 ? newIdx : state.turnIdx % state.order.length;
        }
    },
};
