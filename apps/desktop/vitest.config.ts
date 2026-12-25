import { defineConfig } from "vitest/config"

export default defineConfig({
  // As in a build: see `vite.main.config.ts`.
  define: { __DEV_SERVER__: "null" },
})
