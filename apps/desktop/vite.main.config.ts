import { defineConfig } from "vite"

import { licenceManifest } from "../../tooling/licence-manifest.ts"
import packageJson from "./package.json" with { type: "json" }

/** The main process and the preload script. */
export default defineConfig({
  plugins: [licenceManifest().app],
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    // `dev.ts` sets it.
    __DEV_SERVER__: "null",
  },
  // The packaged app has no node_modules.
  ssr: { noExternal: true, external: ["electron"] },
  build: {
    ssr: true,
    outDir: "dist/main",
    target: "node24",
    rolldownOptions: {
      input: {
        storage: "src/main/storage-worker.ts",
        main: "src/main/main.ts",
        preload: "src/preload.ts",
      },
      // The sandbox runs a preload script only as CommonJS.
      output: { format: "cjs", entryFileNames: "[name].cjs" },
    },
  },
})
