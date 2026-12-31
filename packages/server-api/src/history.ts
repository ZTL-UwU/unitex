import {
  decodeFramedParts,
  encodeFramedParts,
  encodeFramedPartsStart,
  type Bytes,
  type HistoryPart,
  type PartInfo,
} from "@unitex/project-model"

import { projectHistorySchema, type ProjectHistory } from "./routes.ts"

/** The summary and parts returned together by `getHistoryParts`. */
export interface HistoryPartsAnswer {
  summary: ProjectHistory
  parts: HistoryPart[]
}

/**
 * How the answer of `getHistoryParts` begins: the summary as JSON with its
 * length in 4 bytes, followed by `encodePartsStart` of the parts. The raw
 * updates follow, one after the other.
 */
export function encodeHistoryPartsStart(
  summary: ProjectHistory,
  parts: readonly PartInfo[]
): Bytes {
  return encodeFramedPartsStart(summary, parts)
}

/** Encodes a whole `getHistoryParts` answer in memory. */
export function encodeHistoryParts(
  summary: ProjectHistory,
  parts: readonly HistoryPart[]
): Bytes {
  return encodeFramedParts(summary, parts)
}

/** Throws if `bytes` are cut off or not a valid `getHistoryParts` answer. */
export function decodeHistoryParts(bytes: Uint8Array): HistoryPartsAnswer {
  const { meta, parts } = decodeFramedParts(bytes)
  return { summary: projectHistorySchema.parse(meta), parts }
}
