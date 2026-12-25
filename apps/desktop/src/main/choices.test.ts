import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import {
  projectIdSchema,
  projectPath,
  type FileContent,
} from "@unitex/project-model"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { requests, type FolderReply } from "../messages.ts"
import { keyOf, projectKeySchema, serverIdSchema } from "../project-key.ts"
import { createChoices, type ChoicesOptions } from "./choices.ts"

const project = projectKeySchema.parse(crypto.randomUUID())
const pickFolder = vi.fn<ChoicesOptions["pickFolder"]>()
const askToMix = vi.fn<ChoicesOptions["askToMix"]>()
const askForShellEscape = vi.fn<ChoicesOptions["askForShellEscape"]>()
const show = vi.fn<ChoicesOptions["show"]>()
const onShellEscape = vi.fn<ChoicesOptions["onShellEscape"]>()
let home: string
let paper: string

const create = () =>
  createChoices({
    data: join(home, "data"),
    file: join(home, "data", "choices.json"),
    records: join(home, "data", "folders"),
    ...{ pickFolder, askToMix, askForShellEscape, show, onShellEscape },
  })

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  home = mkdtempSync(join(realpathSync(tmpdir()), "unitex-choices-"))
  paper = join(home, "paper")
  mkdirSync(paper)
  pickFolder.mockReset().mockImplementation(async () => paper)
  for (const ask of [askToMix, askForShellEscape]) {
    ask.mockReset().mockResolvedValue(true)
  }
  show.mockReset().mockResolvedValue()
  onShellEscape.mockReset()
})
afterEach(() => {
  chmodSync(paper, 0o700)
  rmSync(home, { recursive: true })
})

const path = projectPath("main.tex")
const text = (text: string): FileContent => ({ kind: "text", text })
const read = () => readFileSync(join(paper, path), "utf8")

/** As the page would, with every message checked. */
function use(choices: ReturnType<typeof create>) {
  const ask = async (request: unknown): Promise<FolderReply> =>
    requests.folder.output.parse(
      await choices.folder(requests.folder.input.parse(request))
    )
  return {
    open: (startOver = false) => ask({ op: "open", project, startOver }),
    write: (content: string, unavailable: string[] = []) =>
      ask({
        op: "write",
        project,
        files: [{ path, content: text(content) }],
        unavailable,
      }),
    apply: (content: string) =>
      ask({
        op: "apply",
        project,
        changes: [{ type: "write", path, content: text(content) }],
        unavailable: [],
      }),
    check: () => ask({ op: "check", project }),
    read: () => ask({ op: "read", project, path }),
    settle: (found: string | null) =>
      ask({ op: "settle", project, path, found }),
  }
}

test("writes into the folder that the person picked, also after a restart", async () => {
  const first = create()
  expect(await first.ask(project, undefined)).toEqual({
    folder: null,
    shellEscape: false,
  })
  expect(await use(first).open()).toEqual({ ok: false, problem: "closed" })
  expect((await first.ask(project, "chooseFolder")).folder).toBe(paper)
  expect(await use(first).write("1")).toMatchObject({ ok: true, conflicts: [] })
  await first.close()
  expect(read()).toBe("1")

  const second = create()
  expect((await second.ask(project, undefined)).folder).toBe(paper)
  expect(await use(second).open()).toMatchObject({ ok: true })
  await use(second).write("1")
  expect(await use(second).apply("2")).toMatchObject({ ok: true })
  await second.ask(project, "showFolder")
  expect(show).toHaveBeenCalledWith(paper)

  const left = await second.ask(project, "leaveFolder")
  expect(left).toEqual({ folder: null, shellEscape: false })
  expect(await use(second).write("3")).toMatchObject({ problem: "closed" })
  expect(read()).toBe("2")
})

test("changes nothing if the person cancels, and asks before it mixes files", async () => {
  const choices = create()
  pickFolder.mockResolvedValueOnce(null)
  expect((await choices.ask(project, "chooseFolder")).folder).toBeNull()
  expect(askToMix).not.toHaveBeenCalled()

  writeFileSync(join(paper, path), "theirs")
  askToMix.mockResolvedValueOnce(false)
  expect((await choices.ask(project, "chooseFolder")).folder).toBeNull()
  expect((await choices.ask(project, "chooseFolder")).folder).toBe(paper)
  // A file that was there is not replaced without asking.
  expect(await use(choices).write("ours")).toMatchObject({
    conflicts: [{ path, kind: "foreign" }],
  })
  expect(read()).toBe("theirs")
  await choices.close()
})

