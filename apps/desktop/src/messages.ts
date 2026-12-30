import {
  sessionRequestSchema,
  sessionResponseSchema,
} from "@unitex/compiler-api"
import {
  bytesSchema,
  contentHashSchema,
  fileChangeSchema,
  namedVersionSchema,
  projectIdSchema,
  projectPathSchema,
  projectRecordSchema,
  snapshotFileSchema,
  versionIdSchema,
} from "@unitex/project-model"
import { z } from "zod"

import { projectKeySchema } from "./project-key.ts"
import { serverRequests, socketSaidSchema } from "./servers.ts"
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
/** Also of a server. `storage` is only for those of this computer. */
const anyProject = projectKeySchema
const hash = contentHashSchema
const cursor = z.int().nonnegative()
const version = versionIdSchema
const versionName = namedVersionSchema.shape.name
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
  z.strictObject({
    op: z.literal("compact"),
    project,
    cursor,
    data,
    keep: z.enum(["history", "nothing"]),
  }),
  z.strictObject({ op: z.literal("history"), project, after: cursor }),
  z.strictObject({
    op: z.literal("nameVersion"),
    project,
    version,
    name: versionName,
    seq: cursor.nullable(),
  }),
  z.strictObject({
    op: z.literal("renameVersion"),
    project,
    version,
    name: versionName,
  }),
  z.strictObject({ op: z.literal("deleteVersion"), project, version }),
  z.strictObject({ op: z.literal("deleteDocument"), project }),
  z.strictObject({ op: z.literal("putBlob"), data }),
  z.strictObject({ op: z.literal("blob"), hash }),
  z.strictObject({ op: z.literal("hasBlob"), hash }),
  z.strictObject({ op: z.literal("deleteBlob"), hash }),
  z.strictObject({ op: z.literal("blobs") }),
  z.strictObject({ op: z.literal("upload"), token, offset: cursor, chunk }),
  z.strictObject({ op: z.literal("download"), token, offset: cursor }),
])

export const blobInfo = z.object({ hash, size: cursor, storedAt: z.int() })
export const storageValue = z.union([
  z.null(),
  z.boolean(),
  hash,
  projectRecordSchema,
  z.array(projectRecordSchema),
  z.array(blobInfo),
  namedVersionSchema,
  // `data` is from `encodeParts`.
  z.object({
    data,
    versions: z.array(namedVersionSchema),
    completeSince: cursor,
  }),
  z.object({ data, cursor }),
])
export const storageError = z.enum([
  "newer",
  "damaged",
  "full",
  "failed",
  "limit",
  "too-many-versions",
])
const storageOutput = z.union([
  z.object({ error: storageError }),
  z.object({ value: storageValue }),
])
export type StorageRequest = z.output<typeof storageInput>
export type StorageReply = z.output<typeof storageOutput>

/** The compilers of this computer. The page picks from them by ID. */
const compilersSchema = z.object({
  system: z.enum(["linux", "macos", "windows"]),
  compilers: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      language: z.enum(["latex", "typst"]),
      /** It tells where in the PDF each line is. */
      hasSynctex: z.boolean(),
    })
  ),
  /** Descriptions in the app's folder that cannot be used. */
  problems: z.array(z.object({ file: z.string(), reason: z.string() })),
})
export type Compilers = z.output<typeof compilersSchema>

/** Why a folder cannot be used: `FolderProblem` of the project folder. */
export const folderProblemSchema = z.enum([
  ...["missing", "not-a-folder", "not-allowed", "read-only", "full"],
  ...["in-use", "name-too-long", "swapped", "disk", "unsuitable", "taken"],
  ...["busy", "other-folder", "records", "records-damaged", "closed"],
] as const)
export type FolderProblem = z.output<typeof folderProblemSchema>

/** What a person chose for a project on this computer. It is never synced. */
const choicesSchema = z.object({
  /** Where the project is also written to. */
  folder: z.string().nullable(),
  /** The document may run programs. */
  shellEscape: z.boolean(),
  /** Why the last choice did not work. */
  problem: folderProblemSchema.optional(),
  /**
   * The person was not asked, because the project's server could not say what it
   * is called.
   */
  isNameUnknown: z.literal(true).optional(),
  /** Neither here: nobody is known to be signed in to the project's server. */
  isAccountUnknown: z.literal(true).optional(),
})
export type Choices = z.output<typeof choicesSchema>

