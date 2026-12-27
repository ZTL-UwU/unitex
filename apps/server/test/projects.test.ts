import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test } from "vitest"

import { invitation } from "../src/schema.ts"
import { startServer, type Person, type TestServer } from "./server.ts"

let server: TestServer
let ann: Person
let ben: Person
let cem: Person
beforeAll(async () => {
  server = await startServer()
  ann = await server.person("ann")
  ben = await server.person("ben")
  cem = await server.person("cem")
})
afterAll(() => server.close())

/** A project that Ann and Ben own together. */
async function sharedProject() {
  const { id } = await ann.client.createProject({ body: { name: "Shared" } })
  await server.addMember(id, ben, "owner")
  return { project: id }
}

const codes = (results: PromiseSettledResult<unknown>[]) =>
  results
    .map((result) =>
      result.status === "fulfilled"
        ? "ok"
        : (result.reason as { code: string }).code
    )
    .sort()

const ownersOf = async (params: { project: string }) => {
  // Whoever is still in sees the list.
  const members = await ann.client
    .listMembers({ params })
    .catch(() => ben.client.listMembers({ params }))
  return members.filter(({ role }) => role === "owner")
}

describe("a project keeps an owner", () => {
  // Several times, since each run only may show the race.
  test("when both owners leave at once", async () => {
    for (let i = 0; i < 5; i++) {
      const params = await sharedProject()
      const results = await Promise.allSettled([
        ann.client.leaveProject({ params }),
        ben.client.leaveProject({ params }),
      ])
      expect(codes(results)).toEqual(["last-owner", "ok"])
      expect(await ownersOf(params)).toHaveLength(1)
    }
  })

  test("when two owners remove or demote each other at once", async () => {
    for (let i = 0; i < 5; i++) {
      const params = await sharedProject()
      const results = await Promise.allSettled([
        ann.client.changeRole({
          params: { ...params, user: ben.id },
          body: { role: "viewer" },
        }),
        ben.client.removeMember({ params: { ...params, user: ann.id } }),
      ])
      // The second has lost the right to do it.
      expect(codes(results)[1]).toBe("ok")
      expect(codes(results)[0]).toMatch(/forbidden|not-found/)
      expect(await ownersOf(params)).toHaveLength(1)
    }
  })
})

