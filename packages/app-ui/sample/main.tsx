import { TooltipProvider } from "@unitex/ui/components/tooltip"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./sample.css"
import { now } from "./data.ts"
import { type Scenario, scenarios, Stage } from "./stage.tsx"

/** The sample ends on a certain day, so that is today. */
const SystemDate = Date
const offset = now - SystemDate.now()
globalThis.Date = class extends SystemDate {
  constructor(...parts: [] | ConstructorParameters<typeof SystemDate>) {
    if (parts.length === 0) super(SystemDate.now() + offset)
    else super(...(parts as ConstructorParameters<typeof SystemDate>))
  }
  static override now = () => SystemDate.now() + offset
} as DateConstructor

/**
 * The address says what to show: `?scenario=long&theme=dark`. With `bare` there
 * is nothing but the screen.
 */
const address = new URLSearchParams(location.search)
const scenario = (address.get("scenario") ?? "ready") as Scenario
const theme = address.get("theme") ?? "light"
const isBare = address.has("bare")
document.documentElement.classList.toggle("dark", theme === "dark")

const go = (change: Record<string, string>) => {
  location.search = String(new URLSearchParams({ scenario, theme, ...change }))
}

function Tools() {
  return (
    <header className="flex shrink-0 items-center gap-3 border-b bg-background px-3 py-1 text-xs">
      <label>
        Scenario{" "}
        <select
          value={scenario}
          onChange={(event) => go({ scenario: event.target.value })}
        >
          {Object.entries(scenarios).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <button
        onClick={() => go({ theme: theme === "dark" ? "light" : "dark" })}
      >
        {theme === "dark" ? "Light" : "Dark"}
      </button>
    </header>
  )
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider delay={500}>
      <div data-tools={isBare ? undefined : ""} className="flex h-svh flex-col">
        {!isBare && <Tools />}
        <div className="min-h-0 flex-1">
          <Stage scenario={scenario} />
        </div>
      </div>
    </TooltipProvider>
  </StrictMode>
)
