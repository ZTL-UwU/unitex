import { afterEach, expect, test, vi } from "vitest"
import * as Y from "yjs"

import {
  createProject,
  diffSnapshots,
  openProject,
  Project,
  takeSnapshot,
  type FileChange,
  type FileContent,
  type ProjectSnapshot,
} from "../src/index.ts"
import { MemoryBlobStore } from "../src/memory.ts"
import {
  checkPaths,
  hash,
  latex,
  plainView,
  Random,
  seedIds,
  typst,
} from "./helpers.ts"

/**
 * Longer runs: `UNITEX_SEQUENCES=20000 bun run test --project
 * @unitex/project-model convergence`. `UNITEX_SEED` sets the first seed, so a
 * failure is repeated with its seed and one sequence.
 */
declare const process: { env: Record<string, string | undefined> }
const sequences = Number(process.env.UNITEX_SEQUENCES ?? 300)
const firstSeed = Number(process.env.UNITEX_SEED ?? 1)

afterEach(() => vi.restoreAllMocks())

/** Few names, so that clients keep choosing the same ones. */
const folders = ["", "a/", "A/", "b/", "a/b/", "b/a/"]
const names = ["a", "b", "B", "a.tex", "A.TEX", "refs.bib", "é", "a (1).tex"]
const anyPath = (random: Random) => random.pick(folders) + random.pick(names)

interface Client {
  project: Project
  online: boolean
  /** Updates of others that have not arrived. */
  inbox: Uint8Array[]
}

/** What everyone did, to compare the outcome with. */
interface History {
  added: Set<string>
  deleted: Set<string>
}

function act(client: Client, random: Random, history: History): void {
  const { project } = client
  const { files } = project.view
  const file = files.length > 0 ? random.pick(files) : null
  const before = files.map(({ id }) => id)
  const kind = random.below(100)

  if (kind < 20 || !file) {
    const count = random.chance(0.2) ? 3 : 1
    const result = project.addFiles(
      Array.from({ length: count }, () =>
        random.chance(0.8)
          ? { path: anyPath(random), text: "some text" }
          : { path: anyPath(random), blob: { hash: hash("a"), size: 1 } }
      )
    )
    if (result.ok) for (const id of result.ids) history.added.add(id)
  } else if (kind < 40) {
    const path = anyPath(random)
    const result = project.renameFile(file.id, path)
    // An operation that is accepted gives exactly what was asked for.
    if (result.ok) expect(project.file(file.id)!.path).toBe(path)
  } else if (kind < 55) {
    const folder = file.path.split("/").slice(0, -1).join("/")
    const target = random.pick(["a", "b", "A", "a/b", "c", "b/a/c"])
    if (folder) project.renameFolder(folder, target)
  } else if (kind < 63) {
    if (project.deleteFile(file.id).ok) history.deleted.add(file.id)
  } else if (kind < 66) {
    const folder = random.pick(["a", "b", "a/b"])
    project.deleteFolder(folder)
    for (const id of before) if (!project.file(id)) history.deleted.add(id)
  } else if (kind < 70) {
    project.setMain(file.id)
  } else if (kind < 72) {
    project.setTarget(random.pick([latex, typst]))
  } else if (file.kind === "text") {
    const at = random.below(file.text.length + 1)
    if (random.chance(0.3)) {
      file.text.delete(at, Math.min(3, file.text.length - at))
    } else file.text.insert(at, random.pick(["x", "\n", "né", "👩‍🔬"]))
  } else {
    project.replaceContent(file.id, { hash: hash("b"), size: 2 })
  }
}

/** Delivers some waiting updates, in any order and sometimes twice. */
function receive({ project, inbox }: Client, random: Random, all: boolean) {
  while (inbox.length > 0 && (all || random.chance(0.6))) {
    const at = random.below(inbox.length)
    const update = inbox[at]!
    if (!random.chance(0.15)) inbox.splice(at, 1)
    Y.applyUpdate(project.doc, update, "remote")
  }
}

