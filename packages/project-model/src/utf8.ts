/** Internal: not exported from the package. */

// This package has neither DOM nor Node types. Both provide these.
declare class TextEncoder {
  encode(text: string): Uint8Array<ArrayBuffer>
}
declare class TextDecoder {
  constructor(
    encoding: "utf-8",
    options: { fatal: boolean; ignoreBOM: boolean }
  )
  decode(bytes: Uint8Array): string
}

/** How many bytes a text takes, without encoding it. */
export function utf8Length(text: string): number {
  let length = 0
  for (const character of text) {
    const code = character.codePointAt(0)!
    length += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return length
}

const encoder = new TextEncoder()
export const encodeUtf8 = (text: string) => encoder.encode(text)

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const lossy = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true })

/** Null if the bytes are not valid UTF-8. Keeps a byte order mark. */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return strict.decode(bytes)
  } catch {
    return null
  }
}

/** For showing a name that is not valid UTF-8. */
export const decodeUtf8Lossy = (bytes: Uint8Array) => lossy.decode(bytes)
