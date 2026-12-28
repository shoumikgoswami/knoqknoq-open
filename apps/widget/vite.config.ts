import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

const edge = process.env.MOCK_EDGE ?? "http://localhost:8787";

export default defineConfig({
  root: "src/chat",
  base: "./",
  plugins: [preact()],
  build: { outDir: "../../dist/chat", emptyOutDir: true, target: "es2020", cssCodeSplit: false, modulePreload: false },
  server: { port: 5173, proxy: { "/api": edge } },
});
