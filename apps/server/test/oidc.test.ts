import { createSign, generateKeyPairSync, randomUUID } from "node:crypto"
import type { AddressInfo } from "node:net"
import { inspect } from "node:util"

import { serve } from "@hono/node-server"
import type { SignInProvider } from "@unitex/server-api"
import { eq } from "drizzle-orm"
import { Hono } from "hono"
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest"

import { account, user, verification } from "../src/schema.ts"
import {
  SETUP_CODE,
  startServer,
  type Browser,
  type TestServer,
} from "./server.ts"

const CLIENT_ID = "unitex-test"
const CLIENT_SECRET = "only-for-the-provider"
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
})
const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")

/** A provider that signs in `identity` without asking anything. */
let identity: {
  sub: string
  email: string
  name?: string
  email_verified?: boolean
}
let issuer: string
const nonces = new Map<string, string>()
/** Takes connections and says nothing. */
let isStuck = false
/** Refuses our request and repeats it. */
let isEchoing = false
let omitIdToken = false
const provider = new Hono()
  .get("/.well-known/openid-configuration", async (context) => {
    if (isStuck) await new Promise(() => {})
    return context.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/me`,
      jwks_uri: `${issuer}/keys`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
    })
  })
  .get("/keys", (context) =>
    context.json({
      keys: [
        {
          ...publicKey.export({ format: "jwk" }),
          kid: "1",
          alg: "RS256",
          use: "sig",
        },
      ],
    })
  )
  .get("/authorize", (context) => {
    const { redirect_uri, state, nonce } = context.req.query()
    const code = randomUUID()
    nonces.set(code, nonce!)
    return context.redirect(`${redirect_uri}?code=${code}&state=${state}`)
  })
  .post("/token", async (context) => {
    const sent = await context.req.parseBody()
    const { authorization } = context.req.header()
    if (isEchoing) {
      const error = "invalid_client"
      return context.json({ error, sent, authorization }, 401)
    }
    const { code } = sent
    const now = Math.floor(Date.now() / 1000)
    const signed = `${encode({ alg: "RS256", kid: "1", typ: "JWT" })}.${encode({
      ...identity,
      iss: issuer,
      aud: CLIENT_ID,
      nonce: nonces.get(code as string),
      iat: now,
      exp: now + 300,
    })}`
    const signature = createSign("RSA-SHA256")
      .update(signed)
      .sign(privateKey, "base64url")
    return context.json({
      access_token: "provider-token",
      token_type: "Bearer",
      expires_in: 300,
      id_token: omitIdToken ? undefined : `${signed}.${signature}`,
    })
  })
  .get("/me", (context) => context.json(identity))

let http: ReturnType<typeof serve>
let server: TestServer
beforeAll(async () => {
  http = serve({ fetch: provider.fetch, hostname: "127.0.0.1", port: 0 })
  await new Promise((resolve) => http.once("listening", resolve))
  issuer = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  // Whatever the server asks the provider now never gets an answer.
  isStuck = true
  server = await startServer({
    google: { issuer, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
    oidc: {
      name: "Lab",
      issuer,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    },
  })
})
afterAll(async () => {
  await server.close()
  if ("closeAllConnections" in http) http.closeAllConnections()
  await new Promise((resolve) => http.close(resolve))
})
beforeEach(() => {
  isStuck = false
  omitIdToken = false
  const sub = randomUUID()
  identity = {
    sub,
    email: `${sub}@example.org`,
    name: "Dee",
    email_verified: true,
  }
})

/** Follows the redirects as a browser would. Returns where it ends up. */
async function signIn(
  browser: Browser,
  invitation?: string,
  {
    provider = "oidc",
    ...options
  }: { provider?: SignInProvider; returnTo?: string; setupCode?: string } = {}
) {
  const { url } = await browser.client.signInWithProvider({
    params: { provider },
    body: { returnTo: "/projects", invitation, ...options },
  })
  expect(new URL(url).searchParams.get("redirect_uri")).toBe(
    `${browser.origin}/api/v1/auth/callback/${provider}`
  )
  const atProvider = await fetch(url, { redirect: "manual" })
  const back = await browser.fetch(atProvider.headers.get("location")!)
  expect(back.status).toBe(302)
  return back.headers.get("location")
}

const usersWith = (email: string) =>
  server.db.select().from(user).where(eq(user.email, email))

// First, while there is no account yet.
test("a provider that does not answer holds up nobody else", async () => {
  isStuck = true
  const { timeout } = AbortSignal
  const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    expect(ms).toBeLessThanOrEqual(10_000)
    return timeout.call(AbortSignal, 50)
  })
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const { client } = server.browser()
  expect((await client.getSession()).account).toBeNull()
  expect(await client.getSignInOptions()).toEqual({
    signUp: "first",
    google: true,
    oidc: "Lab",
  })
  for (const provider of ["oidc", "google"] as const) {
    await expect(
      client.signInWithProvider({
        params: { provider },
        body: { returnTo: "/" },
      })
    ).rejects.toMatchObject({ code: "provider-unavailable" })
  }
  spy.mockRestore()
  log.mockRestore()

  // It works as soon as the provider does.
  isStuck = false
  await client.signInWithProvider({
    params: { provider: "google" },
    body: { returnTo: "/" },
  })
})

test("alternating providers does not reset the sign-in limit", async () => {
  const { client } = server.browser()
  const start = (provider: SignInProvider) =>
    client.signInWithProvider({ params: { provider }, body: { returnTo: "/" } })
  for (let i = 0; i < 20; i++) await start(i % 2 ? "google" : "oidc")
  await expect(start("google")).rejects.toMatchObject({
    code: "too-many-requests",
  })
})

test.each(["oidc", "google"] as const)(
  "the first account through %s needs the code from the log",
  async (provider) => {
    const browser = server.browser()
    expect(await signIn(browser, undefined, { provider })).toMatch(
      /error=setup-code-wrong/
    )
    expect(
      await signIn(browser, undefined, { provider, setupCode: "wrong" })
    ).toMatch(/error=setup-code-wrong/)
    expect(await usersWith(identity.email)).toEqual([])
    const returnTo = "/projects".padEnd(500, "x")
    expect(
      await signIn(browser, undefined, {
        provider,
        returnTo,
        setupCode: SETUP_CODE,
      })
    ).toBe(returnTo)
    expect((await browser.client.getSession()).account!.isAdmin).toBe(true)
    // For `person`, which expects to be the first.
    await server.db.delete(user)
  }
)

test.each(["google", "oidc"] as const)(
  "signs up with %s and an invitation, and in again without",
  async (provider) => {
    const owner = await server.person("owner")
    const { id } = await owner.client.createProject({ body: { name: "Lab" } })
    const { token } = await owner.client.createInvitation({
      params: { project: id },
      body: { role: "commenter" },
    })

    const first = server.browser()
    expect(await signIn(first, token, { provider })).toBe("/projects")
    expect(await first.client.listProjects()).toMatchObject([
      { id, role: "commenter" },
    ])

    const originalEmail = identity.email
    identity.email = `${randomUUID()}@example.org`
    const again = server.browser()
    expect(await signIn(again, undefined, { provider })).toBe("/projects")
    expect(await again.client.getSession()).toEqual(
      await first.client.getSession()
    )

    // Someone who has an account comes with an invitation to one more project.
    const other = await owner.client.createProject({ body: { name: "Talk" } })
    const more = await owner.client.createInvitation({
      params: { project: other.id },
      body: { role: "editor" },
    })
    await signIn(again, more.token, { provider })
    expect(await again.client.listProjects()).toHaveLength(2)

    // The provider's tokens are of no use to us, only to a thief.
    const [stored] = await usersWith(originalEmail)
    const rows = await server.db
      .select()
      .from(account)
      .where(eq(account.userId, stored!.id))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      providerId: provider,
      accountId: identity.sub,
      accessToken: null,
      refreshToken: null,
      idToken: null,
    })
  }
)

test.each(["google", "oidc"] as const)(
  "makes no account through %s without an invitation",
  async (provider) => {
    await server.person("someone")
    const browser = server.browser()
    expect(await signIn(browser, undefined, { provider })).toMatch(
      /^\/projects\?error=invitation-needed/
    )
    expect((await browser.client.getSession()).account).toBeNull()
    expect(await usersWith(identity.email)).toEqual([])
  }
)

test.each(["google", "oidc"] as const)(
  "%s does not open a password account that has the same address",
  async (provider) => {
    // Whoever made it never had to show that the address is theirs.
    const person = await server.person("squatter")
    identity.email = person.email
    const browser = server.browser()
    expect(await signIn(browser, undefined, { provider })).toBe(
      "/projects?error=account_not_linked"
    )
    expect((await browser.client.getSession()).account).toBeNull()
  }
)

test("can be the way in for everyone, while passwords are not", async () => {
  const open = await startServer({ ...server.config, signUp: "oidc" })
  await open.signUp("admin")
  const browser = open.browser()
  delete identity.name
  expect(await signIn(browser)).toBe("/projects")
  expect((await browser.client.getSession()).account).toMatchObject({
    name: identity.sub,
    isAdmin: false,
  })
  await expect(open.signUp("x")).rejects.toMatchObject({
    code: "invitation-needed",
  })
  await open.close()
})

test("the desktop app gets the answer from the person's own browser", async () => {
  await server.person("someone")
  const invited = await server.person("host")
  const { id } = await invited.client.createProject({ body: { name: "Lab" } })
  const { token } = await invited.client.createInvitation({
    params: { project: id },
    body: { role: "viewer" },
  })
  const app = server.browser()
  const { url } = await app.client.signInWithProvider({
    params: { provider: "oidc" },
    body: { returnTo: "/", invitation: token },
  })
  // The app opens this in the browser, with its port in the state.
  const toProvider = new URL(url)
  const state = toProvider.searchParams.get("state")!
  toProvider.searchParams.set("state", `app.54321.${state}`)
  // An invitation's token must not be stored, not even until they come back.
  expect(await server.db.select().from(verification)).toEqual([])
  const atProvider = await fetch(toProvider, { redirect: "manual" })
  const browser = server.browser()
  const back = await browser.fetch(atProvider.headers.get("location")!)

  // The browser has no part in it, and nobody is signed in there.
  expect(back.status).toBe(302)
  const { origin, pathname, searchParams, search } = new URL(
    back.headers.get("location")!
  )
  expect(origin + pathname).toBe("http://127.0.0.1:54321/")
  expect(searchParams.get("state")).toBe(state)
  expect(browser.cookies.size).toBe(0)
  // Whoever else gets hold of the answer can do nothing with it.
  const callback = "/api/v1/auth/callback/oidc" + search
  const thief = server.browser()
  await thief.fetch(callback)
  expect((await thief.client.getSession()).account).toBeNull()

  const done = await app.fetch(callback)
  expect(done.headers.get("location")).toBe("/")
  expect(await app.client.listProjects()).toMatchObject([{ id }])
})

test("the way back leads to this computer or nowhere", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  for (const [state, expected] of [
    ["app.54321.abc", "http://127.0.0.1:54321/?code=1&state=abc"],
    ["app.80.abc", null],
    ["app.99999.abc", null],
    ["app.54321@evil.test:1.abc", null],
    ["app.5432.a.b", null],
    ["app.54321.", null],
  ]) {
    const back = await server
      .browser()
      .fetch(
        `/api/v1/auth/callback/oidc?code=1&state=${encodeURIComponent(state!)}`
      )
    const location = back.headers.get("location")!
    if (expected) expect(location).toBe(expected)
    else expect(location).toMatch(/^https:\/\/unitex\.test\//)
  }
  log.mockRestore()
})

test("a mistake on the way back ends on a page, not in raw data", async () => {
  // It names the provider, which the page would not know otherwise.
  for (const provider of ["oidc", "google"]) {
    const callback = `/api/v1/auth/callback/${provider}`
    for (const [search, error] of [
      ["code=1&code=2&state=x", "invalid-request"],
      ["code=1&state=x", "state_mismatch"],
    ]) {
      const back = await server.browser().fetch(`${callback}?${search}`)
      expect(back.status).toBe(302)
      expect(back.headers.get("location")).toBe(
        `https://unitex.test/?error=${error}&provider=${provider}`
      )
    }
  }
})

