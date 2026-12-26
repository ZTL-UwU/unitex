import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@unitex/ui/components/dialog"
import { useEffect, useState } from "react"

import { useText } from "../text.ts"

export function AboutDialog({
  open,
  version,
  loadNotices,
  onClose,
}: {
  open: boolean
  version: string
  /** The licences of everything that the app contains. Rejects if it cannot. */
  loadNotices: () => Promise<string>
  onClose: () => void
}) {
  const text = useText()
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[min(48rem,90svh)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{text.about}</DialogTitle>
          <DialogDescription>
            {text.versionIs(version)}
            <br />
            {text.aboutDetail}
          </DialogDescription>
        </DialogHeader>
        <Notices load={loadNotices} />
      </DialogContent>
    </Dialog>
  )
}

function Notices({ load }: { load: () => Promise<string> }) {
  const text = useText()
  const [notices, setNotices] = useState<string>(text.noticesLoading)
  useEffect(() => {
    let isGone = false
    load().then(
      (loaded) => isGone || setNotices(loaded),
      () => isGone || setNotices(text.noticesFailed)
    )
    return () => void (isGone = true)
  }, [load, text])
  return (
    <section aria-labelledby="notices" className="flex min-h-0 flex-col gap-2">
      <h3 id="notices" className="text-sm font-medium">
        {text.notices}
      </h3>
      <pre
        tabIndex={0}
        aria-labelledby="notices"
        className="overflow-y-auto rounded-xl bg-muted p-3 text-xs wrap-anywhere whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {withLinks(notices)}
      </pre>
    </section>
  )
}

/**
 * Only in the first section, where `tooling/notices.ts` puts the addresses of
 * the engines' source. The rest has two megabytes of licences.
 */
function withLinks(notices: string) {
  const end = notices.indexOf("\n====")
  if (end < 0) return notices
  return [
    ...notices
      .slice(0, end)
      .split(/(https:\/\/\S+)/)
      .map((part, i) =>
        i % 2 === 0 ? (
          part
        ) : (
          <a
            key={i}
            href={part}
            target="_blank"
            rel="noreferrer"
            className="rounded-sm underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {part}
          </a>
        )
      ),
    notices.slice(end),
  ]
}
