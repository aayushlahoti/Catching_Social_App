const Post = require('../Models/post');
const fs = require('fs');
const { isConnected } = require('../Database/db.js');


const removeUploadedFile = (filePath) => {
    if (filePath && fs.existsSync(filePath)) {
        try {
            fs.unlinkSync(filePath);
        } catch (error) {
            console.error('Error removing post image', error);
        }
    }
};

const getPostsBySlot = (posts) => {
    const slots = new Map();
    const unassigned = [];

    for (const post of posts) {
        if (post.slot === 1 || post.slot === 2) {
            if (!slots.has(post.slot)) slots.set(post.slot, post);
        } else {
            unassigned.push(post);
        }
    }

    for (const post of unassigned) {
        const availableSlot = [1, 2].find(slot => !slots.has(slot));
        if (!availableSlot) break;
        slots.set(availableSlot, post);
    }

    return slots;
};

// Create or replace one of the user's two profile posts.
exports.uploadImage = async (req, res) => {
    const userId = req.user?.userId;
    let saved = false;

    try {
        if (!isConnected()) {
            removeUploadedFile(req.file?.path);
            return res.status(503).json({
                success: false,
                message: "Database connection is not established. Please check your MONGO_URI in the .env file."
            });
        }
        if (!userId) {
            removeUploadedFile(req.file?.path);
            return res.status(400).json({
                success: false,
                message: "User ID is required"
            });
        }
        const slot = Number(req.body.slot);
        if (slot !== 1 && slot !== 2) {
            removeUploadedFile(req.file?.path);
            return res.status(400).json({
                success: false,
                message: "Post slot must be 1 or 2"
            });
        }
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Image is required"
            });
        }

        const posts = await Post.find({ userId }).sort({ createdAt: 1 });
        const slots = getPostsBySlot(posts);
        const existingPost = slots.get(slot);
        const oldImagePath = existingPost?.imageUrl;
        const post = existingPost || new Post({ userId, slot });
        post.slot = slot;
        post.imageUrl = req.file.path.replace(/\\/g, '/');
        await post.save();
        saved = true;

        if (oldImagePath && oldImagePath !== post.imageUrl) {
            removeUploadedFile(oldImagePath);
        }

        res.status(200).json({
            success: true,
            message: existingPost ? "Post replaced successfully" : "Post uploaded successfully",
            data: {
                userId,
                slot,
                imageUrl: `/${post.imageUrl.replace(/^\/+/, '')}`
            }
        });
    } catch (error) {
        if (!saved) removeUploadedFile(req.file?.path);
        console.error('Error uploading image', error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

// Get up to two profile posts, assigning any legacy post without a slot to its first open slot.
exports.getPost = async (req, res) => {
    const { userId } = req.params;
    try {
        if (!isConnected()) {
            return res.status(503).json({
                success: false,
                message: "Database connection is not established. Please check your MONGO_URI in the .env file."
            });
        }
        if (!userId) {

            return res.status(400).json({ success: false, message: 'userId is required' });
        }

        const userPosts = await Post.find({ userId }).sort({ createdAt: 1 }).lean();
        const postsBySlot = getPostsBySlot(userPosts);
        const posts = [1, 2]
            .map(slot => {
                const post = postsBySlot.get(slot);
                return post ? {
                    slot,
                    imageUrl: post.imageUrl ? `/${String(post.imageUrl).replace(/\\/g, '/').replace(/^\/+/, '')}` : null
                } : null;
            })
            .filter(Boolean);

        res.status(200).json({
            success: true,
            data: {
                userId: String(userId),
                posts
            }
        });
    } catch (error) {
        console.error('Error getting post', error);
        res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

//check if user has uploaded profile image 
exports.checkPostStatus = async (req, res) => {
    const { userId } = req.params;

    try {
        if (!isConnected()) {
            return res.status(503).json({
                success: false,
                message: "Database connection is not established. Please check your MONGO_URI in the .env file."
            });
        }
        if (!userId) {
            return res.status(400).json({

                success: false,
                message: 'user ID is required'
            });
        }

        const post = await Post.findOne({ userId });

        res.status(200).json({
            success: true,
            data: {
                userId,
                isSet: !!post
            }
        });
    } catch (error) {
        console.error('Error checking post status', error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

//attempt to delete the post termination 
exports.deletePost = async (req, res) => {
    return res.status(403).json({
        success: false,
        message: "Not allowed to delete post"
    });
};