import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@unitex/ui/components/alert-dialog"
import type { ReactNode } from "react"

import { useText } from "../text.ts"

/** Asks before something that cannot be taken back. Says what is lost. */
export function ConfirmDialog({
  open,
  title,
  detail,
  confirm,
  cancel,
  destructive = false,
  onConfirm,
  onClose,
  children,
}: {
  open: boolean
  title: string
  detail: string
  /** The name of the button that does it. */
  confirm: string
  cancel?: string
  destructive?: boolean
  onConfirm: () => void
  onClose: () => void
  children?: ReactNode
}) {
  const text = useText()
  return (
    <AlertDialog open={open} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-base wrap-anywhere">
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription>{detail}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel ?? text.cancel}</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? "destructive" : "default"}
            onClick={onConfirm}
          >
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Paths under a message, cut after some of them. */
export function PathList({
  items,
}: {
  items: readonly { path: string; detail?: string }[]
}) {
  const text = useText()
  const shown = items.slice(0, 100)
  return (
    <div className="max-h-48 overflow-y-auto text-sm" tabIndex={0}>
      <ul role="list" className="flex flex-col gap-1">
        {shown.map(({ path, detail }, index) => (
          <li key={index} className="flex flex-wrap gap-x-3">
            <span className="wrap-anywhere">{path}</span>
            {detail && <span className="text-muted-foreground">{detail}</span>}
          </li>
        ))}
        {items.length > shown.length && (
          <li className="text-muted-foreground">
            {text.andMore(items.length - shown.length)}
          </li>
        )}
      </ul>
    </div>
  )
}
