import { baseName, Message, useText } from "@unitex/app-ui"
import { createPreview } from "@unitex/preview"
import type { BinaryFile, BlobStore, Bytes } from "@unitex/project-model"
import { Button } from "@unitex/ui/components/button"
import { DownloadIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { saveFile } from "../device-files.ts"

const imageTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
}

/** A file that is not text: a picture, the pages of a PDF, or its name. */
export function BinaryView({
  file,
  blobs,
}: {
  file: BinaryFile
  blobs: BlobStore
}) {
  const text = useText()
  const { hash } = file.blob
  const [loaded, setLoaded] = useState<{
    hash: string
    /** Null if it is missing or damaged. */
    bytes: Bytes | null
  } | null>(null)
  /** The picture that the browser could not read. */
  const [badPicture, setBadPicture] = useState<string | null>(null)

  useEffect(() => {
    let isGone = false
    const show = (bytes: Bytes | null) => isGone || setLoaded({ hash, bytes })
    blobs.get(hash).then(show, () => show(null))
    return () => void (isGone = true)
  }, [blobs, hash])

  if (loaded?.hash !== hash) return null
  const { bytes } = loaded
  if (!bytes) {
    return <Message title={text.fileMissing} detail={text.fileMissingDetail} />
  }
  const name = baseName(file.path)
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase()
  if (extension === "pdf") return <PdfView key={hash} data={bytes} />
  const type = imageTypes[extension]
  if (type && badPicture !== hash) {
    return (
      <Picture
        key={hash}
        bytes={bytes}
        type={type}
        label={text.image(name)}
        onError={() => setBadPicture(hash)}
      />
    )
  }
  return (
    <Message
      title={text.notText}
      detail={text.notShown}
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => saveFile(name, bytes, "application/octet-stream")}
        >
          <DownloadIcon data-icon="inline-start" />
          {text.download}
        </Button>
      }
    />
  )
}

function Picture({
  bytes,
  type,
  label,
  onError,
}: {
  bytes: Bytes
  type: string
  label: string
  onError: () => void
}) {
  const [url, setUrl] = useState<string>()
  // The content security policy allows data: addresses only. A picture cannot
  // run anything, whatever is in the file.
  useEffect(() => {
    const reader = new FileReader()
    reader.onload = () => setUrl(reader.result as string)
    reader.readAsDataURL(new Blob([bytes], { type }))
    return () => reader.abort()
  }, [bytes, type])
  return (
    <div className="flex size-full overflow-auto bg-muted p-4 dark:bg-sidebar">
      {url && (
        <img
          src={url}
          alt={label}
          onError={onError}
          // White, because a transparent plot is made for paper.
          className="m-auto max-h-full max-w-full bg-white object-contain"
        />
      )}
    </div>
  )
}

function PdfView({ data }: { data: Bytes }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // The viewer owns what it gets, and the file is still needed.
    const show = () => preview.show({ kind: "pdf", data: data.slice() })
    const preview = createPreview({ onNeedFull: show })
    const unmount = preview.mount(box.current!)
    show()
    return () => {
      unmount()
      preview.dispose()
    }
  }, [data])
  return <div ref={box} className="size-full bg-muted dark:bg-sidebar" />
}
