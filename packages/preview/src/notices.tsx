import { Message } from "@unitex/app-ui"
import { Button } from "@unitex/ui/components/button"
import { CircleXIcon, TypeIcon } from "lucide-react"

import { usePreviewText } from "./text.ts"
import type { PreviewController } from "./view/viewer.ts"
import { usePreviewValue } from "./viewer.tsx"

/**
 * For the `notice` slot of `PreviewPanel`: says that text may be missing, or
 * that the viewer has given up. Shows nothing otherwise.
 */
export function PreviewNotice({
  preview,
  onDownload,
}: {
  preview: PreviewController
  /** Builds and saves the PDF. */
  onDownload?: () => void
}) {
  const text = usePreviewText()
  const incomplete = usePreviewValue(preview, (state) => state.incomplete)
  const failed = usePreviewValue(preview, (state) => state.failed)
  const download = onDownload && (
    <Button size="xs" variant="outline" onClick={onDownload}>
      {text.downloadPdf}
    </Button>
  )
  if (failed) {
    return (
      <Message
        layout="bar"
        icon={<CircleXIcon className="text-destructive!" />}
        title={text.failed}
        detail={text.failedDetail}
        actions={
          <>
            <Button size="xs" onClick={() => preview.retry()}>
              {text.tryAgain}
            </Button>
            {download}
          </>
        }
      />
    )
  }
  if (!incomplete) return null
  return (
    <Message
      layout="bar"
      icon={<TypeIcon className="text-warning!" />}
      title={text.incomplete}
      detail={text.incompleteDetail}
      actions={download}
    />
  )
}
