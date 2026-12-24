import { Button } from "@unitex/ui/components/button"
import { Spinner } from "@unitex/ui/components/spinner"
import { cn } from "@unitex/ui/lib/utils"
import {
  CheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  PackageXIcon,
  PlayIcon,
  TriangleAlertIcon,
} from "lucide-react"

import { useFrame } from "../frame/frame-context.ts"
import { IconButton } from "../icon-button.tsx"
import { type Text, useText } from "../text.ts"

/** `queued`, `loading` and `running` are the stages of a compile's progress. */
export type BuildState =
  | { state: "idle" | "queued" | "loading" | "running" | "failed" | "missing" }
  | { state: "done"; errors: number; warnings: number }

function describe(build: BuildState, text: Text) {
  switch (build.state) {
    case "idle":
      return { Icon: CircleDashedIcon, label: text.notBuilt }
    case "queued":
      return { Icon: null, label: text.queued }
    case "loading":
      return { Icon: null, label: text.loading }
    case "running":
      return { Icon: null, label: text.building }
    case "failed":
      return {
        Icon: CircleXIcon,
        label: text.buildFailed,
        color: "text-destructive",
      }
    case "missing":
      return {
        Icon: PackageXIcon,
        label: text.somethingMissing,
        color: "text-destructive",
      }
    case "done":
      if (build.errors > 0) {
        return {
          Icon: CircleXIcon,
          label: text.errors(build.errors),
          color: "text-destructive",
        }
      }
      return build.warnings > 0
        ? {
            Icon: TriangleAlertIcon,
            label: text.warnings(build.warnings),
            color: "text-warning",
          }
        : {
            Icon: CheckIcon,
            label: text.upToDate,
            color: "text-muted-foreground",
          }
  }
}

/**
 * What the last build came to. Opens the problems.
 *
 * It does not announce changes to screen readers, because an engine can build
 * on every key press. To keep it steady for everyone, pass `running` only once
 * a build has taken a moment.
 */
export function BuildStatus({ build }: { build: BuildState }) {
  const text = useText()
  const frame = useFrame()
  const { Icon, label, color } = describe(build, text)
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={label}
      title={text.showProblems}
      className="px-2"
      onClick={frame?.showProblems}
    >
      {Icon ? (
        <Icon className={color} />
      ) : (
        <Spinner role="presentation" aria-label={undefined} aria-hidden />
      )}
      <span className={cn("max-lg:sr-only", color)}>{label}</span>
    </Button>
  )
}

/** Beside `BuildStatus`. */
export function BuildButton({
  shortcut,
  onBuild,
}: {
  /** The keys that do the same, as `aria-keyshortcuts` and for people. */
  shortcut: { keys: string; label: string }
  onBuild: () => void
}) {
  const text = useText()
  return (
    <IconButton
      label={text.buildNow}
      hint={shortcut.label}
      aria-keyshortcuts={shortcut.keys}
      onClick={onBuild}
    >
      <PlayIcon />
    </IconButton>
  )
}
