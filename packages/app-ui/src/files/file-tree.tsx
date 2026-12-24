import { Button } from "@unitex/ui/components/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@unitex/ui/components/context-menu"
import { cn } from "@unitex/ui/lib/utils"
import {
  ChevronRightIcon,
  EllipsisIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
} from "lucide-react"
import { type KeyboardEvent, useMemo, useRef, useState } from "react"

import { useFrame } from "../frame/frame-context.ts"
import { moveRowFocus } from "../roving-focus.ts"
import { useText } from "../text.ts"
import { FileName } from "./file-name.tsx"
import { type ProjectFile, type TreeRow, treeRows } from "./tree-rows.ts"

function iconOf(name: string) {
  if (/\.(png|jpe?g|gif|svg|webp|pdf|eps)$/i.test(name)) return ImageIcon
  if (/\.(tex|typ|bib|sty|cls|bst|txt|md)$/i.test(name)) return FileTextIcon
  return FileIcon
}

/** A file, or a folder and all that is in it. */
export type TreeItem =
  { kind: "file"; id: string; path: string } | { kind: "folder"; path: string }

/** What people can do with files, besides opening them. */
export interface FileActions {
  /** `folder` is its path, or "" for the project's root. */
  onNewFile: (folder: string) => void
  onAddFiles: (folder: string) => void
  /** Renames or moves. */
  onRename: (item: TreeItem) => void
  onDelete: (item: TreeItem) => void
  onSetMain: (id: string) => void
  /** Whether a file could be the main file. */
  canBeMain: (path: string) => boolean
}

/**
 * The project's files as a tree, with the keys of the ARIA tree pattern: arrow
 * keys move, open and close, Enter opens a file, and typing finds a name.
 *
 * With `actions`, every row has a menu: a right click, a long press, the menu
 * key or the three dots open it. F2 renames and Delete deletes.
 */
