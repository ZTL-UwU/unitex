import { Avatar, AvatarFallback } from "@unitex/ui/components/avatar"

export function initials(name: string): string {
  const words = name.trim().split(/\s+/)
  const letters = words.length > 1 ? [words[0]!, words.at(-1)!] : words
  return letters
    .map((word) => [...word][0] ?? "")
    .join("")
    .toUpperCase()
}

/** Someone in a list. Colours are only for people whose cursors have them. */
export function MemberAvatar({
  name,
  size = "default",
}: {
  name: string
  size?: "sm" | "default"
}) {
  return (
    <Avatar aria-hidden size={size}>
      <AvatarFallback className="text-xs font-medium text-foreground">
        {initials(name)}
      </AvatarFallback>
    </Avatar>
  )
}
