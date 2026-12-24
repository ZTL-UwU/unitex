import {
  exportZip,
  importZip,
  type Bytes,
  type ExportedFile,
  type ImportResult,
} from "@unitex/project-model"

/** Packs and unpacks away from the page, which would freeze meanwhile. */
export type ZipRequest = { unpack: Uint8Array } | { pack: ExportedFile[] }
export type ZipAnswer =
  { unpacked: ImportResult } | { packed: Bytes } | { error: string }

// This package has no types for workers.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ZipRequest>) => void) | null
  postMessage(answer: ZipAnswer, transfer?: Transferable[]): void
}

scope.onmessage = ({ data }) => {
  try {
    if ("unpack" in data) {
      scope.postMessage({ unpacked: importZip(data.unpack) })
    } else {
      const packed = exportZip(data.pack)
      scope.postMessage({ packed }, [packed.buffer])
    }
  } catch (error) {
    scope.postMessage({ error: String(error) })
  }
}
