import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
// 렌더러, 지갑 라이브러리, React를 각각 별도 청크로 묶는다.
export default defineConfig(({ mode }) => {
  const fileEnv = loadEnv(mode, process.cwd(), 'EARTHFALL_API_PORT');
  const apiPort = process.env.EARTHFALL_API_PORT ?? fileEnv.EARTHFALL_API_PORT ?? '8787';
  return {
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
      // 재고와 로그인 토큰이 담긴 DB를 내려받지 못하게 한다. 앞의 네 항목은 Vite 기본 차단 목록이다.
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '*.db', '*.db-*'] },
      proxy: { '/api/economy': `http://127.0.0.1:${apiPort}` },
    },
  };
});
