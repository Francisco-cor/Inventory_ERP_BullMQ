import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: {
    "import.meta.env.VITE_API_BASE": JSON.stringify(process.env.VITE_API_BASE ?? ""),
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        // En Compose el target es https://nginx (certificado autofirmado);
        // en host, https://localhost. secure:false solo acepta el cert local.
        target: process.env.VITE_PROXY_TARGET ?? "https://localhost",
        changeOrigin: true,
        secure: false,
      },
    },
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      output: {
        manualChunks: {
          "vendor-react": ["react", "react-dom", "react-router-dom"],
          "vendor-query": ["@tanstack/react-query"],
          "vendor-charts": ["recharts"],
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.spec.tsx", "src/**/*.spec.ts"],
  },
});
