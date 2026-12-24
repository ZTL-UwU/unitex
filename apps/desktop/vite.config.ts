import { defineConfig } from "vite"
import { licenceManifest } from "../../tooling/licence-manifest.ts"

const manifest = licenceManifest()
export default defineConfig({
  plugins: [manifest.app],
  worker: { plugins: () => [manifest.worker()] },
})
