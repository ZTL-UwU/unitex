/** The most that one download may bring, and one range may ask for. */
export const MAX_BYTES = 32 * 2 ** 20

const MAX_RUNNING = 8
const MAX_WAITING = 32

export class UpstreamError extends Error {
  readonly status: 404 | 416 | 429 | 502 | 503

  constructor(status: 404 | 416 | 429 | 502 | 503, message: string) {
    super(message)
    this.status = status
  }
}

export interface Timeouts {
  /** Until the answer starts. */
  startMs: number
  /** Between two parts of the answer. */
  stallMs: number
  /** For everything, or a byte now and then would keep a download running. */
  totalMs: number
}

export interface ByteRange {
  start: number
  end: number
}

/** An address, or a request that is only signed when its turn comes. */
export type Target = string | (() => Promise<Request>)

export interface Download {
  data: Buffer<ArrayBuffer>
  /** What changes when the file does: the ETag, or else Last-Modified. */
  validator: string
  /** The size of the whole file, of which `data` may be a range. */
  totalSize: number
}

/**
 * Downloads belong to no request: a browser that leaves only stops waiting, and
 * others still get the file.
 */
export function createDownloader(timeouts: Timeouts) {
  let running = 0
  const waiting: Array<() => void> = []

  async function takePlace() {
    if (running < MAX_RUNNING) {
      running += 1
      return
    }
    if (waiting.length >= MAX_WAITING) {
      throw new UpstreamError(503, "Too many downloads are waiting")
    }
    await new Promise<void>((resolve) => waiting.push(resolve))
  }

  function leavePlace() {
    const next = waiting.shift()
    // The next one takes over the place, so the number stays.
    if (next) next()
    else running -= 1
  }

  async function fetchAll(target: Target, range?: ByteRange) {
    const controller = new AbortController()
    const abortAfter = (ms: number, reason: string) =>
      setTimeout(() => controller.abort(new Error(reason)), ms)
    const totalTimer = abortAfter(timeouts.totalMs, "Took too long")
    let quietTimer = abortAfter(timeouts.startMs, "No answer")
    try {
      const request = new Request(
        typeof target === "string" ? target : await target()
      )
      // Compressed on the way, the length would not be that of the file.
      request.headers.set("accept-encoding", "identity")
      if (range) {
        request.headers.set("range", `bytes=${range.start}-${range.end}`)
      }
      const response = await fetch(request, {
        // It could lead anywhere, such as into the server's own network.
        redirect: "error",
        signal: controller.signal,
      })
      clearTimeout(quietTimer)
      quietTimer = abortAfter(timeouts.stallMs, "Stalled")

      const expected = checkHeaders(response, range)
      // Written into one buffer, because parts and their sum would take twice
      // the memory. Without a length, there are parts first.
      const whole =
        expected.length === null ? null : Buffer.alloc(expected.length)
      const chunks: Uint8Array[] = []
      let length = 0
      for await (const chunk of response.body ?? []) {
        quietTimer.refresh()
        const offset = length
        length += chunk.byteLength
        if (length > (expected.length ?? MAX_BYTES)) {
          throw new UpstreamError(502, "Longer than expected")
        }
        if (whole) whole.set(chunk, offset)
        else chunks.push(chunk)
      }
      if (expected.length !== null && length !== expected.length) {
        throw new UpstreamError(502, "Shorter than promised")
      }
      return {
        data: whole ?? Buffer.concat(chunks, length),
        validator:
          response.headers.get("etag") ??
          response.headers.get("last-modified") ??
          "",
        totalSize: expected.totalSize ?? length,
      }
    } catch (error) {
      // Closes the connection, also when nobody has read the body.
      controller.abort(error)
      throw error
    } finally {
      clearTimeout(quietTimer)
      clearTimeout(totalTimer)
    }
  }

  return async function download(
    target: Target,
    range?: ByteRange
  ): Promise<Download> {
    await takePlace()
    try {
      return await fetchAll(target, range)
    } finally {
      leavePlace()
    }
  }
}

/** Throws unless it is the answer to what was asked. */
function checkHeaders({ status, headers }: Response, range?: ByteRange) {
  if (status === 429) throw new UpstreamError(429, "Rate limited")
  if (status === 404) throw new UpstreamError(404, "Not found")
  if (range && status === 416) {
    throw new UpstreamError(416, "Outside the file")
  }
  if (status !== (range ? 206 : 200)) {
    throw new UpstreamError(502, `Status ${status}`)
  }

  const contentLength = headers.get("content-length")
  const promised = contentLength === null ? null : Number(contentLength)
  if (promised !== null && !(promised <= MAX_BYTES)) {
    throw new UpstreamError(502, "Too long")
  }
  if (!range) return { length: promised, totalSize: null }

  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
    headers.get("content-range") ?? ""
  )
  const [start, end, totalSize] = (match ?? []).slice(1).map(Number)
  if (
    start !== range.start ||
    totalSize === undefined ||
    // Only the end of the file may make it shorter.
    end !== Math.min(range.end, totalSize - 1)
  ) {
    throw new UpstreamError(502, "Not the range that was asked for")
  }
  const length = end - start + 1
  if (promised !== null && promised !== length) {
    throw new UpstreamError(502, "Content-Length and Content-Range differ")
  }
  return { length, totalSize }
}