test("a provider that the server does not have is not found", async () => {
  const settings = { oidc: server.config.oidc, google: server.config.google }
  for (const provider of ["oidc", "google"] as const) {
    const without = await startServer({ ...settings, [provider]: null })
    try {
      const browser = without.browser()
      const options = await browser.client.getSignInOptions()
      expect(options[provider]).toBe(provider === "google" ? false : null)
      const start = await browser.fetch(`/api/v1/sign-in/${provider}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ returnTo: "/projects" }),
      })
      expect(start.status).toBe(404)
      const back = `/api/v1/auth/callback/${provider}?code=1&state=x`
      expect((await browser.fetch(back)).status).toBe(404)
    } finally {
      await without.close()
    }
  }
})

test("an answer to one provider is not taken by the other", async () => {
  for (const [asked, other] of [
    ["oidc", "google"],
    ["google", "oidc"],
  ]) {
    const browser = server.browser()
    const start = await browser.fetch(`/api/v1/sign-in/${asked}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ returnTo: "/projects", setupCode: SETUP_CODE }),
    })
    const { url } = (await start.json()) as { url: string }
    const answer = await fetch(url, { redirect: "manual" })
    const back = new URL(answer.headers.get("location")!)
    back.pathname = `/api/v1/auth/callback/${other}`
    const response = await browser.fetch(back.href)
    expect(response.headers.get("location")).toContain("error=state_mismatch")
    expect((await browser.client.getSession()).account).toBeNull()
  }
})

