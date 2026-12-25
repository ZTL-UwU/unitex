import { Alert, AlertDescription } from "@unitex/ui/components/alert"
import { TriangleAlertIcon } from "lucide-react"
import { useEffect, useId, useRef, type ReactNode } from "react"

/** For a title that takes the focus when the row that had it is gone. */
export function useFocusIfLost(
  open: boolean,
  ...lists: (readonly unknown[])[]
) {
  const title = useRef<HTMLHeadingElement>(null)
  const count = lists.map(({ length }) => length).join()
  useEffect(() => {
    if (open && document.activeElement === document.body) title.current?.focus()
  }, [open, count])
  return title
}

/** A part of a dialog. */
export function Section({
  title,
  isTitleHidden = false,
  children,
  ref,
}: {
  title: string
  /** If the title of the dialog says it already. */
  isTitleHidden?: boolean
  children: ReactNode
  ref?: React.Ref<HTMLHeadingElement>
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3
        ref={ref}
        id={id}
        tabIndex={-1}
        className={isTitleHidden ? "sr-only" : "font-medium outline-none"}
      >
        {title}
      </h3>
      {children}
    </section>
  )
}

/** Why the last thing that someone did in a dialog did not work. */
export function Problem({ children }: { children: string | null }) {
  return (
    <div role="alert" className="empty:hidden">
      {children && (
        <Alert role="presentation">
          <TriangleAlertIcon className="text-warning!" />
          <AlertDescription>{children}</AlertDescription>
        </Alert>
      )}
    </div>
  )
}
