import { readFileSync } from "node:fs"
import { join } from "node:path"
export const fixture = (out, fixtures) => (p) =>
  readFileSync(
    join(
      p.endsWith(".bin") || p.endsWith(".json")
        ? fixtures
        : p === "pages.lua"
          ? join(import.meta.dirname, "..")
          : p.endsWith(".lua")
            ? join(out, "../rtex/tex")
            : out,
      p
    )
  )
