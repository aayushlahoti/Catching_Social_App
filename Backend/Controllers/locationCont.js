const User = require('../Models/user.js');
const {
    DEFAULT_RADIUS_KM,
    DEFAULT_TTL_MS,
    toFiniteNumber,
    isValidLatLng,
    haversineKm,
    saveUserLocation,
    getNearbyUsers,
    removeUser
} = require('../Redis/geo.js');
const { isConnected } = require('../Database/db.js');

function toPublicPath(p) {
    if (!p) return null;
    return `/${String(p).replace(/\\/g, '/').replace(/^\/+/, '')}`;
}

function sanitizeRadiusKm(radiusKm) {
    const parsed = toFiniteNumber(radiusKm);
    if (parsed == null || parsed <= 0) return DEFAULT_RADIUS_KM;
    return parsed;
}

// Read-only query: finds nearby active users within radiusKm of (latitude, longitude)
// without rewriting the requester's location.
async function getNearbyUsersForCoords({
    userId,
    latitude,
    longitude,
    radiusKm = DEFAULT_RADIUS_KM,
    maxAgeMs = DEFAULT_TTL_MS
}) {
    try {
        const uid = userId ? String(userId) : null;
        const lat = toFiniteNumber(latitude);
        const lng = toFiniteNumber(longitude);
        if (!uid || !isValidLatLng(lat, lng)) return null;

        const effectiveRadius = sanitizeRadiusKm(radiusKm);
        const cutoffDate = new Date(Date.now() - maxAgeMs);

        // 1) Fast live candidates from Redis GEO + in-memory store
        const liveCandidates = await getNearbyUsers(lat, lng, effectiveRadius, maxAgeMs);
        const candidatesById = new Map();

        for (const candidate of liveCandidates) {
            const candidateId = String(candidate.userId);
            if (!candidateId || candidateId === uid) continue;
            candidatesById.set(candidateId, candidate);
        }

        // 2) If MongoDB is unavailable, return JWT/live-store identity directly
        if (!isConnected()) {
            return Array.from(candidatesById.values())
                .filter((u) => u.distanceKm <= effectiveRadius + 0.001)
                .map((u) => ({
                    id: String(u.userId),
                    name: u.username || 'User',
                    avatarUrl: null,
                    status: null,
                    age: null,
                    gender: null,
                    profession: null,
                    coords: u.coords,
                    distanceKm: Number(u.distanceKm.toFixed(3)),
                    updatedAt: u.updatedAt || Date.now(),
                    isOnline: true
                }))
                .sort((a, b) => a.distanceKm - b.distanceKm);
        }

        // 3) Merge recently active users persisted in MongoDB (supports REST-only clients & sync across restarts)
        try {
            const dbNearby = await User.find({
                _id: { $ne: uid },
                isOnline: true,
                lastLocationUpdatedAt: { $gte: cutoffDate },
                location: {
                    $nearSphere: {
                        $geometry: {
                            type: 'Point',
                            coordinates: [lng, lat]
                        },
                        $maxDistance: effectiveRadius * 1000
                    }
                }
            })
                .select('username profileImage status age profesion gender location lastLocationUpdatedAt isOnline')
                .lean();

            for (const dbUser of dbNearby) {
                const candidateId = String(dbUser._id);
                const coords = dbUser.location?.coordinates;
                if (!Array.isArray(coords) || coords.length !== 2) continue;

                const uLng = Number(coords[0]);
                const uLat = Number(coords[1]);
                if (!isValidLatLng(uLat, uLng)) continue;

                const dist = haversineKm(lat, lng, uLat, uLng);
                if (dist > effectiveRadius + 0.001) continue;

                const dbUpdatedAt = dbUser.lastLocationUpdatedAt
                    ? new Date(dbUser.lastLocationUpdatedAt).getTime()
                    : 0;
                const existing = candidatesById.get(candidateId);

                if (!existing || dbUpdatedAt > (existing.updatedAt ?? 0)) {
                    candidatesById.set(candidateId, {
                        userId: candidateId,
                        username: dbUser.username,
                        distanceKm: dist,
                        coords: { lat: uLat, lng: uLng },
                        updatedAt: dbUpdatedAt || Date.now(),
                        dbUser
                    });
                } else if (!existing.dbUser) {
                    existing.dbUser = dbUser;
                }
            }
        } catch (mongoGeoErr) {
            // Fall back to enriching Redis/in-memory candidates if 2dsphere index isn't ready
            console.warn('MongoDB $nearSphere query skipped:', mongoGeoErr.message);
        }

        const otherIds = Array.from(candidatesById.keys());
        if (otherIds.length === 0) return [];

        // 4) Batch-fetch profile data for any candidates not already enriched
        const idsNeedingProfile = otherIds.filter((id) => !candidatesById.get(id)?.dbUser);
        const fetchedById = new Map();

        if (idsNeedingProfile.length > 0) {
            try {
                const users = await User.find({ _id: { $in: idsNeedingProfile } })
                    .select('username profileImage status age profesion gender isOnline lastLocationUpdatedAt')
                    .lean();
                for (const u of users) {
                    fetchedById.set(String(u._id), u);
                }
            } catch (fetchErr) {
                console.warn('Profile enrichment query failed:', fetchErr.message);
            }
        }

        return Array.from(candidatesById.values())
            .filter((u) => String(u.userId) !== uid && u.distanceKm <= effectiveRadius + 0.001)
            .map((u) => {
                const dbUser = u.dbUser || fetchedById.get(String(u.userId));
                return {
                    id: String(u.userId),
                    name: dbUser?.username || u.username || 'User',
                    avatarUrl: toPublicPath(dbUser?.profileImage?.path),
                    status: dbUser?.status || null,
                    age: dbUser?.age ?? null,
                    gender: dbUser?.gender || null,
                    profession: dbUser?.profesion || null,
                    coords: u.coords,
                    distanceKm: Number(u.distanceKm.toFixed(3)),
                    updatedAt: u.updatedAt || Date.now(),
                    isOnline: true
                };
            })
            .sort((a, b) => a.distanceKm - b.distanceKm);
    } catch (error) {
        console.error('getNearbyUsersForCoords error:', error);
        return null;
    }
}

