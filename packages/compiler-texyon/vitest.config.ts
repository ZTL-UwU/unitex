import { defineConfig } from "vitest/config"

// Starting the engine and building a document can take a second each.
export default defineConfig({ test: { testTimeout: 60_000 } })
