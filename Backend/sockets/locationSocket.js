const {
    DEFAULT_RADIUS_KM,
    DEFAULT_TTL_MS,
    toFiniteNumber,
    isValidLatLng,
    pruneStaleUsers
} = require('../Redis/geo.js');
const {
    handleLocationUpdate,
    getNearbyUsersForCoords,
    handleUserDisconnect
} = require('../Controllers/locationCont.js');

const socketToUser = new Map();  // socket.id -> userId
const userSockets = new Map();   // userId    -> Set<socket.id>
const userCoords = new Map();    // userId    -> { latitude, longitude, radiusKm, username, updatedAt }
const userNeighbors = new Map(); // userId    -> Set<neighborUserId>

let cleanupTimer = null;

function emitToUser(io, userId, event, payload) {
    const sockets = userSockets.get(String(userId));
    if (!sockets || sockets.size === 0) return;

    for (const sid of sockets) {
        const s = io.sockets.sockets.get(sid);
        if (s) s.emit(event, payload);
    }
}

function registerSocket(socketId, userId) {
    const uid = String(userId);
    socketToUser.set(socketId, uid);
    if (!userSockets.has(uid)) userSockets.set(uid, new Set());
    userSockets.get(uid).add(socketId);
    return uid;
}

async function broadcastLocationUpdate(io, { userId, username, latitude, longitude, radiusKm = DEFAULT_RADIUS_KM }) {
    const uid = String(userId);
    const lat = toFiniteNumber(latitude);
    const lng = toFiniteNumber(longitude);
    if (!isValidLatLng(lat, lng)) return null;

    const parsedRadius = toFiniteNumber(radiusKm);
    const effectiveRadius = parsedRadius && parsedRadius > 0
        ? Math.min(parsedRadius, DEFAULT_RADIUS_KM)
        : DEFAULT_RADIUS_KM;
    const wasOffline = !userCoords.has(uid);

    // 1) Persist + compute nearby users from THIS user's perspective
    const nearbyUsers = await handleLocationUpdate({
        userId: uid,
        username,
        latitude: lat,
        longitude: lng,
        radiusKm: effectiveRadius
    });

    if (nearbyUsers == null) return null;

    // Update cached coords only after successful validation
    userCoords.set(uid, {
        latitude: lat,
        longitude: lng,
        radiusKm: effectiveRadius,
        username: username || userCoords.get(uid)?.username || 'User',
        updatedAt: Date.now()
    });
    if (wasOffline && io) {
        io.emit('user-online', { userId: uid });
    }

    // 2) Send the updated nearby list to ALL sockets belonging to this user
    emitToUser(io, uid, 'nearby-users', nearbyUsers);

    // 3) Compute affected peers: both CURRENT neighbors and PREVIOUS neighbors
    //    (so anyone who just moved out of the 3 km radius is removed from their map too)
    const currentNeighborIds = new Set(nearbyUsers.map((u) => String(u.id)));
    const prevNeighborIds = userNeighbors.get(uid) || new Set();
    const affectedIds = new Set([...currentNeighborIds, ...prevNeighborIds]);
    userNeighbors.set(uid, currentNeighborIds);

    for (const otherId of affectedIds) {
        if (otherId === uid) continue;
        const theirCoords = userCoords.get(otherId);
        if (!theirCoords) continue;

        const theirNearby = await getNearbyUsersForCoords({
            userId: otherId,
            latitude: theirCoords.latitude,
            longitude: theirCoords.longitude,
            radiusKm: theirCoords.radiusKm
        });

        if (theirNearby == null) continue;

        userNeighbors.set(otherId, new Set(theirNearby.map((u) => String(u.id))));
        emitToUser(io, otherId, 'nearby-users', theirNearby);
    }

    return nearbyUsers;
}

async function notifyUserOffline(io, userId) {
    const uid = String(userId);
    userCoords.delete(uid);

    const prevNeighbors = userNeighbors.get(uid);
    userNeighbors.delete(uid);

    if (prevNeighbors) {
        for (const otherId of prevNeighbors) {
            const set = userNeighbors.get(otherId);
            if (set) set.delete(uid);
        }
    }

    if (io) {
        io.emit('user-offline', { userId: uid });
    }
}

