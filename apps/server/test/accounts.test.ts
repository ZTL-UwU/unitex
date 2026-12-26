import { randomUUID } from "node:crypto"
import { inspect } from "node:util"

import { eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

import { createApp } from "../src/app.ts"
import { resetPassword } from "../src/reset-password.ts"
import { session, user } from "../src/schema.ts"
import {
  PASSWORD,
  SETUP_CODE,
  startServer,
  Browser,
  type TestServer,
} from "./server.ts"

let server: TestServer
beforeAll(async () => {
  server = await startServer()
})
afterAll(() => server.close())

const accounts = () => server.db.select().from(user)
/** How each of several requests that were sent at once ended. */
const outcomes = async (requests: Promise<unknown>[]) =>
  (await Promise.allSettled(requests)).map((result) =>
    result.status === "fulfilled"
      ? "ok"
      : (result.reason as { code: string }).code
  )

/** A project with an invitation to it, and the owner's client. */
async function invited(name = "owner") {
  const { client } = await server.person(name)
  const { id } = await client.createProject({ body: { name: "Thesis" } })
  const { token } = await client.createInvitation({
    params: { project: id },
    body: { role: "editor" },
  })
  return { client, project: id, token }
}

// First, while there is no account yet.
test("the first account needs the code from the log", async () => {
  const { client } = server.browser()
  const body = { name: "a", email: "a@example.org", password: PASSWORD }
  for (const setupCode of [undefined, "", SETUP_CODE.slice(1)]) {
    await expect(
      client.signUp({ body: { ...body, setupCode } })
    ).rejects.toMatchObject({ code: "setup-code-wrong" })
  }
  expect(await accounts()).toEqual([])
})

test("only one of several first accounts gets in, as the administrator", async () => {
  const { client } = server.browser()
  expect(await client.getSignInOptions()).toEqual({
    signUp: "first",
    oidc: null,
    google: false,
  })

  const results = await outcomes(
    ["a", "b", "c"].map((name) => server.signUp(name))
  )
  expect(results.sort()).toEqual([
    "invitation-needed",
    "invitation-needed",
    "ok",
  ])
  expect((await accounts()).map(({ isAdmin }) => isAdmin)).toEqual([true])
  expect((await client.getSignInOptions()).signUp).toBe("invitation")

  // For `person`, which expects to be the first. Every other test uses it.
  await server.db.delete(user)
})

describe("signing up with an invitation", () => {
  test("makes a member at once, and no administrator", async () => {
    const { client, project, token } = await invited()
    const { client: joined } = await server.signUp("new", token)
    expect((await joined.getSession()).account!.isAdmin).toBe(false)
    expect(await joined.listProjects()).toMatchObject([
      { id: project, role: "editor" },
    ])
    expect(await client.listInvitations({ params: { project } })).toEqual([])
  })

  test("works for only one of two who come at once", async () => {
    const { client, project, token } = await invited()
    const before = (await accounts()).length
    const results = await outcomes([
      server.signUp("a", token),
      server.signUp("b", token),
    ])
    expect(results.sort()).toEqual(["invitation-invalid", "ok"])
    expect(await accounts()).toHaveLength(before + 1)
    expect(await client.listMembers({ params: { project } })).toHaveLength(2)
  })

  test("does not use it up if it fails", async () => {
    const { token } = await invited()
    const { email } = await server.person("taken")
    const { client } = server.browser()
    const body = { name: "x", email, password: PASSWORD, invitation: token }
    await expect(client.signUp({ body })).rejects.toMatchObject({
      code: "email-taken",
    })
    await server.signUp("x", token)
  })

  // On PGlite the second one does not start before the first is done.
  test("of two with one address, leaves the invitation of the second", async () => {
    const tokens = [(await invited()).token, (await invited()).token]
    const body = { name: "x", email: "twice@example.org", password: PASSWORD }
    const results = await outcomes(
      tokens.map((invitation) =>
        server.browser().client.signUp({ body: { ...body, invitation } })
      )
    )
    expect([...results].sort()).toEqual(["email-taken", "ok"])
    await server.signUp("x", tokens[results.indexOf("email-taken")])
  })

  test("is needed to learn which addresses have an account", async () => {
    const { email } = await server.person("hidden")
    const { client } = server.browser()
    const body = { name: "x", email, password: PASSWORD }
    for (const [invitation, code] of [
      [undefined, "invitation-needed"],
      ["made-up", "invitation-invalid"],
    ]) {
      await expect(
        client.signUp({ body: { ...body, invitation } })
      ).rejects.toMatchObject({ code })
    }
  })
})

test("signing out ends the session, not only the cookie", async () => {
  const person = await server.person("leaver")
  const cookies = new Map(person.cookies)
  await person.client.signOut()
  expect((await person.client.getSession()).account).toBeNull()

  for (const [name, value] of cookies) person.cookies.set(name, value)
  expect((await person.client.getSession()).account).toBeNull()
  await expect(person.client.listProjects()).rejects.toMatchObject({
    code: "signed-out",
  })
})

test("a session lasts as long as someone keeps coming back", async () => {
  const person = await server.person("regular")
  const days = (count: number) => new Date(Date.now() + count * 86_400_000)
  const mine = eq(session.userId, person.id)
  await server.db
    .update(session)
    .set({ expiresAt: days(2) })
    .where(mine)
  const response = await person.fetch("/api/v1/session")
  const [stored] = await server.db.select().from(session).where(mine)
  expect(stored!.expiresAt > days(29)).toBe(true)
  expect(response.headers.getSetCookie().join()).toMatch(/Max-Age=2592000/)
})

test("a body is only read up to a size, a small one from strangers", async () => {
  const person = await server.person("chatty")
  const statusOf = async (browser: Browser, path: string, size: number) =>
    (
      await browser.fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "x".repeat(size) }),
      })
    ).status
  expect(await statusOf(person, "/api/v1/sign-in", 17 * 1024)).toBe(413)
  expect(await statusOf(person, "/api/v1/projects", 17 * 1024)).toBe(400)
  expect(await statusOf(person, "/api/v1/projects", 1024 * 1024)).toBe(413)
})

