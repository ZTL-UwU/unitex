import { Button } from "@unitex/ui/components/button"
import { ButtonGroup } from "@unitex/ui/components/button-group"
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
import { WindowBar } from "./window-bar.tsx"

/** The bar at the top of the window. */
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
  history,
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
  /** `HistoryButton`. */
  history?: ReactNode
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
    <WindowBar
      start={
        <>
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
        </>
      }
      middle={
        <>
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
        </>
      }
      end={
        <>
          {narrow && status}
          {(build || engine) && (
            <ButtonGroup aria-label={text.build}>
              {build}
              {engine}
            </ButtonGroup>
          )}
          {!narrow && people}
          {!narrow && share}
          {!narrow && history}
          {account}
          {narrow && <MenuButton menus={menus} />}
        </>
      }
    >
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
          {history}
        </div>
      )}
    </WindowBar>
  )
}
