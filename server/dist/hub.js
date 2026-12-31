const socketsByUser = new Map();
export const hub = {
    add(userId, socket) {
        let set = socketsByUser.get(userId);
        if (!set) {
            set = new Set();
            socketsByUser.set(userId, set);
        }
        set.add(socket);
    },
    remove(userId, socket) {
        const set = socketsByUser.get(userId);
        if (!set)
            return;
        set.delete(socket);
        if (!set.size)
            socketsByUser.delete(userId);
    },
    isOnline(userId) {
        return (socketsByUser.get(userId)?.size ?? 0) > 0;
    },
    socketsOf(userId) {
        return [...(socketsByUser.get(userId) || [])];
    },
    /** Отправляет событие во все сокеты пользователя, находящиеся в указанной комнате. */
    emitInRoom(userId, roomCode, event, payload) {
        for (const socket of socketsByUser.get(userId) || []) {
            if (socket.data?.roomCode === roomCode)
                socket.emit(event, payload);
        }
    },
    /** Отправляет событие во все сокеты пользователя (вне зависимости от комнаты). */
    emitToUser(userId, event, payload) {
        for (const socket of socketsByUser.get(userId) || [])
            socket.emit(event, payload);
    },
    /** Сбрасывает привязку сокетов пользователя к комнате (после выхода или исключения). */
    detachRoom(userId, roomCode) {
        for (const socket of socketsByUser.get(userId) || []) {
            if (socket.data?.roomCode === roomCode)
                socket.data.roomCode = null;
        }
    },
};
