const mongoose = require('mongoose');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const connectDB = async () => {
    try {
        const mongoURI = process.env.MONGO_URI?.trim();
        
        if (!mongoURI || /<[^>]+>|your_mongodb_uri_here/i.test(mongoURI)) {
            console.error("\n❌ ERROR: MONGO_URI is not defined in .env file.");
            console.error("Please update the .env file with your MongoDB connection string.");
            throw new Error('A valid MONGO_URI is required to start the backend.');
        }

        const options = { serverSelectionTimeoutMS: 10000 };
        if (process.env.MONGO_DB_NAME?.trim()) options.dbName = process.env.MONGO_DB_NAME.trim();
        if (process.env.MONGO_AUTH_SOURCE?.trim()) options.authSource = process.env.MONGO_AUTH_SOURCE.trim();

        await mongoose.connect(mongoURI, options);
        console.log('✅ MongoDB connected');
    } catch (error) {
        console.error('❌ MongoDB connection failed:', error.message);
        if (/authentication failed|bad auth|auth failed/i.test(error.message)) {
            console.error('Check that the MongoDB database user and password are correct, URL-encode special characters in credentials, and set MONGO_AUTH_SOURCE if the user is not stored in admin.');
        }
        throw error;
    }
};

module.exports = {
    connectDB,
    isConnected: () => mongoose.connection.readyState === 1
};
