import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// 렌더러, 지갑 라이브러리, React를 각각 별도 청크로 묶는다.
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          wallet: ['ethers'],
          react: ['react', 'react-dom'],
        },
      },
    },
  },
  server: {
    allowedHosts: true,
    proxy: { '/api/economy': 'http://127.0.0.1:8787' },
  },
});
