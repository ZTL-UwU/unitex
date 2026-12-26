import type { DrawnImage } from "@unitex/compiler-api"

import type { PdfDocument, PdfReader } from "./pdf-document.ts"

/** The most pixels to keep between drawings: 128 MB. */
const maxKept = 2 ** 25
/** An image with more would take more memory than a browser gives to a tab. */
const maxPixels = 2 ** 27
const mime = { png: "image/png", jpeg: "image/jpeg" }

export type Picture = ImageBitmap | HTMLCanvasElement
interface Kept {
  id: string
  picture: Promise<Picture | null>
  pixels: number
}

/** The pictures of a document, each decoded in the size that a page needs. */
export class Images {
  private readonly files = new Map<string, DrawnImage>()
  private readonly documents = new Map<string, Promise<PdfDocument>>()
  /** The one that was used last is the last one. */
  private readonly kept = new Map<string, Kept>()
  private readonly pdf: () => Promise<PdfReader>

  constructor(pdf: () => Promise<PdfReader>) {
    this.pdf = pdf
  }

  add(image: DrawnImage): void {
    this.forget(image.id)
    this.files.set(image.id, image)
  }

  clear(): void {
    for (const id of this.files.keys()) this.forget(id)
    this.files.clear()
  }

  private forget(id: string): void {
    for (const [key, kept] of this.kept) {
      if (kept.id === id) this.drop(key)
    }
    const document = this.documents.get(id)
    this.documents.delete(id)
    void document?.then(
      ({ proxy }) => proxy.loadingTask.destroy(),
      () => {}
    )
  }

  private drop(key: string): void {
    const kept = this.kept.get(key)
    this.kept.delete(key)
    void kept?.picture.then(free)
  }

  /**
   * A picture for this many pixels on the page. Null if it cannot be shown. It
   * stays open until `add`, `clear` or `makeRoom`.
   */
  get(
    id: string,
    page: number,
    width: number,
    height: number
  ): Promise<Picture | null> {
    const file = this.files.get(id)
    if (!file) return Promise.resolve(null)
    // A few sizes do for all zooms, and no size is much larger than needed.
    const size = 2 ** (Math.ceil(2 * Math.log2(Math.max(width, height, 1))) / 2)
    const key = JSON.stringify([id, page, size])
    let kept = this.kept.get(key)
    if (!kept) {
      const picture =
        file.type === "pdf"
          ? this.drawPdf(file, page, size)
          : decode(file, size, width / height)
      kept = { id, picture: picture.catch(() => null), pixels: 0 }
      const { picture: result } = kept
      const entry = kept
      void result.then((it) => (entry.pixels = it ? it.width * it.height : 0))
    }
    this.kept.delete(key)
    this.kept.set(key, kept)
    return kept.picture
  }

  /** Closes the pictures that have not been used for the longest time. */
  makeRoom(): void {
    let total = 0
    for (const [key, { pixels }] of [...this.kept].reverse()) {
      // The newest one stays in any case.
      if (total > 0 && total + pixels > maxKept) this.drop(key)
      else total += pixels
    }
  }

  private async drawPdf(
    file: DrawnImage,
    page: number,
    size: number
  ): Promise<Picture | null> {
    let document = this.documents.get(file.id)
    if (!document) {
      // PDF.js takes the bytes away, and another page may need them.
      document = this.pdf().then((reader) => reader.open(file.data.slice()))
      this.documents.set(file.id, document)
    }
    const { pages, sizes } = await document
    const [proxy, points] = [pages[page - 1], sizes[page - 1]]
    if (!proxy || !points) return null
    const scale = size / Math.max(points.width, points.height)
    const { drawPdfPage } = await import("./pdf-document.ts")
    return drawPdfPage(proxy, {
      scale,
      pixelWidth: Math.max(1, Math.round(points.width * scale)),
      pixelHeight: Math.max(1, Math.round(points.height * scale)),
      signal: new AbortController().signal,
      isTransparent: true,
    })
  }
}

function free(picture: Picture | null): void {
  if (picture instanceof HTMLCanvasElement) picture.width = 0
  else picture?.close()
}

async function decode(
  { type, data }: DrawnImage,
  size: number,
  proportion: number
): Promise<ImageBitmap | null> {
  if (type === "pdf") return null
  const image = type === "png" ? readPng(data) : readJpeg(data)
  if (!image || image.width * image.height > maxPixels) return null
  // The type is ours, so whatever the bytes are, they are only a picture.
  const blob = new Blob([image.data], { type: mime[type] })
  // On the page, an image can have other proportions than in the file.
  const [width, height] =
    proportion > 1 ? [size, size / proportion] : [size * proportion, size]
  const isSmaller = width < image.width && height < image.height
  return createImageBitmap(blob, {
    // TeX puts the numbers of the file into the PDF as they are.
    colorSpaceConversion: "none",
    ...(isSmaller && {
      resizeWidth: Math.max(1, Math.round(width)),
      resizeHeight: Math.max(1, Math.round(height)),
      resizeQuality: "high",
    }),
  })
}

interface ImageFile {
  width: number
  height: number
  data: Bytes
}
type Bytes = Uint8Array<ArrayBuffer>

const viewOf = ({ buffer, byteOffset, byteLength }: Bytes) =>
  new DataView(buffer, byteOffset, byteLength)

function readPng(data: Bytes): ImageFile | null {
  if (data.length < 24) return null
  const view = viewOf(data)
  const [width, height] = [view.getUint32(16), view.getUint32(20)]
  return view.getUint32(0) === 0x89504e47 ? { width, height, data } : null
}

/**
 * Finds the size, and leaves out what cameras add. Browsers turn a photo as the
 * camera says, but TeX does not.
 */
export function readJpeg(data: Bytes): ImageFile | null {
  const view = viewOf(data)
  if (data.length < 4 || view.getUint16(0) !== 0xffd8) return null
  // In one piece: Firefox does not show an image from a blob of several.
  const kept = new Uint8Array(data.length)
  let size = 0
  const keep = (part: Bytes) => {
    kept.set(part, size)
    size += part.length
  }
  keep(data.subarray(0, 2))
  for (let at = 2; at + 9 < data.length;) {
    const marker = view.getUint16(at)
    // Any number of 0xff may come before a marker.
    if (marker === 0xffff) {
      at++
      continue
    }
    if (marker < 0xff01) return null
    const end = at + 2 + view.getUint16(at + 2)
    const isFrame =
      marker >= 0xffc0 &&
      marker <= 0xffcf &&
      ![0xffc4, 0xffc8, 0xffcc].includes(marker)
    if (isFrame) {
      const [height, width] = [view.getUint16(at + 5), view.getUint16(at + 7)]
      keep(data.subarray(at))
      return { width, height, data: kept.subarray(0, size) }
    }
    if (marker !== 0xffe1) keep(data.subarray(at, end))
    at = end
  }
  return null
}
