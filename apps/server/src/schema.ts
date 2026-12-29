import { roleSchema } from "@unitex/server-api"
import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

/**
 * The tables. After a change, `bun run --filter @unitex/server migration` writes
 * the migration, and a test fails if you forget. Never edit one that has been
 * released.
 */

const time = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 3 })

const bytes = customType<{ data: Uint8Array }>({ dataType: () => "bytea" })

// Better Auth reads and writes these four, by the names of their properties.

export const user = pgTable("user", {
  id: uuid().primaryKey(),
  name: text().notNull(),
  /** In lower case. Nobody checks that it belongs to the person. */
  email: text().notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text(),
  isAdmin: boolean("is_admin").notNull().default(false),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
})

export const session = pgTable(
  "session",
  {
    id: uuid().primaryKey(),
    token: text().notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: time("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (table) => [index().on(table.userId)]
)

/** A way to sign in: a password, or an identity at the OIDC provider. */
export const account = pgTable(
  "account",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(),
    accountId: text("account_id").notNull(),
    /** Hashed with scrypt. */
    password: text(),
    // The provider's tokens. `accounts.ts` never stores them.
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index().on(table.userId),
    unique().on(table.providerId, table.accountId),
  ]
)

/** Better Auth insists on this table. Nothing here uses it yet. */
export const verification = pgTable(
  "verification",
  {
    id: uuid().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: time("expires_at").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (table) => [index().on(table.identifier)]
)

export const project = pgTable("project", {
  id: uuid().primaryKey(),
  name: text().notNull(),
  createdAt: time("created_at").notNull(),
  updatedAt: time("updated_at").notNull(),
  /** Hidden until it has a document, see `isUpload` of the API. */
  isUpload: boolean("is_upload").notNull().default(false),
})

export const role = pgEnum("role", roleSchema.enum)

export const projectMember = pgTable(
  "project_member",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    // No cascade: deleting an account must first deal with projects that would
    // lose their last owner.
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    role: role().notNull(),
    // A visit lasts from the first connection to the project until the last one
    // closes. These two are when it ended and the number of the last update
    // then, and null while it lasts. See `sync/visits.ts`.
    leftAt: time("left_at"),
    leftSeq: bigint("left_seq", { mode: "number" }),
    /** The same for the visit before that one. */
    lastVisitAt: time("last_visit_at"),
    lastVisitSeq: bigint("last_visit_seq", { mode: "number" }),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index().on(table.userId),
  ]
)

/**
 * An invitation that nobody used yet. Using or revoking one deletes it. Without
 * a project and a role, it only lets someone create an account.
 */
export const invitation = pgTable(
  "invitation",
  {
    id: uuid().primaryKey(),
    projectId: uuid("project_id").references(() => project.id, {
      onDelete: "cascade",
    }),
    role: role(),
    /** SHA-256. The token itself is nowhere but in the link. */
    tokenHash: text("token_hash").notNull().unique(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: time("created_at").notNull(),
    /** Null if it works until someone uses or revokes it. */
    expiresAt: time("expires_at"),
  },
  (table) => [
    index().on(table.projectId),
    check(
      "invitation_project_and_role",
      sql`(${table.projectId} is null) = (${table.role} is null)`
    ),
  ]
)

/**
 * Which project has which file. All projects share one `BlobStore`, so this is
 * what allows someone to read a file: knowing its hash is not enough. Only an
 * upload of the content adds a row.
 */
export const projectFile = pgTable(
  "project_file",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    hash: text().notNull(),
    size: bigint({ mode: "number" }).notNull(),
    addedAt: time("added_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.hash] }),
    // For finding files that no project has any more.
    index().on(table.hash),
  ]
)

/** What a project keeps in Yjs. Comments will be a second document. */
export const documentKind = pgEnum("document_kind", ["source"])

/**
 * The Yjs documents of projects. One is `state` and then the updates after it.
 * Only `sync/documents.ts` and `sync/history.ts` read and write these tables.
 */
export const document = pgTable(
  "document",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    kind: documentKind().notNull(),
    /** The number of the last update. */
    seq: bigint({ mode: "number" }).notNull(),
    /** All updates up to some number, merged. Null until that first happens. */
    state: bytes(),
    /** As in `StoredHistory` of the project model. */
    completeSince: bigint("complete_since", { mode: "number" })
      .notNull()
      .default(0),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.kind] })]
)

export const documentUpdate = pgTable(
  "document_update",
  {
    projectId: uuid("project_id").notNull(),
    kind: documentKind().notNull(),
    seq: bigint({ mode: "number" }).notNull(),
    at: time("at").notNull(),
    /**
     * Who wrote it. Null if nobody knows. No reference, as in `documentPart`:
     * edits must be stored even if their author's account was just deleted.
     */
    userId: uuid("user_id"),
    update: bytes().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.kind, table.seq] }),
    foreignKey({
      columns: [table.projectId, table.kind],
      foreignColumns: [document.projectId, document.kind],
    }).onDelete("cascade"),
  ]
)

/**
 * What happened to a document up to its `state`, as in `HistoryPart` of the
 * project model. The updates after that are in `documentUpdate`.
 */
export const documentPart = pgTable(
  "document_part",
  {
    projectId: uuid("project_id").notNull(),
    kind: documentKind().notNull(),
    /** The last number of its window. */
    seq: bigint({ mode: "number" }).notNull(),
    /** Tells the parts of one window apart. */
    index: integer().notNull(),
    first: bigint({ mode: "number" }).notNull(),
    startAt: time("start_at").notNull(),
    endAt: time("end_at").notNull(),
    /** May be an account that was deleted, and then nobody gets to know it. */
    userId: uuid("user_id"),
    update: bytes().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.projectId, table.kind, table.seq, table.index],
    }),
    foreignKey({
      columns: [table.projectId, table.kind],
      foreignColumns: [document.projectId, document.kind],
    }).onDelete("cascade"),
  ]
)

/** Moments that someone gave a name. */
export const documentVersion = pgTable(
  "document_version",
  {
    projectId: uuid("project_id").notNull(),
    kind: documentKind().notNull(),
    /** Chosen by the client, so only unique in its document. */
    id: uuid().notNull(),
    seq: bigint({ mode: "number" }).notNull(),
    name: text().notNull(),
    createdAt: time("created_at").notNull(),
    createdBy: uuid("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.kind, table.id] }),
    foreignKey({
      columns: [table.projectId, table.kind],
      foreignColumns: [document.projectId, document.kind],
    }).onDelete("cascade"),
  ]
)
