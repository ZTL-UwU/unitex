import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import {
  ApiError,
  callbackPath,
  stateForApp,
  type Client,
} from "@unitex/server-api"

import type { Input, Output } from "../messages.ts"
import type { ServerId } from "../project-key.ts"
import { isPrivate } from "./server-address.ts"
import { NoAnswer, type Ask } from "./server-answer.ts"
import { text } from "./text.ts"

/** For a password, a second factor and a cup of tea. */
const PATIENCE_MS = 10 * 60_000

type Result = Output<"signInWithBrowser">

/**
 * Signs in with a server's provider in the person's own browser, as RFC 8252
 * says. There they see the provider's address, have their passwords, and are
 * perhaps signed in already. The app never sees what they type.
 *
 * The provider's answer comes to a port of this computer that is open only
 * until then: see `stateForApp`. Another program or website can send something
 * there too, but does not know the `state`.
 */
export function createBrowserSignIn({
  ask,
  originOf,
  clientOf,
  openLink,
  changedAccount,
  storeCookies,
  showWindow,
}: {
  ask: Ask
  originOf: (server: ServerId) => string
  clientOf: (server: ServerId, signal?: AbortSignal) => Client
  /** Asks the person before a site opens for the first time. */
  openLink: (address: string) => Promise<boolean>
  /** Someone may have signed in. */
  changedAccount: (server: ServerId) => void
  storeCookies: (server: ServerId) => Promise<void>
  /** Brings the app back in front of the browser. */
  showWindow: () => void
}) {
  let current: { controller: AbortController; server: ServerId } | null = null

  async function run(
    { server, provider, invitation, setupCode }: Input<"signInWithBrowser">,
    signal: AbortSignal
  ): Promise<Result> {
    const listener = createServer()
    try {
      const port = await listen(listener)
      const { url } = await clientOf(server, signal).signInWithProvider({
        params: { provider },
        body: { returnTo: "/", invitation, setupCode },
      })
      const address = URL.parse(url)
      const state = address?.searchParams.get("state")
      if (!address || !state || !isPrivate(address)) {
        return { error: "provider-unavailable" }
      }
      signal.throwIfAborted()
      address.searchParams.set("state", stateForApp(port, state))
      const answer = waitForAnswer(listener, port, state, signal)
      // The person can say no, and then nobody waits for the answer.
      answer.catch(() => {})
      if (!(await openLink(address.href))) return { isCancelled: true }
      const search = await answer
      showWindow()
      const { status, location } = await ask(server, {
        method: "GET",
        url: originOf(server) + callbackPath(provider) + search,
        redirect: "answer",
        signal,
        // The cookies come before the end of an answer that broke off.
      }).finally(() => changedAccount(server))
      await storeCookies(server)
      if (!location) return { error: `status-${status}` }
      const end = URL.parse(location, originOf(server))
      const error = end?.searchParams.get("error")
      return { error: error?.slice(0, 200) ?? null }
    } catch (error) {
      if (signal.aborted) return { isCancelled: true }
      if (error instanceof NoAnswer) return { problem: error.reason }
      if (!(error instanceof ApiError)) throw error
      const { status, code, message } = error
      return { refused: { status, code, message } }
    } finally {
      listener.close()
      listener.closeAllConnections()
    }
  }

  return {
    /** One at a time: a second one ends the first. */
    async signIn(input: Input<"signInWithBrowser">): Promise<Result> {
      current?.controller.abort()
      const own = { controller: new AbortController(), server: input.server }
      current = own
      const signal = AbortSignal.any([
        own.controller.signal,
        AbortSignal.timeout(PATIENCE_MS),
      ])
      try {
        return await run(input, signal)
      } finally {
        if (current === own) current = null
      }
    },
    /** Of one server, or whichever it is. */
    cancel(server?: ServerId) {
      if (!server || current?.server === server) current?.controller.abort()
    },
  }
}

const listen = (server: Server) =>
  new Promise<number>((resolve, reject) => {
    server.once("error", reject)
    // Only from this computer, on any port that is free.
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as AddressInfo).port)
    )
  })

/** What the provider says, as the `?…` of an address. */
const waitForAnswer = (
  server: Server,
  port: number,
  state: string,
  signal: AbortSignal
) =>
  new Promise<string>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("Cancelled")))
    let isAnswered = false
    server.on("request", (request, response) => {
      const url = URL.parse(request.url ?? "", `http://127.0.0.1:${port}`)
      const isOurs =
        !isAnswered &&
        request.method === "GET" &&
        // A website can give a name of its own the address of this computer.
        request.headers.host === `127.0.0.1:${port}` &&
        url?.pathname === "/" &&
        url.searchParams.get("state") === state
      response.setHeader("connection", "close")
      if (!isOurs) return void response.writeHead(404).end()
      isAnswered = true
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      })
      // Also if the browser does not wait for the page.
      response.on("close", () => resolve(url.search))
      response.end(page)
    })
  })

const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark">
<title>unitex</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; margin: 20vh auto; max-width: 28rem; padding: 0 1rem; text-align: center }
</style>
<h1>${text.backToApp}</h1>
<p>${text.backToAppDetail}</p>
</html>
`