test("names have to show something, on one line", async () => {
  const { client } = await server.person("namer")
  const { id } = await client.createProject({ body: { name: "👩‍🔬 Été" } })
  for (const name of ["a\0b", "a\nb", "a\u202eb", "\u200b\u3164\u2800"]) {
    expect(
      await outcomes([
        client.createProject({ body: { name } }),
        client.renameProject({ params: { project: id }, body: { name } }),
        server.signUp(name),
      ])
    ).toEqual(Array(3).fill("invalid-request"))
  }
})

test("scripts and other sites cannot get at the cookie", async () => {
  const { email } = await server.person("cookie")
  const response = await server.browser().fetch("/api/v1/sign-in", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  })
  const cookies = response.headers.getSetCookie()
  expect(cookies.length).toBeGreaterThan(0)
  for (const cookie of cookies) {
    expect(cookie).toMatch(/^__Secure-/)
    expect(cookie).toMatch(/; HttpOnly/)
    expect(cookie).toMatch(/; Secure/)
    expect(cookie).toMatch(/; SameSite=Lax/)
  }
  // Nor does the answer contain what is in it.
  expect(await response.text()).toBe("")
})

test("a page of another site cannot act for someone", async () => {
  const person = await server.person("victim")
  const create = (headers: Record<string, string>) =>
    server.app.request("/api/v1/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Forged" }),
      headers: {
        "content-type": "application/json",
        cookie: [...person.cookies].map((pair) => pair.join("=")).join("; "),
        ...headers,
      },
    })
  for (const origin of ["https://evil.test", "https://a.unitex.test", "null"]) {
    expect((await create({ origin })).status).toBe(403)
  }
  expect((await create({})).status).toBe(403)
  expect(await person.client.listProjects()).toEqual([])
  // The same request from our own page works.
  expect((await create({ origin: server.config.origin })).status).toBe(200)
})

test("guessing passwords is slowed down, for that address only", async () => {
  const { email } = await server.person("target")
  const guess = async (browser: Browser, forged: string) => {
    const response = await server.app.request("/api/v1/sign-in", {
      method: "POST",
      body: JSON.stringify({ email, password: "guess" }),
      headers: {
        "content-type": "application/json",
        // The proxy adds the real one behind what the client sent.
        "x-forwarded-for": `${forged}, ${browser.address}`,
      },
    })
    return response.status
  }

  const attacker = server.browser()
  const statuses = []
  for (let i = 0; i < 12; i++)
    statuses.push(await guess(attacker, `1.2.3.${i}`))
  expect(statuses).toEqual([...Array<number>(10).fill(401), 429, 429])
  expect(await guess(server.browser(), "1.2.3.4")).toBe(401)
})

test("so is guessing the password of an open session", async () => {
  const { client } = await server.person("unlocked")
  const results = await outcomes(
    Array.from({ length: 12 }, () =>
      client.changePassword({ body: { current: "guess", next: PASSWORD } })
    )
  )
  expect(results.sort()).toEqual([
    "too-many-requests",
    "too-many-requests",
    ...Array<string>(10).fill("wrong-credentials"),
  ])
})

test("a forgotten proxy is in the log, once", async () => {
  const config = { ...server.config, trustedProxies: 0 }
  const browser = new Browser(createApp({ ...server, config }))
  const log = vi.spyOn(console, "warn").mockImplementation(() => {})
  // This browser sends the header.
  await browser.client.getSignInOptions()
  await browser.client.getSignInOptions()
  expect(log).toHaveBeenCalledOnce()
  expect(log.mock.calls[0]![0]).toContain("UNITEX_TRUSTED_PROXIES")
  log.mockRestore()
})

