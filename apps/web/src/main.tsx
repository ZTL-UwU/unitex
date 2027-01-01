import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { TooltipProvider } from "@unitex/ui/components/tooltip"
import "@unitex/ui/globals.css"
import { refuseOtherDrops, ThemeProvider } from "@unitex/workspace/shell"
import { removeLeftovers } from "@unitex/compiler-rtex/storage"
import { cleanCheckpointFiles } from "@unitex/compiler-tex/storage"
import { App } from "./app.tsx"
import { loadRtex } from "./load-rtex.ts"
import { loadTex } from "./load-tex.ts"

if (import.meta.env.PROD) {
  // Without it, the app only opens with a connection.
  navigator.serviceWorker?.register("/sw.js").catch(console.warn)
}

// Files of projects, from windows that ended before they could delete them.
if (loadRtex) removeLeftovers().catch(console.warn)
if (loadTex) cleanCheckpointFiles().catch(console.warn)

refuseOtherDrops()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <TooltipProvider delay={500}>
        <App />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>
)
