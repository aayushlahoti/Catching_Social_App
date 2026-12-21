const User = require('../Models/user.js');
const redisClientWrapper = require('../Redis/client.js');
const { isConnected } = require('../Database/db.js');

let io = null;

// In-memory fallback stores so requests & matches work even when Redis is unavailable
const memRequestsIn = new Map();   // userId -> Set<fromUserId>
const memRequestsOut = new Map();  // userId -> Set<toUserId>
const memMatches = new Map();      // userId -> Set<otherUserId>
const memRequestMeta = new Map();  // "from:to" -> expiresAtMs

const REQUEST_TTL_SECONDS = 24 * 60 * 60;

exports.initialize = (socketIo) => {
    io = socketIo;
};

function getReadyClient() {
    if (!redisClientWrapper.isConnected) return null;
    return redisClientWrapper.getClient() || null;
}

function getSet(map, key) {
    const k = String(key);
    if (!map.has(k)) map.set(k, new Set());
    return map.get(k);
}

function pruneExpiredMemoryRequest(fromId, toId) {
    const k = `${fromId}:${toId}`;
    const exp = memRequestMeta.get(k);
    if (exp && Date.now() > exp) {
        memRequestMeta.delete(k);
        memRequestsIn.get(String(toId))?.delete(String(fromId));
        memRequestsOut.get(String(fromId))?.delete(String(toId));
        return true;
    }
    return false;
}

function roomForUser(userId) {
    return `user_${String(userId)}`;
}

async function publicUserSnapshot(userId, fallbackName = null) {
    const uid = String(userId);
    if (!isConnected()) {
        return { id: uid, username: fallbackName || 'User', avatarUrl: null };
    }
    try {
        const user = await User.findById(uid).select('username profileImage').lean();
        if (!user) return { id: uid, username: fallbackName || 'User', avatarUrl: null };
        const avatarUrl = user.profileImage?.path
            ? `/${String(user.profileImage.path).replace(/\\/g, '/').replace(/^\/+/, '')}`
            : null;
        return { id: String(user._id), username: user.username, avatarUrl };
    } catch {
        return { id: uid, username: fallbackName || 'User', avatarUrl: null };
    }
}

async function hasRequest(fromId, toId) {
    const f = String(fromId);
    const t = String(toId);
    pruneExpiredMemoryRequest(f, t);

    const client = getReadyClient();
    if (client) {
        try {
            const exists = await client.exists(`request:${f}:${t}`);
            if (exists) return true;
        } catch (err) {
            console.error('Redis hasRequest failed:', err.message);
        }
    }
    return getSet(memRequestsIn, t).has(f);
}

async function addRequest(fromId, toId) {
    const f = String(fromId);
    const t = String(toId);

    getSet(memRequestsIn, t).add(f);
    getSet(memRequestsOut, f).add(t);
    memRequestMeta.set(`${f}:${t}`, Date.now() + REQUEST_TTL_SECONDS * 1000);

    const client = getReadyClient();
    if (client) {
        try {
            await client.setEx(`request:${f}:${t}`, REQUEST_TTL_SECONDS, '1');
            await Promise.all([
                client.sAdd(`requests:in:${t}`, f),
                client.sAdd(`requests:out:${f}`, t),
            ]);
        } catch (err) {
            console.error('Redis addRequest failed, kept in memory:', err.message);
        }
    }
}

async function removeRequest(fromId, toId) {
    const f = String(fromId);
    const t = String(toId);

    memRequestMeta.delete(`${f}:${t}`);
    memRequestsIn.get(t)?.delete(f);
    memRequestsOut.get(f)?.delete(t);

    const client = getReadyClient();
    if (client) {
        try {
            await client.del(`request:${f}:${t}`);
            await Promise.all([
                client.sRem(`requests:in:${t}`, f),
                client.sRem(`requests:out:${f}`, t),
            ]);
        } catch (err) {
            console.error('Redis removeRequest failed:', err.message);
        }
    }
}

async function addMatch(userId1, userId2) {
    const u1 = String(userId1);
    const u2 = String(userId2);

    getSet(memMatches, u1).add(u2);
    getSet(memMatches, u2).add(u1);

    const client = getReadyClient();
    if (client) {
        try {
            await Promise.all([
                client.sAdd(`matches:${u1}`, u2),
                client.sAdd(`matches:${u2}`, u1),
            ]);
        } catch (err) {
            console.error('Redis addMatch failed, kept in memory:', err.message);
        }
    }
}

