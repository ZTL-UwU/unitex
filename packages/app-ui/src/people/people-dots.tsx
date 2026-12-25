import { cursorColor } from "@unitex/ui/lib/cursor-colors"

import { useText } from "../text.ts"
import type { Person } from "./collaborators.tsx"

const MOST = 3

/** A quiet sign of who is there. The tooltip and screen readers say it. */
export function PeopleDots({ people }: { people: readonly Person[] }) {
  const text = useText()
  if (people.length === 0) return null
  const label = text.peopleNamed(people.map(({ name }) => name))
  return (
    <span title={label} className="flex shrink-0 gap-0.5">
      <span className="sr-only">{label}</span>
      {people.slice(0, MOST).map(({ id, color }) => (
        <span
          key={id}
          className="size-2 rounded-full"
          style={{ backgroundColor: cursorColor(color) }}
        />
      ))}
    </span>
  )
}