const unavailable = z.array(projectPathSchema)
const folderInput = z.discriminatedUnion("op", [
  /** `startOver`: also if it is not the folder that it was. */
  z.strictObject({
    op: z.literal("open"),
    project: anyProject,
    startOver: z.boolean(),
  }),
  z.strictObject({
    op: z.literal("write"),
    project: anyProject,
    files: z.array(snapshotFileSchema),
    unavailable,
  }),
  z.strictObject({
    op: z.literal("apply"),
    project: anyProject,
    changes: z.array(fileChangeSchema),
    unavailable,
  }),
  z.strictObject({ op: z.literal("check"), project: anyProject }),
  z.strictObject({
    op: z.literal("read"),
    project: anyProject,
    path: projectPathSchema,
  }),
  z.strictObject({
    op: z.literal("settle"),
    project: anyProject,
    path: projectPathSchema,
    found: hash.nullable(),
  }),
])
export type FolderRequest = z.output<typeof folderInput>

const conflictSchema = z.object({
  path: projectPathSchema,
  kind: z.enum(["changed", "deleted", "foreign", "blocked"]),
  found: hash.nullable(),
  deleting: z.boolean(),
})
export type Conflict = z.output<typeof conflictSchema>
const folderOutput = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(false), problem: folderProblemSchema }),
  z.object({
    ok: z.literal(true),
    conflicts: z.array(conflictSchema).optional(),
    skipped: z
      .array(
        z.object({
          path: projectPathSchema,
          reason: z.enum(["acts-by-itself", "misread-name", "clash"]),
        })
      )
      .optional(),
    failed: z
      .array(
        z.object({ path: projectPathSchema, problem: folderProblemSchema })
      )
      .optional(),
    /** For `read`. Null if there is no file that could be read. */
    version: z.object({ bytes: bytesSchema, hash }).nullable().optional(),
    /** For `read`. There is one, but no project takes it. */
    isTooLarge: z.boolean().optional(),
  }),
])
export type FolderReply = z.output<typeof folderOutput>

const linkRefusalSchema = z.object({
  reason: z.enum(["too-long", "kind", "deceiving", "failed"]),
  /** Its start, for showing. */
  address: z.string().max(100),
})
export type LinkRefusal = z.output<typeof linkRefusalSchema>

/**
 * - `hidden`: there is no place to download it from.
 * - `open`: the person was not asked yet, or closed the question.
 */
const texyonSchema = z.enum(["hidden", "open", "refused", "agreed"])
export type TexyonState = z.output<typeof texyonSchema>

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
  /**
   * For when the projects cannot be read:
   *
   * - `reopen`: tries again.
   * - `show`: shows their file in its folder.
   * - `setAside`: asks, then renames the file and starts without projects.
   *
   * True if the page should read them again.
   */
  repairStorage: {
    input: z.enum(["reopen", "show", "setAside"]),
    output: z.boolean(),
  },
  getCompilers: { input: z.undefined(), output: compilersSchema },
  /**
   * A call of a compiler session. `compilerSaid` brings what comes back. A
   * session that opens with `isPast` builds an older state, in a folder of its
   * own that goes when it closes.
   */
  callCompiler: {
    input: z.strictObject({
      project: anyProject,
      call: sessionRequestSchema,
      isPast: z.literal(true).optional(),
    }),
    output: z.undefined(),
  },
  /**
   * What applies to a project on this computer. The main process asks the
   * person in a dialog of the system, for the folder and before it allows
   * programs. Without `ask`, it only tells. What someone chose for a project
   * of a server holds only while the same account is signed in there.
   * `repairRecords` is for the problem `records-damaged`.
   */
  choices: {
    input: z.strictObject({
      project: anyProject,
      ask: z
        .enum([
          ...["chooseFolder", "leaveFolder", "showFolder"],
          ...["allowShellEscape", "forbidShellEscape", "repairRecords"],
        ] as const)
        .optional(),
    }),
    output: choicesSchema,
  },
  /** The folder that the person chose for the project. */
  folder: { input: folderInput, output: folderOutput },
  /** The sites whose links open without asking, after `forget` is left out. */
  getSites: {
    input: z.strictObject({ forget: z.string().optional() }),
    output: z.array(z.string()),
  },
  /** With `offer`, asks the person whether to download it. */
  texyon: {
    input: z.strictObject({ offer: z.boolean() }),
    output: texyonSchema,
  },
  ...serverRequests,
  ...texlabRequests,
}

/** What the main process tells the page. */
export const events = {
  /** Someone chose "About unitex" in the menu. */
  aboutChosen: z.undefined(),
  compilerSaid: sessionResponseSchema,
  linkRefused: linkRefusalSchema,
  socketSaid: socketSaidSchema,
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