test("only a safe path to come back to is taken, and no forged line logged", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const ask = (returnTo: string) =>
    server.browser().client.signInWithProvider({
      params: { provider: "oidc" },
      body: { returnTo },
    })
  for (const path of ["//evil.test", "/a\nforged line", "/a\u2028b"]) {
    await expect(ask(path)).rejects.toMatchObject({ code: "invalid-request" })
  }
  expect(log).not.toHaveBeenCalled()
  // These are for Better Auth to find.
  for (const path of ["/a%2Fb", "/p?next=\\x"]) {
    await expect(ask(path)).rejects.toMatchObject({ code: "invalid-request" })
  }
  log.mockRestore()
})

test.each(["google", "oidc"] as const)(
  "%s repeating our secret does not get it logged",
  async (provider) => {
    await server.person("someone")
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    isEchoing = true
    expect(await signIn(server.browser(), undefined, { provider })).toBe(
      "/projects?error=invalid_code"
    )
    isEchoing = false
    const text = inspect(log.mock.calls, { depth: 10 })
    log.mockRestore()
    expect(text).toContain("401 invalid_client")
    expect(text).not.toContain(CLIENT_ID)
    expect(text).not.toContain(CLIENT_SECRET)
    expect(text).not.toContain(btoa(`${CLIENT_ID}:${CLIENT_SECRET}`))
  }
)

