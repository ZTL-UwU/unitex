import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@unitex/ui/components/alert"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@unitex/ui/components/empty"
import { XIcon } from "lucide-react"
import type { ReactNode } from "react"

import { IconButton } from "../icon-button.tsx"
import { useText } from "../text.ts"

/**
 * - `fill`: takes the place of content that is not there.
 * - `bar`: an alert above content that is, such as the last good preview. What
 *   holds it gives it a margin.
 */
export type MessageLayout = "fill" | "bar"

/** What happened, what to do about it, and buttons that do it. */
export function Message({
  layout = "fill",
  icon,
  title,
  detail,
  children,
  actions,
  onClose,
}: {
  layout?: MessageLayout
  icon?: ReactNode
  title: string
  detail?: ReactNode
  children?: ReactNode
  actions?: ReactNode
  /** Lets people close a bar. */
  onClose?: () => void
}) {
  const text = useText()
  if (layout === "bar") {
    const more = detail || children
    const buttons = actions && (
      <div className="flex flex-wrap gap-2">{actions}</div>
    )
    return (
      <Alert
        role="status"
        className="shrink-0 rounded-xl px-3 py-2 *:[svg]:translate-y-1"
      >
        {icon}
        <div className="flex items-start gap-x-3">
          <div className="flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
            <AlertTitle className="mr-auto min-w-0 wrap-anywhere">
              {title}
            </AlertTitle>
            {!more && buttons}
          </div>
          {onClose && (
            <IconButton
              label={text.close}
              size="icon-xs"
              className="-mr-1"
              onClick={onClose}
            >
              <XIcon />
            </IconButton>
          )}
        </div>
        {more && (
          <div className="col-start-2 row-start-2 flex flex-col gap-2">
            {detail && (
              <AlertDescription className="wrap-anywhere">
                {detail}
              </AlertDescription>
            )}
            {children}
            {buttons}
          </div>
        )}
      </Alert>
    )
  }
  return (
    <div className="flex size-full overflow-y-auto">
      <Empty className="m-auto h-fit flex-none p-6">
        <EmptyHeader>
          {icon && <EmptyMedia variant="icon">{icon}</EmptyMedia>}
          <EmptyTitle className="wrap-anywhere">{title}</EmptyTitle>
          {detail && (
            <EmptyDescription className="wrap-anywhere">
              {detail}
            </EmptyDescription>
          )}
        </EmptyHeader>
        {(children || actions) && (
          <EmptyContent>
            {children}
            {actions && (
              <div className="flex flex-wrap justify-center gap-2">
                {actions}
              </div>
            )}
          </EmptyContent>
        )}
      </Empty>
    </div>
  )
}
