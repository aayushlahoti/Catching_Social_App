import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: Number(process.env.FRONTEND_PORT) || 5173,
    strictPort: true,
    allowedHosts: [
      '.ngrok-free.app',
      '.ngrok-free.dev',
      '.ngrok.app',
      '.ngrok.io',
      ...(process.env.NGROK_DOMAIN ? [process.env.NGROK_DOMAIN] : []),
    ],
    ...(process.env.NGROK_TUNNEL === 'true' ? { hmr: { clientPort: 443 } } : {}),
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.PORT || 8000}`,
        changeOrigin: true,
      },
      '/picUploads': {
        target: `http://127.0.0.1:${process.env.PORT || 8000}`,
        changeOrigin: true,
      },
      '/socket.io': {
        target: `http://127.0.0.1:${process.env.PORT || 8000}`,
        changeOrigin: true,
        ws: true,
      },
    },
  },
})
