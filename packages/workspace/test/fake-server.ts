import {
  createProject,
  hashContent,
  openStoredProject,
  type ContentHash,
  type Project as OpenedProject,
  type ProjectId,
} from "@unitex/project-model"
import type { Account, Client, Project } from "@unitex/server-api"
import { vi } from "vitest"
import * as Y from "yjs"

import { addUpdate, nothingConfirmed } from "../src/server/confirmed.ts"
import type { OfflineCopies } from "../src/server/copies.ts"
import type {
  Admission,
  Link,
  LinkOptions,
  createLink,
} from "../src/server/link.ts"
import type { ServerHome } from "../src/server/server-document.ts"

/** Stands for the connections. A test says what the server does on them. */
export interface FakeLink extends LinkOptions {
  provider: Link["provider"]
}
export const links: FakeLink[] = []

export const fakeLink: typeof createLink = (options) => {
  const provider = {
    awareness: {},
    on: () => {},
  } as unknown as Link["provider"]
  links.push({ ...options, provider })
  return {
    provider,
    start: () => {},
    retry: () => {},
    stop: () => {},
  }
}

export const picture = new Uint8Array([1, 2, 3])
export const newId = () => crypto.randomUUID() as ProjectId

export const newAccount = (name = "Ann"): Account => ({
  id: crypto.randomUUID(),
  name,
  email: `${name.toLowerCase()}@example.com`,
  isAdmin: false,
})

export const listed = (
  id: ProjectId,
  role: Project["role"] = "editor"
): Project => ({ id, name: "Thesis", role, createdAt: 1, updatedAt: 1 })

/** What the server has of files, and what it says about projects. */
export function fakeClient() {
  const files = new Set<ContentHash>()
  const client = {
    getProject: async ({ params }) => listed(params.project as ProjectId),
    findMissingFiles: vi.fn(async ({ body }) => ({
      missing: (body.hashes as ContentHash[]).filter((h) => !files.has(h)),
    })),
    async uploadFile({ params }) {
      files.add(params.hash as ContentHash)
    },
    signOut: async () => {},
  } as Partial<Client> as Client
  return { client, files }
}

export function homeWith(
  copies: OfflineCopies,
  client = fakeClient().client
): ServerHome {
  return {
    client,
    copies,
    origin: "https://unitex.example",
    admit: async (): Promise<Admission> => "ok",
    open: new Map(),
  }
}

/**
 * A copy as if the project had been open here, with a picture. The server has
 * everything, or only the text.
 */
export async function addCopy(
  { storage }: OfflineCopies,
  id: ProjectId,
  { hasFile = true } = {}
) {
  const hash = await hashContent(picture)
  const created = createProject({
    target: { language: "typst", version: "0.15.1" },
    main: "main.typ",
    files: [
      { path: "main.typ", text: "Hello" },
      { path: "a.png", blob: { hash, size: picture.length } },
    ],
  })
  if (!created.ok) throw new Error("Not created")
  const { project } = created
  await storage.documents.append(id, Y.encodeStateAsUpdate(project.doc))
  await storage.blobs.put(picture)
  const confirm = () => {
    const confirmed = nothingConfirmed()
    addUpdate(confirmed, Y.encodeStateAsUpdate(project.doc))
    return storage.infos.change(id, {
      confirmed,
      filesOnServer: hasFile ? [hash] : [],
    })
  }
  await confirm()
  /** Stores what `edit` changes, and tells nobody. */
  const change = async (edit: (text: Y.Text) => void) => {
    const before = Y.encodeStateVector(project.doc)
    edit(mainText(project))
    const update = Y.encodeStateAsUpdate(project.doc, before)
    await storage.documents.append(id, update)
  }
  return { hash, change, confirm }
}

export function mainText({ view }: OpenedProject): Y.Text {
  if (view.main?.kind !== "text") throw new Error("No main file")
  return view.main.text
}

export async function storedText({ storage }: OfflineCopies, id: ProjectId) {
  const opened = openStoredProject((await storage.documents.load(id)).updates)
  return opened.ok ? mainText(opened.project).toString() : opened.problem.type
}

export const stateOf = async (copies: OfflineCopies, id: ProjectId) =>
  (await copies.list()).find((project) => project.id === id)

export const databaseNames = async () =>
  (await indexedDB.databases()).map(({ name }) => name)
