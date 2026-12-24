import type { Bytes } from "@unitex/project-model"

/**
 * One message as one binary WebSocket frame:
 *
 * | Bytes | Content                                           |
 * | ----- | ------------------------------------------------- |
 * | 4     | Length of the JSON, unsigned, big-endian          |
 * | n     | The message as JSON in UTF-8                      |
 * | rest  | Every `Uint8Array` of the message, one after another |
 *
 * In the JSON, a `Uint8Array` is `{ "$bytes": length }`. They are cut from the
 * rest in the order they appear in the text. Everything else in a message must
 * be plain JSON. Keys with the value `undefined` are left out.
 */
const marker = "$bytes"

// Neither DOM nor Node types here. Both provide these.
declare class TextEncoder {
  encode(text: string): Bytes
}
declare class TextDecoder {
  constructor(encoding: "utf-8", options: { fatal: true })
  decode(bytes: Uint8Array): string
}

const isBytes = (value: unknown): value is Uint8Array =>
  Object.prototype.toString.call(value) === "[object Uint8Array]"

const isPlainObject = (value: object) => {
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === null || Object.getPrototypeOf(prototype) === null
}

export function encodeMessage(message: unknown): Bytes {
  const parts: Uint8Array[] = []

  const convert = (value: unknown): unknown => {
    if (isBytes(value)) {
      parts.push(value)
      return { [marker]: value.length }
    }
    if (Array.isArray(value)) return value.map(convert)
    if (typeof value === "object" && value !== null) {
      if (!isPlainObject(value)) {
        throw new TypeError("Only plain objects and Uint8Array can be encoded")
      }
      if (marker in value) throw new TypeError(`"${marker}" is reserved`)
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, convert(item)])
      )
    }
    if (typeof value === "function" || typeof value === "bigint") {
      throw new TypeError(`Cannot encode a ${typeof value}`)
    }
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new TypeError(`Cannot encode ${value}`)
    }
    return value
  }

  const json = new TextEncoder().encode(JSON.stringify(convert(message)))
  const size = parts.reduce((sum, part) => sum + part.length, 4 + json.length)
  const frame = new Uint8Array(size)
  new DataView(frame.buffer).setUint32(0, json.length)
  frame.set(json, 4)
  let offset = 4 + json.length
  for (const part of parts) {
    frame.set(part, offset)
    offset += part.length
  }
  return frame
}

/**
 * Throws if the frame is not well formed. The result is still untrusted: check
 * it with the schema of the messages you expect.
 */
export function decodeMessage(frame: Uint8Array): unknown {
  const malformed = () => new TypeError("Malformed message")
  if (frame.length < 4) throw malformed()
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  let offset = 4 + view.getUint32(0)
  if (offset > frame.length) throw malformed()
  const text = new TextDecoder("utf-8", { fatal: true }).decode(
    frame.subarray(4, offset)
  )

  const restore = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(restore)
    if (typeof value !== "object" || value === null) return value
    if (Object.hasOwn(value, marker)) {
      const length = (value as { [marker]: unknown })[marker]
      if (
        !Number.isSafeInteger(length) ||
        (length as number) < 0 ||
        offset + (length as number) > frame.length
      ) {
        throw malformed()
      }
      // A copy, so that a small file does not keep a large frame in memory.
      const bytes = new Uint8Array(
        frame.subarray(offset, offset + (length as number))
      )
      offset += bytes.length
      return bytes
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, restore(item)])
    )
  }

  const message = restore(JSON.parse(text))
  if (offset !== frame.length) throw malformed()
  return message
}
