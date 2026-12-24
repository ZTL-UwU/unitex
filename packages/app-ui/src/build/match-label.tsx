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
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1",
        match === "exact" ? "text-exact" : "text-approximate",
        className
      )}
    >
      <Icon className="size-4 text-current!" aria-hidden />
      <span data-label>{text[match]}</span>
    </span>
  )
}
