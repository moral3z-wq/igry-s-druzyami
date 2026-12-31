import { BUNKER_REVEAL_ROUNDS } from '../data/builtin.js';
import { addLog, pauseTimer, playerName, resumeTimer } from './common.js';
import { resolveCloudPack, sanitizeSelectedPacks } from './pool.js';
import { buildBunkerCards, buildBunkerRoom, collectBunkerContent, pickDisaster, } from './bunkerContent.js';
import { clampInt, cleanText, shuffle } from '../pure.js';
/** Порядок характеристик в карточке (совпадает с ключами BUNKER_REVEAL_ROUNDS). */
const TRAITS = ['profession', 'experience', 'skills', 'health', 'hobby', 'phobia', 'inventory', 'special'];
/** Строки каждого выбранного пака отдельно: разделы разных паков не должны перемешиваться. */
function selectedPackLines(room) {
    const out = [];
    const selected = room.settings?.packs || [];
    for (const item of selected) {
        let words = [];
        if (item.kind === 'cloud' && item.id) {
            const pack = resolveCloudPack(room.hostId, item.id);
            if (pack && pack.game === 'bunker')
                words = pack.words;
        }
        else if (item.kind === 'local' && Array.isArray(item.words)) {
            words = item.words;
        }
        if (!words.length)
            continue;
        out.push(words.map((w) => cleanText(w, 400)).filter(Boolean));
    }
    return out;
}
/** Пустая база: на сервере нет встроенных паков, весь контент берётся из выбранных паков. */
export const EMPTY_BUNKER_CONTENT = {
    disasters: [], sizes: [], descriptions: [], foods: [], inside: [], malfunctions: [], features: [],
    professions: [], experiences: [], health: [], hobbies: [], phobias: [], inventory: [], specials: [],
};
/** Собирает контент партии только из выбранных паков (паки с GitHub/облачные/локальные). */
export function bunkerContentForRoom(room) {
    return collectBunkerContent(EMPTY_BUNKER_CONTENT, selectedPackLines(room));
}
function currentSpeaker(state) {
    return state.phase === 'speaking' ? (state.order[state.speakerIdx] ?? null) : null;
}
function finale(state, room, now, reason) {
    state.phase = 'finale';
    state.deadline = null;
    state.paused = false;
    state.pausedRemaining = null;
    state.timerKind = null;
    state.votes = {};
    addLog(state, reason, now);
    const names = state.order.map((id) => playerName(room, id));
    addLog(state, state.order.length ? `🎉 В бункере спасаются: ${names.join(', ')}.` : 'В бункере не осталось выживших.', now);
}
function beginSpeaking(state, room, now) {
    if (state.order.length <= state.capacity) {
        finale(state, room, now, 'В бункере достаточно места для всех оставшихся!');
        return;
    }
    state.phase = 'speaking';
    state.timerKind = 'speak';
    state.speakerIdx = 0;
    state.deadline = now + room.settings.speakSeconds * 1000;
    state.paused = false;
    state.pausedRemaining = null;
    state.votes = {};
    state.lastVote = null;
    addLog(state, `Раунд ${state.round}. Речь держит ${playerName(room, state.order[0])}.`, now);
}
function startDiscussion(state, room, now) {
    state.phase = 'discussion';
    state.timerKind = 'discussion';
    state.deadline = now + room.settings.discussionSeconds * 1000;
    addLog(state, `Все высказались. Общее обсуждение — ${Math.round(room.settings.discussionSeconds / 60 * 10) / 10} мин.`, now);
}
function startVoting(state, room, now) {
    state.phase = 'voting';
    state.timerKind = 'vote';
    state.votes = {};
    state.deadline = now + room.settings.voteSeconds * 1000;
    addLog(state, 'Голосование! Выберите, кто покинет бункер, или воздержитесь.', now);
}
function nextAfterVote(state, room, now) {
    state.round++;
    state.votes = {};
    state.deadline = null;
    state.timerKind = null;
    if (state.order.length <= state.capacity) {
        finale(state, room, now, 'Мест в бункере хватает только для оставшихся — игра завершена!');
    }
    else if (state.round > state.maxRounds) {
        finale(state, room, now, 'Раунды закончились. Бункер закрывает двери!');
    }
    else {
        beginSpeaking(state, room, now);
    }
}
function advanceSpeech(state, room, now) {
    const prevName = playerName(room, state.order[state.speakerIdx]);
    state.speakerIdx++;
    if (state.speakerIdx >= state.order.length) {
        addLog(state, `${prevName} завершает речь.`, now);
        startDiscussion(state, room, now);
    }
    else {
        const nextId = state.order[state.speakerIdx];
        state.deadline = now + room.settings.speakSeconds * 1000;
        addLog(state, `${prevName} завершает речь. Слово — ${playerName(room, nextId)}.`, now);
    }
}
function finalizeVote(state, room, now) {
    if (state.phase !== 'voting')
        return;
    const alive = state.order;
    const tally = {};
    for (const voter of alive) {
        const target = state.votes[voter];
        if (!target || target === 'abstain' || !alive.includes(target))
            continue;
        tally[target] = (tally[target] || 0) + 1;
    }
    const counts = Object.entries(tally).sort((a, b) => b[1] - a[1]);
    let eliminatedId = null;
    let tie = false;
    if (!counts.length) {
        addLog(state, 'Никто не набрал голосов — все остаются в бункере до следующего раунда.', now);
    }
    else if (counts.length > 1 && counts[0][1] === counts[1][1]) {
        tie = true;
        addLog(state, 'Голоса разделились поровну — никто не покидает бункер.', now);
    }
    else {
        eliminatedId = counts[0][0];
        const votesN = counts[0][1];
        addLog(state, `🚪 Большинством голосов (${votesN}) бункер покидает ${playerName(room, eliminatedId)}.`, now);
        state.order = alive.filter((id) => id !== eliminatedId);
        state.eliminated = [...state.eliminated, eliminatedId];
    }
    // Баллотировки не сохраняем: голосование тайное, раскрывается только итог.
    state.lastVote = { round: state.round, eliminatedId, tie, counts };
    nextAfterVote(state, room, now);
}
export const bunkerGame = {
    id: 'bunker',
    minPlayers: 6,
    maxPlayers: 15,
    teamMode: false,
    supportsPause: true,
    defaultSettings: {
        maxPlayers: 6,
        speakSeconds: 45,
        discussionSeconds: 150,
        voteSeconds: 60,
        bunkerSlots: 6,
        malfunctionChance: 30,
        featureChance: 30,
        packs: [],
    },
    sanitizeSettings(raw, prev) {
        const src = raw || {};
        const base = prev || {};
        const packs = 'packs' in src ? sanitizeSelectedPacks(src.packs, 400) : (base.packs || []);
        const malfunctionChance = clampInt(src.malfunctionChance ?? base.malfunctionChance, 0, 100, 30);
        return {
            maxPlayers: clampInt(src.maxPlayers ?? base.maxPlayers, 2, 15, 6),
            speakSeconds: clampInt(src.speakSeconds ?? base.speakSeconds, 15, 180, 45),
            discussionSeconds: clampInt(src.discussionSeconds ?? base.discussionSeconds, 30, 600, 150),
            voteSeconds: clampInt(src.voteSeconds ?? base.voteSeconds, 15, 300, 60),
            bunkerSlots: clampInt(src.bunkerSlots ?? base.bunkerSlots, 1, 12, 6),
            malfunctionChance,
            featureChance: clampInt(src.featureChance ?? base.featureChance, 0, 100 - malfunctionChance, 30),
            packs,
        };
    },
    validateStart(room) {
        const n = room.players.length;
        const limit = clampInt(room.settings?.maxPlayers, 2, 15, 6);
        if (n < limit)
            return `Нужно игроков: ${n} из ${limit}`;
        if (n > limit)
            return `В комнате больше игроков (${n}), чем лимит (${limit})`;
        if (!selectedPackLines(room).length)
            return 'Выберите хотя бы один пак для «Бункера»';
        return null;
    },
    init(room, now) {
        const content = bunkerContentForRoom(room);
        const disaster = pickDisaster(content);
        const bunker = buildBunkerRoom(content, clampInt(room.settings.bunkerSlots, 1, 12, 6), clampInt(room.settings.malfunctionChance, 0, 100, 30), clampInt(room.settings.featureChance, 0, 100, 30));
        const order = shuffle(room.players.slice().sort((a, b) => a.seat - b.seat).map((p) => p.userId));
        const cards = buildBunkerCards(content, order);
        const n = order.length;
        const state = {
            phase: 'briefing',
            round: 1,
            maxRounds: 12,
            capacity: Math.max(1, Math.floor(n / 2)),
            order,
            eliminated: [],
            cards,
            disaster,
            bunker,
            votes: {},
            lastVote: null,
            speakerIdx: 0,
            deadline: null,
            timerKind: null,
            paused: false,
            pausedRemaining: null,
            log: [],
        };
        addLog(state, `Игра «Бункер» началась! Игроков: ${n}. Мест в бункере: ${state.capacity}.`, now);
        addLog(state, `Катастрофа: «${disaster.title}». Бункер: ${bunker.size}, ${bunker.slots.length} слот(ов) оснащения. Изучите свои карточки, затем ведущий начнёт первый раунд.`, now);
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
            if (state.phase === 'finale')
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
            if (state.phase !== 'finale')
                finale(state, room, now, 'Ведущий завершил игру досрочно.');
            return null;
        }
        if (state.phase === 'finale')
            return 'Игра уже завершена';
        if (state.paused)
            return 'Игра на паузе';
        const alive = state.order;
        if (type === 'begin') {
            if (!isHost)
                return 'Только ведущий начинает раунд';
            if (state.phase !== 'briefing')
                return 'Игра уже идёт';
            beginSpeaking(state, room, now);
            return null;
        }
        if (type === 'endSpeech') {
            if (state.phase !== 'speaking')
                return 'Сейчас никто не произносит речь';
            const speaker = currentSpeaker(state);
            if (actorId !== speaker && !isHost)
                return 'Завершить речь может говорящий или ведущий';
            if (!alive.includes(speaker))
                return 'Ошибка состояния речи';
            advanceSpeech(state, room, now);
            return null;
        }
        if (type === 'startVoting') {
            if (!isHost)
                return 'Только ведущий может начать голосование';
            if (state.phase !== 'discussion')
                return 'Голосование можно начать только после обсуждения';
            startVoting(state, room, now);
            return null;
        }
        if (type === 'vote') {
            if (state.phase !== 'voting')
                return 'Сейчас нет голосования';
            if (!alive.includes(actorId))
                return 'Выбывшие игроки не голосуют';
            const targetId = String(payload?.targetId || '');
            if (targetId !== 'abstain' && (!alive.includes(targetId) || targetId === actorId)) {
                return 'Нельзя голосовать за себя или выбывшего игрока';
            }
            state.votes[actorId] = targetId;
            if (alive.every((id) => state.votes[id]))
                finalizeVote(state, room, now);
            return null;
        }
        if (type === 'closeVoting') {
            if (!isHost)
                return 'Только ведущий может завершить голосование';
            if (state.phase !== 'voting')
                return 'Сейчас нет голосования';
            finalizeVote(state, room, now);
            return null;
        }
        return 'Неизвестное действие';
    },
    onTimeout(room, now) {
        const state = room.state;
        if (!state || state.paused || !state.deadline || state.phase === 'finale')
            return false;
        if (now < state.deadline)
            return false;
        if (state.phase === 'speaking') {
            const speaker = currentSpeaker(state);
            if (!speaker) {
                if (state.order.length)
                    startDiscussion(state, room, now);
                else
                    finale(state, room, now, 'В бункере не осталось игроков.');
                return true;
            }
            addLog(state, `⏰ Время речи ${playerName(room, speaker)} вышло.`, now);
            advanceSpeech(state, room, now);
            return true;
        }
        if (state.phase === 'discussion') {
            addLog(state, '⏰ Время обсуждения вышло.', now);
            startVoting(state, room, now);
            return true;
        }
        if (state.phase === 'voting') {
            addLog(state, '⏰ Время голосования вышло.', now);
            finalizeVote(state, room, now);
            return true;
        }
        return false;
    },
    view(room, viewerId, now) {
        const state = room.state;
        const ended = state.phase === 'finale';
        const cards = {};
        for (const [id, card] of Object.entries(state.cards)) {
            const full = ended || id === viewerId || state.eliminated.includes(id);
            const shown = {};
            const hidden = [];
            const revealAt = {};
            for (const trait of TRAITS) {
                const revealRound = BUNKER_REVEAL_ROUNDS[trait] ?? 1;
                if (full || revealRound <= state.round)
                    shown[trait] = card[trait];
                else {
                    shown[trait] = null;
                    hidden.push(trait);
                    revealAt[trait] = revealRound;
                }
            }
            cards[id] = { ...shown, hidden, revealAt, full };
        }
        const remainingMs = state.paused ? (state.pausedRemaining ?? null)
            : (state.deadline ? Math.max(0, state.deadline - now) : null);
        return {
            phase: state.phase,
            round: state.round,
            maxRounds: state.maxRounds,
            capacity: state.capacity,
            disaster: state.disaster,
            bunker: state.bunker,
            order: state.order,
            eliminated: state.eliminated,
            speakerId: currentSpeaker(state),
            speakerIdx: state.speakerIdx,
            cards,
            myAlive: state.order.includes(viewerId),
            myVote: state.votes[viewerId] ?? null,
            votedIds: Object.keys(state.votes).filter((id) => state.votes[id] !== 'abstain'),
            lastVote: state.lastVote,
            winnerIds: ended ? state.order : [],
            deadline: state.deadline,
            paused: !!state.paused,
            remainingMs,
            remainingSeconds: remainingMs !== null ? Math.ceil(remainingMs / 1000) : null,
            timerKind: state.timerKind,
            timings: { speakSeconds: room.settings.speakSeconds, discussionSeconds: room.settings.discussionSeconds, voteSeconds: room.settings.voteSeconds },
            revealRounds: BUNKER_REVEAL_ROUNDS,
            log: state.log || [],
        };
    },
    onPlayerRemoved(room, userId, now) {
        const state = room.state;
        if (!state)
            return;
        if (state.phase === 'finale') {
            state.order = state.order.filter((id) => id !== userId);
            return;
        }
        if (!state.cards[userId] && !state.order.includes(userId))
            return;
        const wasSpeaking = state.phase === 'speaking';
        const oldSpeaker = wasSpeaking ? state.order[state.speakerIdx] : null;
        state.order = state.order.filter((id) => id !== userId);
        delete state.cards[userId];
        state.eliminated = state.eliminated.filter((id) => id !== userId);
        // Убираем голос ушедшего и голоса за него.
        const newVotes = {};
        for (const [voter, target] of Object.entries(state.votes || {})) {
            if (voter === userId)
                continue;
            if (target === userId)
                newVotes[voter] = 'abstain';
            else
                newVotes[voter] = target;
        }
        state.votes = newVotes;
        if (!state.order.length) {
            finale(state, room, now, 'В бункере не осталось игроков.');
            return;
        }
        if (state.order.length <= state.capacity) {
            finale(state, room, now, 'Игроков стало не больше, чем мест в бункере, — игра завершена!');
            return;
        }
        if (wasSpeaking) {
            if (oldSpeaker === userId) {
                state.speakerIdx = Math.min(state.speakerIdx, state.order.length - 1);
                state.deadline = now + room.settings.speakSeconds * 1000;
                addLog(state, `${playerName(room, userId)} вышел из игры. Слово — ${playerName(room, currentSpeaker(state))}.`, now);
            }
            else {
                const newIdx = state.order.indexOf(oldSpeaker);
                state.speakerIdx = newIdx >= 0 ? newIdx : 0;
            }
        }
        else if (state.phase === 'voting') {
            if (state.order.every((id) => state.votes[id]))
                finalizeVote(state, room, now);
        }
        else if (state.phase === 'discussion' && state.order.length < 2) {
            startVoting(state, room, now);
        }
    },
};
