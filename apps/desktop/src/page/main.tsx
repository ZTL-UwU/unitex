import { englishOnDesktop, TextProvider } from "@unitex/app-ui"
import { TooltipProvider } from "@unitex/ui/components/tooltip"
import "@unitex/ui/globals.css"
import { refuseOtherDrops, ThemeProvider } from "@unitex/workspace/shell"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { App } from "./app.tsx"
import "./desktop.css"

refuseOtherDrops()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TextProvider value={englishOnDesktop}>
      <ThemeProvider>
        <TooltipProvider delay={500}>
          <App />
        </TooltipProvider>
      </ThemeProvider>
    </TextProvider>
  </StrictMode>
)