test("keeps what someone changed outside until it is settled", async () => {
  const choices = create()
  await choices.ask(project, "chooseFolder")
  const page = use(choices)
  await page.write("1")
  writeFileSync(join(paper, path), "changed outside")
  expect(await page.check()).toMatchObject({
    conflicts: [{ path, kind: "changed", deleting: false }],
  })
  expect(await page.apply("2")).toMatchObject({
    conflicts: [{ path, kind: "changed" }],
  })
  expect(read()).toBe("changed outside")
  const reply = await page.read()
  if (!reply.ok || !reply.version) throw new Error("No version")
  expect(new TextDecoder().decode(reply.version.bytes)).toBe("changed outside")
  await page.settle(reply.version.hash)
  await page.write("2")
  expect(read()).toBe("2")
  await choices.close()
})

test("says that a known folder is gone or another one", async () => {
  const choices = create()
  await choices.ask(project, "chooseFolder")
  const page = use(choices)
  await page.write("1")
  await choices.close()

  // Not deleted: a new folder could get its number on the disk.
  renameSync(paper, `${paper}-moved`)
  expect(await page.open()).toEqual({ ok: false, problem: "other-folder" })
  expect(existsSync(paper)).toBe(false)
  mkdirSync(paper)
  expect(await page.open()).toEqual({ ok: false, problem: "other-folder" })
  expect(await page.open(true)).toMatchObject({ ok: true })
  await page.write("1")
  expect(read()).toBe("1")
  await choices.close()
})

test("says why a folder cannot be used, and keeps the one before", async () => {
  const choices = create()
  await choices.ask(project, "chooseFolder")
  pickFolder.mockResolvedValueOnce(homedir())
  expect(await choices.ask(project, "chooseFolder")).toEqual({
    folder: paper,
    shellEscape: false,
    problem: "unsuitable",
  })
  // The disk with the folder is not there.
  renameSync(home, `${home}-away`)
  try {
    expect(await use(choices).open()).toMatchObject({ ok: false })
  } finally {
    rmSync(home, { recursive: true, force: true })
    renameSync(`${home}-away`, home)
  }
  expect(await use(choices).open()).toMatchObject({ ok: true })

  chmodSync(paper, 0o500)
  expect(await use(choices).write("1")).toMatchObject({
    failed: [{ path, problem: "not-allowed" }],
  })
  await choices.close()
})

test("writes nothing where a link leads that took the folder's place", async () => {
  const choices = create()
  await choices.ask(project, "chooseFolder")
  await use(choices).write("1")
  await choices.close()
  const elsewhere = join(home, "elsewhere")
  mkdirSync(elsewhere)
  renameSync(paper, `${paper}-moved`)
  symlinkSync(elsewhere, paper, "junction")
  for (const startOver of [false, true]) {
    expect(await use(choices).open(startOver)).toEqual({
      ok: false,
      problem: "not-a-folder",
    })
  }
  expect(await use(choices).write("2")).toMatchObject({ ok: false })
  expect(readdirSync(elsewhere)).toEqual([])
})

test.each(["compilers", "builds", ""])(
  "a project is not written into the app's data: %s",
  async (name) => {
    const inside = join(home, "data", name)
    mkdirSync(inside, { recursive: true })
    pickFolder.mockResolvedValue(inside)
    expect(await create().ask(project, "chooseFolder")).toMatchObject({
      folder: null,
      problem: "unsuitable",
    })
    // Nor through a link.
    const link = join(home, "link")
    symlinkSync(inside, link, "junction")
    pickFolder.mockResolvedValue(link)
    expect(await create().ask(project, "chooseFolder")).toMatchObject({
      problem: "unsuitable",
    })
  }
)

test("a folder can be left although its records are damaged", async () => {
  const choices = create()
  await choices.ask(project, "chooseFolder")
  await choices.close()
  const records = join(home, "data", "folders")
  for (const name of readdirSync(records)) {
    writeFileSync(join(records, name), "damaged ".repeat(1000))
  }
  const left = await choices.ask(project, "leaveFolder")
  expect(left).toEqual({ folder: null, shellEscape: false })
})

test("a yes for a project that was deleted meanwhile allows nothing", async () => {
  const choices = create()
  let answer = (_: boolean) => {}
  askForShellEscape.mockReturnValue(new Promise((done) => (answer = done)))
  const asked = choices.ask(project, "allowShellEscape")
  await choices.forget(project)
  answer(true)
  await asked
  expect(choices.mayRunPrograms(project)).toBe(false)
  expect(create().mayRunPrograms(project)).toBe(false)
})

