import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import { typstSites } from "@unitex/compiler-typst/policy"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

import { licenceManifest } from "../../tooling/licence-manifest.ts"
import { notices } from "../../tooling/notices.ts"
import { policies } from "../../tooling/policies.ts"
import packageJson from "./package.json" with { type: "json" }
import { engineFiles } from "./vite/engine-files.ts"
import { hasEngine } from "./vite/engine-switch.ts"
import { offline } from "./vite/offline.ts"

const hasTexyon = hasEngine("UNITEX_TEXYON")
const { inApp, inWorkers } = notices({ hasTexyon })
const manifest = licenceManifest()

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    policies(typstSites),
    engineFiles(),
    offline(manifest.workerSources),
    inApp,
    manifest.app,
  ],
  worker: { plugins: () => [inWorkers(), manifest.worker()] },
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    __TEXYON__: hasTexyon,
    __RTEX__: hasEngine("UNITEX_RTEX"),
    __TEX__: hasEngine("UNITEX_TEX"),
  },
  build: {
    // Vite would put small fonts into the CSS as data: URLs, which the content
    // security policy refuses.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
  },
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
})
