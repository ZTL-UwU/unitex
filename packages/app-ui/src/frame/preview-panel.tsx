import type { ReactNode } from "react"

/**
 * For the `preview` slot of `EditorFrame`: the desk that pages lie on. It
 * has the colour of the panel, and a thin line tells the pages apart from it.
 *
 * The children fill a box that has a fixed size and does not scroll, so the
 * viewer scrolls by itself. The `controls` are a bar at the top, beside the file
 * tabs, and a `notice` is below it. Both take their height from the box.
 */
export function PreviewPanel({
  controls,
  notice,
  children,
}: {
  /** Page number, zoom and download. */
  controls?: ReactNode
  /** One of the state components with `layout="bar"`. */
  notice?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex h-full flex-col bg-background">
      {/* First, so that the keyboard gets there before all links of all pages. */}
      {controls}
      <div className="shrink-0 p-2 pb-0 empty:hidden">{notice}</div>
      <div className="relative min-h-0 flex-1 overflow-hidden dark:[&_[data-slot=empty-icon]]:bg-card">
        {children}
      </div>
    </div>
  )
}
