import type { Bytes } from "@unitex/project-model"
import { errorStatus, type ErrorCode } from "@unitex/server-api"

/** Ends a request with an answer that the client understands. */
export class RequestError extends Error {
  override readonly name = "RequestError"
  readonly code: ErrorCode
  /** In how many seconds it is worth trying again. */
  readonly retryAfter: number | undefined

  constructor(code: ErrorCode, message: string, retryAfter?: number) {
    super(message)
    this.code = code
    this.retryAfter = retryAfter
  }
}

export const errorResponse = (
  code: ErrorCode,
  message: string,
  retryAfter?: number | string | null
) =>
  Response.json(
    { error: { code, message } },
    {
      status: errorStatus[code],
      headers: retryAfter ? { "retry-after": String(retryAfter) } : {},
    }
  )

/** The same words whether a project is missing or not for this account. */
export const noProject = () =>
  new RequestError("not-found", "There is no such project")

/** Reads a body, and stops as soon as it is larger than allowed. */
export async function readBody(
  request: Request,
  limit: number
): Promise<Bytes> {
  const tooLarge = () =>
    new RequestError("too-large", `The body is over ${limit} bytes`)
  const length = Number(request.headers.get("content-length")) || 0
  if (length > limit) throw tooLarge()

  // If the length is known, there is never a second copy.
  let bytes = new Uint8Array(length)
  let size = 0
  try {
    for await (const chunk of request.body ?? []) {
      const end = size + chunk.length
      // A body without a length, or with more than it said, ends here. Leaving
      // the loop cancels the stream.
      if (end > limit) throw tooLarge()
      if (end > bytes.length) {
        const larger = new Uint8Array(
          Math.min(limit, Math.max(end, 2 * bytes.length))
        )
        larger.set(bytes.subarray(0, size))
        bytes = larger
      }
      bytes.set(chunk, size)
      size = end
    }
  } catch (error) {
    if (error instanceof RequestError) throw error
    // The client went away or took too long, which is no mistake of ours.
    throw new RequestError("invalid-request", "The body did not arrive")
  }
  return size === bytes.length ? bytes : bytes.slice(0, size)
}

/**
 * Whether a request comes from our own pages. Browsers send cookies along with
 * requests that other sites make, but always say which site it was. Programs
 * other than browsers send no `Origin`, and then only cookies would be odd.
 *
 * For requests that change something, and for opening a WebSocket, which no
 * browser rule stops another site from doing.
 */
export function isFromOwnPage(headers: Headers, origin: string): boolean {
  const from = headers.get("origin")
  return from === null ? !headers.has("cookie") : from === origin
}

/**
 * The address of the client, for rate limits. Each proxy adds the address it
 * was called from to the end of `X-Forwarded-For`, and anything before those
 * can be made up by the client.
 */
export function clientAddress(
  socketAddress: string | undefined,
  forwardedFor: string | null,
  trustedProxies: number
): string {
  const hops = forwardedFor?.split(",").map((hop) => hop.trim()) ?? []
  // Without enough of them, someone went around a proxy.
  const forwarded = trustedProxies > 0 && hops.at(-trustedProxies)
  return forwarded || socketAddress || ""
}
