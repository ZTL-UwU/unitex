import {
  bytesSchema,
  contentHashSchema,
  projectIdSchema,
  projectRecordSchema,
  savedVersionSchema,
  versionIdSchema,
} from "@unitex/project-model"
import { z } from "zod"

import { texlabRequests } from "./texlab.ts"

// Keep copies made by Electron and the main process small. Only the last
// message of a large transfer writes.
export const chunkSize = 1024 * 1024
export const transferLimit = 512 * chunkSize
const chunk = bytesSchema.refine(
  (value) =>
    value.byteLength <= chunkSize && value.buffer.byteLength <= chunkSize
)
const project = projectIdSchema
const hash = contentHashSchema
const id = versionIdSchema
const cursor = z.int().nonnegative()
const token = z.uuid()
const data = z.union([
  chunk,
  z.strictObject({ token, size: z.int().positive().max(transferLimit) }),
])

const storageInput = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("projects") }),
  z.strictObject({ op: z.literal("project"), project }),
  z.strictObject({
    op: z.literal("putProject"),
    record: projectRecordSchema.strict(),
  }),
  z.strictObject({ op: z.literal("deleteProject"), project }),
  z.strictObject({ op: z.literal("append"), project, data }),
  z.strictObject({ op: z.literal("load"), project }),
  z.strictObject({ op: z.literal("compact"), project, cursor, data }),
  z.strictObject({ op: z.literal("deleteDocument"), project }),
  z.strictObject({
    op: z.literal("saveVersion"),
    project,
    version: savedVersionSchema.strict(),
    data,
  }),
  z.strictObject({ op: z.literal("versions"), project }),
  z.strictObject({ op: z.literal("version"), project, id }),
  z.strictObject({ op: z.literal("deleteVersion"), project, id }),
  z.strictObject({ op: z.literal("putBlob"), data }),
  z.strictObject({ op: z.literal("blob"), hash }),
  z.strictObject({ op: z.literal("hasBlob"), hash }),
  z.strictObject({ op: z.literal("deleteBlob"), hash }),
  z.strictObject({ op: z.literal("blobs") }),
  z.strictObject({ op: z.literal("upload"), token, offset: cursor, chunk }),
  z.strictObject({ op: z.literal("download"), token, offset: cursor }),
  z.strictObject({
    op: z.literal("import"),
    record: projectRecordSchema.strict(),
    data,
  }),
  z.strictObject({ op: z.literal("migrated") }),
  z.strictObject({ op: z.literal("finishMigration") }),
])

export const blobInfo = z.object({ hash, size: cursor, storedAt: z.int() })
export const storageValue = z.union([
  z.null(),
  z.boolean(),
  hash,
  projectRecordSchema,
  z.array(projectRecordSchema),
  z.array(savedVersionSchema),
  z.array(blobInfo),
  z.object({ data, cursor }),
])
export const storageError = z.enum([
  "newer",
  "damaged",
  "full",
  "failed",
  "limit",
])
const storageOutput = z.union([
  z.object({ error: storageError }),
  z.object({ value: storageValue }),
])
export type StorageRequest = z.output<typeof storageInput>
export type StorageReply = z.output<typeof storageOutput>

/**
 * Everything that the page and the main process say to each other. To add a
 * message, declare it here. The compiler then asks for its line in
 * `preload.ts` and, for a request, for its answer in `main/main.ts`.
 *
 * Whoever receives a message checks it with the schema here. Binary data is a
 * `Uint8Array`: use `bytesSchema` of `@unitex/project-model`.
 *
 * Whatever a request allows, a script that got into the page can do too. So
 * ask for what people want done, such as "open this project", and not for
 * powers, such as "write this file".
 */

/** What the page asks for, and the answer that it gets. */
export const requests = {
  storage: { input: storageInput, output: storageOutput },
  getVersion: { input: z.undefined(), output: z.string() },
  /** The window's buttons, menus and dialogs follow the page. */
  setTheme: {
    input: z.enum(["light", "dark", "system"]),
    output: z.undefined(),
  },
  ...texlabRequests,
}

/** What the main process tells the page. */
export const events = {
  /** Someone chose "About unitex" in the menu. */
  aboutChosen: z.undefined(),
}

type Requests = typeof requests
type Events = typeof events
export type RequestName = keyof Requests
export type EventName = keyof Events

export type Input<Name extends RequestName> = z.output<Requests[Name]["input"]>
export type Output<Name extends RequestName> = z.output<
  Requests[Name]["output"]
>
export type EventValue<Name extends EventName> = z.output<Events[Name]>

/** No argument for a message that carries nothing. */
type Argument<Value> = [undefined] extends [Value] ? [] : [value: Value]

/** The functions that the preload script gives the page, and nothing else. */
export type Bridge = {
  [Name in RequestName]: (
    ...input: Argument<z.input<Requests[Name]["input"]>>
  ) => Promise<unknown>
} & {
  [Name in EventName as `on${Capitalize<Name>}`]: (
    listener: (value: unknown) => void
  ) => () => void
}

/** The same functions, once the page has checked what comes back. */
export type Desktop = {
  [Name in RequestName]: (
    ...input: Argument<z.input<Requests[Name]["input"]>>
  ) => Promise<Output<Name>>
} & {
  /** Returns how to stop listening. */
  [Name in EventName as `on${Capitalize<Name>}`]: (
    listener: (value: EventValue<Name>) => void
  ) => () => void
}
