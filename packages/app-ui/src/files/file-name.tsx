import { cn } from "@unitex/ui/lib/utils"

const END = 9

/**
 * A file name that is cut in the middle when it does not fit, because the end
 * tells `results-2026-a.csv` from `results-2026-b.csv`. Screen readers get it
 * whole.
 */
export function FileName({
  name,
  className,
}: {
  name: string
  className?: string
}) {
  const split = name.length > END * 2 ? name.length - END : name.length
  return (
    <span className={cn("flex min-w-0 whitespace-pre", className)}>
      <span className="sr-only">{name}</span>
      <span aria-hidden className="truncate">
        {name.slice(0, split)}
      </span>
      <span aria-hidden className="shrink-0">
        {name.slice(split)}
      </span>
    </span>
  )
}

/** Selects `intro` in `chapters/intro.tex`, which is what people change. */
export function selectName(input: HTMLInputElement) {
  const { value } = input
  const start = value.lastIndexOf("/") + 1
  const dot = value.lastIndexOf(".")
  input.setSelectionRange(start, dot > start ? dot : value.length)
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}
