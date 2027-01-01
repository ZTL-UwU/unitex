import { randomUUID } from "node:crypto"

import {
  hashContent,
  type ProjectId,
  type VersionId,
} from "@unitex/project-model"
import { routes, type Client, type RouteName } from "@unitex/server-api"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test } from "vitest"

import {
  document,
  documentVersion,
  invitation,
  project,
  projectFile,
  projectMember,
} from "../src/schema.ts"
import {
  PASSWORD,
  startServer,
  type Person,
  type TestServer,
} from "./server.ts"
import { firstContent } from "./sync-client.ts"

/** Everyone who could try something in a project, in the order of the table. */
const actors = [
  "owner",
  "editor",
  "commenter",
  "viewer",
  "removed",
  /** Owns another project. */
  "stranger",
  "signedOut",
] as const
type Actor = (typeof actors)[number]

let server: TestServer
let people: Record<Exclude<Actor, "signedOut">, Person>
const content = new TextEncoder().encode("a figure")
let hash: string

beforeAll(async () => {
  server = await startServer()
  hash = await hashContent(content)
  people = {
    owner: await server.person("owner"),
    editor: await server.person("editor"),
    commenter: await server.person("commenter"),
    viewer: await server.person("viewer"),
    removed: await server.person("removed"),
    stranger: await server.person("stranger"),
  }
  await people.stranger.client.createProject({ body: { name: "Other" } })
})
afterAll(() => server.close())

/** A project with a member of each role, one who was removed, and a file. */
async function newProject() {
  const { client } = people.owner
  const { id } = await client.createProject({ body: { name: "Thesis" } })
  const params = { project: id }
  await server.addMember(id, people.editor, "editor")
  await server.addMember(id, people.commenter, "commenter")
  await server.addMember(id, people.viewer, "viewer")
  await server.addMember(id, people.removed, "editor")
  await client.removeMember({ params: { ...params, user: people.removed.id } })
  await client.uploadFile({ params: { ...params, hash }, body: content })
  const { invitation, token } = await client.createInvitation({
    params,
    body: { role: "editor" },
  })
  const version = randomUUID() as string as VersionId
  return { id, params, invitation: invitation.id, token, version }
}

/** The same with a text and a named version. `fillProject` needs one without. */
async function newHistory() {
  const target = await newProject()
  const { params, version } = target
  const { client } = people.owner
  await client.fillProject({ params, body: firstContent() })
  await client.nameVersion({
    params: { ...params, version },
    body: { name: "Draft", seq: null },
  })
  return target
}

type TestProject = Awaited<ReturnType<typeof newProject>>

/** All that the server knows about a project. */
const stateOf = (id: ProjectId) =>
  Promise.all([
    server.db.select().from(project).where(eq(project.id, id)),
    server.db
      .select()
      .from(projectMember)
      .where(eq(projectMember.projectId, id))
      .orderBy(projectMember.userId),
    server.db.select().from(invitation).where(eq(invitation.projectId, id)),
    server.db.select().from(projectFile).where(eq(projectFile.projectId, id)),
    server.db.select().from(document).where(eq(document.projectId, id)),
    server.db
      .select()
      .from(documentVersion)
      .where(eq(documentVersion.projectId, id)),
  ])

type Call = (client: Client, target: TestProject) => Promise<unknown>

const ok = "ok"
const no = "forbidden"
const gone = "not-found"
const out = "signed-out"

/**
 * What each role may do, written out on purpose and not taken from the table
 * in `roles.ts`. TypeScript asks for a line here when a route is added. Only
 * `signOut` has none: it would sign out the browser that all the others use.
 */
