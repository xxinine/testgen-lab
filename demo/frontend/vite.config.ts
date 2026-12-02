import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 开发：npm run dev（5173）→ /api 代理到 Python 后端（8765）
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8765" } },
  build: {
    outDir: "dist",
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks: (id: string) =>
          /node_modules[\\/](antd|@ant-design|rc-|@rc-component)/.test(id) ? "antd"
            : /node_modules[\\/](react|react-dom|react-router|scheduler)/.test(id) ? "react" : undefined,
      },
    },
  },
});
