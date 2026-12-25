import { Spinner } from "@unitex/ui/components/spinner"
import { PlayIcon } from "lucide-react"

import { IconButton } from "../icon-button.tsx"
import { useText } from "../text.ts"

/** The stages of a compile's progress. */
export type BuildStage = "queued" | "loading" | "running"

/**
 * Builds now, and shows that a build goes on.
 *
 * It does not announce that to screen readers, because an engine can build on
 * every key press. To keep it steady for everyone, pass a stage only once a
 * build has taken a moment.
 */
export function BuildButton({
  stage,
  shortcut,
  onBuild,
}: {
  /** Null while nothing is built. */
  stage: BuildStage | null
  /** The keys that do the same, as `aria-keyshortcuts` and for people. */
  shortcut: { keys: string; label: string }
  onBuild: () => void
}) {
  const text = useText()
  const label = stage
    ? { queued: text.queued, loading: text.loading, running: text.building }[
        stage
      ]
    : text.buildNow
  return (
    <IconButton
      label={label}
      hint={stage ? undefined : shortcut.label}
      aria-keyshortcuts={shortcut.keys}
      onClick={onBuild}
    >
      {stage ? (
        <Spinner role="presentation" aria-label={undefined} aria-hidden />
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
