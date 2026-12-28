const express = require('express');
const router = express.Router();

const { authMiddleware } = require('../middleware/auth.js');
const { likeProfile, getWhoLikedMe, checkLikeStatus } = require('../Controllers/likeCont.js');


//like a user's profile 
router.post('/like', authMiddleware, likeProfile);

//getting who liked the user
router.get('/who-liked-me/:userId', authMiddleware, getWhoLikedMe);

//checking if user already liked the profile
router.get('/check-status/:targetUserId', authMiddleware, checkLikeStatus);

module.exports = router;