import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { TooltipProvider } from "@unitex/ui/components/tooltip"
import "@unitex/ui/globals.css"
import { App } from "./app.tsx"
import { ThemeProvider } from "@/components/theme-provider.tsx"

if (import.meta.env.PROD) {
  // Without it, the app only opens with a connection.
  navigator.serviceWorker?.register("/sw.js").catch(console.warn)
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <TooltipProvider delay={500}>
        <App />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>
)
