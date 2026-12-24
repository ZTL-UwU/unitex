import { Button } from "@unitex/ui/components/button"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@unitex/ui/components/tabs"
import { cn } from "@unitex/ui/lib/utils"
import { XIcon } from "lucide-react"
import { type ReactNode, useEffect, useRef } from "react"

import { useText } from "../text.ts"
import { baseName, FileName } from "./file-name.tsx"
import type { ProjectFile } from "./tree-rows.ts"

/** `intro.tex`, or `intro.tex  chapters` if another open file is called so. */
function folderIfNeeded(file: ProjectFile, files: readonly ProjectFile[]) {
  const name = baseName(file.path)
  const twin = files.some((f) => f !== file && baseName(f.path) === name)
  return twin ? file.path.slice(0, -name.length - 1) || "/" : null
}

/**
 * The open files as tabs, and the editor below them. For the `editor` slot of
 * `EditorFrame`.
 *
 * The children fill a box that has a fixed size and does not scroll. They stay
 * mounted when the tab changes, so one editor can serve all files. The editor
 * scrolls by itself. With no open files, only `empty` is shown.
 *
 * Arrow keys move between tabs, Enter opens one, and Delete closes it.
 */
export function FileTabs({
  files,
  activeId,
  onActiveChange,
  onClose,
  empty,
  children,
}: {
  files: readonly ProjectFile[]
  activeId: string | null
  onActiveChange: (id: string) => void
  onClose: (id: string) => void
  empty: ReactNode
  children: ReactNode
}) {
  const text = useText()
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    list.current
      ?.querySelector("[data-active]")
      ?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [activeId, files.length])

  if (files.length === 0) return empty

  const closeWithKey = (id: string) => {
    const index = files.findIndex((file) => file.id === id)
    const next = files[index + 1] ?? files[index - 1]
    onClose(id)
    if (next) {
      list.current
        ?.querySelector<HTMLElement>(`[data-file="${CSS.escape(next.id)}"]`)
        ?.focus()
    }
  }

  return (
    <Tabs
      value={activeId}
      onValueChange={(id) => onActiveChange(id as string)}
      className="h-full gap-0"
    >
      <TabsList
        ref={list}
        variant="line"
        aria-label={text.openFiles}
        // As high as `PanelHeader`, and a line.
        className="no-scrollbar h-[calc(2.25rem+1px)]! w-full shrink-0 scroll-fade-x scroll-px-10 justify-start gap-1 overflow-x-auto overflow-y-hidden border-b px-1 py-0"
        // A plain mouse wheel only scrolls up and down.
        onWheel={(event) => {
          if (!event.shiftKey) event.currentTarget.scrollLeft += event.deltaY
        }}
      >
        {files.map((file) => {
          const active = file.id === activeId
          const name = baseName(file.path)
          const folder = folderIfNeeded(file, files)
          return (
            <div
              key={file.id}
              role="presentation"
              className="group/tab relative h-7 shrink-0"
            >
              <TabsTrigger
                value={file.id}
                data-file={file.id}
                aria-keyshortcuts="Delete"
                title={file.path}
                className="h-full max-w-56 rounded-lg pr-7 pl-2.5 text-muted-foreground after:hidden hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset data-active:bg-muted!"
                onKeyDown={(event) => {
                  if (event.key !== "Delete") return
                  event.preventDefault()
                  closeWithKey(file.id)
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) onClose(file.id)
                }}
              >
                <FileName name={name} />
                {folder && (
                  <span className="truncate text-xs text-muted-foreground">
                    {folder}
                  </span>
                )}
              </TabsTrigger>
              {/* For the mouse only: a tab may not contain a second control,
                  and the keyboard has Delete. */}
              <Button
                variant="ghost"
                size="icon-xs"
                tabIndex={-1}
                aria-hidden
                title={text.closeFile(name)}
                className={cn(
                  "absolute top-1 right-1 size-5 rounded-md text-muted-foreground hover:bg-foreground/10 dark:hover:bg-foreground/15",
                  !active && "opacity-0 group-hover/tab:opacity-100"
                )}
                onClick={() => onClose(file.id)}
              >
                <XIcon />
              </Button>
            </div>
          )
        })}
      </TabsList>
      <TabsContent
        value={activeId}
        tabIndex={-1}
        className="relative min-h-0 overflow-hidden"
      >
        {children}
      </TabsContent>
    </Tabs>
  )
}
