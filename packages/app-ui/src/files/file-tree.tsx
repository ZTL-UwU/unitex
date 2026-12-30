import { Badge } from "@unitex/ui/components/badge"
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
  FileBracesIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
} from "lucide-react"
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react"

import { useFrame } from "../frame/frame-context.ts"
import { moveRowFocus } from "../roving-focus.ts"
import { useText } from "../text.ts"
import { baseName, FileName } from "./file-name.tsx"
import { NameInput, type Naming } from "./name-input.tsx"
import { PeopleDots } from "../people/people-dots.tsx"
import type { Person } from "../people/collaborators.tsx"
import { folderAt, isWithin } from "./tree-drop.ts"
import {
  foldersOf,
  type NewRow,
  type ProjectFile,
  type TreeRow,
  treeRows,
} from "./tree-rows.ts"
import { useTreeDrop } from "./use-tree-drop.ts"

/** Each kind has its own shape, and a quiet tint that finds it faster. */
const kinds = [
  [/\.(tex|typ)$/i, FileTextIcon, "text-kind-document"],
  [
    /\.(png|jpe?g|gif|svg|webp|avif|bmp|pdf|eps)$/i,
    ImageIcon,
    "text-kind-image",
  ],
  [/\.(bib|csv|tsv|json|ya?ml|toml|xml)$/i, FileBracesIcon, "text-kind-data"],
  [/\.(sty|cls|bst|bbx|cbx|txt|md)$/i, FileTextIcon, "text-muted-foreground"],
] as const

/** For a file with this name. */
export function KindIcon({ name }: { name: string }) {
  const [, Icon, color] = kinds.find(([pattern]) => pattern.test(name)) ?? [
    null,
    FileIcon,
    "text-muted-foreground",
  ]
  return <Icon className={cn("size-4 shrink-0", color)} />
}

function FolderIcon({ expanded }: { expanded: boolean }) {
  return (
    <ChevronRightIcon
      className={cn(
        "size-4 shrink-0 text-muted-foreground transition-transform",
        expanded && "rotate-90"
      )}
    />
  )
}

/** A file, or a folder and all that is in it. */
export type TreeItem =
  { kind: "file"; id: string; path: string } | { kind: "folder"; path: string }

/** What people can do with files, besides opening them. */
export interface FileActions {
  /**
   * Asks for its name with `naming`. `folder` is its path, or "" for the
   * project's root.
   */
  onNewFile: (folder: string) => void
  onAddFiles: (folder: string) => void
  /** Adds what was dropped. Reads it before it returns. */
  onDropFiles: (folder: string, data: DataTransfer) => void
  /** Renames or moves, and asks with `naming` too. */
  onRename: (item: TreeItem) => void
  /** The same without asking. Returns whether it moved. */
  onMove: (item: TreeItem, path: string) => boolean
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
 * key or the three dots open it. F2 renames and Delete deletes. Rows can be
 * dragged into folders, and files from the computer too.
 */
export function FileTree({
  files,
  activeId,
  mainId,
  people = [],
  expandedFolders,
  onExpandedFoldersChange,
  onOpen,
  onSelect,
  naming = null,
  actions,
}: {
  files: readonly ProjectFile[]
  /** The file in the editor. */
  activeId?: string | null
  mainId?: string | null
  /** The others, who get a dot at the file that they are in. */
  people?: readonly Person[]
  /** Paths of the open folders. `foldersOf` lists those of one file. */
  expandedFolders: ReadonlySet<string>
  onExpandedFoldersChange: (folders: ReadonlySet<string>) => void
  onOpen: (id: string) => void
  /** The focus is on this row now. */
  onSelect?: (item: TreeItem) => void
  /** What gets a name now, in a row of the tree. */
  naming?: Naming | null
  actions?: FileActions
}) {
  const text = useText()
  const frame = useFrame()
  /** The row whose menu is open. Null for the space below the rows. */
  const [menuRow, setMenuRow] = useState<TreeRow | null>(null)
  const newIn = naming?.kind === "new" ? naming.folder : null
  const renamed =
    naming?.kind === "file"
      ? files.find(({ id }) => id === naming.id)?.path
      : naming?.kind === "folder"
        ? naming.path
        : undefined
  const shown = useMemo(() => {
    // Someone else can move it into a closed folder meanwhile.
    const open = renamed && new Set([...expandedFolders, ...foldersOf(renamed)])
    return treeRows(files, open || expandedFolders, newIn)
  }, [files, expandedFolders, newIn, renamed])
  /** Those of files and folders. */
  const rows = useMemo(
    () => shown.filter((row): row is TreeRow => row.kind !== "new"),
    [shown]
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
    list.current
      ?.querySelector<HTMLElement>(
        `[data-row="${CSS.escape(rows[index]?.path ?? "")}"]`
      )
      ?.focus()

  /** The focus goes from the input to a row, or along with a row that moves. */
  const comesBack = useRef(false)
  useEffect(() => {
    if (naming || !comesBack.current) return
    comesBack.current = false
    const row = list.current?.querySelector<HTMLElement>(
      '[data-row][tabindex="0"]'
    )
    // An empty tree has none, but is in something that can have the focus.
    const around = list.current?.closest<HTMLElement>('[tabindex="-1"]')
    ;(row ?? around)?.focus()
  }, [naming, files])

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target instanceof HTMLInputElement) return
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
    // Firefox can say that a drag is over the text itself.
    const over =
      target instanceof Element ? target : (target as Node).parentElement
    const element = over?.closest<HTMLElement>("[data-row]")
    return rows.find(({ path }) => path === element?.dataset.row) ?? null
  }

