//one time for the online presence of the user 
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
const redis = require('redis');


class RedisClient {
    constructor() {
        this.client = null;
        this.isConnected = false;
    }

    async connect(config = {}) {
        try {
            const redisOptions = {
                socket: {
                    reconnectStrategy: (retries) => {
                        if (retries > 3) {
                            console.error('Redis: Max retries reached. Continuing without Redis.');
                            return false;
                        }
                        return Math.min(retries * 50, 500);
                    }
                }
            };

            // IMPORTANT: Use REDIS_URL if provided (Render includes this in environment)
            if (process.env.REDIS_URL && process.env.REDIS_URL.trim() !== '') {
                console.log('Connecting to Redis using REDIS_URL...');
                
                // Parse the connection URL provided by the Redis provider.
                const url = new URL(process.env.REDIS_URL);
                const tlsEnabled = url.protocol === 'rediss:' || process.env.REDIS_TLS?.toLowerCase() === 'true';
                
                redisOptions.socket = {
                    host: url.hostname,
                    port: parseInt(url.port) || 6379,
                    ...(tlsEnabled ? { tls: true } : {}),
                    reconnectStrategy: (retries) => {
                        if (retries > 3) {
                            console.error('Redis: Max retries reached. Continuing without Redis.');
                            return false;
                        }
                        return Math.min(retries * 50, 500);
                    }
                };

                // URL credentials take precedence; allow individual vars as fallback.
                const username = url.username ? decodeURIComponent(url.username) : process.env.REDIS_USERNAME;
                const password = url.password ? decodeURIComponent(url.password) : process.env.REDIS_PASSWORD;
                if (username) redisOptions.username = username;
                if (password) redisOptions.password = password;

                this.client = redis.createClient(redisOptions);
                console.log(`Redis: Connecting to ${url.hostname}:${url.port || 6379} (TLS: ${tlsEnabled})`);
                
            } else {
                // Fallback: Use individual environment variables (local development)
                console.log('Connecting to Redis using individual environment variables...');
                
                const host = process.env.REDIS_HOST || 'localhost';
                const port = parseInt(process.env.REDIS_PORT) || 6379;
                const password = process.env.REDIS_PASSWORD;
                const username = process.env.REDIS_USERNAME;
                const db = parseInt(process.env.REDIS_DB) || 0;
                const tlsEnabled = process.env.REDIS_TLS?.toLowerCase() === 'true';

                redisOptions.socket = {
                    host,
                    port,
                    ...(tlsEnabled ? { tls: true } : {}),
                    reconnectStrategy: (retries) => {
                        if (retries > 3) {
                            console.error('Redis: Max retries reached. Continuing without Redis.');
                            return false;
                        }
                        return Math.min(retries * 50, 500);
                    }
                };

                if (username) redisOptions.username = username;
                if (password && password !== 'null' && password !== 'undefined') redisOptions.password = password;

                // Set database number
                if (db > 0) {
                    redisOptions.database = db;
                }

                this.client = redis.createClient(redisOptions);
                console.log(`Redis: Connecting to ${host}:${port} (TLS: ${tlsEnabled})`);
            }

            this.client.on('error', (err) => {
                console.error('Redis connection error:', err.message);
                this.isConnected = false;
            });
            this.client.on('connect', () => {
                console.log('Redis client connected');
            });
            this.client.on('ready', () => {
                this.isConnected = true;
                console.log('Redis client ready');
            });
            this.client.on('end', () => {
                this.isConnected = false;
            });

            await this.client.connect().catch(err => {
                this.isConnected = false;
                console.error('Initial Redis connection failed. Continuing without Redis:', err.message);
                if (/ENOTFOUND|EAI_AGAIN/i.test(err.message)) {
                    console.error('Redis hostname did not resolve. Use an endpoint reachable from this machine; provider-internal hostnames only resolve inside that provider network.');
                } else if (/WRONGPASS|NOAUTH|authentication/i.test(err.message)) {
                    console.error('Check the Redis username/password and whether the endpoint requires TLS (rediss:// or REDIS_TLS=true).');
                }
            });
            return this.client;
        } catch (err) {
            this.isConnected = false;
            console.error('Failed to initialize Redis client:', err.message);
            // Don't throw to allow server to start
        }
    }
    async disconnect() {
        if (this.client && this.isConnected) {
            try {
                await this.client.quit();
                this.isConnected = false;
                console.log('✅ Redis client disconnected');
            } catch (error) {
                console.error('Error during Redis disconnect:', error.message);
            }
        }
    }
    async set(key, value, expireSeconds = null) {
        try {
            if (!this.client || !this.isConnected) {
                throw new Error('Redis client is not connected');
            }
            if (expireSeconds) {
                await this.client.setEx(key, expireSeconds, JSON.stringify(value));
            } else {
                await this.client.set(key, JSON.stringify(value));
            }
            return true;
        } catch (err) {
            console.error('Error setting the key', err);
            throw err;
        }
    };
    async get(key) {
        try {
            if (!this.client || !this.isConnected) {
                // Return null or throw? Returning null might be safer for cache misses logic
                console.warn('Redis client not connected, returning null for get');
                return null;
            }
            const value = await this.client.get(key);
            return value ? JSON.parse(value) : null;
        } catch (err) {
            console.error('Error getting the key', err);
            throw err;
        }
    };
    async delete(key) {
        try {
            if (!this.client || !this.isConnected) {
                throw new Error('Redis client is not connected');
            }
            await this.client.del(key);
            return true;
        } catch (err) {
            console.error('Error deleting the key', err);
            throw err;
        }
    };
    async flushAll() {
        try {
            if (!this.client || !this.isConnected) {
                throw new Error('Redis client is not connected');
            }
            return await this.client.flushAll();
        } catch (error) {
            console.error('Error flushing the database', error);
            throw error;
        }
    };
    getClient() {
        return this.client;
    };
}
//creating the instance off the class RedisClient
const redisClient = new RedisClient();

module.exports = redisClient;

