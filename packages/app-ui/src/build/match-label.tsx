import { Badge } from "@unitex/ui/components/badge"
import { cn } from "@unitex/ui/lib/utils"
import { EqualApproximatelyIcon, EqualIcon } from "lucide-react"

import { useText } from "../text.ts"

/** Whether an engine builds exactly what the project asks for. */
export type Match = "exact" | "approximate"

/** "= Exact" or "≈ Approximate". The sign says it without the colour. */
export function MatchLabel({
  match,
  className,
}: {
  match: Match
  className?: string
}) {
  const text = useText()
  const Icon = match === "exact" ? EqualIcon : EqualApproximatelyIcon
  return (
    <Badge
      className={cn(
        "gap-0.5 px-1.5",
        match === "exact"
          ? "bg-exact/10 text-exact dark:bg-exact/20"
          : "bg-approximate/10 text-approximate dark:bg-approximate/20",
        className
      )}
    >
      {/* Also in a menu, which gives its own colour to what has the focus. */}
      <Icon className="text-inherit!" aria-hidden />
      <span className="text-inherit!">{text[match]}</span>
    </Badge>
  )
}

/**
 * Only a sign where a build is not exact, because an exact one is what people
 * expect. Screen readers hear both.
 */
export function MatchSign({ match }: { match: Match }) {
  const text = useText()
  return (
    <>
      {match === "approximate" && (
        <EqualApproximatelyIcon aria-hidden className="text-approximate" />
      )}
      <span className="sr-only">{text[match]}</span>
    </>
  )
}
