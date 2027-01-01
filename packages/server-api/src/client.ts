import {
  agreeOnApiVersion,
  serverVersionSchema,
  VERSION_ROUTE,
  type ApiAgreement,
  type Bytes,
} from "@unitex/project-model"
import type { z } from "zod"

import { errorAnswerSchema, type ErrorCode } from "./errors.ts"
import {
  API_PREFIX,
  BYTES,
  routes,
  type Route,
  type RouteName,
  type Routes,
} from "./routes.ts"

/** The part of `fetch` that is used here. */
export type Fetch = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body?: string | Bytes
    cache?: "no-store"
  }
) => Promise<{
  ok: boolean
  status: number
  /** Whether it comes from where a redirect led. */
  redirected?: boolean
  json(): Promise<unknown>
  arrayBuffer(): Promise<ArrayBuffer>
}>

// This package has neither DOM nor Node types. Both provide it.
declare const fetch: Fetch

/** The server answered, and refused. Without an answer, `fetch` rejects. */
export class ApiError extends Error {
  override readonly name = "ApiError"
  readonly status: number
  /** One of `ErrorCode`, or one that this app is too old to know. */
  readonly code: ErrorCode | (string & {})

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** What a route takes, without the parts it has none of. */
export type InputOf<R extends Route> = (R extends { params: infer P }
  ? { params: z.input<P> }
  : unknown) &
  (R extends { body: typeof BYTES }
    ? { body: Bytes }
    : R extends { body: infer B extends z.ZodType }
      ? { body: z.input<B> }
      : unknown)

export type AnswerOf<R extends Route> = R extends { answer: typeof BYTES }
  ? Bytes
  : R extends { answer: infer A extends z.ZodType }
    ? z.output<A>
    : void

/** `client.renameProject({ params: { project }, body: { name } })` */
export type Client = {
  [N in RouteName]: unknown extends InputOf<Routes[N]>
    ? () => Promise<AnswerOf<Routes[N]>>
    : (input: InputOf<Routes[N]>) => Promise<AnswerOf<Routes[N]>>
}

export interface ClientOptions {
  /** Such as `https://unitex.example`. Empty for the server of this page. */
  origin?: string
  /** Replaces the global one, for example to send a token. */
  fetch?: Fetch
  /**
   * Gets files from where the server keeps them, if it says where that is. Only
   * for its own page, which has the policy for that, and follows redirects.
   */
  directFiles?: boolean
}

export function createClient(options: ClientOptions = {}): Client {
  const { origin = "", fetch: send = (...args) => fetch(...args) } = options
  let directFiles = options.directFiles ?? false

  /**
   * The file, or why the server itself refuses it. Null if it did not arrive
   * from elsewhere: a network can block that address, or the bucket this page.
   */
  const getDirectly = async (url: string) => {
    try {
      const response = await send(`${url}?direct=1`, {
        method: "GET",
        headers: {},
        // Signing out promises that no copy stays in the browser.
        cache: "no-store",
      })
      if (response.ok) {
        return { bytes: new Uint8Array(await response.arrayBuffer()) }
      }
      return response.redirected ? null : { refusal: response }
    } catch {
      return null
    }
  }

  const call = async (
    route: Route,
    input: { params?: Record<string, string>; body?: unknown } = {}
  ) => {
    const path = route.path.replace(/:(\w+)/g, (_, name: string) =>
      encodeURIComponent(input.params![name]!)
    )
    const url = origin + API_PREFIX + path
    const isDirect = directFiles && route === routes.downloadFile
    const direct = isDirect ? await getDirectly(url) : null
    if (direct?.bytes) return direct.bytes
    const isBytes = route.body === BYTES
    const response =
      direct?.refusal ??
      (await send(url, {
        method: route.method,
        headers: route.body
          ? {
              "content-type": isBytes
                ? "application/octet-stream"
                : "application/json",
            }
          : {},
        ...(route.body && {
          body: isBytes ? (input.body as Bytes) : JSON.stringify(input.body),
        }),
      }))
    if (!response.ok) {
      const answer = errorAnswerSchema.safeParse(
        await response.json().catch(() => null)
      )
      // Something in between, such as a proxy, answers in its own words.
      const { code, message } = answer.data?.error ?? {
        code: "internal",
        message: `The server answered with status ${response.status}`,
      }
      throw new ApiError(response.status, code, message)
    }
    if (route.answer === BYTES) {
      const bytes = new Uint8Array(await response.arrayBuffer())
      // This way works and the other does not, so don't try that each time.
      if (isDirect) directFiles = false
      return bytes
    }
    return route.answer?.parse(await response.json())
  }

  return Object.fromEntries(
    Object.entries(routes).map(([name, route]) => [
      name,
      (input?: Parameters<typeof call>[1]) => call(route, input),
    ])
  ) as unknown as Client
}

/**
 * Asks a server which API versions it speaks. Rejects if the address does not
 * belong to a unitex server. `createClient` always speaks version 1.
 */
export async function checkServer({
  origin = "",
  fetch: send = (...args) => fetch(...args),
}: ClientOptions = {}): Promise<ApiAgreement> {
  const response = await send(origin + VERSION_ROUTE, {
    method: "GET",
    headers: {},
  })
  const { api } = serverVersionSchema.parse(await response.json())
  return agreeOnApiVersion(api)
}