// prettier-ignore
const table: Record<Exclude<RouteName, "signOut">, [Call, ...string[]]> = {
  //                                                          owner editor commenter viewer removed stranger signedOut
  getTexliveObject: [(c) => c.getTexliveObject({ params: { hash } }),
                                                              gone, gone, gone, gone, gone, gone, gone],
  getSignInOptions: [(c) => c.getSignInOptions(),             ok,   ok,    ok,       ok,    ok,     ok,      ok],
  getSession:       [(c) => c.getSession(),                   ok,   ok,    ok,       ok,    ok,     ok,      ok],
  signUp:           [(c) => c.signUp({ body: { name: "New", email: `${randomUUID()}@example.org`, password: PASSWORD } }),
                                                              "invitation-needed", "invitation-needed", "invitation-needed", "invitation-needed", "invitation-needed", "invitation-needed", "invitation-needed"],
  signIn:           [(c) => c.signIn({ body: { email: people.viewer.email, password: "wrong" } }),
                                                              "wrong-credentials", "wrong-credentials", "wrong-credentials", "wrong-credentials", "wrong-credentials", "wrong-credentials", "wrong-credentials"],
  // This server has no provider. See oidc.test.ts.
  signInWithProvider:   [(c) => c.signInWithProvider({ params: { provider: "oidc" }, body: { returnTo: "/" } }), gone, gone, gone, gone, gone, gone, gone],
  changePassword:   [(c) => c.changePassword({ body: { current: PASSWORD, next: PASSWORD } }),
                                                              ok,   ok,    ok,       ok,    ok,     ok,      out],
  listProjects:     [(c) => c.listProjects(),                 ok,   ok,    ok,       ok,    ok,     ok,      out],
  createProject:    [(c) => c.createProject({ body: { name: "Mine" } }),
                                                              ok,   ok,    ok,       ok,    ok,     ok,      out],
  getProject:       [(c, { params }) => c.getProject({ params }),
                                                              ok,   ok,    ok,       ok,    gone,   gone,    out],
  renameProject:    [(c, { params }) => c.renameProject({ params, body: { name: "Renamed" } }),
                                                              ok,   ok,    no,       no,    gone,   gone,    out],
  deleteProject:    [(c, { params }) => c.deleteProject({ params }),
                                                              ok,   no,    no,       no,    gone,   gone,    out],
  fillProject:      [(c, { params }) => c.fillProject({ params, body: firstContent() }),
                                                              ok,   ok,    no,       no,    gone,   gone,    out],
  getHistory:       [(c, { params }) => c.getHistory({ params }),
                                                              ok,   ok,    ok,       ok,    gone,   gone,    out],
  getHistoryParts:  [(c, { params }) => c.getHistoryParts({ params: { ...params, after: 0 } }),
                                                              ok,   ok,    ok,       ok,    gone,   gone,    out],
  nameVersion:      [(c, { params }) => c.nameVersion({ params: { ...params, version: randomUUID() }, body: { name: "Final", seq: null } }),
                                                              ok,   ok,    no,       no,    gone,   gone,    out],
  renameVersion:    [(c, { params, version }) => c.renameVersion({ params: { ...params, version }, body: { name: "Final" } }),
                                                              ok,   ok,    no,       no,    gone,   gone,    out],
  deleteVersion:    [(c, { params, version }) => c.deleteVersion({ params: { ...params, version } }),
                                                              ok,   ok,    no,       no,    gone,   gone,    out],
  listMembers:      [(c, { params }) => c.listMembers({ params }),
                                                              ok,   ok,    ok,       ok,    gone,   gone,    out],
  changeRole:       [(c, { params }) => c.changeRole({ params: { ...params, user: people.viewer.id }, body: { role: "owner" } }),
                                                              ok,   no,    no,       no,    gone,   gone,    out],
  removeMember:     [(c, { params }) => c.removeMember({ params: { ...params, user: people.viewer.id } }),
                                                              ok,   no,    no,       no,    gone,   gone,    out],
  // The only owner has to stay.
  leaveProject:     [(c, { params }) => c.leaveProject({ params }),
                                                              "last-owner", ok, ok,  ok,    gone,   gone,    out],
  listInvitations:  [(c, { params }) => c.listInvitations({ params }),
                                                              ok,   no,    no,       no,    gone,   gone,    out],
  createInvitation: [(c, { params }) => c.createInvitation({ params, body: { role: "editor" } }),
                                                              ok,   no,    no,       no,    gone,   gone,    out],
  revokeInvitation: [(c, { params, invitation }) => c.revokeInvitation({ params: { ...params, invitation } }),
                                                              ok,   no,    no,       no,    gone,   gone,    out],
  // Nobody here is an administrator. See projects.test.ts.
  listServerInvitations: [(c) => c.listServerInvitations(),   no,   no,    no,       no,    no,     no,      out],
  createServerInvitation: [(c) => c.createServerInvitation({ body: {} }),
                                                              no,   no,    no,       no,    no,     no,      out],
  revokeServerInvitation: [(c, { invitation }) => c.revokeServerInvitation({ params: { invitation } }),
                                                              no,   no,    no,       no,    no,     no,      out],
  viewInvitation:   [(c, { token }) => c.viewInvitation({ body: { token } }),
                                                              ok,   ok,    ok,       ok,    ok,     ok,      ok],
  // Whoever has the link may come in, also after being removed.
  acceptInvitation: [(c, { token }) => c.acceptInvitation({ body: { token } }),
                                                              ok,   ok,    ok,       ok,    ok,     ok,      out],
  findMissingFiles: [(c, { params }) => c.findMissingFiles({ params, body: { hashes: [hash] } }),
                                                              ok,   ok,    ok,       ok,    gone,   gone,    out],
  beginUpload:      [(c, { params }) => c.beginUpload({ params: { ...params, hash }, body: { size: 1 } }),
                                                              ok,   ok,    no,       no,    gone,   gone,    out],
  // This server takes the files itself, so there is nothing to finish.
  finishUpload:     [(c, { params }) => c.finishUpload({ params: { ...params, hash } }),
                                                              "invalid-request", "invalid-request", no, no, gone, gone, out],
  uploadFile:       [(c, { params }) => c.uploadFile({ params: { ...params, hash }, body: content }),
                                                              ok,   ok,    no,       no,    gone,   gone,    out],
  downloadFile:     [(c, { params }) => c.downloadFile({ params: { ...params, hash } }),
                                                              ok,   ok,    ok,       ok,    gone,   gone,    out],
}

