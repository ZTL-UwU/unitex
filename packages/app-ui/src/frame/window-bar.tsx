import { cn } from "@unitex/ui/lib/utils"
import type { ReactNode } from "react"

const side = "flex items-center gap-1 max-[22.5rem]:gap-0.5 sm:gap-2"

/**
 * The first row of the window. In Electron it can be the title bar: it drags
 * the window and keeps clear of the window's own buttons, whose place comes
 * from the `titlebar-area-*` variables of Window Controls Overlay.
 */
export function WindowBar({
  start,
  middle,
  end,
  children,
}: {
  start: ReactNode
  /** The name of the project, and what belongs to it. */
  middle: ReactNode
  end: ReactNode
  /** Further rows. */
  children?: ReactNode
}) {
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
          {start}
        </div>
        <div className={cn(side, "min-w-0 px-1 sm:px-3 lg:px-4")}>{middle}</div>
        <div
          className={cn(
            side,
            "justify-end pr-[calc(var(--titlebar-end,calc(100vw_-_env(titlebar-area-x,0px)_-_env(titlebar-area-width,100vw)))+0.5rem)]"
          )}
        >
          {end}
        </div>
      </div>
      {children}
    </header>
  )
}
