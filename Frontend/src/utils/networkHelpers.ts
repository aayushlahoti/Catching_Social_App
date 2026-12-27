/**
 * Network Helper Utilities for Cross-Network Development
 * Helps detect local IP and construct appropriate URLs for network access
 */

/**
 * Detects if the app is running on localhost or a network device
 * @returns {boolean} True if running on localhost
 */
export const isLocalhost = (): boolean => {
  return window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
};

/**
 * Gets the current hostname/IP from the browser
 * @returns {string} The hostname or IP the browser is accessing from
 */
export const getCurrentHost = (): string => {
  return window.location.hostname;
};

/**
 * Gets the port from the browser's current URL
 * @returns {string} The port number
 */
export const getCurrentPort = (): string => {
  return window.location.port;
};

/**
 * API calls use the Vite same-origin proxy in development and relative paths
 * in production, so HTTPS tunnel requests never downgrade to plain HTTP.
 * @returns {string} The backend server URL
 */
export const getServerUrl = (): string => {
  // Vite proxies API, uploads, and Socket.IO to the local backend.
  return '';
};

/**
 * Constructs the socket URL for real-time connections
 * Socket connections need the full server URL without /api paths
 * @returns {string} The socket server URL
 */
export const getSocketUrl = (): string => {
  // Connect through the page origin; Vite proxies Socket.IO and upgrades WS.
  return '';
};

/**
 * Logs network configuration for debugging
 */
export const logNetworkConfig = (): void => {
  console.log('🌐 Network Configuration:');
  console.log(`   Current Host: ${getCurrentHost()}`);
  console.log(`   Current Port: ${getCurrentPort()}`);
  console.log(`   Is Localhost: ${isLocalhost()}`);
  console.log(`   Server URL: ${getServerUrl()}`);
  console.log(`   Socket URL: ${getSocketUrl()}`);
};

/**
 * Gets API base URL for axios requests
 * @returns {string} The API base URL
 */
export const getApiBaseUrl = (): string => {
  // Call sites include their route prefix (for example, /api/users).
  return getServerUrl();
};
