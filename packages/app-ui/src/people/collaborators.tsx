import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "@unitex/ui/components/avatar"
import { Button } from "@unitex/ui/components/button"
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@unitex/ui/components/popover"
import {
  type CursorColor,
  cursorColor,
  cursorForeground,
} from "@unitex/ui/lib/cursor-colors"

import { useFrame } from "../frame/frame-context.ts"
import { useText } from "../text.ts"

export interface Person {
  /** One per open window, since a person can have several. */
  id: string
  name: string
  color: CursorColor
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/)
  const letters = words.length > 1 ? [words[0]!, words.at(-1)!] : words
  return letters
    .map((word) => [...word][0] ?? "")
    .join("")
    .toUpperCase()
}

function PersonAvatar({ person }: { person: Person }) {
  return (
    <Avatar aria-hidden size="sm" className="after:hidden">
      <AvatarFallback
        className="font-medium"
        style={{
          backgroundColor: cursorColor(person.color),
          color: cursorForeground,
        }}
      >
        {initials(person.name)}
      </AvatarFallback>
    </Avatar>
  )
}

/** Who else is in the project, in the colours of their cursors. */
export function Collaborators({ people }: { people: readonly Person[] }) {
  const text = useText()
  const limit = useFrame()?.size === "wide" ? 3 : 1
  if (people.length === 0) return null
  // "+1" would take the place of the person it stands for.
  const shown = people.length <= limit + 1 ? people : people.slice(0, limit)
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="sm" className="px-1" />}
      >
        <span className="sr-only">{text.people(people.length)}</span>
        <AvatarGroup aria-hidden className="space-x-0.5">
          {shown.map((person) => (
            <PersonAvatar key={person.id} person={person} />
          ))}
          {shown.length < people.length && (
            <AvatarGroupCount className="text-xs text-foreground">
              +{people.length - shown.length}
            </AvatarGroupCount>
          )}
        </AvatarGroup>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 gap-2">
        <PopoverTitle className="text-sm">
          {text.people(people.length)}
        </PopoverTitle>
        <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto">
          {people.map((person) => (
            <li key={person.id} className="flex items-center gap-2">
              <PersonAvatar person={person} />
              <span className="truncate">{person.name}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
