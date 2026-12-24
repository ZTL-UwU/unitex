import type { ReactNode } from "react"

/** The title row of a panel, as high as the file tabs. Children go right. */
export function PanelHeader({
  title,
  children,
}: {
  title: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-0.5 pr-1.5 pl-3">
      <h2 className="mr-auto truncate text-sm font-medium">{title}</h2>
      {children}
    </div>
  )
}
