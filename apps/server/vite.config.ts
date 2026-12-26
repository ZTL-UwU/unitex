import { defineConfig } from "vite"

import { licenceManifest } from "../../tooling/licence-manifest.ts"

export default defineConfig({
  plugins: [licenceManifest().app],
  build: {
    target: "node26",
    rolldownOptions: {
      // Our own packages are bundled, and what they use of npm is not. Keep
      // only the imports that the server really needs: `fflate`, for example,
      // is not installed next to it.
      treeshake: { moduleSideEffects: "no-external" },
    },
  },
})
