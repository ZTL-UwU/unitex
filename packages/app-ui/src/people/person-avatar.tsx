import { Avatar, AvatarFallback } from "@unitex/ui/components/avatar"

export function initials(name: string): string {
  const words = name.trim().split(/\s+/)
  const letters = (words.length > 1 ? [words[0]!, words.at(-1)!] : words).map(
    firstLetter
  )
  // An emoji is so wide that nothing fits beside it.
  const hasEmoji = letters.some((letter) => emoji.test(letter))
  return (hasEmoji ? letters[0]! : letters.join("")).toUpperCase()
}

const emoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u

/** Whole, also if it is a flag or another emoji of several characters. */
const characters = new Intl.Segmenter()
const firstLetter = (word: string) =>
  [...characters.segment(word)][0]?.segment ?? ""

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
      <AvatarFallback className="text-xs font-medium whitespace-nowrap text-foreground">
        {initials(name)}
      </AvatarFallback>
    </Avatar>
  )
}
