import type { Author } from "@unitex/history"
import { cn } from "@unitex/ui/lib/utils"

import { PersonAvatar } from "../people/collaborators.tsx"
import { useHistory } from "./history-context.ts"

/**
 * Up to two of them. If their names are not beside it, `isNamed` tells them to
 * screen readers.
 */
export function Authors({
  authors,
  className,
  isNamed = false,
}: {
  authors: readonly Author[]
  className?: string
  isNamed?: boolean
}) {
  const { names } = useHistory()
  const people = names.people(authors).slice(0, 2)
  if (!names.isShown || people.length === 0) return null
  return (
    <>
      <span aria-hidden className={cn("flex shrink-0 -space-x-2.5", className)}>
        {people.map((person) => (
          <PersonAvatar key={person.id} person={person} />
        ))}
      </span>
      {isNamed && <span className="sr-only">{names.sayShort(authors)}</span>}
    </>
  )
}
