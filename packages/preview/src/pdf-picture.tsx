import { useEffect, useRef } from "react"

/** The first page of a PDF, as wide as its place and without controls. */
export function PdfPicture({
  data,
  label,
}: {
  data: Uint8Array
  label: string
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = box.current!
    const abort = new AbortController()
    const { signal } = abort
    let close = () => {}
    const start = async () => {
      const { drawPdfPage, PdfReader } =
        await import("./sources/pdf-document.ts")
      if (signal.aborted) return
      const reader = new PdfReader()
      close = () => reader.dispose()
      // The reader owns what it gets, and the file is still needed.
      const { pages, sizes } = await reader.open(data.slice())
      const [page, size] = [pages[0], sizes[0]]
      if (signal.aborted || !page || !size) return
      let last: AbortController | undefined
      let drawn = 0
      const draw = async () => {
        const width = element.clientWidth
        if (width === 0 || width === drawn) return
        drawn = width
        last?.abort()
        last = new AbortController()
        const scale = (width * devicePixelRatio) / size.width
        const canvas = await drawPdfPage(page, {
          scale,
          pixelWidth: Math.round(size.width * scale),
          pixelHeight: Math.round(size.height * scale),
          signal: AbortSignal.any([signal, last.signal]),
        })
        if (!canvas) return
        canvas.className = "block max-h-[70vh] w-full object-contain"
        element.replaceChildren(canvas)
      }
      const resizes = new ResizeObserver(() => void draw())
      resizes.observe(element)
      signal.addEventListener("abort", () => resizes.disconnect())
    }
    start().catch((error: unknown) => {
      if (!signal.aborted) console.warn("The PDF cannot be shown:", error)
    })
    return () => {
      abort.abort()
      close()
    }
  }, [data])
  return <div ref={box} role="img" aria-label={label} className="bg-white" />
}
