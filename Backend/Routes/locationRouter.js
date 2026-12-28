const express = require('express');
const router = express.Router();

const { authMiddleware } = require('../middleware/auth.js');
const {
    DEFAULT_RADIUS_KM,
    toFiniteNumber,
    isValidLatLng
} = require('../Redis/geo.js');
const {
    handleLocationUpdate,
    handleUserDisconnect
} = require('../Controllers/locationCont.js');
const {
    broadcastLocationUpdate,
    notifyUserOffline
} = require('../sockets/locationSocket.js');

// Route to update location and retrieve nearby active users (default 3 km radius)
router.post('/update-location', authMiddleware, async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const username = req.user.username || 'User';
        const lat = toFiniteNumber(req.body?.latitude);
        const lng = toFiniteNumber(req.body?.longitude);
        const parsedRadius = toFiniteNumber(req.body?.radiusKm);
        const radiusKm = parsedRadius && parsedRadius > 0
            ? Math.min(parsedRadius, DEFAULT_RADIUS_KM)
            : DEFAULT_RADIUS_KM;

        if (!userId || !isValidLatLng(lat, lng)) {
            return res.status(400).json({
                success: false,
                message: 'Valid latitude and longitude are required'
            });
        }

        const io = req.app.get('io');
        const nearbyUsers = io
            ? await broadcastLocationUpdate(io, {
                userId,
                username,
                latitude: lat,
                longitude: lng,
                radiusKm
            })
            : await handleLocationUpdate({
                userId,
                username,
                latitude: lat,
                longitude: lng,
                radiusKm
            });

        if (nearbyUsers == null) {
            return res.status(500).json({
                success: false,
                message: 'Failed to update location'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Location updated successfully',
            data: {
                radiusKm,
                nearbyUsers
            }
        });
    } catch (error) {
        console.error('location update error:', error);
        return res.status(500).json({
            success: false,
            message: 'internal server error'
        });
    }
});

// Remove the user's location
router.delete('/remove-location', authMiddleware, async (req, res) => {
    try {
        const userId = String(req.user.userId);
        if (!userId) {
            return res.status(400).json({
                success: false,
                message: 'Missing required fields'
            });
        }

        await handleUserDisconnect(userId);
        const io = req.app.get('io');
        if (io) {
            await notifyUserOffline(io, userId);
        }

        res.status(200).json({
            success: true,
            message: 'Location removed successfully'
        });
    } catch (error) {
        console.error('location remove error:', error);
        return res.status(500).json({
            success: false,
            message: 'internal server error'
        });
    }
});

// Getting nearby users (by coords)
router.get('/nearby', authMiddleware, async (req, res) => {
    try {
        const userId = String(req.user.userId);
        const username = req.user.username || 'User';
        const lat = toFiniteNumber(req.query.lat);
        const lng = toFiniteNumber(req.query.lng);
        const parsedRadius = toFiniteNumber(req.query.radiusKm);
        const radiusKm = parsedRadius && parsedRadius > 0
            ? Math.min(parsedRadius, DEFAULT_RADIUS_KM)
            : DEFAULT_RADIUS_KM;

        if (!userId || !isValidLatLng(lat, lng)) {
            return res.status(400).json({
                success: false,
                message: 'Valid lat and lng query parameters are required'
            });
        }

        const io = req.app.get('io');
        const nearbyUsers = io
            ? await broadcastLocationUpdate(io, {
                userId,
                username,
                latitude: lat,
                longitude: lng,
                radiusKm
            })
            : await handleLocationUpdate({
                userId,
                username,
                latitude: lat,
                longitude: lng,
                radiusKm
            });

        if (nearbyUsers == null) {
            return res.status(500).json({
                success: false,
                message: 'Failed to get nearby users'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Nearby users retrieved successfully',
            data: {
                radiusKm,
                nearbyUsers
            }
        });
    } catch (error) {
        console.error('get nearby users error:', error);
        return res.status(500).json({
            success: false,
            message: 'internal server error'
        });
    }
});

module.exports = router;
