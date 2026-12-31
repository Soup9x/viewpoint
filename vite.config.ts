import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // The server console is its own page, so none of it is in the app staff use.
  input: { app: 'index.html', console: 'console.html' },
  // Keeps fonts as files, which the server's content security policy requires.
  build: { assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://localhost:8080' } },
});
