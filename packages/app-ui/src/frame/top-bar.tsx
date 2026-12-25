import { Button } from "@unitex/ui/components/button"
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
import { Segmented } from "../segmented.tsx"
import { useText } from "../text.ts"
import { type FrameView, useFrame } from "./frame-context.ts"

const viewIcons = {
  editor: FileTextIcon,
  split: SquareSplitHorizontalIcon,
  preview: EyeIcon,
}

function ViewSwitch({
  views,
  iconsOnly,
  className,
}: {
  views: readonly FrameView[]
  iconsOnly?: boolean
  className?: string
}) {
  const text = useText()
  const frame = useFrame()!
  return (
    <Segmented
      aria-label={text.view}
      segments={views.map((view) => {
        const Icon = viewIcons[view]
        return { value: view, label: text[view], icon: <Icon /> }
      })}
      value={frame.view}
      onChange={frame.setView}
      iconsOnly={iconsOnly}
      className={className}
    />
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
  download,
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
  /** What the project is made for: the button that gives the PDF. */
  download?: ReactNode
  /** Last in the bar, such as `ThemeMenu`. */
  menu?: ReactNode
}) {
  const text = useText()
  const frame = useFrame()
  const narrow = frame?.size === "narrow"
  const share = onShare && (
    <Button
      variant="outline"
      size={narrow ? "icon-sm" : "sm"}
      aria-label={text.share}
      onClick={onShare}
    >
      <UserPlusIcon data-icon="inline-start" />
      {!narrow && <span className="max-lg:hidden">{text.share}</span>}
    </Button>
  )
  return (
    <header className="shrink-0 on-window">
      <div
        className={cn(
          "flex h-[max(2.75rem,var(--titlebar-height,env(titlebar-area-height,0px)))] items-center gap-1 max-[22.5rem]:gap-0.5 sm:gap-2",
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
          // On a phone, the buttons and signs need the space more.
          className="min-w-0 truncate px-1 text-sm font-medium sm:min-w-12"
          title={projectName}
        >
          {projectName ?? "unitex"}
        </h1>
        {connection}
        <div className="ml-auto flex shrink-0 items-center gap-1 max-[22.5rem]:gap-0.5 sm:gap-2">
          {status}
          {engine}
          {frame && !narrow && (
            <ViewSwitch
              iconsOnly
              views={["editor", "split", "preview"]}
              className="h-7 p-0.5"
            />
          )}
          {!narrow && people}
          {!narrow && share}
          {!narrow && download}
          {/* No gap between them: they have no edges to keep apart. */}
          <div className="flex">{menu}</div>
        </div>
      </div>
      {narrow && (
        <div className="flex items-center gap-2 px-2 pb-2">
          <ViewSwitch
            views={["editor", "preview"]}
            // The smallest phones have no room for the icons beside people.
            className="flex-1 max-[22.5rem]:[&_svg]:hidden"
          />
          {people}
          {share}
          {download}
        </div>
      )}
    </header>
  )
}
