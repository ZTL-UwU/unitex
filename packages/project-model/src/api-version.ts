import { z } from "zod"

/**
 * How an app and a server that were released at different times agree.
 *
 * `GET /api/version` needs no sign-in, never moves and answers `ServerVersion`.
 * Every other route, WebSockets included, is under `/api/v<agreed number>/`.
 * The number goes up when an older app or server would misunderstand a message.
 */
export const VERSION_ROUTE = "/api/version"

export const apiRangeSchema = z
  .object({ min: z.int().min(1), max: z.int().min(1) })
  .refine(({ min, max }) => min <= max, "min is above max")
/** The API versions that one side can speak, inclusive. */
export type ApiRange = z.infer<typeof apiRangeSchema>

/** What this build speaks, as app and as server. */
export const API_RANGE: ApiRange = { min: 1, max: 1 }

/** Later servers may add keys. Unknown ones are dropped, not refused. */
export const serverVersionSchema = z.object({
  /** Tells a unitex server from any other site that answers. */
  product: z.literal("unitex"),
  /** The release, for people to read. Never compare it. */
  release: z.string().max(100),
  api: apiRangeSchema,
})
export type ServerVersion = z.infer<typeof serverVersionSchema>

export type ApiAgreement =
  { ok: true; version: number } | { ok: false; outdated: "app" | "server" }

/** The newest version both speak, or which side needs an update. */
export function agreeOnApiVersion(
  server: ApiRange,
  app: ApiRange = API_RANGE
): ApiAgreement {
  if (app.max < server.min) return { ok: false, outdated: "app" }
  if (server.max < app.min) return { ok: false, outdated: "server" }
  return { ok: true, version: Math.min(app.max, server.max) }
}
