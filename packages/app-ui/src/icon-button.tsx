import { Button } from "@unitex/ui/components/button"
import { Kbd } from "@unitex/ui/components/kbd"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@unitex/ui/components/tooltip"
import type { ComponentProps, ReactNode } from "react"

/** A button with only an icon. Its label is its name and its tooltip. */
export function IconButton({
  label,
  hint,
  children,
  side = "bottom",
  size = "icon-sm",
  variant = "ghost",
  ...props
}: ComponentProps<typeof Button> & {
  label: string
  /** Only in the tooltip, such as the keys that do the same. */
  hint?: string
  /** Where the tooltip opens. */
  side?: "top" | "bottom"
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button size={size} variant={variant} aria-label={label} {...props} />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side={side}>
        {label}
        {hint && <Kbd className="shrink-0">{hint}</Kbd>}
      </TooltipContent>
    </Tooltip>
  )
}
