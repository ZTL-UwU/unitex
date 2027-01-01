import {
  contentHashSchema,
  IMPORT_LIMITS,
  namedVersionSchema,
  projectIdSchema,
  projectRecordSchema,
  versionIdSchema,
} from "@unitex/project-model"
import { z } from "zod"

import { roleSchema, type Action } from "./roles.ts"

/** Every route here is under this. See `api-version.ts` in the project model. */
export const API_PREFIX = "/api/v1"

/** The largest file that can be uploaded, as large as one can be imported. */
export const MAX_FILE_BYTES = IMPORT_LIMITS.fileBytes

/**
 * Who may call a route: anyone, anyone signed in, only administrators, or
 * members of the project whose role allows the action. To everyone else the
 * project does not exist.
 */
export type Access = "anyone" | "account" | "admin" | { project: Action }

/** Raw content in place of JSON. */
export const BYTES = "bytes"

export interface Route {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  /** Names its parameters as `:name`. */
  path: `/${string}`
  access: Access
  params?: z.ZodObject
  body?: z.ZodType | typeof BYTES
  /** Left out if there is nothing to say but that it worked. */
  answer?: z.ZodType | typeof BYTES
}

export const signInProviderSchema = z.enum(["oidc", "google"])
export type SignInProvider = z.infer<typeof signInProviderSchema>

const userIdSchema = z.uuid()

export const accountSchema = z.object({
  id: userIdSchema,
  name: z.string(),
  email: z.string(),
  /** The first account of a server. It cannot open projects of others. */
  isAdmin: z.boolean(),
})
export type Account = z.infer<typeof accountSchema>

/** Line breaks, and characters that reverse the text around a name. */
export const UNSAFE_IN_NAMES = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u

