import { Server } from 'socket.io';
import { getUserById, getUserByToken } from './db.js';
import { hub } from './hub.js';
import * as rooms from './rooms.js';
import { UserError } from './rooms.js';
function reply(ack, fn) {
    try {
        const result = fn();
        ack?.({ ok: true, ...(result || {}) });
    }
    catch (e) {
        if (e instanceof UserError)
            ack?.({ ok: false, error: e.message });
        else {
            console.error('[socket] unexpected error:', e);
            ack?.({ ok: false, error: 'Внутренняя ошибка сервера' });
        }
    }
}
function getTokenFromSocket(socket) {
    const authToken = socket.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken)
        return authToken;
    const header = socket.handshake.headers.authorization;
    if (header && header.startsWith('Bearer '))
        return header.slice(7);
    return undefined;
}
export function attachSocketServer(httpServer) {
    const io = new Server(httpServer, {
        cors: { origin: true, credentials: true },
        maxHttpBufferSize: 1e6,
    });
    io.use((socket, next) => {
        const user = getUserByToken(getTokenFromSocket(socket));
        if (!user)
            return next(new Error('unauthorized'));
        socket.data.user = user;
        next();
    });
    io.on('connection', (socket) => {
        const user = socket.data.user;
        // Имя/аватар могли измениться уже после рукопожатия сокета (например, гость выбрал никнейм) —
        // перед входом в комнату берём актуальную запись из БД, а не снимок с момента подключения.
        const freshUser = () => getUserById(user.id) || user;
        socket.data.userId = user.id;
        socket.data.roomCode = null;
        hub.add(user.id, socket);
        socket.emit('ready', { userId: user.id });
        const currentCode = () => {
            const code = socket.data.roomCode;
            if (!code)
                throw new UserError('Вы не находитесь в комнате');
            return code;
        };
        /** Покидает текущую комнату (если пользователь в ней) перед входом в новую. */
        const detachOldRoom = (newCode) => {
            const old = socket.data.roomCode;
            if (old && old !== newCode)
                rooms.leaveRoom(old, user.id);
        };
        socket.on('room:create', (payload, ack) => {
            reply(ack, () => {
                const game = String(payload?.game || '');
                detachOldRoom();
                socket.data.roomCode = null;
                const room = rooms.createRoom(freshUser(), game);
                socket.data.roomCode = room.code;
                rooms.broadcastRoom(room);
                return { code: room.code };
            });
        });
        socket.on('room:join', (payload, ack) => {
            reply(ack, () => {
                const code = String(payload?.code || '').trim().toUpperCase();
                if (!/^[A-Z0-9]{3,8}$/.test(code))
                    throw new UserError('Неверный код комнаты');
                const room = rooms.joinRoom(code, freshUser());
                detachOldRoom(room.code);
                socket.data.roomCode = room.code;
                rooms.broadcastRoom(room);
                return { code: room.code };
            });
        });
        socket.on('room:leave', (_payload, ack) => {
            reply(ack, () => {
                const code = socket.data.roomCode || null;
                if (code)
                    rooms.leaveRoom(code, user.id);
                socket.data.roomCode = null;
                return {};
            });
        });
        socket.on('room:kick', (payload, ack) => {
            reply(ack, () => {
                const code = currentCode();
                rooms.kickPlayer(code, user.id, String(payload?.userId || ''));
                return {};
            });
        });
        socket.on('room:transferHost', (payload, ack) => {
            reply(ack, () => {
                const code = currentCode();
                rooms.transferHost(code, user.id, String(payload?.userId || ''));
                return {};
            });
        });
        socket.on('room:ready', (payload, ack) => {
            reply(ack, () => {
                const code = currentCode();
                rooms.setReady(code, user.id, !!payload?.ready);
                return {};
            });
        });
        socket.on('room:setTeam', (payload, ack) => {
            reply(ack, () => {
                const code = currentCode();
                rooms.setTeam(code, user.id, String(payload?.userId || user.id), Number(payload?.team));
                return {};
            });
        });
        socket.on('room:balanceTeams', (_payload, ack) => {
            reply(ack, () => {
                const code = currentCode();
                rooms.balanceTeams(code, user.id);
                return {};
            });
        });
        socket.on('room:updateSettings', (payload, ack) => {
            reply(ack, () => {
                const code = currentCode();
                rooms.updateSettings(code, user.id, payload?.settings);
                return {};
            });
        });
        socket.on('room:start', (_payload, ack) => {
            reply(ack, () => {
                const code = currentCode();
                rooms.startGame(code, user.id);
                return {};
            });
        });
        socket.on('room:backToLobby', (_payload, ack) => {
            reply(ack, () => {
                const code = currentCode();
                rooms.backToLobby(code, user.id);
                return {};
            });
        });
        socket.on('game:action', (payload, ack) => {
            reply(ack, () => {
                const code = currentCode();
                rooms.gameAction(code, user.id, String(payload?.type || ''), payload?.payload || {});
                return {};
            });
        });
        socket.on('disconnect', () => {
            const code = socket.data.roomCode;
            hub.remove(user.id, socket);
            if (code)
                rooms.broadcastCode(code);
        });
    });
    return io;
}
