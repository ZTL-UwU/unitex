import {
  ToggleGroup,
  ToggleGroupItem,
} from "@unitex/ui/components/toggle-group"
import { cn } from "@unitex/ui/lib/utils"
import type { ReactNode } from "react"

export interface Segment<T extends string> {
  value: T
  label: string
  icon?: ReactNode
  /** The icon says it all. The label is still its accessible name. */
  iconOnly?: boolean
}

/**
 * A choice between a few things that are always in view. It looks like shadcn's
 * `Tabs`, but is a group of buttons, because it has no tab panels of its own.
 */
export function Segmented<T extends string>({
  segments,
  value,
  onChange,
  className,
  ...label
}: {
  segments: readonly Segment<T>[]
  value: T
  onChange: (value: T) => void
  className?: string
} & ({ "aria-label": string } | { "aria-labelledby": string })) {
  return (
    <ToggleGroup
      {...label}
      spacing={0}
      value={[value]}
      onValueChange={([value]) => {
        // Pressing the pressed one gives nothing, but one is always chosen.
        if (value) onChange(value as T)
      }}
      className={cn("h-8 rounded-2xl bg-muted p-[3px]", className)}
    >
      {segments.map(({ value, label, icon, iconOnly }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          aria-label={label}
          className={cn(
            "h-full min-w-0 flex-1 gap-1.5 rounded-2xl! border border-transparent px-2.5! text-muted-foreground hover:bg-transparent",
            "aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs dark:aria-pressed:border-input dark:aria-pressed:bg-input/30"
          )}
        >
          {icon}
          {!iconOnly && label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