/** Anything but spaces and characters that show nothing. */
const VISIBLE =
  /[^\p{White_Space}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u

const nameSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((name) => !UNSAFE_IN_NAMES.test(name), "Has control characters")
    .refine((name) => VISIBLE.test(name), "Has no visible characters")

/** What someone calls themselves, as others see it. */
export const personNameSchema = nameSchema(100)
const emailSchema = z.email().max(254)
export const newPasswordSchema = z.string().min(10).max(128)

const invitationTokenSchema = z.string().min(1).max(100)
const setupCodeSchema = z.string().trim().max(100)

/**
 * A path on this server, for coming back after signing in elsewhere. It is
 * kept in a cookie until then, and browsers drop one that is over 4 KiB.
 */
const returnToSchema = z
  .string()
  .max(500)
  .regex(/^\/(?![/\\])/, "Not a path")
  .refine((path) => !UNSAFE_IN_NAMES.test(path), "Has control characters")

export const projectSchema = projectRecordSchema.extend({
  /** Of the account that asks. */
  role: roleSchema,
})
export type Project = z.infer<typeof projectSchema>

const projectNameSchema = nameSchema(200)
/** As long as `namedVersionSchema` allows. */
const versionNameSchema = nameSchema(200)

export const memberSchema = z.object({
  id: userIdSchema,
  name: z.string(),
  /** Only owners see the addresses of others. */
  email: z.string().nullable(),
  role: roleSchema,
})
export type Member = z.infer<typeof memberSchema>

/** Nobody becomes an owner through a link. An owner can promote them later. */
export const invitedRoleSchema = roleSchema.exclude(["owner"])

export const invitationSchema = z.object({
  id: z.uuid(),
  role: invitedRoleSchema,
  createdAt: z.int(),
  /** Null if it works until someone uses or revokes it. */
  expiresAt: z.int().nullable(),
})
export type Invitation = z.infer<typeof invitationSchema>

/** One that gives an account and no project. */
export const serverInvitationSchema = invitationSchema.omit({ role: true })
export type ServerInvitation = z.infer<typeof serverInvitationSchema>

/** How many days an invitation lasts. Null if it never expires. */
const invitationDays = z.int().min(1).max(30).nullable().default(7)

/** What the app needs to know of a project's history before it loads it. */
export const projectHistorySchema = z.object({
  /** The number of the last update, so the present moment. 0 if it is empty. */
  latest: z.int().min(0),
  /** In the order of their moments. */
  versions: z.array(namedVersionSchema),
  /**
   * Everyone who wrote in the project or named a version, also if they have
   * left it. Accounts that were deleted are missing, and what they wrote has no
   * author.
   */
  people: z.array(z.object({ id: userIdSchema, name: z.string() })),
  /**
   * The end of the visit before this one. A visit ends when the last connection
   * of the account to the project closes, and one that begins within 30 minutes
   * continues it. Null on the first visit. The number can be in the middle of a
   * window.
   */
  lastVisit: z.object({ seq: z.int().min(0), at: z.int() }).nullable(),
  /** Which other people changed the project since then. */
  changedBy: z.array(userIdSchema),
  /**
   * The moment from which on the history has everything. What was there before
   * is from a time without a history, or was folded. 0 if nothing was. Its time
   * is null if it is not known. Null for people who only read or comment.
   */
  completeSince: z
    .object({ seq: z.int().min(0), at: z.int().nullable() })
    .nullable(),
})
export type ProjectHistory = z.infer<typeof projectHistorySchema>

const inProject = z.object({ project: projectIdSchema })
const inVersion = inProject.extend({ version: versionIdSchema })
/** In an address, so it arrives as text. */
const momentSchema = z
  .union([z.int().min(0), z.string().regex(/^\d{1,15}$/)])
  .transform(Number)
const inFile = inProject.extend({ hash: contentHashSchema })
const inMember = inProject.extend({ user: userIdSchema })

export const routes = {
  getTexliveObject: {
    method: "GET",
    path: "/texlive/:hash",
    access: "anyone",
    params: z.object({ hash: contentHashSchema }),
    answer: BYTES,
  },
  /** What the sign-in screen has to offer. */
  getSignInOptions: {
    method: "GET",
    path: "/sign-in/options",
    access: "anyone",
    answer: z.object({
      /**
       * Who can create an account now. `first` means that there is none yet,
       * and that the next one becomes the administrator. It has to send the
       * `setupCode` from the server's log for every method. With `oidc`, only
       * the configured OpenID Connect provider can waive invitations.
       */
      signUp: z.enum(["first", "invitation", "oidc", "open"]),
      /** The name of the configured OpenID Connect provider, if any. */
      oidc: z.string().nullable(),
      /** Older servers omit this and have only the generic provider. */
      google: z.boolean().optional(),
    }),
  },
  getSession: {
    method: "GET",
    path: "/session",
    access: "anyone",
    answer: z.object({ account: accountSchema.nullable() }),
  },
  /** Also signs in. An invitation makes the account a member at once. */
  signUp: {
    method: "POST",
    path: "/sign-up",
    access: "anyone",
    body: z.object({
      name: personNameSchema,
      email: emailSchema,
      password: newPasswordSchema,
      invitation: invitationTokenSchema.optional(),
      /** Only for the first account, see `getSignInOptions`. */
      setupCode: setupCodeSchema.optional(),
    }),
  },
  signIn: {
    method: "POST",
    path: "/sign-in",
    access: "anyone",
    body: z.object({ email: emailSchema, password: z.string().max(128) }),
  },
  /**
   * Answers with the provider's address, for the browser to go to. It comes
   * back to `returnTo`, with `?error=<code>` if signing in failed. Sign-up
   * follows `getSignInOptions`. For someone who already has an account,
   * this accepts the invitation.
   */
  signInWithProvider: {
    method: "POST",
    path: "/sign-in/:provider",
    params: z.object({ provider: signInProviderSchema }),
    access: "anyone",
    body: z.object({
      returnTo: returnToSchema,
      invitation: invitationTokenSchema.optional(),
      setupCode: setupCodeSchema.optional(),
    }),
    answer: z.object({ url: z.url() }),
  },
  signOut: { method: "POST", path: "/sign-out", access: "anyone" },
  /** Signs the account out everywhere else. */
  changePassword: {
    method: "POST",
    path: "/password",
    access: "account",
    body: z.object({
      current: z.string().max(128),
      next: newPasswordSchema,
    }),
  },

  listProjects: {
    method: "GET",
    path: "/projects",
    access: "account",
    answer: z.array(projectSchema),
  },
  createProject: {
    method: "POST",
    path: "/projects",
    access: "account",
    body: z.object({
      name: projectNameSchema,
      /**
       * That `fillProject` follows. Until then no list shows the project, and
       * the server deletes it if nothing comes within a day.
       */
      isUpload: z.boolean().default(false),
    }),
    answer: projectSchema,
  },
  getProject: {
    method: "GET",
    path: "/projects/:project",
    access: { project: "read" },
    params: inProject,
    answer: projectSchema,
  },
  renameProject: {
    method: "PATCH",
    path: "/projects/:project",
    access: { project: "edit" },
    params: inProject,
    body: z.object({ name: projectNameSchema }),
  },
  deleteProject: {
    method: "DELETE",
    path: "/projects/:project",
    access: { project: "manage" },
    params: inProject,
  },

  /**
   * Gives a new project its first content: a Yjs update with the whole document
   * of a `createProject` from the project model, up to `MAX_DOCUMENT_BYTES`.
   * Until then the synced document is empty, and edits to it are ignored. Only
   * the first call works, and the content of the others is thrown away.
   */
  fillProject: {
    method: "POST",
    path: "/projects/:project/document",
    access: { project: "edit" },
    params: inProject,
    body: BYTES,
  },

  /**
   * People who only read or comment get `latest` and the versions, without who
   * made them. The rest is empty for them.
   */
  getHistory: {
    method: "GET",
    path: "/projects/:project/history",
    access: { project: "read" },
    params: inProject,
    answer: projectHistorySchema,
  },
  /**
   * The summary (`ProjectHistory`) and what came after a number, both of one
   * moment in the database, encoded with `encodeHistoryParts`. 0 gives all. If
   * a merged window contains the number, the whole window comes and replaces
   * what the client had after the window before it.
   *
   * People who only read or comment always get everything, folded at the named
   * versions and the present, with 0 for all times and without authors.
   *
   * The answer can break off if the server folds the history at this moment.
   * Then ask again.
   */
  getHistoryParts: {
    method: "GET",
    path: "/projects/:project/history/parts/:after",
    access: { project: "read" },
    params: inProject.extend({ after: momentSchema }),
    answer: BYTES,
  },
  /**
   * Names a moment. With null it is the present: all that the server has stored,
   * so wait until the client's own edits are saved. The answer has the real
   * number, which is the end of the window that contains the given one.
   *
   * If there is a version with this ID, nothing changes and the answer is that
   * one. `too-large` means that there is no room for more versions: there are
   * `MAX_NAMED_VERSIONS`, or the text that they keep takes too much space.
   */
  nameVersion: {
    method: "PUT",
    path: "/projects/:project/versions/:version",
    access: { project: "edit" },
    params: inVersion,
    body: z.object({
      name: versionNameSchema,
      seq: z.int().min(1).nullable(),
    }),
    answer: namedVersionSchema,
  },
  renameVersion: {
    method: "PATCH",
    path: "/projects/:project/versions/:version",
    access: { project: "edit" },
    params: inVersion,
    body: z.object({ name: versionNameSchema }),
  },
  /** Its text stays in the history until that gets too large. */
  deleteVersion: {
    method: "DELETE",
    path: "/projects/:project/versions/:version",
    access: { project: "edit" },
    params: inVersion,
  },

  listMembers: {
    method: "GET",
    path: "/projects/:project/members",
    access: { project: "read" },
    params: inProject,
    answer: z.array(memberSchema),
  },
  changeRole: {
    method: "PATCH",
    path: "/projects/:project/members/:user",
    access: { project: "manage" },
    params: inMember,
    body: z.object({ role: roleSchema }),
  },
  /** Also takes back the invitations that the member made. */
  removeMember: {
    method: "DELETE",
    path: "/projects/:project/members/:user",
    access: { project: "manage" },
    params: inMember,
  },
  leaveProject: {
    method: "POST",
    path: "/projects/:project/leave",
    access: { project: "read" },
    params: inProject,
  },

  listInvitations: {
    method: "GET",
    path: "/projects/:project/invitations",
    access: { project: "manage" },
    params: inProject,
    answer: z.array(invitationSchema),
  },
  /**
   * Each invitation lets one person in. The token is sent only this once. Put
   * it after the `#` of a link, so that it stays out of the logs of servers.
   */
  createInvitation: {
    method: "POST",
    path: "/projects/:project/invitations",
    access: { project: "manage" },
    params: inProject,
    body: z.object({
      role: invitedRoleSchema,
      days: invitationDays,
    }),
    answer: z.object({
      invitation: invitationSchema,
      token: invitationTokenSchema,
    }),
  },
  revokeInvitation: {
    method: "DELETE",
    path: "/projects/:project/invitations/:invitation",
    access: { project: "manage" },
    params: inProject.extend({ invitation: z.uuid() }),
  },
  listServerInvitations: {
    method: "GET",
    path: "/invitations",
    access: "admin",
    answer: z.array(serverInvitationSchema),
  },
  /** Lets one person create an account, as `createInvitation` does. */
  createServerInvitation: {
    method: "POST",
    path: "/invitations",
    access: "admin",
    body: z.object({ days: invitationDays }),
    answer: z.object({
      invitation: serverInvitationSchema,
      token: invitationTokenSchema,
    }),
  },
  revokeServerInvitation: {
    method: "DELETE",
    path: "/invitations/:invitation",
    access: "admin",
    params: z.object({ invitation: z.uuid() }),
  },
  /** What someone sees before they accept. The token is the permission. */
  viewInvitation: {
    method: "POST",
    path: "/invitations/view",
    access: "anyone",
    body: z.object({ token: invitationTokenSchema }),
    answer: z.object({
      invitedBy: z.string(),
      /** Null if the invitation is only for an account. */
      project: z
        .object({
          name: z.string(),
          role: invitedRoleSchema,
          /** Of whoever asks. Null if they are signed out or no member. */
          ownRole: roleSchema.nullable(),
        })
        .nullable(),
      expiresAt: z.int().nullable(),
    }),
  },
  /**
   * For a member this changes nothing, and the invitation stays unused. So does
   * one that is only for an account, and the answer is null.
   */
  acceptInvitation: {
    method: "POST",
    path: "/invitations/accept",
    access: "account",
    body: z.object({ token: invitationTokenSchema }),
    answer: projectSchema.nullable(),
  },

  /** Which of these files the project does not have, so have to be uploaded. */
  findMissingFiles: {
    method: "POST",
    path: "/projects/:project/files/missing",
    access: { project: "read" },
    params: inProject,
    body: z.object({
      hashes: z.array(contentHashSchema).max(IMPORT_LIMITS.entries),
    }),
    answer: z.object({ missing: z.array(contentHashSchema) }),
  },
  /**
   * How to send a file, see `sendFile`.
   * - `stored`: not at all, because the project has it.
   * - `server`: with `uploadFile`.
   * - `link`: to this address with `PUT`, which begins within a minute and has
   *   just this size. Then comes `finishUpload`.
   */
  beginUpload: {
    method: "POST",
    path: "/projects/:project/files/:hash/begin",
    access: { project: "edit" },
    params: inFile,
    body: z.object({ size: z.int().nonnegative() }),
    answer: z.discriminatedUnion("to", [
      z.object({ to: z.enum(["stored", "server"]) }),
      z.object({ to: z.literal("link"), link: z.url() }),
    ]),
  },
  /** The file is where the link led to, so the project has it from now on. */
  finishUpload: {
    method: "POST",
    path: "/projects/:project/files/:hash/finish",
    access: { project: "edit" },
    params: inFile,
  },
  /** Up to `MAX_FILE_BYTES`. Refused if `beginUpload` does not say `server`. */
  uploadFile: {
    method: "PUT",
    path: "/projects/:project/files/:hash",
    access: { project: "edit" },
    params: inFile,
    body: BYTES,
  },
  /**
   * It can answer with a redirect to a link that works for a minute and leads
   * to where the server keeps its files. Then nobody has checked the content, so
   * compare its hash.
   */
  downloadFile: {
    method: "GET",
    path: "/projects/:project/files/:hash",
    access: { project: "read" },
    params: inFile,
    answer: BYTES,
  },
} as const satisfies Record<string, Route>

export type Routes = typeof routes
export type RouteName = keyof Routes