function apply(before: ProjectSnapshot, changes: FileChange[]) {
  const files = new Map<string, FileContent>(
    before.files.map(({ path, content }) => [path, content])
  )
  for (const change of changes) {
    if (change.type === "delete") {
      expect(files.delete(change.path)).toBe(true)
    } else {
      for (const path of files.keys()) {
        expect(path.startsWith(`${change.path}/`)).toBe(false)
        expect(change.path.startsWith(`${path}/`)).toBe(false)
      }
      files.set(change.path, change.content)
    }
  }
  return files
}

async function runSequence(seed: number): Promise<number> {
  const random = new Random(seed)
  seedIds(random)
  const created = createProject({
    target: latex,
    main: "a.tex",
    files: [
      { path: "a.tex", text: "main" },
      { path: "a/b/a.tex", text: "one" },
      { path: "a/refs.bib", text: "two" },
    ],
  })
  if (!created.ok) throw new Error("not created")
  const history: History = {
    added: new Set(created.project.view.files.map(({ id }) => id)),
    deleted: new Set(),
  }
  const start = Y.encodeStateAsUpdate(created.project.doc)

  const clients = Array.from({ length: 2 + random.below(3) }, (): Client => {
    const doc = new Y.Doc()
    doc.clientID = random.below(2 ** 31)
    Y.applyUpdate(doc, start)
    return { project: new Project(doc), online: true, inbox: [] }
  })
  for (const { project } of clients) {
    project.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") return
      for (const other of clients) {
        if (other.project !== project) other.inbox.push(update)
      }
    })
  }
  const blobs = new MemoryBlobStore()
  let clashes = 0
  let snapshot = await takeSnapshot(clients[0]!.project, blobs)
  const steps = 10 + random.below(30)
  for (let step = 0; step < steps; step++) {
    const client = random.pick(clients)
    if (random.chance(0.1)) client.online = !client.online
    act(client, random, history)
    if (client.online) receive(client, random, false)
    checkPaths(client.project.view)
    clashes += client.project.view.problems.filter(
      ({ type }) => type === "clash"
    ).length

    if (step % 5 === 0) {
      const next = await takeSnapshot(clients[0]!.project, blobs)
      if (snapshot.ok && next.ok) {
        expect(
          apply(
            snapshot.snapshot,
            diffSnapshots(snapshot.snapshot, next.snapshot)
          )
        ).toEqual(apply(next.snapshot, []))
      }
      snapshot = next
    }
  }

  for (const client of clients) receive(client, random, true)
  const expected = plainView(clients[0]!.project)
  for (const { project } of clients) {
    // The view is kept up to date in steps. A new one is computed at once.
    const fresh = openProject(project.doc)
    if (!fresh.ok) throw new Error(fresh.problem.type)
    expect(plainView(fresh.project)).toEqual(expected)
    expect(plainView(project)).toEqual(expected)
    checkPaths(project.view)
  }
  // Nobody's file is lost, and nothing deleted comes back.
  expect(expected.files.map((file) => file.id as string).sort()).toEqual(
    [...history.added].filter((id) => !history.deleted.has(id)).sort()
  )
  return clashes
}

test(
  `${sequences} random sequences converge`,
  { timeout: 60_000 + sequences * 50 },
  async () => {
    let clashes = 0
    for (let seed = firstSeed; seed < firstSeed + sequences; seed++) {
      try {
        clashes += await runSequence(seed)
      } catch (error) {
        throw new Error(
          `Seed ${seed} failed. Repeat it with ` +
            `UNITEX_SEED=${seed} UNITEX_SEQUENCES=1`,
          { cause: error }
        )
      }
    }
    // Otherwise the sequences did not test the clash rule.
    if (sequences >= 100) expect(clashes).toBeGreaterThan(sequences)
  }
)
