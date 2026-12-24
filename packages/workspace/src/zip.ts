import type { Bytes, ExportedFile, ImportResult } from "@unitex/project-model"

import type { ZipAnswer, ZipRequest } from "./zip.worker.ts"

function ask(request: ZipRequest): Promise<ZipAnswer> {
  const worker = new Worker(new URL("./zip.worker.ts", import.meta.url), {
    type: "module",
  })
  return new Promise<ZipAnswer>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<ZipAnswer>) => resolve(data)
    worker.onerror = (event) =>
      reject(new Error(event.message || "The worker could not start"))
    worker.postMessage(request)
  }).finally(() => worker.terminate())
}

export async function unpackZip(zip: Uint8Array): Promise<ImportResult> {
  const answer = await ask({ unpack: zip })
  if ("unpacked" in answer) return answer.unpacked
  throw new Error("error" in answer ? answer.error : "Wrong answer")
}

export async function packZip(files: ExportedFile[]): Promise<Bytes> {
  const answer = await ask({ pack: files })
  if ("packed" in answer) return answer.packed
  throw new Error("error" in answer ? answer.error : "Wrong answer")
}
