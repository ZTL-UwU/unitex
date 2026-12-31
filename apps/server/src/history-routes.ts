import { createGzip } from "node:zlib"

import type { ProjectId } from "@unitex/project-model"
import { can } from "@unitex/server-api"

import type { Handlers } from "./api.ts"
import type { Database } from "./database.ts"
import {
  deleteVersion,
  describeHistory,
  renameVersion,
} from "./sync/history.ts"
import type { Sync } from "./sync/sync.ts"

const sourceOf = (project: ProjectId) => ({ project, kind: "source" }) as const

/** Level 4 compresses a 2.7 MB history 2.6x in ~6 ms of CPU. */
const GZIP_LEVEL = 4

function acceptsGzip(header: string | null): boolean {
  if (!header) return false
  return header.split(",").some((part) => {
    const [encoding, ...params] = part.trim().toLowerCase().split(";")
    if (encoding?.trim() !== "gzip") return false
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="))
    return q === undefined || Number(q.slice(2)) > 0
  })
}

/**
 * Compresses a `ReadableStream` with gzip without holding the whole answer in
 * memory. If the source errors, the gzip stream is destroyed without its EOF
 * trailer so the client still sees a broken answer.
 */
function gzipStream(
  source: ReadableStream<Uint8Array>
): ReadableStream<Uint8Array> {
  const gzip = createGzip({ level: GZIP_LEVEL })
  const reader = source.getReader()
  let ended = false
  return new ReadableStream<Uint8Array>({
    start(controller) {
      gzip.on("data", (chunk: Uint8Array) => {
        controller.enqueue(
          new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        )
      })
      gzip.on("end", () => controller.close())
      gzip.on("error", (error) => controller.error(error))
    },
    async pull(controller) {
      while (!ended && (controller.desiredSize ?? 0) > 0) {
        let result: Awaited<ReturnType<typeof reader.read>>
        try {
          result = await reader.read()
        } catch (error) {
          ended = true
          gzip.destroy(
            error instanceof Error ? error : new Error(String(error))
          )
          return
        }
        // The reader can have left in the meantime.
        if (ended) return
        if (result.done) {
          ended = true
          gzip.end()
          return
        }
        await new Promise<void>((resolve) => {
          const done = () => {
            gzip.off("close", done)
            resolve()
          }
          gzip.once("close", done)
          gzip.write(result.value, done)
        })
      }
    },
    async cancel(reason) {
      ended = true
      gzip.destroy()
      await reader.cancel(reason).catch(() => {})
    },
  })
}

/**
 * What happened to a project. Whoever may not edit it gets to know only what
 * the named versions and the present contain, not who wrote it and when.
 */
export function createHistoryRoutes(db: Database, sync: Sync) {
  return {
    getHistory: async ({ params: { project }, account, role, visit }) =>
      describeHistory(
        db,
        sourceOf(project),
        can(role, "edit")
          ? {
              account: account.id,
              lastVisit: await sync.lastVisit(project, account.id, visit),
            }
          : null
      ),

    async getHistoryParts({
      request,
      params: { project, after },
      account,
      role,
      visit,
    }) {
      const { body, bytes } = await sync.historyParts(
        project,
        account.id,
        can(role, "edit") ? after : null,
        visit
      )
      if (acceptsGzip(request.headers.get("accept-encoding"))) {
        return new Response(gzipStream(body), {
          headers: {
            "content-type": "application/octet-stream",
            "content-encoding": "gzip",
            vary: "accept-encoding",
            "content-disposition": "attachment",
          },
        })
      }
      return new Response(body, {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(bytes),
          vary: "accept-encoding",
          "content-disposition": "attachment",
        },
      })
    },

    nameVersion: ({ params: { project, version }, account, body }) =>
      sync.nameVersion(project, account.id, { id: version, ...body }),
    renameVersion: ({ params: { project, version }, body }) =>
      renameVersion(db, sourceOf(project), version, body.name),
    deleteVersion: ({ params: { project, version } }) =>
      deleteVersion(db, sourceOf(project), version),
  } satisfies Partial<Handlers>
}
