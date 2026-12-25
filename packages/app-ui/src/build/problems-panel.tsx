import type { Diagnostic } from "@unitex/compiler-api"
import { Button } from "@unitex/ui/components/button"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@unitex/ui/components/toggle-group"
import { cn } from "@unitex/ui/lib/utils"
import {
  ChevronDownIcon,
  CircleDashedIcon,
  CircleXIcon,
  InfoIcon,
  PackageXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useMemo, useState } from "react"
import { flushSync } from "react-dom"

import { useFrame } from "../frame/frame-context.ts"
import { PanelHeader } from "../frame/panel-header.tsx"
import { IconButton } from "../icon-button.tsx"
import { moveRowFocus } from "../roving-focus.ts"
import { useText } from "../text.ts"

type Severity = Diagnostic["severity"]
const severities = ["error", "warning", "info"] as const
const looks = {
  error: { Icon: CircleXIcon, color: "text-destructive" },
  warning: { Icon: TriangleAlertIcon, color: "text-warning" },
  info: { Icon: InfoIcon, color: "text-muted-foreground" },
}

/** Why there is no result to report. The preview says more about it. */
export type BuildTrouble = "failed" | "missing" | "not-built"

/** What only the preview says, while that is not in view. Leads there. */
function Trouble({ trouble }: { trouble: BuildTrouble }) {
  const text = useText()
  const frame = useFrame()
  if (frame?.view !== "editor") return null
  const [Icon, label, color] = {
    failed: [CircleXIcon, text.buildFailed, "text-destructive"] as const,
    missing: [PackageXIcon, text.somethingMissing, "text-destructive"] as const,
    "not-built": [
      CircleDashedIcon,
      text.notBuilt,
      "text-muted-foreground",
    ] as const,
  }[trouble]
  return (
    <Button
      variant="ghost"
      size="xs"
      title={text.showPreview}
      className={cn("min-w-0 shrink px-2 [&_svg]:size-3.5!", color)}
      onClick={frame.showPreview}
    >
      <Icon />
      <span className="truncate">{label}</span>
    </Button>
  )
}

function placeOf({ file, range }: Diagnostic): string | null {
  if (!file) return null
  const name = file.in === "project" ? file.path : file.name
  return range ? `${name}:${range.line}` : name
}

/**
 * What the last build reported, errors first. For the `problems` slot of
 * `EditorFrame`. Its header is still visible when the panel is closed.
 */
export function ProblemsPanel({
  problems,
  trouble = null,
  onOpen,
}: {
  problems: readonly Diagnostic[]
  trouble?: BuildTrouble | null
  /** Called only for problems in a file of the project. */
  onOpen: (problem: Diagnostic) => void
}) {
  const text = useText()
  const frame = useFrame()
  const [shown, setShown] = useState<readonly Severity[]>(severities)
  const [focused, setFocused] = useState(0)

  const count = useMemo(() => {
    const counts = { error: 0, warning: 0, info: 0 }
    for (const problem of problems) counts[problem.severity]++
    return counts
  }, [problems])
  const rows = useMemo(
    () =>
      severities.flatMap((severity) =>
        shown.includes(severity)
          ? problems.filter((problem) => problem.severity === severity)
          : []
      ),
    [problems, shown]
  )
  const countText = {
    error: text.errors,
    warning: text.warnings,
    info: text.infos,
  }
  const open = frame?.problemsOpen ?? true
  const tabStop = Math.min(focused, rows.length - 1)

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title={text.problems}>
        {trouble && <Trouble trouble={trouble} />}
        {problems.length > 0 && (
          <ToggleGroup
            multiple
            size="sm"
            spacing={0.5}
            aria-label={text.problems}
            value={shown}
            onValueChange={(value) => {
              // While they are closed, nobody sees what it would hide.
              if (open) setShown(value as Severity[])
              else frame?.setProblemsOpen(true)
            }}
          >
            {severities
              .filter((severity) => count[severity] > 0)
              .map((severity) => {
                const { Icon, color } = looks[severity]
                return (
                  <ToggleGroupItem
                    key={severity}
                    value={severity}
                    aria-label={countText[severity](count[severity])}
                    title={countText[severity](count[severity])}
                    className="h-6 min-w-0 gap-1 px-2 text-xs tabular-nums not-aria-pressed:text-muted-foreground not-aria-pressed:line-through"
                  >
                    <Icon className={cn("size-3.5", color)} />
                    {count[severity]}
                  </ToggleGroupItem>
                )
              })}
          </ToggleGroup>
        )}
        {frame && (
          <IconButton
            label={open ? text.close : text.showProblems}
            aria-expanded={open}
            onClick={() => frame.setProblemsOpen(!open)}
          >
            <ChevronDownIcon
              className={cn("transition-transform", !open && "rotate-180")}
            />
          </IconButton>
        )}
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto" inert={!open}>
        {rows.length === 0 ? (
          <p className="px-3 py-0.5 text-sm text-muted-foreground">
            {problems.length === 0 ? text.noProblems : text.nothingMatches}
          </p>
        ) : (
          <ul
            role="list"
            aria-label={text.problems}
            className="px-1 pb-1"
            onKeyDown={moveRowFocus}
          >
            {rows.map((problem, index) => {
              const { Icon, color } = looks[problem.severity]
              const place = placeOf(problem)
              const canOpen = problem.file?.in === "project"
              return (
                <li
                  key={index}
                  // Long lists: rows out of sight are not laid out.
                  className="[contain-intrinsic-size:auto_1.75rem] [content-visibility:auto]"
                >
                  <button
                    data-row
                    type="button"
                    aria-disabled={!canOpen}
                    tabIndex={index === tabStop ? 0 : -1}
                    className={cn(
                      "flex w-full items-start gap-2 rounded-lg px-2 py-1 text-left font-mono text-[0.8125rem] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      canOpen ? "hover:bg-muted" : "cursor-default"
                    )}
                    onFocus={() => setFocused(index)}
                    onClick={() => {
                      if (!canOpen) return
                      // They can be below the preview, with the editor
                      // hidden. It must be there to get the focus.
                      flushSync(() => frame?.filePicked())
                      onOpen(problem)
                    }}
                  >
                    <Icon
                      className={cn("mt-0.5 size-4 shrink-0", color)}
                      role="img"
                      aria-label={text[problem.severity]}
                    />
                    <span className="flex min-w-0 flex-1 flex-wrap gap-x-3">
                      <span className="min-w-0 flex-1 basis-56">
                        <span className="line-clamp-3 wrap-anywhere">
                          {problem.message}
                        </span>
                        {problem.hints.map((hint) => (
                          <span
                            key={hint}
                            className="block wrap-anywhere text-muted-foreground"
                          >
                            {hint}
                          </span>
                        ))}
                      </span>
                      {place && (
                        <span
                          className="max-w-full truncate text-muted-foreground"
                          title={place}
                        >
                          {place}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