test("the same project of another server, or of this computer, has none of it", async () => {
  const id = projectIdSchema.parse(crypto.randomUUID())
  const [a, b] = [0, 1].map(() => serverIdSchema.parse(crypto.randomUUID()))
  const [here, onA, onB] = [keyOf(id), keyOf(id, a), keyOf(id, b)]
  const choices = create()
  await choices.ask(onA, "chooseFolder")
  await choices.ask(onA, "allowShellEscape")
  expect(askForShellEscape).toHaveBeenCalledWith(onA)
  const nothing = { folder: null, shellEscape: false }
  for (const key of [here, onB]) {
    expect(await choices.ask(key, undefined)).toEqual(nothing)
    expect(choices.mayRunPrograms(key)).toBe(false)
    expect(await choices.folder({ op: "check", project: key })).toEqual({
      ok: false,
      problem: "closed",
    })
    expect(await choices.ask(key, "chooseFolder")).toMatchObject({
      problem: "taken",
    })
  }
  // Leaving one server does not touch what belongs to another.
  await choices.forget({ server: b! })
  expect(choices.mayRunPrograms(onA)).toBe(true)
  await choices.forget({ server: a! })
  expect(await choices.ask(onA, undefined)).toEqual(nothing)
  // It can come back, and the person can choose again.
  expect(await choices.ask(onA, "chooseFolder")).toEqual({
    ...nothing,
    folder: paper,
  })
  await choices.close()
})

test("allows nothing if nobody can say which project it is", async () => {
  askForShellEscape.mockResolvedValue(null)
  const choices = create()
  expect(await choices.ask(project, "allowShellEscape")).toEqual({
    folder: null,
    shellEscape: false,
    isNameUnknown: true,
  })
  expect(choices.mayRunPrograms(project)).toBe(false)
})

test("two projects do not share a folder", async () => {
  const choices = create()
  const other = projectKeySchema.parse(crypto.randomUUID())
  await choices.ask(project, "chooseFolder")
  expect(await choices.ask(other, "chooseFolder")).toMatchObject({
    folder: null,
    problem: "taken",
  })
  // Unless the first one is deleted.
  await choices.forget(project)
  expect(await choices.ask(other, "chooseFolder")).toMatchObject({
    folder: paper,
  })
  await choices.close()
})

test("the document runs programs only after a yes, for one project, until it is taken back", async () => {
  const other = projectKeySchema.parse(crypto.randomUUID())
  const choices = create()
  askForShellEscape.mockResolvedValueOnce(false)
  const refused = await choices.ask(project, "allowShellEscape")
  expect(refused.shellEscape).toBe(false)
  expect(choices.mayRunPrograms(project)).toBe(false)

  const allowed = await choices.ask(project, "allowShellEscape")
  expect(allowed.shellEscape).toBe(true)
  expect(create().mayRunPrograms(project)).toBe(true)
  expect(create().mayRunPrograms(other)).toBe(false)
  expect(onShellEscape).not.toHaveBeenCalled()

  await choices.ask(project, "forbidShellEscape")
  expect(askForShellEscape).toHaveBeenCalledTimes(2)
  expect(choices.mayRunPrograms(project)).toBe(false)
  expect(create().mayRunPrograms(project)).toBe(false)
  expect(onShellEscape).toHaveBeenCalledWith(project)
})

test("knows the folders of all projects", async () => {
  const choices = create()
  expect(choices.folders()).toEqual([])
  await choices.ask(project, "allowShellEscape")
  await choices.ask(project, "chooseFolder")
  expect(create().folders()).toEqual([paper])
  await choices.ask(project, "leaveFolder")
  expect(create().folders()).toEqual([])
})

test("a damaged choice allows nothing, and the others stay", async () => {
  mkdirSync(join(home, "data"))
  const file = join(home, "data", "choices.json")
  const other = projectKeySchema.parse(crypto.randomUUID())
  const theirs = { folder: "/some/where", shellEscape: true, fromNewerApp: 1 }
  writeFileSync(
    file,
    JSON.stringify({ [project]: { shellEscape: "true" }, [other]: theirs })
  )
  const choices = create()
  expect(choices.mayRunPrograms(project)).toBe(false)
  expect(choices.mayRunPrograms(other)).toBe(true)
  await choices.ask(project, "allowShellEscape")
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    [project]: { shellEscape: true },
    [other]: theirs,
  })
})
