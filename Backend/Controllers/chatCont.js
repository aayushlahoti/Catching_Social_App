const crypto = require('crypto');
const redisClientWrapper = require('../Redis/client.js');
const { areMatched } = require('./requestCont.js');

// Track multiple sockets/tabs per user so closing one tab doesn't wipe an active chat
const userSocketSets = new Map(); // userId -> Set<socket.id>
// In-memory chat fallback so messaging works smoothly even when Redis is disconnected
const memChats = new Map();       // chatKey -> Array<messageData>

const CHAT_TTL_SECONDS = 60 * 60;

const generateRoomId = (userId1, userId2) => {
    return [String(userId1), String(userId2)].sort().join('_');
};

function getReadyClient() {
    if (!redisClientWrapper.isConnected) return null;
    return redisClientWrapper.getClient() || null;
}

function makeMessageId() {
    if (typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `msg_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

async function storeMessage(chatKey, messageData) {
    if (!memChats.has(chatKey)) memChats.set(chatKey, []);
    const list = memChats.get(chatKey);
    list.push(messageData);
    // Keep memory bounded per room
    if (list.length > 500) list.splice(0, list.length - 500);

    const client = getReadyClient();
    if (client) {
        try {
            await client.rPush(chatKey, JSON.stringify(messageData));
            await client.expire(chatKey, CHAT_TTL_SECONDS);
        } catch (err) {
            console.error('Redis rPush failed, kept in memory:', err.message);
        }
    }
}

async function loadMessages(chatKey) {
    const client = getReadyClient();
    if (client) {
        try {
            const raw = await client.lRange(chatKey, 0, -1);
            if (Array.isArray(raw) && raw.length > 0) {
                return raw.map((msg) => JSON.parse(msg));
            }
        } catch (err) {
            console.error('Redis lRange failed, falling back to memory:', err.message);
        }
    }
    return memChats.get(chatKey) ? [...memChats.get(chatKey)] : [];
}

async function deleteChatKey(chatKey) {
    const existedMem = memChats.delete(chatKey);
    let existedRedis = 0;

    const client = getReadyClient();
    if (client) {
        try {
            existedRedis = await client.del(chatKey);
        } catch (err) {
            console.error('Redis del chat failed:', err.message);
        }
    }
    return existedMem || existedRedis > 0;
}

async function getUserChatKeys(userId) {
    const uid = String(userId);
    const keySet = new Set();

    for (const key of memChats.keys()) {
        const roomId = key.replace('chat_', '');
        const [u1, u2] = roomId.split('_');
        if (u1 === uid || u2 === uid) keySet.add(key);
    }

    const client = getReadyClient();
    if (client) {
        try {
            const redisKeys = await client.keys(`chat_*${uid}*`);
            for (const key of redisKeys) {
                const roomId = key.replace('chat_', '');
                const [u1, u2] = roomId.split('_');
                if (u1 === uid || u2 === uid) keySet.add(key);
            }
        } catch (err) {
            console.error('Redis keys lookup failed:', err.message);
        }
    }

    return Array.from(keySet);
}

function isUserOnlineInChat(userId) {
    const set = userSocketSets.get(String(userId));
    return Boolean(set && set.size > 0);
}

exports.generateRoomId = generateRoomId;
exports.loadMessages = loadMessages;
exports.deleteChatKey = deleteChatKey;
exports.getUserChatKeys = getUserChatKeys;
exports.isUserOnlineInChat = isUserOnlineInChat;

exports.initializeChat = async (io, socket, userId) => {
    try {
        const uid = String(userId);
        socket.userId = uid;

        if (!userSocketSets.has(uid)) userSocketSets.set(uid, new Set());
        userSocketSets.get(uid).add(socket.id);

        socket.join(`user_${uid}`);
        console.log(`User ${uid} initialized and connected (chat).`);

        // Notify peers watching this user that they are online
        socket.broadcast.emit('user_presence', { userId: uid, isOnline: true });

        const chatKeys = await getUserChatKeys(uid);
        const activeChats = [];

        for (const key of chatKeys) {
            const messages = await loadMessages(key);
            const roomId = key.replace('chat_', '');
            const [user1, user2] = roomId.split('_');
            const otherUserId = user1 === uid ? user2 : user1;

            activeChats.push({
                roomId,
                otherUser: otherUserId,
                messages,
            });
        }

        socket.emit('activeChats', activeChats);
    } catch (error) {
        console.error('Error in initializeChat:', error);
        socket.emit('error', 'Failed to initialize chat');
    }
};

exports.sendMessage = async (io, socket, data, ack) => {
    try {
        const senderId = String(socket.userId || '');
        const receiverId = data?.receiverId ? String(data.receiverId) : '';
        const text = typeof data?.message === 'string' ? data.message.trim() : '';
        const clientTempId = data?.clientTempId ? String(data.clientTempId) : null;

        if (!receiverId || !text || !senderId) {
            const errMsg = 'Invalid message data';
            if (typeof ack === 'function') ack({ ok: false, error: errMsg });
            return socket.emit('error', errMsg);
        }

        const allowed = await areMatched(senderId, receiverId);
        if (!allowed) {
            const errMsg = 'Chat not allowed until request is accepted';
            if (typeof ack === 'function') ack({ ok: false, error: errMsg });
            return socket.emit('error', errMsg);
        }

        const roomId = generateRoomId(senderId, receiverId);
        const chatKey = `chat_${roomId}`;

        const receiverOnline = isUserOnlineInChat(receiverId);
        const messageData = {
            id: makeMessageId(),
            clientTempId,
            roomId,
            senderId,
            receiverId,
            message: text,
            timestamp: new Date().toISOString(),
            status: receiverOnline ? 'delivered' : 'sent',
        };

        await storeMessage(chatKey, messageData);

        // Deliver to ALL active sockets/tabs of receiver
        if (receiverOnline) {
            io.to(`user_${receiverId}`).emit('new_message', messageData);
        }

        // Confirm to sender (and sync sender's other tabs)
        socket.emit('message_sent', messageData);
        socket.to(`user_${senderId}`).emit('message_sent', messageData);

        if (typeof ack === 'function') {
            ack({ ok: true, message: messageData });
        }
    } catch (error) {
        console.error('Error in sendMessage:', error);
        if (typeof ack === 'function') ack({ ok: false, error: 'Failed to send message' });
        socket.emit('error', 'Failed to send message');
    }
};

exports.handleTyping = async (socket, data) => {
    try {
        const senderId = String(socket.userId || '');
        const { receiverId, isTyping = true } = data || {};
        if (!senderId || !receiverId) return;
        socket.to(`user_${String(receiverId)}`).emit('typing', {
            senderId,
            isTyping: Boolean(isTyping),
        });
    } catch (error) {
        console.error('Error in handleTyping:', error);
    }
};

exports.handleMessageReceived = async (socket, data) => {
    try {
        const receiverId = String(socket.userId || '');
        const { senderId, messageId } = data || {};
        if (!receiverId || !senderId || !messageId) return;

        // Best-effort status update in in-memory cache
        const chatKey = `chat_${generateRoomId(senderId, receiverId)}`;
        const list = memChats.get(chatKey);
        if (list) {
            const target = list.find((m) => String(m.id) === String(messageId));
            if (target) target.status = 'read';
        }

        socket.to(`user_${String(senderId)}`).emit('message_status', {
            messageId: String(messageId),
            status: 'read',
            readBy: receiverId,
        });
    } catch (error) {
        console.error('Error in handleMessageReceived:', error);
    }
};

exports.getChatHistory = async (socket, data) => {
    try {
        const userId = String(socket.userId || '');
        const { otherUserId } = data || {};
        if (!userId || !otherUserId) {
            return socket.emit('chat_history', { otherUserId: null, messages: [], isOnline: false });
        }

        const otherId = String(otherUserId);
        const roomId = generateRoomId(userId, otherId);
        const chatKey = `chat_${roomId}`;
        const messages = await loadMessages(chatKey);

        socket.emit('chat_history', {
            roomId,
            otherUserId: otherId,
            isOnline: isUserOnlineInChat(otherId),
            messages,
        });
    } catch (error) {
        console.error('Error in getChatHistory:', error);
        socket.emit('chat_history', { otherUserId: data?.otherUserId || null, messages: [], isOnline: false });
    }
};

exports.handleDisconnect = async (io, socket) => {
    try {
        const userId = socket.userId ? String(socket.userId) : '';
        if (!userId) return;

        const set = userSocketSets.get(userId);
        if (set) {
            set.delete(socket.id);
            if (set.size > 0) {
                console.log(`Chat socket closed for ${userId} (${set.size} still active)`);
                return;
            }
            userSocketSets.delete(userId);
        }

        console.log(`User ${userId} fully disconnected (chat)`);
        io.emit('user_presence', { userId, isOnline: false });

        // Ephemeral requirement: when either participant goes completely offline, wipe chat.
        const chatKeys = await getUserChatKeys(userId);
        for (const key of chatKeys) {
            const roomId = key.replace('chat_', '');
            const [user1, user2] = roomId.split('_');
            const otherUserId = String(user1) === userId ? user2 : user1;

            await deleteChatKey(key);
            io.to(`user_${otherUserId}`).emit('chat_deleted', {
                roomId,
                reason: 'participant_offline',
            });
            console.log(`Chat room ${key} deleted because ${userId} went offline.`);
        }
    } catch (error) {
        console.error('Error in handleDisconnect:', error);
    }
};