describe("invitations", () => {
  const invite = async (person: Person, params: { project: string }) =>
    (await person.client.createInvitation({ params, body: { role: "editor" } }))
      .token

  test("let one person in, also when two accept at once", async () => {
    const params = await sharedProject()
    const token = await invite(ann, params)
    const dee = await server.person("dee")
    const results = await Promise.allSettled(
      [cem, dee].map(({ client }) =>
        client.acceptInvitation({ body: { token } })
      )
    )
    expect(codes(results)).toEqual(["invitation-invalid", "ok"])
    expect(await ann.client.listMembers({ params })).toHaveLength(3)
  })

  test("end with the right to invite", async () => {
    const params = await sharedProject()
    for (const end of [
      () =>
        ann.client.changeRole({
          params: { ...params, user: ben.id },
          body: { role: "editor" },
        }),
      () => ann.client.removeMember({ params: { ...params, user: ben.id } }),
    ]) {
      await ann.client.changeRole({
        params: { ...params, user: ben.id },
        body: { role: "owner" },
      })
      // Ben keeps the link, to come back with it.
      const token = await invite(ben, params)
      const kept = await invite(ann, params)
      await end()
      await expect(
        ben.client.acceptInvitation({ body: { token } })
      ).rejects.toMatchObject({ code: "invitation-invalid" })
      await cem.client.viewInvitation({ body: { token: kept } })
    }
  })

  test("end when they expire or are revoked", async () => {
    const params = await sharedProject()
    const isRefused = async (token: string) => {
      for (const use of ["viewInvitation", "acceptInvitation"] as const) {
        await expect(
          cem.client[use]({ body: { token } })
        ).rejects.toMatchObject({ code: "invitation-invalid" })
      }
    }
    const expired = await invite(ann, params)
    await server.db
      .update(invitation)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(invitation.projectId, params.project))
    await isRefused(expired)

    const revoked = await invite(ann, params)
    const [listed] = await ann.client.listInvitations({ params })
    await ann.client.revokeInvitation({
      params: { ...params, invitation: listed!.id },
    })
    await isRefused(revoked)
  })

  test("can last until someone uses or revokes them", async () => {
    const params = await sharedProject()
    const create = () =>
      ann.client.createInvitation({
        params,
        body: { role: "editor", days: null },
      })
    const { token, invitation: kept } = await create()
    expect(kept.expiresAt).toBeNull()
    // Making another one deletes those that have expired, and not this one.
    const revoked = await create()
    expect(await ann.client.listInvitations({ params })).toEqual([
      kept,
      revoked.invitation,
    ])
    await ann.client.revokeInvitation({
      params: { ...params, invitation: revoked.invitation.id },
    })
    await expect(
      cem.client.acceptInvitation({ body: { token: revoked.token } })
    ).rejects.toMatchObject({ code: "invitation-invalid" })
    expect(await cem.client.viewInvitation({ body: { token } })).toMatchObject({
      expiresAt: null,
    })
    expect(
      await cem.client.acceptInvitation({ body: { token } })
    ).toMatchObject({ role: "editor" })
    expect(await ann.client.listInvitations({ params })).toEqual([])
  })

  test("do not change the role of a member, and stay for someone else", async () => {
    const params = await sharedProject()
    const token = await invite(ann, params)
    // The page says what someone is already, and only to themselves.
    const ownRoleOf = async ({ client }: Pick<typeof ben, "client">) =>
      (await client.viewInvitation({ body: { token } })).project?.ownRole
    expect(await ownRoleOf(ben)).toBe("owner")
    expect(await ownRoleOf(cem)).toBeNull()
    expect(await ownRoleOf(server.browser())).toBeNull()
    expect(
      await ben.client.acceptInvitation({ body: { token } })
    ).toMatchObject({ role: "owner" })
    expect(
      await cem.client.acceptInvitation({ body: { token } })
    ).toMatchObject({ role: "editor" })
  })

  test("of an administrator can give an account and no project", async () => {
    const own = await startServer()
    const admin = await own.signUp("admin")
    const invite = () => admin.client.createServerInvitation({ body: {} })
    const { token, invitation } = await invite()
    expect(await admin.client.listServerInvitations()).toEqual([invitation])
    expect(
      await own.browser().client.viewInvitation({ body: { token } })
    ).toEqual({
      invitedBy: "admin",
      project: null,
      expiresAt: invitation.expiresAt,
    })
    // Someone with an account has no use for it, and does not use it up.
    expect(await admin.client.acceptInvitation({ body: { token } })).toBeNull()

    const dee = await own.signUp("dee", token)
    expect(await dee.client.listProjects()).toEqual([])
    expect((await dee.client.getSession()).account!.isAdmin).toBe(false)

    const revoked = await invite()
    // Not one of a project, whose owners alone decide about it.
    const { id } = await dee.client.createProject({ body: { name: "Mine" } })
    const params = { project: id }
    const theirs = await dee.client.createInvitation({
      params,
      body: { role: "viewer" },
    })
    for (const { invitation } of [revoked, theirs]) {
      await admin.client.revokeServerInvitation({
        params: { invitation: invitation.id },
      })
    }
    expect(await dee.client.listInvitations({ params })).toHaveLength(1)
    for (const used of [token, revoked.token]) {
      await expect(own.signUp("eve", used)).rejects.toMatchObject({
        code: "invitation-invalid",
      })
    }
    await own.close()
  })

  test("are not stored so that they can be used", async () => {
    const params = await sharedProject()
    const token = await invite(ann, params)
    const rows = await server.db.select().from(invitation)
    expect(JSON.stringify(rows)).not.toContain(token)
  })
})

test("only owners see the addresses of others", async () => {
  const params = await sharedProject()
  await server.addMember(params.project, cem, "editor")
  const emails = async (person: Person) =>
    Object.fromEntries(
      (await person.client.listMembers({ params })).map(({ id, email }) => [
        id,
        email,
      ])
    )
  expect(await emails(ann)).toEqual({
    [ann.id]: ann.email,
    [ben.id]: ben.email,
    [cem.id]: cem.email,
  })
  expect(await emails(cem)).toEqual({
    [ann.id]: null,
    [ben.id]: null,
    [cem.id]: cem.email,
  })
})
