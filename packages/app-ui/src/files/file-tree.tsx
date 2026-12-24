import { cn } from "@unitex/ui/lib/utils"
import {
  ChevronRightIcon,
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

/**
 * The project's files as a tree, with the keys of the ARIA tree pattern: arrow
 * keys move, open and close, Enter opens a file, and typing finds a name.
 */
export function FileTree({
  files,
  activeId,
  mainId,
  expandedFolders,
  onExpandedFoldersChange,
  onOpen,
}: {
  files: readonly ProjectFile[]
  /** The file in the editor. */
  activeId?: string | null
  mainId?: string | null
  /** Paths of the open folders. `foldersOf` lists those of one file. */
  expandedFolders: ReadonlySet<string>
  onExpandedFoldersChange: (folders: ReadonlySet<string>) => void
  onOpen: (id: string) => void
}) {
  const text = useText()
  const frame = useFrame()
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
    } else return
    event.preventDefault()
  }

  return (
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
            data-row
            role="treeitem"
            aria-level={row.depth + 1}
            aria-posinset={row.position}
            aria-setsize={row.siblings}
            aria-expanded={row.kind === "folder" ? row.expanded : undefined}
            aria-selected={active}
            tabIndex={row === tabStop ? 0 : -1}
            title={row.path}
            className={cn(
              "flex h-7 cursor-default items-center gap-1.5 rounded-md pr-2 text-sm outline-none select-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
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
              <span className="ml-auto shrink-0 pl-1 text-xs font-normal text-muted-foreground">
                {text.main}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}
