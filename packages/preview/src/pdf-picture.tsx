import { useEffect, useEffectEvent, useRef, useState } from "react"

import type { drawPdfPage, PdfDocument } from "./sources/pdf-document.ts"
import type { Size } from "./state/layout.ts"

interface Page {
  size: Size
  /** Null if it was stopped. The width is in device pixels. */
  draw: (width: number, signal: AbortSignal) => Promise<HTMLElement | null>
}

/** The most that a page takes of the window's height. */
const tallest = 70

/**
 * A PDF as a picture: only its pages, as wide as their place and without
 * controls. It is never taller than the window, so more pages scroll.
 */
export function PdfPicture({
  data,
  label,
  onError,
}: {
  data: Uint8Array
  label: string
  /** It could not be read. */
  onError: () => void
}) {
  const [pages, setPages] = useState<Page[]>([])
  const fail = useEffectEvent(onError)

  useEffect(() => {
    let isGone = false
    let close = () => {}
    const open = async () => {
      // PDF.js is large, so it loads only when it is needed.
      const pdf = await import("./sources/pdf-document.ts")
      if (isGone) return
      const reader = new pdf.PdfReader()
      close = () => reader.dispose()
      // The reader owns what it gets, and the file is still needed.
      const document = await reader.open(data.slice())
      if (!isGone) setPages(pagesOf(document, pdf.drawPdfPage))
    }
    open().catch((error: unknown) => {
      if (isGone) return
      console.warn("The PDF cannot be shown:", error)
      fail()
    })
    return () => {
      isGone = true
      close()
    }
  }, [data])

  const isLong = pages.length > 1
  return (
    <div
      data-pdf
      role={isLong ? "group" : undefined}
      aria-label={isLong ? label : undefined}
      // The keyboard scrolls it too.
      tabIndex={isLong ? 0 : undefined}
      className="divide-y divide-neutral-200 overflow-y-auto bg-white outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      style={{ maxHeight: `${tallest}vh` }}
    >
      {pages.map((page, index) => (
        <PdfPage
          key={index}
          page={page}
          label={isLong ? `${label}, ${index + 1}/${pages.length}` : label}
        />
      ))}
    </div>
  )
}

const pagesOf = (
  { pages, sizes }: PdfDocument,
  drawPage: typeof drawPdfPage
): Page[] =>
  pages.map((page, index) => {
    const size = sizes[index]!
    return {
      size,
      draw: async (pixelWidth, signal) => {
        const scale = pixelWidth / size.width
        const pixelHeight = Math.max(1, Math.round(size.height * scale))
        const ratio = devicePixelRatio
        const canvas = await drawPage(page, {
          scale,
          pixelWidth,
          pixelHeight,
          signal,
        })
        // Stretched by a part of a pixel, it would not be sharp.
        if (canvas) {
          canvas.style.width = `${pixelWidth / ratio}px`
          canvas.style.height = `${pixelHeight / ratio}px`
        }
        return canvas
      },
    }
  })

/** Has a drawing only while it is in view or close to it. */
function PdfPage({ page, label }: { page: Page; label: string }) {
  const sheet = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = sheet.current!
    let isNear = false
    let drawn = 0
    let last = new AbortController()
    const update = () => {
      const space = element.getBoundingClientRect().width * devicePixelRatio
      const width = isNear ? Math.floor(space) : 0
      if (width === drawn) return
      drawn = width
      last.abort()
      last = new AbortController()
      const { signal } = last
      if (width === 0) return element.replaceChildren()
      // The one before stays until then, in the new size.
      element.firstElementChild?.removeAttribute("style")
      page.draw(width, signal).then(
        (drawing) => {
          // It can be stopped when it is already done.
          if (drawing && !signal.aborted) element.replaceChildren(drawing)
        },
        (error: unknown) => {
          if (!signal.aborted) console.warn("The page cannot be drawn:", error)
        }
      )
    }
    const views = new IntersectionObserver(
      (entries) => {
        isNear = entries.at(-1)!.isIntersecting
        update()
      },
      { root: element.closest("[data-pdf]"), rootMargin: "100% 0px" }
    )
    const resizes = new ResizeObserver(update)
    views.observe(element)
    resizes.observe(element)
    return () => {
      views.disconnect()
      resizes.disconnect()
      last.abort()
    }
  }, [page])
  const ratio = page.size.width / page.size.height
  return (
    <div className="flex justify-center">
      <div
        ref={sheet}
        role="img"
        aria-label={label}
        className="*:block *:size-full"
        style={{
          aspectRatio: ratio,
          width: `min(100%, ${tallest * ratio}vh)`,
        }}
      />
    </div>
  )
}