test("the log says what failed, but not for whom", async () => {
  const person = await server.person("private")
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const rename = (from: string, to: string) =>
    server.db.execute(
      sql`alter table ${sql.identifier(from)} rename to ${sql.identifier(to)}`
    )
  await rename("user", "broken_user")
  await rename("session", "broken_session")
  try {
    const body = { email: person.email, password: PASSWORD }
    for (const request of [
      () => server.browser().client.signIn({ body }),
      () => person.client.getSession(),
      () => person.client.listProjects(),
    ]) {
      await expect(request()).rejects.toMatchObject({ code: "internal" })
      const text = inspect(log.mock.calls, { depth: 10 })
      expect(text).toContain("does not exist")
      expect(text).not.toContain(person.email)
      for (const cookie of person.cookies.values()) {
        expect(text).not.toContain(decodeURIComponent(cookie).split(".")[0])
      }
      log.mockClear()
    }
  } finally {
    await rename("broken_user", "user")
    await rename("broken_session", "session")
    log.mockRestore()
  }
})

describe("a new password", () => {
  const NEXT = "another horse battery"
  const signIn = ({ email }: { email: string }, password: string) =>
    server.browser().client.signIn({ body: { email, password } })
  const sessionsOf = ({ id }: { id: string }) =>
    server.db.select().from(session).where(eq(session.userId, id))

  test("signs out everyone who used the old one", async () => {
    const person = await server.person("careful")
    const other = server.browser()
    const { email } = person
    await other.client.signIn({ body: { email, password: PASSWORD } })
    await person.client.changePassword({
      body: { current: PASSWORD, next: NEXT },
    })
    expect((await other.client.getSession()).account).toBeNull()
    expect((await person.client.getSession()).account).not.toBeNull()
  })

  test.each(["changed", "reset"])(
    "keeps out someone whose old one was checked just before it was %s",
    async (how) => {
      const person = await server.person("raced")
      const { password } = await server.auth.$context
      const { verify } = password
      const spy = vi
        .spyOn(password, "verify")
        .mockImplementationOnce(async (input) => {
          const isRight = await verify(input)
          if (how === "reset") await resetPassword(server.auth, person.email)
          else {
            await person.client.changePassword({
              body: { current: PASSWORD, next: NEXT },
            })
          }
          return isRight
        })
      await expect(signIn(person, PASSWORD)).rejects.toMatchObject({
        code: "wrong-credentials",
      })
      expect(spy).toHaveBeenCalled()
      spy.mockRestore()
      // Only that of the browser which changed it.
      expect(await sessionsOf(person)).toHaveLength(how === "reset" ? 0 : 1)
    }
  )

  test("ends a session made while it was being changed", async () => {
    const person = await server.person("raced")
    const { internalAdapter } = await server.auth.$context
    const { updateAccount } = internalAdapter
    let made: Promise<unknown> | undefined
    // The old sessions are deleted, and the new password is not there yet.
    const spy = vi
      .spyOn(internalAdapter, "updateAccount")
      .mockImplementationOnce(async (...input) => {
        made = server.db
          .insert(session)
          .values({
            id: randomUUID(),
            token: randomUUID(),
            userId: person.id,
            expiresAt: new Date(Date.now() + 60_000),
            createdAt: new Date(),
            updatedAt: new Date(),
          })
          .execute()
        // PGlite runs it only after the transaction.
        if (process.env["UNITEX_TEST_DATABASE_URL"]) await made
        return updateAccount(...input)
      })
    await person.client.changePassword({
      body: { current: PASSWORD, next: NEXT },
    })
    spy.mockRestore()
    await made
    expect(await sessionsOf(person)).toHaveLength(1)
    expect((await person.client.getSession()).account).not.toBeNull()
  })
})

test("the operator can reset a password", async () => {
  const person = await server.person("forgetful")
  const next = await resetPassword(server.auth, person.email.toUpperCase())
  await expect(person.client.listProjects()).rejects.toMatchObject({
    code: "signed-out",
  })
  const signIn = (password: string) =>
    server.browser().client.signIn({ body: { email: person.email, password } })
  await expect(signIn(PASSWORD)).rejects.toMatchObject({
    code: "wrong-credentials",
  })
  await signIn(next!)
  expect(await resetPassword(server.auth, "nobody@example.org")).toBeNull()
})

test("anyone can sign up once the server is open", async () => {
  const open = await startServer({ signUp: "open" })
  await open.signUp("first")
  const second = await open.signUp("second")
  expect((await second.client.getSession()).account!.isAdmin).toBe(false)
  await open.close()
})
