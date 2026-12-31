import type { ServerResponse } from "node:http"

import type { Bytes, ProjectId } from "@unitex/project-model"
import {
  API_PREFIX,
  BYTES,
  routes,
  type Account,
  type AnswerOf,
  type Role,
  type Route,
  type RouteName,
  type Routes,
} from "@unitex/server-api"
import { Hono } from "hono"
import type { z } from "zod"

import { isFromOwnPage, readBody, RequestError } from "./http.ts"
import type { Membership } from "./projects.ts"
import type { VisitColumns } from "./sync/visits.ts"

/** Room for the longest list of hashes. */
const MAX_JSON_BYTES = 1024 * 1024
/** From people without an account, who never have much to say. */
const MAX_JSON_BYTES_OF_ANYONE = 16 * 1024

/**
 * What the code behind a route gets. Who calls has been checked against the
 * route's `access`, and what they send against its schemas.
 */
export type Input<R extends Route> = {
  request: Request
  outgoing?: ServerResponse
  params: R extends { params: infer P } ? z.output<P> : unknown
  body: R extends { body: infer B extends z.ZodType } ? z.output<B> : unknown
  /** Reads the body of an upload, up to a size. */
  readBytes(limit: number): Promise<Bytes>
  account: R["access"] extends "anyone" ? null : Account
  /** What the account is in the project of the address. */
  role: R["access"] extends { project: unknown } ? Role : null
  /** Visit columns from the same `project_member` look-up as `role`. */
  visit: R["access"] extends { project: unknown } ? VisitColumns : null
}

/** One for each route. A `Response` is sent as it is. */
export type Handlers = {
  [N in RouteName]: (
    input: Input<Routes[N]>
  ) => Promise<AnswerOf<Routes[N]> | Response>
}

export interface Guard {
  /** Whoever the request's cookie or token belongs to. */
  accountOf(headers: Headers): Promise<Account | null>
  /** Rejects if the account may not do this, see `requireMembership`. */
  requireAccess(
    project: ProjectId,
    account: Account,
    action: Extract<Route["access"], object>["project"]
  ): Promise<Membership>
  origin: string
}

/**
 * The routes of `@unitex/server-api`, and no others. This is the only way to
 * add one, so each has a permission.
 */
export function createApi(handlers: Handlers, guard: Guard): Hono {
  const app = new Hono()

  for (const name of Object.keys(routes) as RouteName[]) {
    const route: Route = routes[name]
    const handle = handlers[name] as (
      input: Record<string, unknown>
    ) => Promise<unknown>

    app.on(route.method, API_PREFIX + route.path, async (context) => {
      const request = context.req.raw
      if (
        route.method !== "GET" &&
        !isFromOwnPage(request.headers, guard.origin)
      ) {
        throw new RequestError("wrong-origin", "Sent from another site")
      }

      // First who it is, then what they send: someone who may not call this
      // does not need to know whether they would have called it right.
      const account =
        route.access === "anyone"
          ? null
          : await guard.accountOf(request.headers)
      if (route.access !== "anyone" && !account) {
        throw new RequestError("signed-out", "Sign in first")
      }
      if (route.access === "admin" && !account!.isAdmin) {
        throw new RequestError("forbidden", "Only for administrators")
      }
      const params = check(route.params, context.req.param(), "address")
      const membership =
        typeof route.access === "object"
          ? await guard.requireAccess(
              params!["project"] as ProjectId,
              account!,
              route.access.project
            )
          : null

      const answer = await handle({
        request,
        outgoing: (context.env as { outgoing?: ServerResponse } | undefined)
          ?.outgoing,
        params,
        body:
          route.body && route.body !== BYTES
            ? check(
                route.body,
                await readJson(
                  request,
                  account ? MAX_JSON_BYTES : MAX_JSON_BYTES_OF_ANYONE
                ),
                "body"
              )
            : null,
        readBytes: (limit: number) => readBody(request, limit),
        account,
        role: membership?.role ?? null,
        visit: membership?.visit ?? null,
      })
      if (answer instanceof Response) return answer
      if (!route.answer || route.answer === BYTES) {
        return new Response(null, { status: 204 })
      }
      // Drops everything that the schema does not name.
      return Response.json(route.answer.parse(answer))
    })
  }
  return app
}

function check<T extends z.ZodType>(
  schema: T | undefined,
  value: unknown,
  what: string
): z.output<T> | null {
  if (!schema) return null
  const { data, error } = schema.safeParse(value)
  if (!error) return data
  const [issue] = error.issues
  const place = [what, ...issue!.path].join(".")
  throw new RequestError("invalid-request", `${place}: ${issue!.message}`)
}

async function readJson(request: Request, limit: number): Promise<unknown> {
  // Forms of other sites cannot send this type.
  const type = request.headers.get("content-type") ?? ""
  if (!/^application\/json\s*(;|$)/i.test(type)) {
    throw new RequestError("invalid-request", "The body has to be JSON")
  }
  const bytes = await readBody(request, limit)
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new RequestError("invalid-request", "The body is not valid JSON")
  }
}
