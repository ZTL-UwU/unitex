import { Button } from "@unitex/ui/components/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@unitex/ui/components/tooltip"
import type { ComponentProps, ReactNode } from "react"

/** A button with only an icon. Its label is its name and its tooltip. */
export function IconButton({
  label,
  children,
  size = "icon-sm",
  variant = "ghost",
  ...props
}: ComponentProps<typeof Button> & { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button size={size} variant={variant} aria-label={label} {...props} />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}