function locationSocket(io) {
    // Periodic stale-device cleanup so silent disconnects don't linger on maps
    if (!cleanupTimer) {
        cleanupTimer = setInterval(async () => {
            try {
                const removedIds = await pruneStaleUsers(DEFAULT_TTL_MS);
                for (const id of removedIds) {
                    await notifyUserOffline(io, id);
                }
            } catch (err) {
                console.error('Stale location cleanup error:', err.message);
            }
        }, 5 * 1000);
        if (typeof cleanupTimer.unref === 'function') {
            cleanupTimer.unref();
        }
    }

    io.on('connection', (socket) => {
        const user = socket.user;
        const userId = user?.userId;
        if (!userId) {
            console.log('User not authenticated for location socket');
            return;
        }

        const uid = registerSocket(socket.id, userId);
        const username = user.username || 'User';
        console.log(`User connected (location): ${username} (${uid}, socket: ${socket.id})`);

        // --- join-map: ensure user is registered and send latest known nearby users ---
        socket.on('join-map', async () => {
            try {
                registerSocket(socket.id, uid);
                console.log(`User ${username} (${uid}) joined map`);

                const cached = userCoords.get(uid);
                if (cached) {
                    const nearbyUsers = await getNearbyUsersForCoords({
                        userId: uid,
                        latitude: cached.latitude,
                        longitude: cached.longitude,
                        radiusKm: cached.radiusKm
                    });
                    if (nearbyUsers != null) {
                        userNeighbors.set(uid, new Set(nearbyUsers.map((u) => String(u.id))));
                        socket.emit('nearby-users', nearbyUsers);
                    }
                }
            } catch (err) {
                console.error('join-map error:', err.message);
            }
        });

        // --- send-location: validate, store, and push bidirectionally ---
        socket.on('send-location', async (payload, ack) => {
            try {
                if (!payload || typeof payload !== 'object') {
                    if (typeof ack === 'function') ack({ ok: false, error: 'Invalid location payload' });
                    return;
                }

                const { latitude, longitude, radiusKm } = payload;
                const lat = toFiniteNumber(latitude);
                const lng = toFiniteNumber(longitude);
                if (!isValidLatLng(lat, lng)) {
                    if (typeof ack === 'function') ack({ ok: false, error: 'Invalid coordinates' });
                    return;
                }

                registerSocket(socket.id, uid);

                const nearbyUsers = await broadcastLocationUpdate(io, {
                    userId: uid,
                    username,
                    latitude: lat,
                    longitude: lng,
                    radiusKm: radiusKm ?? DEFAULT_RADIUS_KM
                });

                if (typeof ack === 'function') {
                    ack({
                        ok: nearbyUsers != null,
                        count: Array.isArray(nearbyUsers) ? nearbyUsers.length : 0
                    });
                }
            } catch (err) {
                console.error('send-location error:', err.message);
                if (typeof ack === 'function') ack({ ok: false, error: 'Failed to process location' });
            }
        });

        // --- disconnect ---
        socket.on('disconnect', async () => {
            try {
                const id = socketToUser.get(socket.id) || uid;
                socketToUser.delete(socket.id);

                const socketSet = userSockets.get(id);
                if (socketSet) {
                    socketSet.delete(socket.id);
                    if (socketSet.size === 0) {
                        userSockets.delete(id);
                    }
                }

                // Only remove user from map & mark offline when ALL their devices/tabs disconnect
                if (!userSockets.has(id)) {
                    await handleUserDisconnect(id);
                    await notifyUserOffline(io, id);
                    console.log(`User disconnected (all sockets closed): ${id}`);
                } else {
                    console.log(`Socket closed for user ${id} (${userSockets.get(id).size} still active)`);
                }
            } catch (err) {
                console.error('location disconnect error:', err.message);
            }
        });
    });
}

locationSocket.broadcastLocationUpdate = broadcastLocationUpdate;
locationSocket.notifyUserOffline = notifyUserOffline;

module.exports = locationSocket;
