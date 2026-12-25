import { Button } from "@unitex/ui/components/button"
import { cn } from "@unitex/ui/lib/utils"
import {
  ArrowLeftIcon,
  EyeIcon,
  FileTextIcon,
  PanelLeftIcon,
  UserPlusIcon,
} from "lucide-react"
import type { ReactNode } from "react"

import { IconButton } from "../icon-button.tsx"
import { Segmented } from "../segmented.tsx"
import { useText } from "../text.ts"
import { type FrameView, useFrame } from "./frame-context.ts"
import { MenuBar, MenuButton } from "./menu-bar.tsx"
import { type AppCommands, type FileCommands, useMenus } from "./menus.ts"
import { useFrameSize } from "./use-frame-size.ts"

const side = "flex items-center gap-1 max-[22.5rem]:gap-0.5 sm:gap-2"

/**
 * The bar at the top of the window. In Electron it can be the title bar: it
 * drags the window and keeps clear of the window's own buttons, whose place
 * comes from the `titlebar-area-*` variables of Window Controls Overlay.
 */
export function TopBar({
  onAllProjects,
  projectName,
  place,
  badge,
  status,
  build,
  engine,
  people,
  onShare,
  account,
  app,
  file,
}: {
  /** Without it there is no button to go back. */
  onAllProjects?: () => void
  projectName?: string
  /** Where the project is, for people who have several places. */
  place?: string
  /** `ReadOnlyBadge`. */
  badge?: ReactNode
  /**
   * What goes on now, such as `ConnectionStatus`. It comes and goes, so it is
   * where that moves nothing else.
   */
  status?: ReactNode
  /** `BuildButton`. */
  build?: ReactNode
  /** `EnginePicker`. */
  engine?: ReactNode
  /** `Collaborators`. */
  people?: ReactNode
  /** Without it there is no share button. */
  onShare?: () => void
  /** `AccountMenu`. */
  account?: ReactNode
  /** For the menus. */
  app: AppCommands
  /** With it there is a menu for the open project. */
  file?: FileCommands
}) {
  const text = useText()
  const frame = useFrame()
  const narrow = useFrameSize() === "narrow"
  const menus = useMenus({ app, file })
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
          // The name is in the middle of the window for as long as both sides
          // leave it there. After that it gets what is left between them.
          "grid h-[max(2.75rem,var(--titlebar-height,env(titlebar-area-height,0px)))] grid-cols-[minmax(max-content,1fr)_minmax(0,max-content)_minmax(max-content,1fr)] items-center",
          "[app-region:drag] [&_button]:[app-region:no-drag]"
        )}
      >
        <div
          className={cn(
            side,
            "pl-[calc(var(--titlebar-start,env(titlebar-area-x,0px))+0.5rem)]"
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
          {projectName === undefined && (
            <h1 className="px-1 text-sm font-medium">unitex</h1>
          )}
          {!narrow && <MenuBar menus={menus} />}
          {!narrow && status}
        </div>
        <div className={cn(side, "min-w-0 px-1 sm:px-3 lg:px-4")}>
          {projectName !== undefined && (
            <h1
              className="min-w-0 truncate text-sm font-medium"
              title={projectName}
            >
              {projectName}
            </h1>
          )}
          {!narrow && place && (
            <span
              className="min-w-0 shrink-[3] truncate text-xs text-muted-foreground"
              title={place}
            >
              {place}
            </span>
          )}
          {badge}
        </div>
        <div
          className={cn(
            side,
            "justify-end pr-[calc(var(--titlebar-end,calc(100vw_-_env(titlebar-area-x,0px)_-_env(titlebar-area-width,100vw)))+0.5rem)]"
          )}
        >
          {narrow && status}
          {build}
          {engine}
          {!narrow && people}
          {!narrow && share}
          {account}
          {narrow && <MenuButton menus={menus} />}
        </div>
      </div>
      {narrow && frame && (
        <div className="flex items-center gap-2 px-2 pb-2">
          <Segmented
            aria-label={text.view}
            segments={[
              { value: "editor", label: text.editor, icon: <FileTextIcon /> },
              { value: "preview", label: text.preview, icon: <EyeIcon /> },
            ]}
            value={frame.view}
            onChange={(view: FrameView) => frame.setView(view)}
            // The smallest phones have no room for the icons beside people.
            className="flex-1 max-[22.5rem]:[&_svg]:hidden"
          />
          {people}
          {share}
        </div>
      )}
    </header>
  )
}
