import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

import { licenceManifest } from "../../tooling/licence-manifest.ts"
import { texyonEnabled } from "./vite/texyon.ts"

const manifest = licenceManifest()

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), manifest.app],
  worker: { plugins: () => [manifest.worker()] },
  define: { __TEXYON__: texyonEnabled() },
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
