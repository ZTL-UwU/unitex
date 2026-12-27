import {
  type DragEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react"

import type { FileActions, TreeItem } from "./file-tree.tsx"
import { folderAt, movedPath } from "./tree-drop.ts"
import { foldersOf, type ProjectFile, type TreeRow } from "./tree-rows.ts"

/** Browsers show the type to every page, and the content only to a drop. */
const ROW = "application/x-unitex-row"
const OPENS_AFTER = 500

/**
 * Drags rows of the tree into folders, and files from the computer too. Without
 * `actions`, nothing can be dragged or dropped.
 */
export function useTreeDrop({
  files,
  rowAt,
  expandedFolders,
  onExpandedFoldersChange,
  actions,
  onMoved,
}: {
  files: readonly ProjectFile[]
  rowAt: (target: EventTarget) => TreeRow | null
  expandedFolders: ReadonlySet<string>
  onExpandedFoldersChange: (folders: ReadonlySet<string>) => void
  actions?: FileActions
  onMoved: (path: string) => void
}) {
  /** Where a drop would land now: a folder, or "" for the root. */
  const [folder, setFolder] = useState<string | null>(null)
  /** The closed folder under the pointer. */
  const [closed, setClosed] = useState<string | null>(null)
  const dragged = useRef<TreeItem | null>(null)
  /** What the pointer entered last. */
  const entered = useRef<EventTarget | null>(null)
  const opened = useRef<string[]>([])
  const isTouch = useRef(false)

  const open = useEffectEvent((path: string) => {
    opened.current.push(path)
    onExpandedFoldersChange(new Set([...expandedFolders, path]))
  })
  useEffect(() => {
    if (closed === null) return
    const timer = setTimeout(() => open(closed), OPENS_AFTER)
    return () => clearTimeout(timer)
  }, [closed])

  /** Closes what opened on the way, except around the folder of the drop. */
  const end = (landed: string | null) => {
    setFolder(null)
    setClosed(null)
    const kept = landed === null ? [] : foldersOf(`${landed}/`)
    const closing = opened.current.filter((path) => !kept.includes(path))
    opened.current = []
    if (closing.length === 0) return
    onExpandedFoldersChange(
      new Set([...expandedFolders].filter((path) => !closing.includes(path)))
    )
  }

  /** Someone else can move or delete the file meanwhile. */
  const draggedItem = (): TreeItem | null => {
    const item = dragged.current
    if (item?.kind !== "file") return item
    const file = files.find(({ id }) => id === item.id)
    return file ? { ...item, path: file.path } : null
  }

  /** What a drop here would do, or null if it may not. */
  const dropAt = ({ target, dataTransfer }: DragEvent) => {
    if (!actions) return null
    const row = rowAt(target)
    const folder = folderAt(row)
    if (dataTransfer.types.includes("Files")) {
      return { row, folder, effect: "copy", item: null } as const
    }
    const item = dataTransfer.types.includes(ROW) ? draggedItem() : null
    const path = item && movedPath(item, folder)
    return item && path !== null
      ? ({ row, folder, effect: "move", item, path } as const)
      : null
  }

  const onDragOver = (event: DragEvent) => {
    const drop = dropAt(event)
    setFolder(drop && drop.folder)
    const { row } = drop ?? {}
    setClosed(row?.kind === "folder" && !row.expanded ? row.path : null)
    if (!drop) return
    event.preventDefault()
    event.dataTransfer.dropEffect = drop.effect
  }

  return {
    folder,
    tree: {
      onDragEnter: (event: DragEvent) => {
        entered.current = event.target
        onDragOver(event)
      },
      onDragOver,
      onDragLeave: ({ target }: DragEvent) => {
        // The next element is entered before this one is left.
        if (target === entered.current) end(null)
      },
      onDrop: (event: DragEvent) => {
        const drop = dropAt(event)
        end(drop && drop.folder)
        if (!drop) return
        event.preventDefault()
        if (!drop.item) {
          actions?.onDropFiles(drop.folder, event.dataTransfer)
        } else if (actions?.onMove(drop.item, drop.path)) onMoved(drop.path)
      },
    },
    row: (row: TreeRow) =>
      actions && {
        draggable: true,
        onPointerDown: ({ pointerType }: { pointerType: string }) => {
          isTouch.current = pointerType === "touch"
        },
        onDragStart: (event: DragEvent) => {
          // A long press opens the menu.
          if (isTouch.current) return event.preventDefault()
          dragged.current = row
          event.dataTransfer.setData(ROW, "")
          event.dataTransfer.effectAllowed = "move"
        },
        onDragEnd: () => {
          dragged.current = null
          end(null)
        },
      },
  }
}