describe.each(Object.entries(table))("%s", (name, [call, ...results]) => {
  const create = /History|Version/.test(name) ? newHistory : newProject
  let target: TestProject | undefined
  test.each(actors.map((actor, i) => [actor, results[i]!] as const))(
    "%s: %s",
    async (actor, expected) => {
      target ??= await create()
      const before = await stateOf(target.id)
      const browser = actor === "signedOut" ? server.browser() : people[actor]

      const result = await call(browser.client, target).then(
        () => ok,
        (error: { code?: string }) => error.code ?? error
      )

      expect(result).toBe(expected)
      const after = await stateOf(target.id)
      if (result !== ok) expect(after).toEqual(before)
      // Making a project is slow, so the next test gets this one if it can.
      if (JSON.stringify(after) !== JSON.stringify(before)) target = undefined
    }
  )
})

test("nobody can tell a project of others from none at all", async () => {
  const { params } = await newProject()
  const none = randomUUID()
  for (const { method, path, access } of Object.values(routes)) {
    if (typeof access === "string") continue
    const ask = async (id: string) => {
      const response = await people.stranger.fetch(
        "/api/v1" +
          path
            .replace(":project", id)
            .replace(":hash", hash)
            .replace(":after", "0")
            .replace(/:\w+/, people.viewer.id),
        {
          method,
          // Valid for no route: this must not be looked at either.
          ...(method !== "GET" && {
            body: "{",
            headers: { "content-type": "application/json" },
          }),
        }
      )
      return [response.status, await response.text()]
    }
    const answer = await ask(params.project)
    expect(answer[0]).toBe(404)
    expect(answer).toEqual(await ask(none))
  }
})

test("no route is there without a declared permission", () => {
  const declared = new Set<string>([
    // Unversioned routes that do not belong to the app client API.
    "GET /api/health",
    "GET /api/version",
    ...Object.values(routes).map(
      ({ method, path }) => `${method} /api/v1${path}`
    ),
  ])
  const undeclared = server.app.routes
    .filter(({ path, method }) => path.startsWith("/api") && method !== "ALL")
    .map(({ path, method }) => `${method} ${path}`)
    .filter((route) => !declared.has(route))
  expect(undeclared).toEqual([])
})
