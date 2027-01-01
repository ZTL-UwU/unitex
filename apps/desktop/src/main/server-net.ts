import type { Bytes } from "@unitex/project-model"
import { net, session, type Session } from "electron"

import type { ServerId } from "../project-key.ts"
import { maxBody, maxSocketMessage, type NoAnswerReason } from "../servers.ts"
import { NoAnswer, type Ask, type OpenSocket } from "./server-answer.ts"

/**
 * The only way from the app to servers. Requests are made here and not in the
 * page, whose policy allows no network at all. Each server has a session of its
 * own, with its cookies: none reaches the page, or another server.
 *
 * Nothing here follows a redirect. `servers.ts` does, for files only.
 */

/** A download can be slow, but one that stands still has ended. */
const SILENCE_MS = 60_000
/**
 * For all of a request, besides the time for its bytes. A server that sends a byte now and then is never
 * silent, and would otherwise keep it open for ever.
 */
const TOTAL_MS = 120_000
/** What a slow line carries: 50 MiB in 44 minutes, and 16 MiB in 14. */
const BYTES_PER_MS = 20
/** For what is not a file. The longest are lists, such as of projects. */
const MAX_SHORT = 16 * 1024 * 1024

const partitionOf = (server: ServerId) => `persist:server-${server}`

export function sessionOf(server: ServerId | null): Session {
  // Without `persist:`, it stays in memory.
  const name = server ? partitionOf(server) : "server-to-add"
  return session.fromPartition(name, { cache: false })
}

/** Chromium's codes, such as `net::ERR_CERT_DATE_INVALID`. */
const isCertificate = (error: Error) => /ERR_(CERT|SSL)_/.test(error.message)

export const askServer: Ask = (server, { method, url, body, ...rest }) =>
  new Promise((resolve, reject) => {
    const { origin } = new URL(url)
    const request = net.request({
      method,
      url,
      session: sessionOf(server),
      // One that is not added yet gets no cookies, and leaves none.
      credentials: server ? "include" : "omit",
      redirect: "manual",
      cache: "no-store",
      headers: {
        // Browsers send it, and our server refuses changes without it.
        origin,
        ...(body !== undefined && {
          "content-type":
            typeof body === "string"
              ? "application/json"
              : "application/octet-stream",
        }),
      },
    })

    const sending = body === undefined ? 0 : Buffer.byteLength(body)
    const maxAnswer = rest.isHistory
      ? 160 * 1024 * 1024
      : rest.isFile
        ? maxBody
        : MAX_SHORT
    const deadline = setTimeout(
      // How long the answer is, only its end says.
      () => fail("unreachable", "Too slow"),
      TOTAL_MS + (sending + maxAnswer) / BYTES_PER_MS
    )
    let isDone = false
    const end = (work: () => void) => {
      if (isDone) return
      isDone = true
      clearTimeout(timer)
      clearTimeout(deadline)
      rest.signal?.removeEventListener("abort", onAbort)
      work()
    }
    const fail = (reason: NoAnswerReason, detail: string, to?: string) =>
      end(() => {
        reject(new NoAnswer(reason, detail, to))
        request.abort()
      })
    let timer: ReturnType<typeof setTimeout>
    const isAlive = () => {
      if (isDone) return
      clearTimeout(timer)
      timer = setTimeout(() => fail("unreachable", "Silence"), SILENCE_MS)
    }
    const onAbort = () => fail("unreachable", "Aborted")
    rest.signal?.addEventListener("abort", onAbort)

    request.on("redirect", (status, _method, location) => {
      if (rest.redirect === "answer") {
        end(() => {
          resolve({ status, body: new Uint8Array(), location })
          request.abort()
        })
      } else fail("moved", "Redirected", location)
    })
    // Asks for a name and a password for the computer's proxy, or for the
    // server. Neither is ours to know.
    request.on("login", (_, answer) => answer())
    request.on("error", (error) =>
      fail(isCertificate(error) ? "certificate" : "unreachable", error.message)
    )
    request.on("abort", () => fail("unreachable", "Aborted"))
    request.on("response", (response) => {
      const chunks: Buffer[] = []
      let size = 0
      isAlive()
      response.on("data", (chunk) => {
        isAlive()
        size += chunk.length
        if (size > maxAnswer) return fail("unreachable", "Too large")
        chunks.push(chunk)
      })
      response.on("aborted", () => fail("unreachable", "Broken off"))
      response.on("error", (error: Error) => fail("unreachable", error.message))
      response.on("end", () =>
        end(() =>
          resolve({
            status: response.statusCode,
            // Not `Buffer.concat`, whose memory can be shared with others.
            body: joined(chunks, size),
          })
        )
      )
    })
    if (rest.signal?.aborted) return onAbort()
    // A large upload says nothing until all of it has arrived.
    timer = setTimeout(
      () => fail("unreachable", "Silence"),
      (rest.answerMs ?? SILENCE_MS) + sending / BYTES_PER_MS
    )
    if (body === undefined) request.end()
    else request.end(typeof body === "string" ? body : Buffer.from(body))
  })

function joined(chunks: readonly Buffer[], size: number): Bytes {
  const whole = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    whole.set(chunk, at)
    at += chunk.length
  }
  return whole
}

export const openServerSocket: OpenSocket = (server, url, on) => {
  const socket = new net.WebSocket(url.replace(/^http/, "ws"), {
    session: sessionOf(server),
    useSessionCookies: true,
  })
  socket.binaryType = "arraybuffer"
  let isOver = false
  const end = (code: number) => {
    if (isOver) return
    isOver = true
    on.closed(code)
  }
  socket.onopen = () => {
    if (!isOver) on.open()
  }
  socket.onmessage = ({ data }: { data: unknown }) => {
    // Our server sends nothing else.
    if (isOver || !(data instanceof ArrayBuffer)) return
    if (data.byteLength <= maxSocketMessage) {
      return on.message(new Uint8Array(data))
    }
    end(1009)
    socket.close()
  }
  socket.onclose = ({ code }: { code: number }) => end(code)
  return {
    send(data) {
      if (!isOver && socket.readyState === net.WebSocket.OPEN) socket.send(data)
    },
    close() {
      end(1000)
      socket.close()
    },
  }
}

/** Writes cookies to the disk now. Chromium takes up to half a minute. */
export const storeCookies = (server: ServerId) =>
  sessionOf(server).cookies.flushStore()

/** Deletes the cookies and everything else that Chromium has of a server. */
export async function clearSession(server: ServerId): Promise<void> {
  const session = sessionOf(server)
  await session.closeAllConnections()
  await session.clearStorageData()
  await session.clearData()
}
