import type { Author } from "@unitex/history"
import { AvatarGroup } from "@unitex/ui/components/avatar"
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
      <AvatarGroup
        aria-hidden
        className={cn(
          "shrink-0",
          // Only two need something between them.
          people.length === 1 && "*:ring-0!",
          className
        )}
      >
        {people.map((person) => (
          <PersonAvatar key={person.id} person={person} />
        ))}
      </AvatarGroup>
      {isNamed && <span className="sr-only">{names.sayShort(authors)}</span>}
    </>
  )
}
