import { cursorColor } from "@unitex/ui/lib/cursor-colors"
import { HistoryIcon } from "lucide-react"

import { IconButton } from "../icon-button.tsx"
import { useNow } from "../use-now.ts"
import { shortNames } from "./moments.ts"
import { useHistoryText } from "./text.ts"
import type { HistoryPerson } from "./types.ts"

/**
 * Opens the history from the `TopBar`. If others changed the project since the
 * last visit, it has a dot, and its label says who.
 */
export function HistoryButton({
  changes,
  onOpen,
}: {
  changes?: {
    /** The others who changed something. */
    people: readonly HistoryPerson[]
    /** The end of the last visit. */
    since: Date
  }
  onOpen: () => void
}) {
  const text = useHistoryText()
  const now = useNow()
  const people = changes?.people ?? []
  const names =
    people.length > 2
      ? people.map(shortNames(people))
      : people.map(({ name }) => name.trim())
  const [first] = people
  return (
    <IconButton
      label={
        changes && first
          ? `${text.projectHistory}: ${text.changedSince(names, changes.since, now)}`
          : text.projectHistory
      }
      hint={text.historyKeys}
      className="relative"
      onClick={onOpen}
    >
      <HistoryIcon />
      {first && (
        <span
          aria-hidden
          data-dot
          className="absolute top-0.5 right-0.5 size-2 rounded-full ring-2 ring-sidebar"
          style={{ backgroundColor: cursorColor(first.color) }}
        />
      )}
    </IconButton>
  )
}
