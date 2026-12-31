import { baseName, Message, useText } from "@unitex/app-ui"
import {
  createPreview,
  PdfPicture,
  PreviewControls,
  type PreviewController,
} from "@unitex/preview"
import type { BinaryFile, BlobStore, Bytes } from "@unitex/project-model"
import { Button } from "@unitex/ui/components/button"
import { cn } from "@unitex/ui/lib/utils"
import { DownloadIcon, FileIcon, FileXIcon, ImageOffIcon } from "lucide-react"
import { useCallback, useEffect, useState, useSyncExternalStore } from "react"

import { saveFile } from "../device-files.ts"
import type { ServerSync } from "../server/server-document.ts"
import { useIsOnline } from "./server-parts.tsx"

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
  sync = null,
  isFlush = false,
}: {
  file: BinaryFile
  blobs: BlobStore
  /** What is missing can still come from the server. */
  sync?: ServerSync | null
  /** Only the picture, as wide as its place and without controls. */
  isFlush?: boolean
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

  const arrived = useSyncExternalStore(
    useCallback((look) => sync?.files.subscribe(look) ?? (() => {}), [sync]),
    () => sync?.files.getState().arrived ?? 0
  )

  useEffect(() => {
    let isGone = false
    const show = (bytes: Bytes | null) => {
      if (isGone) return
      // Reading it again would only make it flicker.
      setLoaded((before) =>
        before?.hash === hash && before.bytes ? before : { hash, bytes }
      )
    }
    blobs.get(hash).then(show, () => show(null))
    return () => void (isGone = true)
  }, [blobs, hash, arrived])

  const isOnline = useIsOnline(sync)

  if (loaded?.hash !== hash) return null
  const { bytes } = loaded
  if (!bytes) {
    return sync ? (
      <Message
        icon={<ImageOffIcon />}
        title={text.notArrived([baseName(file.path)])}
        detail={text.notArrivedDetail(isOnline)}
      />
    ) : (
      <Message
        icon={<FileXIcon />}
        title={text.fileMissing}
        detail={text.fileMissingDetail}
      />
    )
  }
  const name = baseName(file.path)
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase()
  if (extension === "pdf" && !isFlush) {
    return <PdfView key={hash} data={bytes} />
  }
  if (extension === "pdf" && badPicture !== hash) {
    return (
      <PdfPicture
        key={hash}
        data={bytes}
        label={text.image(name)}
        onError={() => setBadPicture(hash)}
      />
    )
  }
  const type = imageTypes[extension]
  if (type && badPicture !== hash) {
    return (
      <Picture
        key={hash}
        bytes={bytes}
        type={type}
        isFlush={isFlush}
        label={text.image(name)}
        onError={() => setBadPicture(hash)}
      />
    )
  }
  return (
    <Message
      icon={<FileIcon />}
      title={text.notText}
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
  isFlush,
  onError,
}: {
  bytes: Bytes
  type: string
  label: string
  isFlush: boolean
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
    <div
      className={cn(
        "flex",
        isFlush
          ? "items-start bg-white"
          : "size-full overflow-auto bg-muted p-4 dark:bg-background"
      )}
    >
      {url && (
        <img
          src={url}
          alt={label}
          onError={onError}
          // White, because a transparent plot is made for paper.
          className={
            isFlush
              ? "max-h-[70vh] w-full object-contain"
              : "m-auto max-h-full max-w-full bg-white object-contain"
          }
        />
      )}
    </div>
  )
}

function PdfView({ data }: { data: Bytes }) {
  const [preview, setPreview] = useState<PreviewController | null>(null)
  const mount = useCallback(
    (box: HTMLDivElement) => {
      // The viewer owns what it gets, and the file is still needed.
      const show = () => preview.show({ kind: "pdf", data: data.slice() })
      const preview = createPreview({ onNeedFull: show })
      const unmount = preview.mount(box)
      show()
      setPreview(preview)
      return () => {
        unmount()
        preview.dispose()
      }
    },
    [data]
  )
  return (
    <div className="flex size-full flex-col bg-background">
      {preview && <PreviewControls preview={preview} />}
      <div ref={mount} className="min-h-0 flex-1" />
    </div>
  )
}
