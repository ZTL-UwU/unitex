import type { Bytes } from "@unitex/project-model"

import {
  commands,
  type DisplayList,
  type Item,
  magic,
  revision,
  tags,
} from "./format.ts"

declare class TextEncoder {
  encode(text: string): Bytes
}

type Field = readonly ["u8" | "u16" | "u32" | "i32", number] | string

/**
 * Writes a list as rtex does. The engine needs no one to do this: it is for
 * tests and for the fake driver. Items of the type `unknown` become literals.
 */
export function writeDisplayList(list: DisplayList): Bytes {
  const chunks: Uint8Array[] = []
  const record = (tag: number, ...fields: (Field | Uint8Array)[]) => {
    const parts = fields.map(bytesOf)
    const length = parts.reduce((sum, part) => sum + part.length, 0)
    chunks.push(bytesOf(["u8", tag]), bytesOf(["u32", length]), ...parts)
  }
  const i32 = (...values: number[]) =>
    values.map((value) => ["i32", Math.round(value)] as const)

  const write = (item: Item) => {
    switch (item.type) {
      case "glyphs": {
        const { font, baseline, expansion, glyphs } = item
        const head = [["u32", font], ...i32(baseline, expansion)] as const
        const data = new Uint8Array(glyphs.length * 4)
        const view = new DataView(data.buffer)
        glyphs.forEach((value, i) => view.setInt32(i * 4, value, true))
        return record(tags.glyphs, ...head, ["u32", glyphs.length / 4], data)
      }
      case "rule":
      case "image": {
        const box = i32(item.x, item.y, item.width, item.height)
        return item.type === "rule"
          ? record(tags.rule, ...box)
          : record(tags.image, ...i32(item.index), ...box)
      }
      case "color":
        return record(
          tags.color,
          ["u8", commands.indexOf(item.command)],
          ["u8", 0],
          ["u16", item.stack],
          item.data
        )
      case "save":
      case "restore": {
        const operation = item.type === "save" ? 0 : 2
        return record(tags.matrix, ["u8", operation], ...i32(0, 0), "")
      }
      case "matrix": {
        const place = i32(item.x, item.y)
        return record(tags.matrix, ["u8", 1], ...place, item.matrix.join(" "))
      }
      case "transform":
      case "style":
      case "path":
      case "shading":
      case "mask":
      case "group":
      case "groupEnd":
        throw new TypeError("Only an engine writes drawings")
      case "unknown":
        return record(tags.literal, ...i32(0), item.what)
    }
  }

  list.other.forEach(write)
  for (const [i, line] of list.lines.entries()) {
    const { x, baseline, width, height, depth, unit, row } = line
    const zeros = new Uint8Array(10)
    const place = i32(0, i + 1, x, baseline, width, height, depth)
    record(tags.line, ...place, zeros)
    if (unit !== null) record(tags.lineUnit, ...i32(unit, row))
    line.items.forEach(write)
    record(tags.lineEnd)
  }
  const { width, height, isPage } = list
  const size = isPage
    ? i32(0, 0, 0, 1, width, height, 0, 0, 0, 0)
    : i32(width, height, 0, 0, 0, 0, 0, 0, 0, 0)
  record(tags.meta, ...size)
  for (const [id, font] of list.fonts) {
    record(
      tags.font,
      ["u32", id],
      ...i32(font.size),
      ["u8", 0],
      ["u8", 0],
      ["u16", font.subfont],
      ...i32(font.slant, font.extend, font.squeeze, font.size),
      font.filename,
      "",
      font.name,
      "",
      ""
    )
  }
  for (const flag of list.flags) record(tags.flag, flag, ...i32(1))
  for (const [index, { file, page }] of list.images) {
    record(tags.imageInfo, ["u32", index], ["u32", page], ["u32", 0], file)
  }
  record(tags.end)

  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 16)
  const bytes = new Uint8Array(length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, magic, true)
  view.setUint16(4, revision, true)
  view.setUint16(6, isPage ? 1 : 0, true)
  view.setUint32(8, length, true)
  let at = 16
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.length
  }
  return bytes
}

function bytesOf(field: Field | Uint8Array): Uint8Array {
  if (typeof field === "string") {
    const text = new TextEncoder().encode(field)
    const bytes = new Uint8Array(text.length + 2)
    new DataView(bytes.buffer).setUint16(0, text.length, true)
    bytes.set(text, 2)
    return bytes
  }
  if (!isField(field)) return field
  const [type, value] = field
  const bytes = new Uint8Array({ u8: 1, u16: 2, u32: 4, i32: 4 }[type])
  const view = new DataView(bytes.buffer)
  if (type === "u8") view.setUint8(0, value)
  else if (type === "u16") view.setUint16(0, value, true)
  else if (type === "u32") view.setUint32(0, value, true)
  else view.setInt32(0, value, true)
  return bytes
}

const isField = (
  field: Exclude<Field, string> | Uint8Array
): field is Exclude<Field, string> => Array.isArray(field)
