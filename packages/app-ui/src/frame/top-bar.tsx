import { Button } from "@unitex/ui/components/button"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@unitex/ui/components/toggle-group"
import { cn } from "@unitex/ui/lib/utils"
import {
  ArrowLeftIcon,
  EyeIcon,
  FileTextIcon,
  PanelLeftIcon,
  SquareSplitHorizontalIcon,
  UserPlusIcon,
} from "lucide-react"
import type { ReactNode } from "react"

import { IconButton } from "../icon-button.tsx"
import { useText } from "../text.ts"
import { type FrameView, useFrame } from "./frame-context.ts"

const viewIcons = {
  editor: FileTextIcon,
  split: SquareSplitHorizontalIcon,
  preview: EyeIcon,
}

function ViewSwitch({
  views,
  labels,
  className,
}: {
  views: readonly FrameView[]
  /** Show the names, and not only icons. */
  labels?: boolean
  className?: string
}) {
  const text = useText()
  const frame = useFrame()!
  return (
    <ToggleGroup
      aria-label={text.view}
      size="sm"
      spacing={0.5}
      value={[frame.view]}
      onValueChange={([view]) => {
        // Pressing the pressed one gives nothing, but a view is always chosen.
        if (view) frame.setView(view as FrameView)
      }}
      className={className}
    >
      {views.map((view) => {
        const Icon = viewIcons[view]
        return (
          <ToggleGroupItem
            key={view}
            value={view}
            aria-label={text[view]}
            title={labels ? undefined : text[view]}
            className={cn(
              "text-muted-foreground aria-pressed:text-foreground",
              labels ? "flex-1" : "px-1.5"
            )}
          >
            <Icon />
            {labels && text[view]}
          </ToggleGroupItem>
        )
      })}
    </ToggleGroup>
  )
}

/**
 * The bar at the top of the window. In Electron it can be the title bar: it
 * drags the window and keeps clear of the window's own buttons, whose place
 * comes from the `titlebar-area-*` variables of Window Controls Overlay.
 */
export function TopBar({
  onAllProjects,
  projectName,
  connection,
  status,
  engine,
  people,
  onShare,
  menu,
}: {
  /** Without it there is no button to go back. */
  onAllProjects?: () => void
  projectName?: string
  /** `ConnectionStatus`. */
  connection?: ReactNode
  /** `BuildStatus` and `BuildButton`. */
  status?: ReactNode
  /** `EnginePicker`. */
  engine?: ReactNode
  /** `Collaborators`. */
  people?: ReactNode
  /** Without it there is no share button. */
  onShare?: () => void
  /** Last in the bar, such as `ThemeMenu`. */
  menu?: ReactNode
}) {
  const text = useText()
  const frame = useFrame()
  const narrow = frame?.size === "narrow"
  return (
    <header className="shrink-0 border-b">
      <div
        className={cn(
          "flex h-[max(2.75rem,var(--titlebar-height,env(titlebar-area-height,0px)))] items-center gap-1 sm:gap-2",
          "pl-[calc(var(--titlebar-start,env(titlebar-area-x,0px))+0.5rem)]",
          "pr-[calc(var(--titlebar-end,calc(100vw_-_env(titlebar-area-x,0px)_-_env(titlebar-area-width,100vw)))+0.5rem)]",
          "[app-region:drag] [&_button]:[app-region:no-drag]"
        )}
      >
        {onAllProjects && (
          <IconButton label={text.allProjects} onClick={onAllProjects}>
            <ArrowLeftIcon />
          </IconButton>
        )}
        {frame && (
          <IconButton
            label={frame.filesOpen ? text.hideFiles : text.showFiles}
            aria-expanded={frame.filesOpen}
            onClick={frame.toggleFiles}
          >
            <PanelLeftIcon />
          </IconButton>
        )}
        <h1
          className="min-w-12 truncate px-1 text-sm font-medium"
          title={projectName}
        >
          {projectName ?? "unitex"}
        </h1>
        {connection}
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
          {status}
          {engine}
          {frame && !narrow && (
            <ViewSwitch views={["editor", "split", "preview"]} />
          )}
          {people}
          {onShare && (
            <Button
              variant="outline"
              size={narrow ? "icon-sm" : "sm"}
              aria-label={text.share}
              onClick={onShare}
            >
              <UserPlusIcon data-icon="inline-start" />
              {!narrow && text.share}
            </Button>
          )}
          {menu}
        </div>
      </div>
      {narrow && (
        <ViewSwitch
          labels
          views={["editor", "preview"]}
          className="w-full px-2 pb-1.5"
        />
      )}
    </header>
  )
}
