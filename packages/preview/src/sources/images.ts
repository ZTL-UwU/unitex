import type { DrawnImage } from "@unitex/compiler-api"

import type { Size } from "../state/layout.ts"
import { type Area, maxPage, maxSide } from "../state/plan.ts"
import type { ImageUse, PicturePart } from "./image-uses.ts"
import type { PdfReader } from "./pdf-document.ts"

/** The most pixels to keep between drawings: 128 MB. */
const maxKept = 2 ** 25
/** An image with more would take more memory than a browser gives to a tab. */
const maxPixels = 2 ** 27
/** The longest side of a whole picture from a PDF, so that it fits `maxPage`. */
const maxWhole = Math.sqrt(maxPage)
const whole: PicturePart = { x: 0, y: 0, width: 1, height: 1 }

export interface Picture {
  image: ImageBitmap | HTMLCanvasElement
  /** What it has of the image in the document. */
  part: PicturePart
}
interface Kept {
  id: string
  picture: Promise<Picture | null>
  pixels: number
}

/** The pictures of a document, each decoded in the size that a page needs. */
export class Images {
  private readonly files = new Map<string, ImageFile | PdfFile>()
  /** The one that was used last is the last one. */
  private readonly kept = new Map<string, Kept>()
  private readonly pdf: () => Promise<PdfReader>

  constructor(pdf: () => Promise<PdfReader>) {
    this.pdf = pdf
  }

  add({ id, type, data }: DrawnImage): void {
    this.forget(id)
    this.files.delete(id)
    const file =
      type === "pdf"
        ? { data }
        : type === "png"
          ? readPng(data)
          : readJpeg(data)
    if (file) this.files.set(id, file)
  }

  clear(): void {
    for (const id of this.files.keys()) this.forget(id)
    this.files.clear()
  }

  private forget(id: string): void {
    for (const [key, kept] of this.kept) {
      if (kept.id === id) this.drop(key)
    }
  }

  private drop(key: string): void {
    const kept = this.kept.get(key)
    this.kept.delete(key)
    void kept?.picture.then(free)
  }