export function FileTree({
  files,
  activeId,
  mainId,
  expandedFolders,
  onExpandedFoldersChange,
  onOpen,
  actions,
}: {
  files: readonly ProjectFile[]
  /** The file in the editor. */
  activeId?: string | null
  mainId?: string | null
  /** Paths of the open folders. `foldersOf` lists those of one file. */
  expandedFolders: ReadonlySet<string>
  onExpandedFoldersChange: (folders: ReadonlySet<string>) => void
  onOpen: (id: string) => void
  actions?: FileActions
}) {
  const text = useText()
  const frame = useFrame()
  /** The row whose menu is open. Null for the space below the rows. */
  const [menuRow, setMenuRow] = useState<TreeRow | null>(null)
  const rows = useMemo(
    () => treeRows(files, expandedFolders),
    [files, expandedFolders]
  )
  const list = useRef<HTMLDivElement>(null)
  const typed = useRef({ text: "", at: 0 })

  // One row can be reached with Tab: the last focused, the active or the first.
  const [focused, setFocused] = useState<string | null>(null)
  const tabStop =
    rows.find((row) => row.path === focused) ??
    rows.find((row) => row.kind === "file" && row.id === activeId) ??
    rows[0]

  const setExpanded = (path: string, expanded: boolean) => {
    const next = new Set(expandedFolders)
    if (expanded) next.add(path)
    else next.delete(path)
    onExpandedFoldersChange(next)
  }
  const activate = (row: TreeRow) => {
    if (row.kind === "folder") return setExpanded(row.path, !row.expanded)
    onOpen(row.id)
    frame?.filePicked()
  }
  const focus = (index: number) =>
    list.current?.querySelectorAll<HTMLElement>("[data-row]")[index]?.focus()

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const index = rows.findIndex((row) => row.path === focused)
    const row = rows[index]
    if (!row || moveRowFocus(event)) return
    if (event.ctrlKey || event.metaKey || event.altKey) return

    const now = event.timeStamp
    const typing = now - typed.current.at < 700
    if (event.key === "Enter" || (event.key === " " && !typing)) {
      activate(row)
    } else if (event.key === "ArrowRight") {
      if (row.kind === "folder" && !row.expanded) setExpanded(row.path, true)
      else if (row.kind === "folder") focus(index + 1)
    } else if (event.key === "ArrowLeft") {
      if (row.kind === "folder" && row.expanded) setExpanded(row.path, false)
      else focus(rows.findLastIndex((r, i) => i < index && r.depth < row.depth))
    } else if (event.key.length === 1) {
      const search = (typing ? typed.current.text : "") + event.key
      typed.current = { text: search, at: now }
      // A first letter goes on to the next match; more letters refine it.
      const start = index + (search.length === 1 ? 1 : 0)
      const order = [...rows.keys()].map((i) => (start + i) % rows.length)
      const found = order.find((i) =>
        rows[i]!.name.toLowerCase().startsWith(search.toLowerCase())
      )
      if (found !== undefined) focus(found)
    } else if (event.key === "F2" && actions) {
      actions.onRename(row)
    } else if (event.key === "Delete" && actions) {
      actions.onDelete(row)
    } else return
    event.preventDefault()
  }

  const rowAt = (target: EventTarget) => {
    const element = (target as Element).closest<HTMLElement>("[data-row]")
    return rows.find(({ path }) => path === element?.dataset.row) ?? null
  }

  const tree = (
    <div
      ref={list}
      role="tree"
      aria-label={text.files}
      className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2"
      onKeyDown={onKeyDown}
    >
      {rows.map((row) => {
        const active = row.kind === "file" && row.id === activeId
        const Icon = iconOf(row.name)
        return (
          <div
            key={row.path}
            data-row={row.path}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-posinset={row.position}
            aria-setsize={row.siblings}
            aria-expanded={row.kind === "folder" ? row.expanded : undefined}
            aria-selected={active}
            tabIndex={row === tabStop ? 0 : -1}
            title={row.path}
            className={cn(
              "group/row flex h-7 cursor-default items-center gap-1.5 rounded-md pr-1 text-sm outline-none select-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              active && "bg-muted font-medium"
            )}
            // Deep folders keep half of the width for the name.
            style={{
              paddingLeft: `min(${row.depth * 0.75 + 0.25}rem, 50%)`,
            }}
            onFocus={() => setFocused(row.path)}
            onClick={() => activate(row)}
          >
            {row.kind === "folder" ? (
              <ChevronRightIcon
                className={cn(
                  "size-4 shrink-0 text-muted-foreground transition-transform",
                  row.expanded && "rotate-90"
                )}
              />
            ) : (
              <Icon className="size-4 shrink-0 text-muted-foreground" />
            )}
            <FileName name={row.name} />
            {row.kind === "file" && row.id === mainId && (
              <span className="ml-auto shrink-0 pr-1 pl-1 text-xs font-normal text-muted-foreground">
                {text.main}
              </span>
            )}
            {actions && (
              // For the mouse and for touch. The keyboard has the menu key.
              <Button
                variant="ghost"
                size="icon-xs"
                tabIndex={-1}
                aria-hidden
                title={text.fileActions(row.name)}
                className={cn(
                  "shrink-0 rounded-md text-muted-foreground opacity-0 group-hover/row:opacity-100 pointer-coarse:opacity-100",
                  !(row.kind === "file" && row.id === mainId) && "ml-auto"
                )}
                onClick={(event) => {
                  event.stopPropagation()
                  const { clientX, clientY } = event
                  event.currentTarget.dispatchEvent(
                    new MouseEvent("contextmenu", {
                      bubbles: true,
                      cancelable: true,
                      clientX,
                      clientY,
                    })
                  )
                }}
              >
                <EllipsisIcon />
              </Button>
            )}
          </div>
        )
      })}
    </div>
  )

  if (!actions) return tree
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={tree}
        onContextMenu={(event) => setMenuRow(rowAt(event.target))}
        onTouchStart={(event) => setMenuRow(rowAt(event.target))}
      />
      <ContextMenuContent className="min-w-52">
        <RowMenu
          row={menuRow}
          mainId={mainId}
          actions={actions}
          onOpen={activate}
        />
      </ContextMenuContent>
    </ContextMenu>
  )
}

function RowMenu({
  row,
  mainId,
  actions,
  onOpen,
}: {
  row: TreeRow | null
  mainId?: string | null
  actions: FileActions
  onOpen: (row: TreeRow) => void
}) {
  const text = useText()
  const folder = row?.kind === "folder" ? row.path : ""
  return (
    <>
      {row?.kind === "file" ? (
        <>
          <ContextMenuItem onClick={() => onOpen(row)}>
            {text.open}
          </ContextMenuItem>
          {row.id !== mainId && actions.canBeMain(row.path) && (
            <ContextMenuItem onClick={() => actions.onSetMain(row.id)}>
              {text.setAsMain}
            </ContextMenuItem>
          )}
        </>
      ) : (
        <>
          <ContextMenuItem onClick={() => actions.onNewFile(folder)}>
            {text.newFile}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => actions.onAddFiles(folder)}>
            {text.addFiles}
          </ContextMenuItem>
        </>
      )}
      {row && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => actions.onRename(row)}>
            {text.renameOrMove}
            <ContextMenuShortcut>F2</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem
            variant="destructive"
            onClick={() => actions.onDelete(row)}
          >
            {text.delete}
            <ContextMenuShortcut>Del</ContextMenuShortcut>
          </ContextMenuItem>
        </>
      )}
    </>
  )
}
