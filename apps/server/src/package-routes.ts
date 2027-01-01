import type { ServerResponse } from "node:http"
import { isIPv6 } from "node:net"

import { Hono } from "hono"

import { RequestError } from "./http.ts"
import type { createPackageProxy } from "./packages/index.ts"

export type Packages = ReturnType<typeof createPackageProxy>

/**
 * Nobody signs in for packages, because projects in the browser work without an
 * account. So these limits keep a stranger from taking everything. An engine
 * asks for one file after another, and a file from the cache takes about a
 * millisecond, so people behind one address hardly wait for each other.
 */
const PER_CLIENT = {
  /** Waiting for a download. The proxy runs 8, of which these are up to 6. */
  running: 3,
  /** Also being sent. */
  open: 16,
  /** Further ones wait, and only more than these are refused. */
  waiting: 100,
}
/** Each has a file open, or up to two blocks of 1 MiB in memory. */
const OPEN_FOR_ALL = 128
/** Whoever guesses names gets few answers in a minute. */
const NOT_FOUND_PAUSE_MS = 1000

/** A part that has to be taken within `stallMs`, also over a slow line. */
const PART_BYTES = 64 * 1024

export interface PackageTimeouts {
  /** Until the browser has taken the next 64 KiB. */
  stallMs: number
  /** For the whole answer: 32 MiB at 300 kbit/s. */
  totalMs: number
}

/** Serves what the engines in the browser need from other sites. */
export function createPackageRoutes(
  packages: Packages,
  addressOf: (request: Request) => string,
  timeouts?: PackageTimeouts
): Hono {
  const send = createPackageSender(addressOf, timeouts)
  const app = new Hono()

  for (const folder of ["typst-packages", "typst-fonts", "texlive-packages"]) {
    app.all(`/${folder}/*`, async (context) => {
      const { outgoing } = (context.env ?? {}) as { outgoing?: ServerResponse }
      return send(context.req.raw, outgoing, () => {
        const { url, method, headers } = context.req.raw
        // Without the signal: if the browser leaves, the download goes on, and
        // it has to go on counting. Leaving would be a way around the limit.
        const range = headers.get("range")
        return packages(
          new Request(url, { method, headers: range ? { range } : {} })
        )
      })
    })
  }
  return app
}

export function createPackageSender(
  addressOf: (request: Request) => string,
  timeouts: PackageTimeouts = { stallMs: 60_000, totalMs: 15 * 60_000 },
  maxWaiting = PER_CLIENT.waiting
) {
  const enter = createGate(maxWaiting)
  return async (
    request: Request,
    outgoing: ServerResponse | undefined,
    load: () => Promise<Response | null>
  ) => {
    const { signal } = request
    const place = await enter(networkOf(addressOf(request)), signal)
    if (!place) return new Response(null)
    let response: Response | null
    try {
      response = await load()
    } catch (error) {
      place.leave()
      throw error
    }
    if (response?.status === 404) {
      setTimeout(place.leave, NOT_FOUND_PAUSE_MS).unref()
      return response
    }
    if (!response?.body || signal.aborted || request.method === "HEAD") {
      place.leave()
      await response?.body?.cancel()
      return new Response(null, response ?? { status: 404 })
    }
    place.startSending()
    return new Response(
      sendInParts(response.body, {
        timeouts,
        end: place.leave,
        disconnect: outgoing && (() => outgoing.destroy()),
      }),
      response
    )
  }
}

interface Client {
  running: number
  sending: number
  waiting: (() => void)[]
}