async function getIncomingIds(userId) {
    const uid = String(userId);
    const merged = new Set();

    const memSet = memRequestsIn.get(uid);
    if (memSet) {
        for (const fromId of Array.from(memSet)) {
            if (!pruneExpiredMemoryRequest(fromId, uid)) {
                merged.add(String(fromId));
            }
        }
    }

    const client = getReadyClient();
    if (client) {
        try {
            const ids = await client.sMembers(`requests:in:${uid}`);
            for (const id of ids) {
                const exists = await client.exists(`request:${id}:${uid}`);
                if (exists) {
                    merged.add(String(id));
                } else {
                    client.sRem(`requests:in:${uid}`, id).catch(() => {});
                }
            }
        } catch (err) {
            console.error('Redis getIncomingIds failed:', err.message);
        }
    }

    return Array.from(merged);
}

async function getOutgoingIds(userId) {
    const uid = String(userId);
    const merged = new Set();

    const memSet = memRequestsOut.get(uid);
    if (memSet) {
        for (const toId of Array.from(memSet)) {
            if (!pruneExpiredMemoryRequest(uid, toId)) {
                merged.add(String(toId));
            }
        }
    }

    const client = getReadyClient();
    if (client) {
        try {
            const ids = await client.sMembers(`requests:out:${uid}`);
            for (const id of ids) {
                const exists = await client.exists(`request:${uid}:${id}`);
                if (exists) {
                    merged.add(String(id));
                } else {
                    client.sRem(`requests:out:${uid}`, id).catch(() => {});
                }
            }
        } catch (err) {
            console.error('Redis getOutgoingIds failed:', err.message);
        }
    }

    return Array.from(merged);
}

async function getMatchIds(userId) {
    const uid = String(userId);
    const merged = new Set(memMatches.get(uid) || []);

    const client = getReadyClient();
    if (client) {
        try {
            const ids = await client.sMembers(`matches:${uid}`);
            for (const id of ids) merged.add(String(id));
        } catch (err) {
            console.error('Redis getMatchIds failed:', err.message);
        }
    }

    return Array.from(merged);
}

async function areMatched(userId1, userId2) {
    const u1 = String(userId1);
    const u2 = String(userId2);

    if (memMatches.get(u1)?.has(u2) && memMatches.get(u2)?.has(u1)) {
        return true;
    }

    const client = getReadyClient();
    if (client) {
        try {
            const [a, b] = await Promise.all([
                client.sIsMember(`matches:${u1}`, u2),
                client.sIsMember(`matches:${u2}`, u1),
            ]);
            if (Boolean(a) && Boolean(b)) return true;
        } catch (err) {
            console.error('Redis areMatched failed:', err.message);
        }
    }

    return false;
}

exports.areMatched = areMatched;

