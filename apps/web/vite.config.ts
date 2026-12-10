import solid from "@solidjs/vite-plugin";
import tailwind from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { defineConfig } from "vite";

// The api role's port in development; the dev server proxies /api to it.
const api = process.env.CRUNCH_IT_API ?? "http://localhost:8080";

// Messages compile to src/paraglide on install (`bun install` runs postinstall).
export default defineConfig({
  plugins: [
    tanstackRouter({ target: "solid", autoCodeSplitting: true }),
    solid(),
    tailwind(),
  ],
  server: { proxy: { "/api": { target: api, changeOrigin: false } } },
  build: { target: "es2024" },
});
