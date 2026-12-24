import type { ReactNode } from "react"

/**
 * For the `preview` slot of `EditorFrame`: the quiet grey desk that pages lie
 * on.
 *
 * The children fill a box that has a fixed size and does not scroll, so the
 * viewer scrolls by itself. The `controls` float over the bottom of that box. A
 * `notice` takes its height from it and does not cover pages.
 */
export function PreviewPanel({
  controls,
  notice,
  children,
}: {
  /** Page number and zoom. */
  controls?: ReactNode
  /** One of the state components with `layout="bar"`. */
  notice?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex h-full flex-col bg-muted dark:bg-background">
      <div className="shrink-0 p-2 pb-0 empty:hidden">{notice}</div>
      {/* The tile of a message's icon has the colour of the desk. */}
      <div className="relative min-h-0 flex-1 overflow-hidden [&_[data-slot=empty-icon]]:bg-card">
        {/* First, so that the keyboard gets there before all links of all pages. */}
        {controls}
        {children}
      </div>
    </div>
  )
}
