import type { Bytes } from "@unitex/project-model"

// Crossing contextBridge once per update is expensive. Use length-prefixed
// bytes for the update log and for the states in a one-off D1 import.
export function pack(parts: Bytes[]): Bytes {
  const bytes = new Uint8Array(
    parts.reduce((sum, part) => sum + 4 + part.length, 0)
  )
  const view = new DataView(bytes.buffer)
  let offset = 0
  for (const part of parts) {
    view.setUint32(offset, part.length)
    bytes.set(part, offset + 4)
    offset += 4 + part.length
  }
  return bytes
}

export function unpack(bytes: Bytes): Bytes[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const parts: Bytes[] = []
  for (let offset = 0; offset < bytes.length;) {
    const length = view.getUint32(offset)
    offset += 4
    if (offset + length > bytes.length || parts.length >= 1_000_000)
      throw new Error("Invalid storage frame")
    parts.push(bytes.subarray(offset, offset + length))
    offset += length
  }
  return parts
}
