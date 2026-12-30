import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "@unitex/ui/components/avatar"
import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import {
  type CursorColor,
  cursorColor,
  cursorForeground,
} from "@unitex/ui/lib/cursor-colors"

import { baseName } from "../files/file-name.tsx"
import { useFrame } from "../frame/frame-context.ts"
import { useText } from "../text.ts"
import { initials } from "./person-avatar.tsx"

/** Someone else who has the project open. */
export interface Person {
  /** Of the account, so there is one for all their windows. */
  id: string
  name: string
  color: CursorColor
  isReader: boolean
  /** The one they look at, if any. */
  file: { id: string; path: string } | null
}

/** Someone in the colour of their cursor. Their name has to be beside it. */
export function PersonAvatar({
  person,
}: {
  person: Pick<Person, "name" | "color">
}) {
  return (
    <Avatar aria-hidden size="sm" className="after:hidden">
      <AvatarFallback
        className="font-medium whitespace-nowrap"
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
export function Collaborators({
  people,
  onChoose,
}: {
  people: readonly Person[]
  /** Goes to where someone is. */
  onChoose: (person: Person) => void
}) {
  const text = useText()
  const frame = useFrame()
  const limit = frame?.size === "wide" ? 3 : 1
  if (people.length === 0) return null
  // "+1" would take the place of the person it stands for.
  const shown = people.length <= limit + 1 ? people : people.slice(0, limit)
  const label = text.peopleNamed(people.map(({ name }) => name))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="sm" title={label} className="px-1" />
        }
      >
        <span className="sr-only">{label}</span>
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
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-[min(var(--available-height),24rem)] w-60"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>{text.people(people.length)}</DropdownMenuLabel>
          {people.map((person) => (
            <DropdownMenuItem
              key={person.id}
              disabled={!person.file}
              title={person.file?.path}
              onClick={() => {
                onChoose(person)
                frame?.filePicked()
              }}
            >
              <PersonAvatar person={person} />
              <span className="flex min-w-0 flex-col items-start">
                <bdi className="max-w-full truncate">{person.name}</bdi>
                <span className="max-w-full truncate text-xs text-muted-foreground">
                  {[
                    person.file ? baseName(person.file.path) : text.noFileOpen,
                    ...(person.isReader ? [text.readOnly] : []),
                  ].join(" · ")}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
