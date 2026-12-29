import { readFileSync } from "node:fs"
import { join } from "node:path"
export const fixture = (out, fixtures) => (p) =>
  readFileSync(
    join(
      /\.(bin|json)$/.test(p)
        ? fixtures
        : p.endsWith(".lua")
          ? join(import.meta.dirname, "../tex")
          : out,
      p
    )
  )