  /**
   * A picture that is sharp enough for this use. Null if it cannot be shown. It
   * stays open until `add`, `clear` or `makeRoom`.
   */
  get(id: string, page: number, use: ImageUse): Promise<Picture | null> {
    const file = this.files.get(id)
    if (!file) return Promise.resolve(null)
    const { width, height } = use
    // A few sizes do for all zooms, and no size is much larger than needed.
    const size = 2 ** (Math.ceil(2 * Math.log2(Math.max(width, height, 1))) / 2)
    const isPart = "data" in file && size > maxWhole
    const key = JSON.stringify([id, page, isPart ? use : size])
    let kept = this.kept.get(key)
    if (!kept) {
      const picture =
        "data" in file
          ? this.drawPdf(file, page, isPart ? use : size)
          : decode(file, size, width / height)
      kept = { id, picture: picture.catch(() => null), pixels: 0 }
      const { picture: result } = kept
      const entry = kept
      void result.then((it) => {
        entry.pixels = it ? it.image.width * it.image.height : 0
      })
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

  /** All of it with this longest side, or what a very large use shows of it. */
  private async drawPdf(
    file: PdfFile,
    page: number,
    size: number | ImageUse
  ): Promise<Picture | null> {
    // PDF.js takes the bytes away, and another page may need them.
    const reader = await this.pdf()
    const { proxy, pages, sizes } = await reader.open(file.data.slice())
    try {
      const [drawn, points] = [pages[page - 1], sizes[page - 1]]
      if (!drawn || !points) return null
      const request = pictureRequest(points, size)
      const { drawPdfPage } = await import("./pdf-document.ts")
      const image = await drawPdfPage(drawn, {
        ...request,
        signal: new AbortController().signal,
        isTransparent: true,
      })
      const { area } = request
      const part = area && {
        x: area.x / points.width,
        y: area.y / points.height,
        width: area.width / points.width,
        height: area.height / points.height,
      }
      return image && { image, part: part ?? whole }
    } finally {
      // An open one holds everything that is in it, unpacked. The picture stays.
      void proxy.loadingTask.destroy()
    }
  }
}

/** What to draw of a page with this size in points. */
function pictureRequest(points: Size, size: number | ImageUse) {
  const pixels = (value: number) => Math.max(1, Math.round(value))
  if (typeof size === "number") {
    const scale = size / Math.max(points.width, points.height)
    return {
      scale,
      pixelWidth: pixels(points.width * scale),
      pixelHeight: pixels(points.height * scale),
    }
  }
  const { part } = size
  const [width, height] = [
    points.width * part.width,
    points.height * part.height,
  ]
  const scale = Math.min(
    Math.max(size.width / points.width, size.height / points.height),
    Math.sqrt(maxPage / (width * height)),
    maxSide / Math.max(width, height)
  )
  const pixelWidth = pixels(width * scale)
  const pixelHeight = pixels(height * scale)
  const area: Area = {
    x: points.width * part.x,
    y: points.height * part.y,
    width: pixelWidth / scale,
    height: pixelHeight / scale,
    pixelWidth,
    pixelHeight,
  }
  return { scale, pixelWidth, pixelHeight, area }
}

function free(picture: Picture | null): void {
  if (picture?.image instanceof HTMLCanvasElement) picture.image.width = 0
  else picture?.image.close()
}

async function decode(
  image: ImageFile,
  size: number,
  proportion: number
): Promise<Picture | null> {
  const pixels = image.width * image.height
  // With 0, the file does not say how large it is.
  if (pixels === 0 || pixels > maxPixels) return null
  // On the page, an image can have other proportions than in the file.
  const [width, height] =
    proportion > 1 ? [size, size / proportion] : [size * proportion, size]
  const isSmaller = width < image.width && height < image.height
  const bitmap = await createImageBitmap(image.blob, {
    // TeX puts the numbers of the file into the PDF as they are.
    colorSpaceConversion: "none",
    ...(isSmaller && {
      resizeWidth: Math.max(1, Math.round(width)),
      resizeHeight: Math.max(1, Math.round(height)),
      resizeQuality: "high",
    }),
  })
  return { image: bitmap, part: whole }
}

interface ImageFile {
  width: number
  height: number
  blob: Blob
}
interface PdfFile {
  data: Bytes
}
type Bytes = Uint8Array<ArrayBuffer>

/** The type is ours, so whatever the bytes are, they are only a picture. */
const blobOf = (data: Bytes, type: "png" | "jpeg") =>
  new Blob([data], { type: `image/${type}` })

const viewOf = ({ buffer, byteOffset, byteLength }: Bytes) =>
  new DataView(buffer, byteOffset, byteLength)

/**
 * Finds the size, and leaves out what cameras add. Browsers turn a picture as
 * the camera says, but TeX does not.
 */
export function readPng(data: Bytes): ImageFile | null {
  if (data.length < 33) return null
  const view = viewOf(data)
  // The signature, and then the chunk with the size: 13 bytes named "IHDR".
  const start = [0x89504e47, 0x0d0a1a0a, 13, 0x49484452]
  if (start.some((value, i) => view.getUint32(4 * i) !== value)) return null
  const [width, height] = [view.getUint32(16), view.getUint32(20)]
  // In one piece: Firefox does not show an image from a blob of several.
  const kept = new Uint8Array(data.length)
  kept.set(data.subarray(0, 8))
  let size = 8
  for (let at = 8; at < data.length;) {
    // A length, a name, the content and a checksum.
    const end =
      at + 8 <= data.length ? at + 12 + view.getUint32(at) : data.length
    const isExif = at + 8 <= data.length && view.getUint32(at + 4) === exif
    const chunk = data.subarray(at, end)
    if (!isExif) {
      kept.set(chunk, size)
      size += chunk.length
    }
    at = end
  }
  return { width, height, blob: blobOf(kept.subarray(0, size), "png") }
}
const exif = 0x65584966 // "eXIf"

/** As `readPng`. */
export function readJpeg(data: Bytes): ImageFile | null {
  const view = viewOf(data)
  if (data.length < 4 || view.getUint16(0) !== 0xffd8) return null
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
    // Those without a length do not come before the size.
    if (marker < 0xffc0 || (marker >= 0xffd0 && marker <= 0xffd9)) return null
    const end = at + 2 + view.getUint16(at + 2)
    const isFrame =
      marker >= 0xffc0 &&
      marker <= 0xffcf &&
      ![0xffc4, 0xffc8, 0xffcc].includes(marker)
    if (isFrame) {
      const [height, width] = [view.getUint16(at + 5), view.getUint16(at + 7)]
      keep(data.subarray(at))
      return { width, height, blob: blobOf(kept.subarray(0, size), "jpeg") }
    }
    if (marker !== 0xffe1) keep(data.subarray(at, end))
    at = end
  }
  return null
}
