import { Spinner } from "@unitex/ui/components/spinner"
import { PlayIcon, SquareIcon } from "lucide-react"

import { IconButton } from "../icon-button.tsx"
import { useText } from "../text.ts"

/** The stages of a compile's progress. */
export type BuildStage = "queued" | "loading" | "running"

/**
 * Builds now, or shows that a build goes on and stops it.
 *
 * It does not announce that to screen readers, because an engine can build on
 * every key press. To keep it steady for everyone, pass a stage only once a
 * build has taken a moment.
 */
export function BuildButton({
  stage,
  shortcut,
  onBuild,
  onStop,
}: {
  /** Null while nothing is built. */
  stage: BuildStage | null
  /** The keys that build, as `aria-keyshortcuts` and for people. */
  shortcut: { keys: string; label: string }
  onBuild: () => void
  onStop: () => void
}) {
  const text = useText()
  return (
    <IconButton
      variant="outline"
      label={stage ? text.stopBuild[stage] : text.buildNow}
      hint={stage ? undefined : shortcut.label}
      aria-keyshortcuts={stage ? undefined : shortcut.keys}
      onClick={stage ? onStop : onBuild}
    >
      {stage ? (
        <span
          aria-hidden
          className="grid place-items-center *:col-start-1 *:row-start-1"
        >
          <Spinner role="presentation" aria-label={undefined} />
          <SquareIcon className="size-1.5! fill-current" />
        </span>
      ) : (
        <PlayIcon />
      )}
    </IconButton>
  )
}

/** That the PDF is being made. For the `status` of `TopBar`. */
export function MakingPdf() {
  const text = useText()
  return (
    <span
      role="status"
      // Mostly it takes no time, and a text that flashes would be in the way.
      className="flex shrink-0 animate-in items-center gap-1.5 px-1 text-sm whitespace-nowrap text-muted-foreground delay-300 fade-in-0 fill-mode-backwards"
    >
      <Spinner role="presentation" aria-label={undefined} aria-hidden />
      <span className="max-lg:sr-only">{text.makingPdf}</span>
      <span aria-hidden className="lg:hidden">
        {text.pdf}
      </span>
    </span>
  )
}