const google = { provider: "google" } as const

test("open admits new people through either provider but never links them by address", async () => {
  const open = await startServer({ ...server.config, signUp: "open" })
  try {
    await open.signUp("admin")
    const browser = open.browser()
    expect(await signIn(browser, undefined, google)).toBe("/projects")
    const original = await browser.client.getSession()
    const other = open.browser()
    expect(await signIn(other)).toBe("/projects?error=account_not_linked")
    expect((await other.client.getSession()).account).toBeNull()
    // Even the very same subject belongs to a different provider.
    identity.email = "other@example.org"
    expect(await signIn(other)).toBe("/projects")
    expect(await other.client.getSession()).not.toEqual(original)
    identity.sub = randomUUID()
    expect(await signIn(open.browser(), undefined, google)).toBe(
      "/projects?error=account_not_linked"
    )
  } finally {
    await open.close()
  }
})

test("Google needs a verified address at every sign-in, even with an invitation", async () => {
  const only = await startServer({ google: server.config.google })
  try {
    const admin = await only.signUp("admin")
    expect(await admin.client.getSignInOptions()).toEqual({
      google: true,
      oidc: null,
      signUp: "invitation",
    })
    const { token } = await admin.client.createServerInvitation({ body: {} })
    const browser = only.browser()
    omitIdToken = true
    expect(await signIn(browser, token, google)).toContain(
      "error=unable_to_get_user_info"
    )
    omitIdToken = false
    delete identity.email_verified
    expect(await signIn(browser, token, google)).toContain(
      "error=email-unverified"
    )
    identity.email_verified = false
    expect(await signIn(browser, token, google)).toContain(
      "error=email-unverified"
    )
    expect((await browser.client.getSession()).account).toBeNull()
    identity.email_verified = true
    expect(await signIn(browser, token, google)).toBe("/projects")
    identity.email_verified = false
    const again = only.browser()
    expect(await signIn(again, undefined, google)).toContain(
      "error=email-unverified"
    )
    expect((await again.client.getSession()).account).toBeNull()
  } finally {
    await only.close()
  }
})

test("oidc only admits the configured provider without an invitation", async () => {
  const both = await startServer({ ...server.config, signUp: "oidc" })
  try {
    const admin = await both.signUp("admin")
    const browser = both.browser()
    expect(await signIn(browser, undefined, google)).toContain(
      "error=invitation-needed"
    )
    expect(await signIn(browser, "not-an-invitation", google)).toContain(
      "error=invitation-invalid"
    )
    // Both test providers deliberately accept the same codes, client and keys.
    // Even then the path, query and body cannot override the encrypted state.
    for (const change of ["callback", "state", "query"]) {
      const start = await browser.fetch("/api/v1/sign-in/google", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          returnTo: "/projects",
          provider: "oidc",
          additionalData: { provider: "oidc" },
        }),
      })
      const { url } = (await start.json()) as { url: string }
      const result = await fetch(url, { redirect: "manual" })
      const back = new URL(result.headers.get("location")!)
      if (change === "callback") back.pathname = "/api/v1/auth/callback/oidc"
      if (change === "state") back.searchParams.set("state", "wrong")
      back.searchParams.set("provider", "oidc")
      const response = await browser.fetch(back.href)
      expect(response.headers.get("location")).toContain(
        change === "query" ? "error=invitation-needed" : "error=state_mismatch"
      )
      expect((await browser.client.getSession()).account).toBeNull()
    }
    const { token } = await admin.client.createServerInvitation({ body: {} })
    expect(await signIn(browser, token, google)).toBe("/projects")
    expect(await signIn(both.browser(), undefined, google)).toBe("/projects")
    identity.sub = randomUUID()
    identity.email = "lab@example.org"
    expect(await signIn(both.browser())).toBe("/projects")
  } finally {
    await both.close()
  }
})
