import type { Author } from "@unitex/history"
import { cn } from "@unitex/ui/lib/utils"

import { PersonAvatar } from "../people/collaborators.tsx"
import { useHistory } from "./history-context.ts"

/** Up to two of them, for those who see it. Their names are beside it. */
export function Authors({ authors }: { authors: readonly Author[] }) {
  const { names } = useHistory()
  const people = names.people(authors).slice(0, 2)
  if (!names.isShown || people.length === 0) return null
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 -space-x-2",
        // Only two need something between them.
        people.length > 1 && "*:ring-2 *:ring-background"
      )}
    >
      {people.map((person) => (
        <PersonAvatar key={person.id} person={person} />
      ))}
    </span>
  )
}
