import { defineConfig } from "vite";
export default defineConfig({
  root: "src/client",
  publicDir: "../../public",
  build: { outDir: "../../dist/public", emptyOutDir: true },
  server: {
    proxy: {
      "/api": "http://localhost:3000",
      "/ws": { target: "ws://localhost:3000", ws: true },
    },
  },
});
