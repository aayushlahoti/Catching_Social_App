const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth.js');
const {
    generateRoomId,
    loadMessages,
    deleteChatKey,
    getUserChatKeys,
    isUserOnlineInChat,
} = require('../Controllers/chatCont.js');

// GET /api/chat/active - Get all active chats for a user
router.get('/active', authMiddleware, async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const chatKeys = await getUserChatKeys(userId);
        const activeChats = [];

        for (const key of chatKeys) {
            const messages = await loadMessages(key);
            const roomId = key.replace('chat_', '');
            const [user1, user2] = roomId.split('_');
            const otherUserId = user1 === userId ? user2 : user1;

            activeChats.push({
                roomId,
                otherUser: otherUserId,
                isOnline: isUserOnlineInChat(otherUserId),
                messageCount: messages.length,
                lastMessage: messages.length > 0 ? messages[messages.length - 1] : null,
            });
        }

        res.status(200).json({ success: true, chats: activeChats });
    } catch (error) {
        console.error('Error fetching active chats:', error);
        res.status(500).json({ success: false, message: 'Failed to fetch active chats' });
    }
});

// GET /api/chat/history/:otherUserId - Get chat history with specific user
router.get('/history/:otherUserId', authMiddleware, async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const { otherUserId } = req.params;
        if (!otherUserId) {
            return res.status(400).json({ success: false, message: 'Other user ID is required' });
        }

        const roomId = generateRoomId(userId, otherUserId);
        const messages = await loadMessages(`chat_${roomId}`);

        res.status(200).json({
            success: true,
            roomId,
            otherUserId,
            isOnline: isUserOnlineInChat(otherUserId),
            messages,
        });
    } catch (error) {
        console.error('Error fetching chat history:', error);
        res.status(500).json({ success: false, message: 'Failed to fetch chat history' });
    }
});

// GET /api/chat/history/:otherUserId/recent - Get recent messages (last N messages)
router.get('/history/:otherUserId/recent', authMiddleware, async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const { otherUserId } = req.params;
        const limit = Math.max(1, parseInt(req.query.limit, 10) || 50);

        if (!otherUserId) {
            return res.status(400).json({ success: false, message: 'Other user ID is required' });
        }

        const roomId = generateRoomId(userId, otherUserId);
        const messages = await loadMessages(`chat_${roomId}`);

        res.status(200).json({
            success: true,
            roomId,
            otherUserId,
            isOnline: isUserOnlineInChat(otherUserId),
            messages: messages.slice(-limit),
        });
    } catch (error) {
        console.error('Error fetching recent messages:', error);
        res.status(500).json({ success: false, message: 'Failed to fetch recent messages' });
    }
});

// DELETE /api/chat/:otherUserId - Delete chat with specific user
router.delete('/:otherUserId', authMiddleware, async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const { otherUserId } = req.params;

        if (!otherUserId) {
            return res.status(400).json({ success: false, message: 'Other user ID is required' });
        }

        const roomId = generateRoomId(userId, otherUserId);
        const deleted = await deleteChatKey(`chat_${roomId}`);

        if (!deleted) {
            return res.status(404).json({ success: false, message: 'Chat not found' });
        }

        res.status(200).json({ success: true, message: 'Chat deleted successfully', roomId });
    } catch (error) {
        console.error('Error deleting chat:', error);
        res.status(500).json({ success: false, message: 'Failed to delete chat' });
    }
});

// GET /api/chat/exists/:otherUserId - Check if chat exists with user
router.get('/exists/:otherUserId', authMiddleware, async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const { otherUserId } = req.params;

        if (!otherUserId) {
            return res.status(400).json({ success: false, message: 'Other user ID is required' });
        }

        const roomId = generateRoomId(userId, otherUserId);
        const messages = await loadMessages(`chat_${roomId}`);

        res.status(200).json({ success: true, exists: messages.length > 0, roomId });
    } catch (error) {
        console.error('Error checking chat existence:', error);
        res.status(500).json({ success: false, message: 'Failed to check chat existence' });
    }
});

// GET /api/chat/count/:otherUserId - Get message count with specific user
router.get('/count/:otherUserId', authMiddleware, async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const { otherUserId } = req.params;

        if (!otherUserId) {
            return res.status(400).json({ success: false, message: 'Other user ID is required' });
        }

        const roomId = generateRoomId(userId, otherUserId);
        const messages = await loadMessages(`chat_${roomId}`);

        res.status(200).json({ success: true, roomId, messageCount: messages.length });
    } catch (error) {
        console.error('Error getting message count:', error);
        res.status(500).json({ success: false, message: 'Failed to get message count' });
    }
});

module.exports = router;
