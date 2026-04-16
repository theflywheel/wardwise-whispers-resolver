import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'
import path from 'path'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 8080,
    proxy: {
      '/pgr': {
        target: 'http://46.225.143.82:18000',
        changeOrigin: true,
        secure: false,
        rewrite: (path) => path.replace(/^\/pgr/, ''),
      },
      '/user': {
        target: 'http://46.225.143.82:18000',
        changeOrigin: true,
        secure: false,
      },
    },
  },
})