exports.sendRequest = async (req, res) => {
    try {
        const fromUserId = String(req.user.userId);
        const fromUsername = req.user.username || 'User';
        const { targetUserId } = req.body || {};
        const toUserId = String(targetUserId || '');

        if (!toUserId) {
            return res.status(400).json({ success: false, message: 'targetUserId is required' });
        }
        if (toUserId === fromUserId) {
            return res.status(400).json({ success: false, message: 'You cannot request yourself' });
        }

        // Already matched?
        if (await areMatched(fromUserId, toUserId)) {
            return res.status(200).json({
                success: true,
                message: 'Already matched',
                data: { status: 'matched', targetUserId: toUserId }
            });
        }

        // Already sent?
        if (await hasRequest(fromUserId, toUserId)) {
            return res.status(400).json({
                success: false,
                message: 'Request already sent',
                data: { status: 'sent', targetUserId: toUserId }
            });
        }

        // Mutual request -> accept instantly!
        if (await hasRequest(toUserId, fromUserId)) {
            await removeRequest(toUserId, fromUserId);
            await addMatch(fromUserId, toUserId);

            const [fromSnap, toSnap, fromPendingCount, toPendingCount] = await Promise.all([
                publicUserSnapshot(fromUserId, fromUsername),
                publicUserSnapshot(toUserId),
                getIncomingIds(fromUserId).then(ids => ids.length),
                getIncomingIds(toUserId).then(ids => ids.length),
            ]);

            if (io) {
                io.to(roomForUser(fromUserId)).emit('request_accepted', {
                    byUserId: toUserId,
                    byUser: toSnap,
                    pendingCount: fromPendingCount,
                    timestamp: Date.now(),
                });
                io.to(roomForUser(toUserId)).emit('request_accepted', {
                    byUserId: fromUserId,
                    byUser: fromSnap,
                    pendingCount: toPendingCount,
                    timestamp: Date.now(),
                });
                io.to(roomForUser(fromUserId)).emit('request_count_updated', { pendingCount: fromPendingCount });
                io.to(roomForUser(toUserId)).emit('request_count_updated', { pendingCount: toPendingCount });
            }

            return res.status(200).json({
                success: true,
                message: "It's a match! You can now chat.",
                data: { status: 'matched', matchedUser: toSnap }
            });
        }

        await addRequest(fromUserId, toUserId);

        const [fromSnap, incomingIds] = await Promise.all([
            publicUserSnapshot(fromUserId, fromUsername),
            getIncomingIds(toUserId),
        ]);
        const pendingCount = incomingIds.length;

        if (io) {
            io.to(roomForUser(toUserId)).emit('request_received', {
                from: fromSnap,
                pendingCount,
                timestamp: Date.now(),
            });
            io.to(roomForUser(toUserId)).emit('request_count_updated', { pendingCount });
        }

        return res.status(200).json({
            success: true,
            message: 'Request sent',
            data: { status: 'sent', targetUserId: toUserId, pendingCount }
        });
    } catch (error) {
        console.error('sendRequest error', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

exports.acceptRequest = async (req, res) => {
    try {
        const toUserId = String(req.user.userId);
        const toUsername = req.user.username || 'User';
        const { fromUserId } = req.body || {};
        const fromId = String(fromUserId || '');

        if (!fromId) {
            return res.status(400).json({ success: false, message: 'fromUserId is required' });
        }

        const exists = await hasRequest(fromId, toUserId);
        if (!exists) {
            return res.status(404).json({ success: false, message: 'Request not found' });
        }

        await removeRequest(fromId, toUserId);
        await addMatch(toUserId, fromId);

        const [toSnap, fromSnap, toPendingCount, fromPendingCount] = await Promise.all([
            publicUserSnapshot(toUserId, toUsername),
            publicUserSnapshot(fromId),
            getIncomingIds(toUserId).then(ids => ids.length),
            getIncomingIds(fromId).then(ids => ids.length),
        ]);

        if (io) {
            io.to(roomForUser(toUserId)).emit('request_accepted', {
                byUserId: fromId,
                byUser: fromSnap,
                pendingCount: toPendingCount,
                timestamp: Date.now(),
            });
            io.to(roomForUser(fromId)).emit('request_accepted', {
                byUserId: toUserId,
                byUser: toSnap,
                pendingCount: fromPendingCount,
                timestamp: Date.now(),
            });
            io.to(roomForUser(toUserId)).emit('request_count_updated', { pendingCount: toPendingCount });
            io.to(roomForUser(fromId)).emit('request_count_updated', { pendingCount: fromPendingCount });
        }

        return res.status(200).json({
            success: true,
            message: 'Request accepted',
            data: { pendingCount: toPendingCount, matchedUser: fromSnap }
        });
    } catch (error) {
        console.error('acceptRequest error', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

exports.declineRequest = async (req, res) => {
    try {
        const toUserId = String(req.user.userId);
        const { fromUserId } = req.body || {};
        const fromId = String(fromUserId || '');

        if (!fromId) {
            return res.status(400).json({ success: false, message: 'fromUserId is required' });
        }

        await removeRequest(fromId, toUserId);
        const pendingCount = (await getIncomingIds(toUserId)).length;

        if (io) {
            io.to(roomForUser(toUserId)).emit('request_count_updated', { pendingCount });
        }

        return res.status(200).json({
            success: true,
            message: 'Request declined',
            data: { pendingCount }
        });
    } catch (error) {
        console.error('declineRequest error', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

exports.listIncoming = async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const fromIds = await getIncomingIds(userId);
        const users = await Promise.all(fromIds.map((id) => publicUserSnapshot(id)));
        const requests = users.filter(Boolean);
        return res.status(200).json({
            success: true,
            data: { requests, count: requests.length }
        });
    } catch (error) {
        console.error('listIncoming error', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

exports.listOutgoing = async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const toIds = await getOutgoingIds(userId);
        return res.status(200).json({
            success: true,
            data: { userIds: toIds, count: toIds.length }
        });
    } catch (error) {
        console.error('listOutgoing error', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

exports.listMatches = async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const matchIds = await getMatchIds(userId);
        const users = await Promise.all(matchIds.map((id) => publicUserSnapshot(id)));
        const matches = users.filter(Boolean);
        return res.status(200).json({
            success: true,
            data: { matches, count: matches.length }
        });
    } catch (error) {
        console.error('listMatches error', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};