/** Lets each client's requests in as they came, and clients take turns. */
function createGate(maxWaiting: number) {
  const clients = new Map<string, Client>()
  let open = 0

  function letIn() {
    // Whoever got a place goes to the end, where this loop comes by again.
    for (const [address, client] of clients) {
      const { running, sending, waiting } = client
      if (running + sending + waiting.length === 0) clients.delete(address)
      if (
        waiting.length === 0 ||
        running >= PER_CLIENT.running ||
        running + sending >= PER_CLIENT.open ||
        open >= OPEN_FOR_ALL
      ) {
        continue
      }
      clients.delete(address)
      clients.set(address, client)
      client.running++
      open++
      waiting.shift()!()
    }
  }

  return async function enter(address: string, signal: AbortSignal) {
    if (signal.aborted) return null
    const client = clients.get(address) ?? {
      running: 0,
      sending: 0,
      waiting: [],
    }
    if (client.waiting.length >= maxWaiting) {
      throw new RequestError("too-many-requests", "Too many requests", 5)
    }
    clients.set(address, client)
    const hasStarted = await new Promise<boolean>((resolve) => {
      const start = () => {
        signal.removeEventListener("abort", giveUp)
        resolve(true)
      }
      const giveUp = () => {
        client.waiting = client.waiting.filter((other) => other !== start)
        letIn()
        resolve(false)
      }
      client.waiting.push(start)
      signal.addEventListener("abort", giveUp, { once: true })
      letIn()
    })

    // The browser left while it waited.
    if (!hasStarted) return null

    let phase: "running" | "sending" | null = "running"
    const change = (next: typeof phase) => {
      if (!phase) return
      client[phase]--
      if (next) client[next]++
      else open--
      phase = next
      letIn()
    }
    return {
      startSending: () => change("sending"),
      /** Can be called more than once. */
      leave: () => change(null),
    }
  }
}

/**
 * Passes on a body in small parts, and closes the connection if the browser
 * takes none for too long. The body is always read to its end or cancelled.
 */
export function sendInParts(
  body: ReadableStream<Uint8Array>,
  {
    timeouts,
    end,
    onError,
    disconnect,
  }: {
    timeouts: PackageTimeouts
    end: () => void
    /** If the body breaks off, not if the browser does. */
    onError?: (error: unknown) => void
    /** Tests without a connection have none. */
    disconnect: (() => void) | undefined
  }
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let rest: Uint8Array = new Uint8Array()
  let isOver = false
  const finish = () => {
    isOver = true
    clearTimeout(stalled)
    clearTimeout(tooLong)
    end()
  }
  const giveUp = () => {
    finish()
    reader.cancel().catch(() => {})
    disconnect?.()
  }
  let stalled = setTimeout(giveUp, timeouts.stallMs)
  const tooLong = setTimeout(giveUp, timeouts.totalMs)

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        clearTimeout(stalled)
        try {
          if (rest.length === 0) {
            const { done, value } = await reader.read()
            if (isOver) return
            if (done) {
              finish()
              controller.close()
              return
            }
            rest = value
          }
          controller.enqueue(rest.subarray(0, PART_BYTES))
          rest = rest.subarray(PART_BYTES)
          stalled = setTimeout(giveUp, timeouts.stallMs)
        } catch (error) {
          if (isOver) return
          finish()
          onError?.(error)
          // A cut answer must not look complete. The library that sends it
          // would do the same, but log each one, and visitors can cause many.
          if (disconnect) disconnect()
          else controller.error(error)
        }
      },
      cancel(reason) {
        finish()
        return reader.cancel(reason)
      },
    },
    { highWaterMark: 0 }
  )
}

/**
 * A provider gives each customer a whole /64 of IPv6, so that is one client.
 * IPv4 can also be written as IPv6.
 */
export function networkOf(address: string): string {
  const [ip] = address.split("%") as [string]
  if (!isIPv6(ip)) return address
  // The shortest form. `SocketAddress` has it too, but not in Bun.
  const short = new URL(`http://[${ip}]`).hostname.slice(1, -1)
  const v4 = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(short)
  if (v4) {
    const [high, low] = [parseInt(v4[1]!, 16), parseInt(v4[2]!, 16)]
    return [high >> 8, high & 255, low >> 8, low & 255].join(".")
  }
  // Special ones, such as this computer. They belong to no provider.
  if (short.startsWith("::")) return short
  const [before, after] = short.split("::").map((part) => part.split(":"))
  const zeros = after ? 8 - before!.length - after.filter(Boolean).length : 0
  return [...before!, ...Array<string>(zeros).fill("0"), ...(after ?? [])]
    .slice(0, 4)
    .join(":")
}

/** At most 5 lines in a minute, and then how many there were. */
export function limitLog(log: (line: string) => void) {
  let lines = 0
  let hidden = 0
  return (message: string, error?: unknown) => {
    if (lines === 0) {
      setTimeout(() => {
        if (hidden) log(`${hidden} more problems with packages in a minute`)
        lines = hidden = 0
      }, 60_000).unref()
    }
    if (lines >= 5) {
      hidden++
      return
    }
    lines++
    const reason = error instanceof Error ? error.message : String(error)
    log(`${message}: ${reason}`)
  }
}