  const drop = useTreeDrop({
    rowAt,
    expandedFolders,
    onExpandedFoldersChange,
    actions,
    onMoved: (path) => {
      comesBack.current = true
      setFocused(path)
    },
  })

  // Deep folders keep half of the width for the name.
  const indent = (depth: number) => ({
    paddingLeft: `min(${depth * 0.875 + 0.5}rem, 50%)`,
  })
  const isNamed = (row: TreeRow | NewRow) =>
    naming?.kind === "file"
      ? row.kind === "file" && row.id === naming.id
      : naming?.kind === "folder"
        ? row.kind === "folder" && row.path === naming.path
        : row.kind === "new"

  const tree = (
    <div
      ref={list}
      role="tree"
      aria-label={text.files}
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto rounded-xl px-2 pb-2",
        drop.folder === "" && "bg-sidebar-accent"
      )}
      onKeyDown={onKeyDown}
      {...drop.tree}
    >
      {shown.map((row) => {
        if (naming && isNamed(row)) {
          return (
            <NameInput
              // A file that someone else moves meanwhile keeps its input.
              key={`naming ${naming.kind === "file" ? naming.id : row.path}`}
              naming={naming}
              row={row}
              style={indent(row.depth)}
              icon={(name) =>
                row.kind === "folder" ? (
                  <FolderIcon expanded={row.expanded} />
                ) : (
                  <KindIcon name={baseName(name)} />
                )
              }
              onEnd={(path) => {
                // Someone who made a file writes in it now.
                comesBack.current = path === null || naming.kind !== "new"
                if (path !== null) setFocused(path)
              }}
            />
          )
        }
        if (row.kind === "new") return null
        const active = row.kind === "file" && row.id === activeId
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
              "group/row flex h-8 shrink-0 cursor-default items-center gap-2 rounded-lg pr-1 text-sm ring-sidebar-ring outline-none select-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-inset pointer-coarse:h-10",
              active &&
                "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
              drop.folder &&
                isWithin(row.path, drop.folder) &&
                "bg-sidebar-accent",
              drop.folder === row.path && "ring-2 ring-inset"
            )}
            style={indent(row.depth)}
            onFocus={() => {
              setFocused(row.path)
              onSelect?.(row)
            }}
            onClick={() => activate(row)}
            {...drop.row(row)}
          >
            {row.kind === "folder" ? (
              <FolderIcon expanded={row.expanded} />
            ) : (
              <KindIcon name={row.name} />
            )}
            <FileName name={row.name} />
            {row.kind === "file" && (
              <PeopleDots
                people={people.filter(({ file }) => file?.id === row.id)}
              />
            )}
            {row.kind === "file" && row.id === mainId && (
              <Badge
                variant="outline"
                className="ml-auto bg-background text-muted-foreground dark:bg-transparent"
              >
                {text.main}
              </Badge>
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
                  "-ml-1 shrink-0 text-muted-foreground opacity-0 group-hover/row:opacity-100 pointer-coarse:opacity-100",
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

  // Always there, so that a name being typed outlives the right to edit.
  return (
    <ContextMenu disabled={!actions}>
      <ContextMenuTrigger
        render={tree}
        onContextMenu={(event) => setMenuRow(rowAt(event.target))}
        onTouchStart={(event) => setMenuRow(rowAt(event.target))}
      />
      <ContextMenuContent className="min-w-52">
        {actions && (
          <RowMenu
            row={menuRow}
            mainId={mainId}
            actions={actions}
            onOpen={activate}
          />
        )}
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
  const folder = folderAt(row)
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
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => actions.onNewFile(folder)}>
            {text.newFile}
          </ContextMenuItem>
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
