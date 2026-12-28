// Live geolocation storage/query via Redis GEO* commands with in-memory fallback
const redisClient = require('./client.js');

// Redis GEO key (stored as a sorted set internally)
const GEO_KEY = 'geo:online_users';
const META_KEY_PREFIX = 'geo:meta:';
const DEFAULT_RADIUS_KM = 3;
const DEFAULT_TTL_MS = 15 * 1000; // Treat locations without a heartbeat for 15 seconds as offline

// In-memory live location store so tracking works even if Redis is unavailable
// userId -> { userId, username, lat, lng, updatedAt }
const liveLocations = new Map();

function toFiniteNumber(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
        const n = Number(v);
        if (Number.isFinite(n)) return n;
    }
    return null;
}

function isValidLatLng(lat, lng) {
    return (
        typeof lat === 'number' &&
        Number.isFinite(lat) &&
        lat >= -90 &&
        lat <= 90 &&
        typeof lng === 'number' &&
        Number.isFinite(lng) &&
        lng >= -180 &&
        lng <= 180
    );
}

function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371; // Earth radius in km
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function getReadyRedisClient() {
    if (!redisClient.isConnected) return null;
    return redisClient.getClient() || null;
}

async function saveUserLocation(userId, latitude, longitude, metadata = {}) {
    if (!userId) return null;
    const lat = toFiniteNumber(latitude);
    const lng = toFiniteNumber(longitude);
    if (!isValidLatLng(lat, lng)) return null;

    const uid = String(userId);
    const now = Date.now();
    const existing = liveLocations.get(uid);
    const entry = {
        userId: uid,
        username: metadata.username || existing?.username || null,
        lat,
        lng,
        updatedAt: now
    };

    // Always update the in-memory store for instant local queries & Redis-outage resilience
    liveLocations.set(uid, entry);

    const client = getReadyRedisClient();
    if (client) {
        try {
            await client.geoAdd(GEO_KEY, {
                longitude: lng,
                latitude: lat,
                member: uid
            });
            await client.set(
                `${META_KEY_PREFIX}${uid}`,
                JSON.stringify({ username: entry.username, updatedAt: now }),
                { EX: Math.ceil(DEFAULT_TTL_MS / 1000) }
            );
        } catch (err) {
            console.error('Redis geoAdd failed, using in-memory store:', err.message);
        }
    }

    return entry;
}

// Returns: [{ userId, username, distanceKm, coords: { lat, lng }, updatedAt }]
async function getNearbyUsers(latitude, longitude, radiusKm = DEFAULT_RADIUS_KM, maxAgeMs = DEFAULT_TTL_MS) {
    const lat = toFiniteNumber(latitude);
    const lng = toFiniteNumber(longitude);
    if (!isValidLatLng(lat, lng)) return [];

    const radius = toFiniteNumber(radiusKm);
    const effectiveRadius = radius && radius > 0
        ? Math.min(radius, DEFAULT_RADIUS_KM)
        : DEFAULT_RADIUS_KM;
    const cutoff = Date.now() - maxAgeMs;

    const merged = new Map();

    // 1) Read from Redis GEO if connected
    const client = getReadyRedisClient();
    if (client) {
        try {
            const result = await client.geoSearchWith(
                GEO_KEY,
                { longitude: lng, latitude: lat },
                { radius: effectiveRadius, unit: 'km' },
                ['WITHDIST', 'WITHCOORD']
            );

            if (Array.isArray(result) && result.length > 0) {
                const metaKeys = result.map((u) => `${META_KEY_PREFIX}${String(u.member)}`);
                let metaValues = [];
                try {
                    metaValues = await client.mGet(metaKeys);
                } catch {
                    metaValues = [];
                }

                const staleIds = [];
                result.forEach((u, idx) => {
                    const uid = String(u.member);
                    let meta = null;
                    if (metaValues[idx]) {
                        try {
                            meta = JSON.parse(metaValues[idx]);
                        } catch {
                            meta = null;
                        }
                    }

                    // If Redis meta expired and user isn't fresh in memory, treat as stale
                    const memEntry = liveLocations.get(uid);
                    const updatedAt = meta?.updatedAt ?? memEntry?.updatedAt ?? null;
                    if (updatedAt === null || updatedAt < cutoff) {
                        staleIds.push(uid);
                        return;
                    }

                    const uLat = Number(u.coordinates.latitude);
                    const uLng = Number(u.coordinates.longitude);
                    const dist = haversineKm(lat, lng, uLat, uLng);
                    if (dist <= effectiveRadius + 0.001) {
                        merged.set(uid, {
                            userId: uid,
                            username: meta?.username || memEntry?.username || null,
                            distanceKm: dist,
                            coords: { lat: uLat, lng: uLng },
                            updatedAt: updatedAt ?? Date.now()
                        });
                    }
                });

                if (staleIds.length > 0) {
                    client.zRem(GEO_KEY, staleIds).catch(() => {});
                }
            }
        } catch (err) {
            console.error('Redis geoSearchWith failed, falling back to in-memory store:', err.message);
        }
    }

    // 2) Merge fresh in-memory entries (prefers fresher updatedAt if present in both)
    for (const [uid, entry] of liveLocations.entries()) {
        if (entry.updatedAt < cutoff) {
            liveLocations.delete(uid);
            continue;
        }
        const dist = haversineKm(lat, lng, entry.lat, entry.lng);
        if (dist <= effectiveRadius + 0.001) {
            const existing = merged.get(uid);
            if (!existing || entry.updatedAt >= (existing.updatedAt ?? 0)) {
                merged.set(uid, {
                    userId: uid,
                    username: entry.username || existing?.username || null,
                    distanceKm: dist,
                    coords: { lat: entry.lat, lng: entry.lng },
                    updatedAt: entry.updatedAt
                });
            }
        }
    }

    return Array.from(merged.values()).sort((a, b) => a.distanceKm - b.distanceKm);
}

// Removing when users are offline
async function removeUser(userId) {
    if (!userId) return;
    const uid = String(userId);
    liveLocations.delete(uid);

    const client = getReadyRedisClient();
    if (client) {
        try {
            await client.zRem(GEO_KEY, uid);
            await client.del(`${META_KEY_PREFIX}${uid}`);
        } catch (err) {
            console.error('Redis geo remove failed:', err.message);
        }
    }
}

async function pruneStaleUsers(maxAgeMs = DEFAULT_TTL_MS) {
    const cutoff = Date.now() - maxAgeMs;
    const removedIds = [];

    for (const [uid, entry] of liveLocations.entries()) {
        if (entry.updatedAt < cutoff) {
            liveLocations.delete(uid);
            removedIds.push(uid);
        }
    }

    if (removedIds.length > 0) {
        const client = getReadyRedisClient();
        if (client) {
            try {
                await client.zRem(GEO_KEY, removedIds);
                await client.del(removedIds.map((id) => `${META_KEY_PREFIX}${id}`));
            } catch (err) {
                console.error('Redis stale cleanup failed:', err.message);
            }
        }
    }

    return removedIds;
}

module.exports = {
    GEO_KEY,
    DEFAULT_RADIUS_KM,
    DEFAULT_TTL_MS,
    toFiniteNumber,
    isValidLatLng,
    haversineKm,
    saveUserLocation,
    getNearbyUsers,
    removeUser,
    pruneStaleUsers
};