// Handles live location updates: persists to Redis/in-memory + MongoDB,
// and returns nearby users enriched with profile data.
async function handleLocationUpdate({
    userId,
    username,
    latitude,
    longitude,
    radiusKm = DEFAULT_RADIUS_KM
}) {
    try {
        if (!userId) return null;
        const uid = String(userId);
        const lat = toFiniteNumber(latitude);
        const lng = toFiniteNumber(longitude);
        if (!isValidLatLng(lat, lng)) return null;

        const effectiveRadius = sanitizeRadiusKm(radiusKm);

        // 1) Store live location in Redis GEO + in-memory store
        await saveUserLocation(uid, lat, lng, { username });

        // 2) Persist location + freshness timestamp + online flag in MongoDB (best-effort)
        if (isConnected()) {
            try {
                await User.findByIdAndUpdate(uid, {
                    location: {
                        type: 'Point',
                        coordinates: [lng, lat]
                    },
                    lastLocationUpdatedAt: new Date(),
                    isOnline: true
                });
            } catch (dbErr) {
                console.error('MongoDB location persistence failed:', dbErr.message);
            }
        }

        // 3) Return nearby active users within effectiveRadius (default 3 km)
        return await getNearbyUsersForCoords({
            userId: uid,
            latitude: lat,
            longitude: lng,
            radiusKm: effectiveRadius
        });
    } catch (error) {
        console.error('location error: ', error);
        return null;
    }
}

async function handleUserDisconnect(userId) {
    try {
        if (!userId) return;
        const uid = String(userId);
        await removeUser(uid);

        if (isConnected()) {
            try {
                await User.findByIdAndUpdate(uid, { isOnline: false });
            } catch (dbErr) {
                console.error('MongoDB offline status update failed:', dbErr.message);
            }
        }
    } catch (error) {
        console.error('removal error: ', error);
    }
}

module.exports = {
    handleLocationUpdate,
    getNearbyUsersForCoords,
    handleUserDisconnect
};
