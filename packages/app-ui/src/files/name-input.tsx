import { FieldError } from "@unitex/ui/components/field"
import { Input } from "@unitex/ui/components/input"
import {
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react"

import type { Refusal } from "../dialogs/text-dialog.tsx"
import { useText } from "../text.ts"
import { selectName } from "./file-name.tsx"
import type { TreeItem } from "./file-tree.tsx"
import type { NewRow, TreeRow } from "./tree-rows.ts"

/** What gets a name: a new file in a folder, or something that has one. */
export type NamedItem = { kind: "new"; folder: string } | TreeItem

export type Naming = NamedItem & {
  /** Why it cannot have this path, or null if it can. Called while typing. */
  check: (path: string) => Refusal
  /**
   * Creates or renames it, and ends the naming unless it is refused. `open` is
   * whether the person goes on with a new file, and not with something else.
   */
  submit: (path: string, open: boolean) => Refusal
  cancel: () => void
}

/**
 * The row of the tree that takes a name. Enter uses it and Escape does not.
 * Going elsewhere uses it if it is a valid one.
 */
export function NameInput({
  naming,
  row,
  style,
  icon,
  onEnd,
}: {
  naming: Naming
  row: TreeRow | NewRow
  style: CSSProperties
  icon: (name: string) => ReactNode
  /** A key ended it. Null if the name was not used. */
  onEnd: (path: string | null) => void
}) {
  const text = useText()
  const id = useId()
  const isNew = naming.kind === "new"
  const [initial] = useState(isNew ? "" : naming.path)
  const [value, setValue] = useState(initial)
  /** Of the last try. */
  const [refusal, setRefusal] = useState<Refusal>(null)
  const isSelected = useRef(false)
  /** Using the name moves the focus, which would use it once more. */
  const isDone = useRef(false)
  const message = useRef<HTMLDivElement>(null)
  /** Until the button of the mouse is up. */
  const released = useRef<AbortController>(null)
  useEffect(() => () => released.current?.abort(), [])

  const name = value.trim()
  const path = isNew && naming.folder ? `${naming.folder}/${name}` : name
  // After a dot or a slash, there is more to come.
  const isUnfinished = value === initial || /[./]$/.test(name)
  const problem = refusal ?? (isUnfinished ? null : naming.check(path))
  useEffect(() => {
    if (problem) message.current?.scrollIntoView({ block: "nearest" })
  }, [problem])

  const submit = (open: boolean) => {
    isDone.current = true
    const refusal = naming.check(path) ?? naming.submit(path, open)
    if (refusal !== null) isDone.current = false
    setRefusal(refusal)
    return refusal === null
  }
  const cancel = () => {
    isDone.current = true
    naming.cancel()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    // With an input method, these keys are about its own list.
    if (event.nativeEvent.isComposing || event.repeat) return
    if (event.key === "Enter") {
      if (submit(true)) onEnd(path.normalize("NFC"))
    } else if (event.key === "Escape") {
      cancel()
      onEnd(null)
    } else return
    event.preventDefault()
    // Escape would also close the sheet around the files.
    event.stopPropagation()
  }

  const onBlur = ({ target, relatedTarget }: FocusEvent) => {
    // Only the window lost the focus.
    if (target === document.activeElement) return
    const leave = () => {
      if (isDone.current) return
      if (naming.check(path) === null) submit(false)
      else cancel()
    }
    // The row that someone presses stays under the pointer until the click.
    const tree = target.closest('[role="tree"]')
    if (relatedTarget?.matches(":active") && tree?.contains(relatedTarget)) {
      // Dragging the row ends without a `mouseup`, and only the row itself hears
      // of it if it moved.
      const { signal } = (released.current = new AbortController())
      const onRelease = () => {
        released.current?.abort()
        setTimeout(leave)
      }
      addEventListener("mouseup", onRelease, { signal })
      relatedTarget.addEventListener("dragend", onRelease, { signal })
    } else leave()
  }

  return (
    <div
      role="treeitem"
      aria-level={row.depth + 1}
      aria-posinset={row.position}
      aria-setsize={row.siblings}
      aria-selected={false}
      className="relative flex h-8 shrink-0 items-center gap-1 pr-1 text-sm pointer-coarse:h-10"
      style={style}
      // The input has the browser's own menu.
      onContextMenu={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
      }}
    >
      {icon(name)}
      <Input
        value={value}
        autoFocus
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        enterKeyHint="done"
        aria-label={isNew ? text.newFile : text.renameOrMove}
        aria-invalid={problem !== null}
        aria-describedby={problem ? id : undefined}
        className="h-7 px-2 select-text pointer-coarse:h-9"
        onFocus={(event) => {
          // Later, it would move the caret of someone who comes back to it.
          if (!isSelected.current) selectName(event.target)
          isSelected.current = true
        }}
        onChange={(event) => {
          setValue(event.target.value)
          setRefusal(null)
        }}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      />
      {problem && (
        // Over the rows below, so that they stay where they are.
        <FieldError
          ref={message}
          id={id}
          className="absolute inset-x-0 top-full z-10 mt-1 rounded-xl bg-popover px-3 py-2 text-xs shadow-lg ring-1 ring-destructive/40"
        >
          {problem}
        </FieldError>
      )}
    </div>
  )
}
