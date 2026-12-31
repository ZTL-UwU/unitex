import type { DrawnImage } from "@unitex/compiler-api"

import { hashOf } from "./sha256.ts"

/** What the viewer decodes at most. It is the same as `maxPixels` there. */
const maxPixels = 2 ** 27

type Bytes = Uint8Array<ArrayBuffer>

/**
 * The images that lists name, as the viewer gets them. Their name is the hash of
 * their content, so a file that is there twice goes out once, and a changed one
 * is another image.
 */
export class Pictures {
  readonly #read: (file: string) => Bytes | null
  readonly #known = new WeakMap<Bytes, Promise<DrawnImage | null>>()

  /** `read` gives the same bytes again, not a copy, while a file is the same. */
  constructor(read: (file: string) => Bytes | null) {
    this.#read = read
  }

  read = (file: string) => this.#read(file)

  /** Null for what the viewer would show in another way than the PDF. */
  of(data: Bytes): Promise<DrawnImage | null> {
    let picture = this.#known.get(data)
    if (!picture) {
      const type = typeOf(data)
      picture = type
        ? hashOf(data).then((id) => ({ id, type, data }))
        : Promise.resolve(null)
      this.#known.set(data, picture)
    }
    return picture
  }
}

/** Says what TeX found in the file, whatever its name is. */
export function typeOf(data: Uint8Array): DrawnImage["type"] | null {
  const start = String.fromCharCode(...data.subarray(0, 1024))
  if (start.startsWith("\x89PNG")) return isWholePng(data) ? "png" : null
  if (start.startsWith("\xff\xd8")) return isWholeJpeg(data) ? "jpeg" : null
  return start.includes("%PDF-") ? "pdf" : null
}

const isSize = (width: number, height: number) =>
  width > 0 && height > 0 && width * height <= maxPixels

const viewOf = ({ buffer, byteOffset, byteLength }: Uint8Array) =>
  new DataView(buffer, byteOffset, byteLength)

function isWholePng(data: Uint8Array): boolean {
  if (data.length < 33) return false
  const view = viewOf(data)
  if (view.getUint32(12) !== 0x49484452) return false // "IHDR"
  if (!isSize(view.getUint32(16), view.getUint32(20))) return false
  // Each chunk has a length, a name, its content and a checksum.
  for (let at = 8; at + 12 <= data.length;) {
    if (view.getUint32(at + 4) === 0x49454e44) return true // "IEND"
    at += 12 + view.getUint32(at)
  }
  return false
}

/** Browsers know only these ways to pack one: baseline and progressive. */
const frames = [0xffc0, 0xffc1, 0xffc2]

function isWholeJpeg(data: Uint8Array): boolean {
  const view = viewOf(data)
  let isKnown = false
  for (let at = 2; at + 10 <= data.length;) {
    const marker = view.getUint16(at)
    if (marker === 0xffff) {
      at++
      continue
    }
    // Those without a length do not come before the size.
    if (marker < 0xffc0 || (marker >= 0xffd0 && marker <= 0xffd9)) return false
    // The pixels. What comes before them can have a small image with its own end.
    if (marker === 0xffda) return isKnown && hasEnd(data, at)
    if (frames.includes(marker)) {
      const [bits, colours] = [view.getUint8(at + 4), view.getUint8(at + 9)]
      // A browser and the PDF turn CMYK into other colours.
      isKnown = bits === 8 && colours < 4
      isKnown &&= isSize(view.getUint16(at + 7), view.getUint16(at + 5))
      if (!isKnown) return false
    }
    // The numbers of the other frames, with three between them that are none.
    else if (marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker))
      return false
    at += 2 + view.getUint16(at + 2)
  }
  return false
}

/** Something can come after the end. */
function hasEnd(data: Uint8Array, start: number): boolean {
  let at = data.length
  while ((at = data.lastIndexOf(0xd9, at - 1)) > start)
    if (data[at - 1] === 0xff) return true
  return false
}
