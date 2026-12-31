import { tags } from "../../src/display-list/index.ts"
import { writeDisplayList } from "../../src/display-list/write.ts"
import { page, points } from "./lists.ts"

declare class TextEncoder {
  encode(text: string): Uint8Array
}

/** Records that only our own engine writes, byte for byte. */
type Value = Uint8Array | string | number

const bytes = (...values: Value[]) => {
  const parts = values.map((value) => {
    if (value instanceof Uint8Array) return value
    if (typeof value === "string") return new TextEncoder().encode(value)
    const part = new Uint8Array(4)
    new DataView(part.buffer).setInt32(0, value, true)
    return part
  })
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.length
  }
  return all
}
const text = (value: string) => {
  const data = new TextEncoder().encode(value)
  return bytes(Uint8Array.of(data.length & 255, data.length >> 8), data)
}
export const record = (tag: number, ...values: Value[]) => {
  const rest = bytes(...values)
  return bytes(Uint8Array.of(tag), rest.length, rest)
}

/** Operators that LuaTeX writes on the page, at its corner, or at a place. */
export const drawing = (data: string, at?: { x: number; y: number }) =>
  record(
    tags.drawing,
    Uint8Array.of(at ? 0 : 1),
    points(at?.x ?? 0),
    points(at?.y ?? 0),
    data
  )

export const resource = (kind: string, name: string, dictionary: string) =>
  record(tags.resource, text(kind), text(name), text(dictionary))

/** A saved box of 20 by 10 points with a margin of 1. */
export const form = (
  content: Uint8Array[],
  {
    use = 0,
    x = 0,
    y = 0,
    width = 20,
    height = 10,
    attributes = "",
  }: {
    use?: number
    x?: number
    y?: number
    width?: number
    height?: number
    attributes?: string
  } = {}
) =>
  bytes(
    record(
      tags.form,
      Uint8Array.of(use),
      ...[x, y, width, height, 20, 10, 1].map(points),
      text(attributes)
    ),
    ...content,
    record(tags.formEnd)
  )

export const picture = (file: string, number = 1) =>
  record(tags.picture, ...[10, 20, 30, 40].map(points), number, text(file))

export const group = "/Group << /S /Transparency /I true /CS /DeviceRGB >>"

/** A page of 300 by 400 points with these records. */
export function pageOf(...records: Uint8Array[]): Uint8Array {
  const empty = writeDisplayList(page({ fonts: new Map() }))
  const list = bytes(empty.subarray(0, 16), ...records, empty.subarray(16))
  new DataView(list.buffer).setUint32(8, list.length, true)
  return list
}
