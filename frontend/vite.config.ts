import path from "path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const proxyTarget = process.env.VITE_PROXY_TARGET || "http://localhost:8000";

const proxyConfig = {
  "/api": {
    target: proxyTarget,
    changeOrigin: true,
  },
  "/health": {
    target: proxyTarget,
    changeOrigin: true,
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: proxyConfig,
  },
  preview: {
    host: "0.0.0.0",
    port: 5173,
    proxy: proxyConfig,
  },
});
