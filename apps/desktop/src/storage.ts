import {
  contentHashSchema,
  projectRecordSchema,
  savedVersionSchema,
  type Bytes,
  type ProjectId,
  type ProjectStorage,
} from "@unitex/project-model"
import { z } from "zod"

import { unpack } from "./frames.ts"
import {
  blobInfo,
  chunkSize,
  transferLimit,
  type StorageRequest,
  type StorageReply,
} from "./messages.ts"

/** Its message is one of `StorageProblem` in `packages/app-ui`. */
function storageError(why: string) {
  const error = new Error(why)
  error.name = "StorageError"
  return error
}

type Value = Extract<StorageReply, { value: unknown }>["value"]
type Data = Extract<StorageRequest, { op: "append" }>["data"]

/** Projects in the database that the main process keeps. */
export function desktopStorage(bridge: {
  storage(request: StorageRequest): Promise<StorageReply>
}): ProjectStorage {
  async function ask(request: StorageRequest) {
    const reply = await bridge.storage(request)
    if ("error" in reply) {
      if (reply.error === "full")
        throw new DOMException("full", "QuotaExceededError")
      throw storageError(reply.error)
    }
    return reply.value
  }

  function* uploads(token: string, bytes: Bytes): Generator<StorageRequest> {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.slice(offset, offset + chunkSize)
      yield { op: "upload", token, offset, chunk }
    }
  }

  async function send(bytes: Bytes): Promise<Data> {
    if (bytes.length <= chunkSize) return bytes
    const token = crypto.randomUUID()
    for (const part of uploads(token, bytes)) await ask(part)
    return { token, size: bytes.length }
  }

  async function receive(value: Value) {
    if (!value || typeof value !== "object" || !("data" in value))
      throw new Error("Missing storage data")
    const { data, cursor } = value
    if (data instanceof Uint8Array) return { bytes: data, cursor }
    const bytes = new Uint8Array(data.size)
    for (let offset = 0; offset < data.size; offset += chunkSize) {
      const part = await ask({ op: "download", token: data.token, offset })
      if (
        !part ||
        typeof part !== "object" ||
        !("data" in part) ||
        !(part.data instanceof Uint8Array) ||
        part.data.length !== Math.min(chunkSize, data.size - offset)
      )
        throw new Error("Incomplete storage data")
      bytes.set(part.data, offset)
    }
    return { bytes, cursor }
  }

  /** Hands everything over before it waits, because the page may be closing. */
  async function append(project: ProjectId, bytes: Uint8Array) {
    if (bytes.length > transferLimit) throw storageError("limit")
    const copy = new Uint8Array(bytes)
    if (copy.length <= chunkSize) {
      await ask({ op: "append", project, data: copy })
      return
    }
    const token = crypto.randomUUID()
    await Promise.all([
      ...Array.from(uploads(token, copy), ask),
      ask({ op: "append", project, data: { token, size: copy.length } }),
    ])
  }

  // One transfer at a time, so that large files do not fill the memory. What
  // someone just changed does not wait here: the page may close before its turn.
  let tail = Promise.resolve()
  function run<T>(work: () => Promise<T>) {
    const result = tail.then(work)
    tail = result.then(
      () => {},
      () => {}
    )
    return result
  }
  function write(bytes: Uint8Array, request: (data: Data) => StorageRequest) {
    if (bytes.length > transferLimit) throw storageError("limit")
    const copy = new Uint8Array(bytes)
    return run(async () => ask(request(await send(copy))))
  }
  const read = (request: StorageRequest) =>
    run(async () => {
      const value = await ask(request)
      return value === null ? null : (await receive(value)).bytes
    })
  const change = (request: StorageRequest) =>
    run(async () => void (await ask(request)))
  return {
    projects: {
      list: () =>
        run(async () =>
          z.array(projectRecordSchema).parse(await ask({ op: "projects" }))
        ),
      get: (project) =>
        run(async () =>
          projectRecordSchema
            .nullable()
            .parse(await ask({ op: "project", project }))
        ),
      put: async (record) =>
        void (await ask({ op: "putProject", record: { ...record } })),
      delete: async (project) =>
        void (await ask({ op: "deleteProject", project })),
    },
    documents: {
      append,
      load: (project) =>
        run(async () => {
          const { bytes, cursor } = await receive(
            await ask({ op: "load", project })
          )
          return { cursor, updates: unpack(bytes) }
        }),
      compact: async (project, cursor, bytes) =>
        void (await write(bytes, (data) => ({
          op: "compact",
          project,
          cursor,
          data,
        }))),
      delete: (project) => change({ op: "deleteDocument", project }),
      saveVersion: async (project, version, bytes) => {
        const record = { ...version }
        await write(bytes, (data) => ({
          op: "saveVersion",
          project,
          version: record,
          data,
        }))
      },
      listVersions: (project) =>
        run(async () =>
          z
            .array(savedVersionSchema)
            .parse(await ask({ op: "versions", project }))
        ),
      loadVersion: (project, id) => read({ op: "version", project, id }),
      deleteVersion: (project, id) =>
        change({ op: "deleteVersion", project, id }),
    },
    blobs: {
      put: async (bytes) =>
        contentHashSchema.parse(
          await write(bytes, (data) => ({ op: "putBlob", data }))
        ),
      get: (hash) => read({ op: "blob", hash }),
      has: (hash) =>
        run(async () => z.boolean().parse(await ask({ op: "hasBlob", hash }))),
      delete: (hash) => change({ op: "deleteBlob", hash }),
      async *list() {
        yield* await run(async () =>
          z.array(blobInfo).parse(await ask({ op: "blobs" }))
        )
      },
    },
  }
}
