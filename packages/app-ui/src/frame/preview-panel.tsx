import type { ReactNode } from "react"

import { useText } from "../text.ts"
import { PanelHeader } from "./panel-header.tsx"

/**
 * For the `preview` slot of `EditorFrame`.
 *
 * The children fill the rest of the panel: a box that has a fixed size, does
 * not scroll and is the grey desk that pages lie on. The viewer scrolls by
 * itself. A `notice` takes its height from that box and does not cover pages.
 */
export function PreviewPanel({
  toolbar,
  notice,
  children,
}: {
  /** Page number, zoom and export, on the right of the title row. */
  toolbar?: ReactNode
  /** One of the state components with `layout="bar"`. */
  notice?: ReactNode
  children: ReactNode
}) {
  const text = useText()
  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b">
        <PanelHeader title={text.preview}>{toolbar}</PanelHeader>
      </div>
      {notice}
      <div className="relative min-h-0 flex-1 overflow-hidden bg-muted dark:bg-sidebar">
        {children}
      </div>
    </div>
  )
}
