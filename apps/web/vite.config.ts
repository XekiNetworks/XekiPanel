import { fileURLToPath, URL } from 'node:url';
import ui from '@nuxt/ui/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

const masterTarget = process.env.XEKIPANEL_MASTER_URL ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [
    vue(),
    ui({
      ui: {
        colors: {
          primary: 'emerald',
          neutral: 'zinc',
        },
      },
      icon: {
        clientBundle: {
          scan: true,
        },
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': { target: masterTarget, changeOrigin: false },
      '/socket.io': { target: masterTarget, ws: true, changeOrigin: false },
      '/install.sh': { target: masterTarget, changeOrigin: false },
      '/uninstall.sh': { target: masterTarget, changeOrigin: false },
      '/downloads': { target: masterTarget, changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1400,
  },
});
