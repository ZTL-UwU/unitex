import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

import { licenceManifest } from "../../tooling/licence-manifest.ts"
import { notices } from "../../tooling/notices.ts"
import { policies } from "../../tooling/policies.ts"

const { inApp, inWorkers } = notices({ hasTexyon: false, hasElectron: true })
const manifest = licenceManifest()

/** The page. `vite.main.config.ts` builds the rest. */
export default defineConfig({
  plugins: [react(), tailwindcss(), policies(), inApp, manifest.app],
  worker: { plugins: () => [inWorkers(), manifest.worker()] },
  build: {
    outDir: "dist/page",
    // Only the Chromium inside Electron opens it.
    target: "chrome156",
    // Vite would put small fonts into the CSS as data: URLs, which the content
    // security policy refuses.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
  },
})
