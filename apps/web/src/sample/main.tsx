/**
 * The app's layout and states with made-up data, for development and the
 * end-to-end tests. `bun run --filter @unitex/web dev`, then /sample.html.
 *
 * The production build starts from index.html, which never imports this.
 */
import { NoProjectOpen, ThemeMenu, TopBar } from "@unitex/app-ui"
import { TooltipProvider } from "@unitex/ui/components/tooltip"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "@unitex/ui/globals.css"
import { ThemeProvider, useTheme } from "@/components/theme-provider.tsx"
import { Colours } from "./colours.tsx"
import { type SampleState, states } from "./states.tsx"
import { SampleWindow } from "./window.tsx"

// Gives the end-to-end tests Monaco's own API, to count what is left over.
globalThis.MonacoEnvironment = { globalAPI: true }

function Sample({ name }: { name: string | null }) {
  const { theme, setTheme } = useTheme()
  const menu = <ThemeMenu theme={theme} onThemeChange={setTheme} />

  if (name === "no-project") {
    return (
      <div className="flex h-svh flex-col bg-sidebar">
        <TopBar menu={menu} />
        <main className="min-h-0 flex-1 sm:p-2 sm:pt-0">
          <div className="size-full bg-background max-sm:border-t sm:rounded-xl sm:panel-edge">
            <NoProjectOpen onNew={() => {}} onOpen={() => {}} />
          </div>
        </main>
      </div>
    )
  }
  if (name && name in states) {
    const state: SampleState = states[name as keyof typeof states]
    return <SampleWindow state={state} menu={menu} />
  }
  return (
    <main className="flex flex-col items-start gap-6 p-6">
      <div className="flex w-full items-center justify-between">
        <h1 className="text-lg font-medium">Sample pages</h1>
        {menu}
      </div>
      {name === "colours" ? (
        <Colours />
      ) : (
        <ul className="flex flex-col gap-1.5 text-sm underline underline-offset-4">
          <li>
            <a href="?state=no-project">No project open</a>
          </li>
          {Object.entries(states).map(([id, { title }]) => (
            <li key={id}>
              <a href={`?state=${id}`}>{title}</a>
            </li>
          ))}
          {["svg", "bitmap", "typst", "pdf"].map((kind) => (
            <li key={kind}>
              <a href={`?state=main&preview=${kind}&pages=100`}>
                100 pages, {kind}
              </a>
            </li>
          ))}
          <li>
            <a href="?state=colours">Colours</a>
          </li>
        </ul>
      )}
    </main>
  )
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <TooltipProvider delay={500}>
        <Sample name={new URLSearchParams(location.search).get("state")} />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>
)
