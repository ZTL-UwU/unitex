import { describe, expect, test } from "vitest"
import * as Y from "yjs"

import {
  createProject,
  openProject,
  openStoredProject,
  Project,
  type OperationResult,
  type ProjectChange,
} from "../src/index.ts"
import {
  checkPaths,
  copyDoc,
  hash,
  id,
  idOf,
  latex,
  paths,
  plainView,
  projectWith,
  Random,
  sync,
  typst,
} from "./helpers.ts"

const blob = { hash: hash("a"), size: 3 }
const ok = { ok: true }

/** Two clients with the same project, not connected. */
function pair(...files: string[]): [Project, Project] {
  const project = projectWith(...files)
  return [project, new Project(copyDoc(project.doc))]
}

function expectSame(a: Project, b: Project) {
  sync(a.doc, b.doc)
  expect(plainView(a)).toEqual(plainView(b))
  checkPaths(a.view)
}

describe("creating and opening", () => {
  test("a project opens from its updates", () => {
    const project = projectWith("a/b.tex", { path: "a/c.png", blob })
    const opened = openStoredProject([Y.encodeStateAsUpdate(project.doc)])
    if (!opened.ok) throw new Error(opened.problem.type)
    expect(plainView(opened.project)).toEqual(plainView(project))
    expect(plainView(project)).toEqual({
      target: latex,
      main: idOf(project, "main.tex"),
      files: [
        { id: expect.any(String), path: "a/b.tex", content: "a/b.tex" },
        { id: expect.any(String), path: "a/c.png", content: blob },
        { id: expect.any(String), path: "main.tex", content: "Hello" },
      ],
      problems: [],
    })
  })

  test("a new project needs its main file and paths that fit", () => {
    const create = (main: string, ...files: string[]) =>
      createProject({
        target: latex,
        main,
        files: files.map((path) => ({ path, text: "" })),
      })
    expect(create("main.tex", "a.tex")).toEqual({
      ok: false,
      problem: { type: "not-found" },
    })
    expect(create("../a", "a.tex")).toMatchObject({ problem: { type: "path" } })
    expect(create("a", "a", "A/b")).toEqual({
      ok: false,
      problem: { type: "clash", path: "a", existing: "A/b" },
    })
  })

  test.each<[string, object, string]>([
    ["empty", {}, "no-meta"],
    ["no version", { target: latex, main: id("1") }, "invalid-meta"],
    [
      "version 0",
      { schemaVersion: 0, target: latex, main: id("1") },
      "invalid-meta",
    ],
    ["a later version", { schemaVersion: 2, anything: true }, "newer-schema"],
  ])("refuses meta: %s", (_, meta, type) => {
    const doc = new Y.Doc()
    for (const [key, value] of Object.entries(meta)) {
      doc.getMap("meta").set(key, value)
    }
    const before = Y.encodeStateAsUpdate(doc)
    expect(openProject(doc)).toMatchObject({ ok: false, problem: { type } })
    expect(openStoredProject([before])).toMatchObject({ problem: { type } })
    // Opening never fills anything in.
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })

  test("refuses bytes that are not updates", () => {
    const good = Y.encodeStateAsUpdate(projectWith().doc)
    const damaged = { ok: false, problem: { type: "damaged" } }
    expect(openStoredProject([good.slice(0, 40)])).toEqual(damaged)
    expect(openStoredProject([good, new Uint8Array([9, 9, 9])])).toEqual(
      damaged
    )
    expect(openStoredProject([])).toMatchObject({
      problem: { type: "no-meta" },
    })
  })
})

describe("operations", () => {
  test("add, rename, move and delete files", () => {
    const project = projectWith()
    expect(project.addFiles([{ path: "a/x.tex", text: "1\r\n2\r3" }])).toEqual({
      ok: true,
      ids: [idOf(project, "a/x.tex")],
    })
    const file = idOf(project, "a/x.tex")
    expect(project.textOf(file)).toBe("1\n2\n3")
    expect(project.renameFile(file, "b/c/y.tex")).toEqual(ok)
    expect(paths(project)).toEqual(["b/c/y.tex", "main.tex"])
    expect(project.renameFile(file, "B/c/Y.tex")).toEqual(ok)
    expect(project.deleteFile(file)).toEqual(ok)
    expect(paths(project)).toEqual(["main.tex"])
    expect(project.deleteFile(file)).toEqual({
      ok: false,
      problem: { type: "not-found" },
    })
  })

  test("folders move with everything in them, and only that", () => {
    const project = projectWith("a/x", "a/b/y", "ab/z")
    expect(project.renameFolder("a", "c/d")).toEqual(ok)
    expect(paths(project)).toEqual(["ab/z", "c/d/b/y", "c/d/x", "main.tex"])
    expect(project.renameFolder("c/d/b", "ab")).toEqual(ok)
    expect(paths(project)).toEqual(["ab/y", "ab/z", "c/d/x", "main.tex"])
    expect(project.renameFolder("ab", "AB")).toEqual(ok)
    expect(project.deleteFolder("AB")).toEqual(ok)
    expect(paths(project)).toEqual(["c/d/x", "main.tex"])
    const missing = { ok: false, problem: { type: "not-found" } }
    expect(project.deleteFolder("AB")).toEqual(missing)
    expect(project.renameFolder("main.tex", "x")).toEqual(missing)
    expect(project.renameFolder("c", "c/d")).toEqual({
      ok: false,
      problem: { type: "into-itself" },
    })
  })

  test("each operation is one transaction, and a refused one is none", () => {
    const project = projectWith("a/x", "a/y", "b/x")
    const updates: unknown[] = []
    project.doc.on("update", (_, origin) => updates.push(origin))
    project.renameFolder("a", "c")
    project.deleteFolder("c")
    project.addFiles([
      { path: "p", text: "" },
      { path: "q", blob },
    ])
    expect(updates).toEqual([project, project, project])
    const { view } = project
    const refused = [
      project.addFiles([
        { path: "ok", text: "" },
        { path: "B/X", text: "" },
      ]),
      project.renameFolder("b", "q"),
      project.setMain(id("9")),
    ]
    expect(refused.map((result) => result.ok)).toEqual([false, false, false])
    expect(updates).toHaveLength(3)
    expect(project.view).toBe(view)
  })

  test.each<[string, (project: Project) => { ok: boolean }, object]>([
    [
      "the same path in another case",
      (project) => project.addFiles([{ path: "A/X.tex", text: "" }]),
      { type: "clash", path: "A/X.tex", existing: "a/x.tex" },
    ],
    [
      "a file where a folder is",
      (project) => project.renameFile(idOf(project, "main.tex"), "A"),
      {
        type: "clash",
        path: "A",
        existing: expect.stringMatching(/^a\/(x|yy)\.tex$/),
      },
    ],
    [
      "a folder where a file is",
      (project) => project.addFiles([{ path: "MAIN.tex/x", text: "" }]),
      { type: "clash", path: "MAIN.tex/x", existing: "main.tex" },
    ],
    [
      "a folder merged onto files",
      (project) => project.renameFolder("a", "b"),
      { type: "clash", path: "b/x.tex", existing: "b/x.tex" },
    ],
    [
      "a path outside the project",
      (project) => project.renameFile(idOf(project, "main.tex"), "a/../../x"),
      { type: "path", path: "a/../../x", problem: "dot-segment" },
    ],
    [
      "a folder that makes a path too long",
      (project) =>
        project.renameFolder("a", "é".repeat(127) + "/" + "é".repeat(127)),
      { type: "path", path: expect.any(String), problem: "too-long" },
    ],
    [
      "text for a binary file",
      (project) => project.replaceContent(idOf(project, "main.tex"), blob),
      { type: "wrong-kind" },
    ],
  ])("refuses %s", (_, operate, problem) => {
    const project = projectWith("a/x.tex", "a/yy.tex", "b/x.tex")
    const before = plainView(project)
    expect(operate(project)).toEqual({ ok: false, problem })
    expect(plainView(project)).toEqual(before)
  })

  test("several operations in one transaction see each other", () => {
    const project = projectWith("a")
    const changes: ProjectChange[] = []
    project.onChange((change) => changes.push(change))
    let clash: OperationResult = { ok: true }
    project.doc.transact(() => {
      project.renameFile(idOf(project, "a"), "b")
      project.addFiles([{ path: "a", text: "new" }])
      clash = project.renameFile(idOf(project, "a"), "b")
    })
    expect(clash).toMatchObject({ problem: { type: "clash" } })
    expect(paths(project)).toEqual(["a", "b", "main.tex"])
    expect(changes).toHaveLength(1)
  })

  test("replacing text touches only what differs", () => {
    const project = projectWith({ path: "a", text: "start 👩 end" })
    const file = idOf(project, "a")
    const deltas: unknown[] = []
    const { text } = project.file(file) as { text: Y.Text }
    text.observe((event) => deltas.push(event.delta))
    // Each pair shares a half with the one before: first the first half, then
    // the second.
    for (const wanted of [
      "start 👨 end",
      "start \u{10468} end",
      "start  end",
    ]) {
      expect(project.replaceContent(file, wanted)).toEqual(ok)
      expect(project.textOf(file)).toBe(wanted)
    }
    expect(deltas[0]).toEqual([{ retain: 6 }, { delete: 2 }, { insert: "👨" }])
    project.replaceContent(file, "start  end")
    expect(deltas).toHaveLength(3)
  })

  test("the main file and the target", () => {
    const project = projectWith("b.tex")
    const file = idOf(project, "b.tex")
    expect(project.setMain(file)).toEqual(ok)
    expect(project.setTarget(typst)).toEqual(ok)
    project.renameFile(file, "c.typ")
    expect(project.view).toMatchObject({
      target: typst,
      main: { path: "c.typ" },
    })
    project.deleteFile(file)
    expect(project.view.main).toBeNull()
    expect(project.view.problems).toEqual([{ type: "no-main" }])
  })

  test("half of a surrogate pair is stored as others will read it", () => {
    const project = projectWith({ path: "a", text: "x\ud83d" })
    const other = new Project(copyDoc(project.doc))
    expect(plainView(other)).toEqual(plainView(project))
  })
})

describe("at the same moment", () => {
  test("two files with one path both stay, and either can be renamed", () => {
    const [a, b] = pair()
    a.addFiles([{ path: "refs.bib", text: "a" }])
    b.addFiles([{ path: "Refs.bib", text: "b" }])
    expectSame(a, b)
    const clash = a.view.problems[0]!
    if (clash.type !== "clash") throw new Error("no clash")
    const moved = a.file(clash.file)!
    const kept = a.file(clash.gaveWayTo)!
    expect(moved.path).toBe(
      clash.stored.replace(".", ` (${moved.id.slice(0, 8)}).`)
    )
    expect([a.textOf(moved.id), a.textOf(kept.id)].sort()).toEqual(["a", "b"])

    // Nothing was repaired in the document.
    const stored = a.doc.getMap("files").get(moved.id) as Y.Map<unknown>
    expect(stored.get("path")).toBe(clash.stored)

    // Its own name is not free, neither is the one it is shown under.
    expect(a.renameFile(moved.id, "refs.bib").ok).toBe(false)
    expect(a.addFiles([{ path: moved.path, text: "" }])).toEqual({
      ok: false,
      problem: { type: "clash", path: moved.path, existing: moved.path },
    })
    // Keeping the shown name settles it for good.
    expect(a.renameFile(moved.id, moved.path)).toEqual(ok)
    expect(a.view.problems).toEqual([])
    expectSame(a, b)
  })

  test("a file that gave way gets its path back", () => {
    const [a, b] = pair()
    a.addFiles([{ path: "x", text: "" }])
    b.addFiles([{ path: "x/y", text: "" }])
    expectSame(a, b)
    expect(paths(a)).toContain("x/y")
    expect(paths(a)).not.toContain("x")
    // The folder is there for everyone to use.
    expect(b.addFiles([{ path: "x/z", text: "" }]).ok).toBe(true)
    b.deleteFolder("x")
    expectSame(a, b)
    expect(paths(a)).toEqual(["main.tex", "x"])
  })

  test("deleting wins over editing and renaming", () => {
    const [a, b] = pair("x", "f/y")
    a.deleteFile(idOf(a, "x"))
    a.deleteFolder("f")
    const file = b.fileAt("x")!
    if (file.kind === "text") file.text.insert(0, "new")
    b.renameFile(file.id, "z")
    b.renameFile(idOf(b, "f/y"), "w")
    expectSame(a, b)
    expect(paths(a)).toEqual(["main.tex"])
  })

  test("a file added to a folder survives its deletion and renaming", () => {
    for (const operate of [
      (project: Project) => project.deleteFolder("f"),
      (project: Project) => project.renameFolder("f", "g"),
    ]) {
      const [a, b] = pair("f/y")
      operate(a)
      b.addFiles([{ path: "f/new", text: "" }])
      expectSame(a, b)
      expect(paths(a)).toContain("f/new")
      expect(paths(a)).not.toContain("f/y")
    }
  })

  test("folders moved into each other make no loop", () => {
    const [a, b] = pair("x/1", "y/2")
    a.renameFolder("x", "y/x")
    b.renameFolder("y", "x/y")
    expectSame(a, b)
    expect(paths(a)).toEqual(["main.tex", "x/y/2", "y/x/1"])
  })
})

describe("notifications", () => {
  test("text and structure are told apart, and nothing else is reported", () => {
    const project = projectWith("a", "b")
    const other = new Project(copyDoc(project.doc))
    const changes: ProjectChange[] = []
    const stop = project.onChange((change) => changes.push(change))
    const { view } = project
    const a = idOf(project, "a")

    const text = other.file(a)
    if (text?.kind === "text") text.text.insert(0, "remote ")
    sync(project.doc, other.doc)
    expect(changes).toEqual([{ view: false, texts: new Set([a]) }])
    expect(project.view).toBe(view)
    expect(project.textOf(a)).toBe("remote a")

    const b = project.fileAt("b")
    project.renameFile(a, "c")
    expect(changes[1]).toEqual({ view: true, texts: new Set() })
    expect(project.view).not.toBe(view)
    expect(project.fileAt("b")).toBe(b)

    project.doc.getMap("comments").set("x", 1)
    project.renameFile(a, "c")
    expect(changes).toHaveLength(2)
    stop()
    project.deleteFile(a)
    expect(changes).toHaveLength(2)
  })
})

describe("malformed documents", () => {
  const map = (entries: Record<string, unknown>) =>
    new Y.Map(Object.entries(entries))
  const embedded = () => {
    const text = new Y.Text("ab")
    text.insertEmbed(1, { image: "x" })
    return text
  }

  test.each<[string, string, () => unknown, string]>([
    [
      "a key that is no ID",
      "../x",
      () => map({ path: "a", text: new Y.Text() }),
      "id",
    ],
    [
      "the key __proto__",
      "__proto__",
      () => map({ path: "a", text: new Y.Text() }),
      "id",
    ],
    ["a string", id("1"), () => "file", "shape"],
    ["null", id("1"), () => null, "shape"],
    ["a plain object", id("1"), () => ({ path: "a", text: "b" }), "shape"],
    ["an array", id("1"), () => Y.Array.from(["a"]), "shape"],
    ["a text", id("1"), () => new Y.Text("a"), "shape"],
    ["another document", id("1"), () => new Y.Doc(), "shape"],
    ["an empty map", id("1"), () => map({}), "shape"],
    [
      "an unknown key",
      id("1"),
      () => map({ path: "a", text: new Y.Text(), run: "id" }),
      "shape",
    ],
    [
      "text and blob",
      id("1"),
      () => map({ path: "a", text: new Y.Text(), blob }),
      "shape",
    ],
    ["no content", id("1"), () => map({ path: "a", mode: 1 }), "shape"],
    ["a path that is a number", id("1"), () => map({ path: 1, blob }), "path"],
    [
      "a path that is a text",
      id("1"),
      () => map({ path: new Y.Text("a"), blob }),
      "path",
    ],
    ["a path that escapes", id("1"), () => map({ path: "../a", blob }), "path"],
    [
      "a hidden .git",
      id("1"),
      () => map({ path: ".g\u200cit/config", blob }),
      "path",
    ],
    [
      "text that is a string",
      id("1"),
      () => map({ path: "a", text: "b" }),
      "content",
    ],
    [
      "text that is XML",
      id("1"),
      () => map({ path: "a", text: new Y.XmlText("b") }),
      "content",
    ],
    [
      "text with an object in it",
      id("1"),
      () => map({ path: "a", text: embedded() }),
      "content",
    ],
    [
      "a blob without a size",
      id("1"),
      () => map({ path: "a", blob: { hash: hash("a") } }),
      "content",
    ],
    [
      "a blob with a bad hash",
      id("1"),
      () => map({ path: "a", blob: { hash: "../x", size: 1 } }),
      "content",
    ],
    [
      "a blob that is a map",
      id("1"),
      () => map({ path: "a", blob: map(blob) }),
      "content",
    ],
  ])("leaves out %s, and can delete it", (_, key, value, reason) => {
    const project = projectWith("ok.tex")
    const before = plainView(project)
    project.doc.getMap("files").set(key, value())
    const problems = [{ type: "bad-entry", key, reason }]
    expect(plainView(project)).toEqual({ ...before, problems })
    const copy = openStoredProject([Y.encodeStateAsUpdate(project.doc)])
    if (!copy.ok) throw new Error(copy.problem.type)
    expect(plainView(copy.project)).toEqual({ ...before, problems })

    expect(project.deleteFile(key)).toEqual(ok)
    expect(plainView(project)).toEqual(before)
  })

  test("a good entry that is broken later, and mended", () => {
    const project = projectWith("a.tex")
    const file = idOf(project, "a.tex")
    const before = plainView(project)
    const entry = project.doc.getMap("files").get(file) as Y.Map<unknown>
    entry.set("path", "/etc/passwd")
    expect(paths(project)).toEqual(["main.tex"])
    entry.set("path", "a.tex")
    expect(plainView(project)).toEqual(before)
    const text = entry.get("text") as Y.Text
    text.insertEmbed(0, {})
    expect(paths(project)).toEqual(["main.tex"])
    text.delete(0, 1)
    expect(plainView(project)).toEqual(before)
  })

  test("a path in another spelling is read as its NFC form", () => {
    const project = projectWith()
    project.doc.getMap("files").set(id("1"), map({ path: "e\u0301", blob }))
    expect(paths(project)).toEqual(["main.tex", "\u00e9"])
  })

  test("meta broken while open is reported, and can be chosen again", () => {
    const project = projectWith()
    const meta = project.doc.getMap("meta")
    meta.set("target", { ...latex, run: "id" })
    meta.set("main", 5)
    expect(project.view).toMatchObject({
      target: null,
      main: null,
      problems: [{ type: "no-target" }, { type: "no-main" }],
    })
    // One collaborator cannot lock the others out.
    const reopened = openStoredProject([Y.encodeStateAsUpdate(project.doc)])
    expect(reopened).toMatchObject({
      ok: true,
      project: { view: { target: null, main: null } },
    })
    project.setTarget(latex)
    project.setMain(idOf(project, "main.tex"))
    expect(project.view.problems).toEqual([])
  })

  test("an unknown key in meta is ignored", () => {
    const project = projectWith()
    const before = plainView(project)
    project.doc.getMap("meta").set("run", "id")
    expect(plainView(project)).toEqual(before)
    const { doc } = project
    expect(openStoredProject([Y.encodeStateAsUpdate(doc)]).ok).toBe(true)
  })

  test("nothing is changed once a later app has taken over", () => {
    const project = projectWith("a/b")
    const file = idOf(project, "main.tex")
    const meta = project.doc.getMap("meta")
    for (const [version, type] of [
      [2, "newer-schema"],
      ["1", "invalid-meta"],
    ]) {
      meta.set("schemaVersion", version)
      const state = Y.encodeStateAsUpdate(project.doc)
      for (const result of [
        project.addFiles([{ path: "x", text: "" }]),
        project.renameFile(file, "x"),
        project.renameFolder("a", "c"),
        project.deleteFile(file),
        project.deleteFolder("a"),
        project.replaceContent(file, "x"),
        project.setMain(file),
        project.setTarget(typst),
        project.restoreFrom(projectWith()),
      ]) {
        expect(result).toMatchObject({
          ok: false,
          problem: { type: "document", problem: { type } },
        })
      }
      expect(Y.encodeStateAsUpdate(project.doc)).toEqual(state)
    }
  })

  test("random garbage never throws and reads the same everywhere", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const random = new Random(seed)
      const project = projectWith("a", "b/c")
      const other = new Project(copyDoc(project.doc))
      const value = (depth = 0): unknown =>
        random.pick<() => unknown>([
          () => null,
          () => -1.5,
          () => random.pick(["a", "a/b", "../x", "", "B/C", id("1")]),
          () => ({ hash: hash("a"), size: random.pick([1, -1, "1"]) }),
          () => new Uint8Array(3),
          () => new Y.Text("t"),
          embedded,
          () => new Y.XmlElement("b"),
          () => (depth > 2 ? 1 : Y.Array.from([value(depth + 1) as string])),
          () =>
            map({ path: random.pick(["a", "b", "b/c"]), text: new Y.Text() }),
          () =>
            depth > 2
              ? 1
              : map({
                  [random.pick(["path", "x"])]: value(depth + 1),
                  [random.pick(["text", "blob"])]: value(depth + 1),
                }),
        ])()
      for (let step = 0; step < 20; step++) {
        const { doc } = random.pick([project, other])
        const files = doc.getMap("files")
        const key = random.pick([...files.keys(), random.uuid(), "x"])
        const entry = files.get(key)
        if (entry instanceof Y.Map && random.chance(0.5)) {
          entry.set(random.pick(["path", "text", "blob", "y"]), value())
        } else if (random.chance(0.1)) {
          doc.getMap("meta").set(random.pick(["main", "target"]), value())
        } else files.set(key, value())
        checkPaths(project.view)
      }
      sync(project.doc, other.doc)
      expect(plainView(project), `seed ${seed}`).toEqual(plainView(other))
      expect(plainView(new Project(copyDoc(project.doc)))).toEqual(
        plainView(project)
      )
    }
  })
})

describe("restoring from another copy", () => {
  /** A copy that stays as the project is now. */
  const copyOf = (project: Project) => new Project(copyDoc(project.doc))

  test("is one edit that others get and can go on from", () => {
    const a = projectWith(
      { path: "text.tex", text: "one 👩 two" },
      { path: "pic.png", blob: { hash: hash("a"), size: 1 } },
      "gone/away.tex",
      "kept.tex"
    )
    const saved = plainView(a)
    const old = copyOf(a)

    const text = idOf(a, "text.tex")
    a.replaceContent(text, "one 👨 two three")
    a.replaceContent(idOf(a, "pic.png"), { hash: hash("b"), size: 2 })
    a.renameFile(text, "gone/text.tex")
    a.renameFile(idOf(a, "kept.tex"), "text.tex")
    a.deleteFile(idOf(a, "gone/away.tex"))
    a.addFiles([{ path: "new.tex", text: "" }])
    a.setMain(text)
    a.setTarget(typst)
    a.doc.getMap("files").set("bad", 1)

    const b = copyOf(a)
    const file = b.file(text)!
    const updates: Uint8Array[] = []
    a.doc.on("update", (update: Uint8Array) => updates.push(update))
    expect(a.restoreFrom(old)).toEqual(ok)
    expect(plainView(a)).toEqual(saved)
    expect(updates).toHaveLength(1)

    // Someone was typing in a file that both have.
    if (file.kind === "text") file.text.insert(0, "B: ")
    sync(a.doc, b.doc)
    expect(plainView(b)).toEqual(plainView(a))
    expect(a.textOf(text)).toBe("B: one 👩 two")
    // The editor's binding still holds the right text.
    // Not `toEqual`, which would walk through the whole document.
    const now = b.file(text)!
    expect(
      now.kind === "text" && file.kind === "text" && now.text === file.text
    ).toBe(true)

    b.renameFile(text, "again.tex")
    sync(a.doc, b.doc)
    expect(a.file(text)!.path).toBe("again.tex")
    expect(a.restoreFrom(old)).toEqual(ok)
    expect(plainView(a)).toEqual(saved)
  })

  test("can be limited to some files", () => {
    const a = projectWith("one.tex", "two.tex", "kept.tex")
    const [one, two, kept] = ["one.tex", "two.tex", "kept.tex"].map((path) =>
      idOf(a, path)
    )
    a.setMain(one!)
    const target = a.view.target
    const old = copyOf(a)
    a.replaceContent(one!, "new")
    a.replaceContent(kept!, "new")
    a.deleteFile(two!)
    a.addFiles([{ path: "three.tex", text: "" }])
    const three = idOf(a, "three.tex")
    a.setMain(kept!)
    a.setTarget(typst)

    const files = new Set([one!, two!])
    expect(a.restoreFrom(old, { files, settings: false })).toEqual(ok)
    expect(a.textOf(one!)).toBe(old.textOf(one!))
    expect(a.file(two!)?.path).toBe("two.tex")
    expect(a.textOf(kept!)).toBe("new")
    expect(a.file(three)?.path).toBe("three.tex")
    expect(a.view.main?.id).toBe(kept)
    expect(a.view.target).toEqual(typst)

    // A file that the other copy does not have goes.
    const others = { files: new Set([three]), settings: true }
    expect(a.restoreFrom(old, others)).toEqual(ok)
    expect(a.file(three)).toBeNull()
    expect(a.textOf(kept!)).toBe("new")
    expect(a.view.main?.id).toBe(one)
    expect(a.view.target).toEqual(target)
  })

  test("limited to some files, it clashes with none of the others", () => {
    const a = projectWith("intro.tex", "other.tex")
    const [intro, other] = ["intro.tex", "other.tex"].map((path) =>
      idOf(a, path)
    )
    const old = copyOf(a)
    a.renameFile(intro!, "start.tex")
    a.renameFile(other!, "intro.tex")
    const now = plainView(a)
    const some = { files: new Set([intro!]), settings: false }
    expect(a.restoreFrom(old, some)).toEqual({
      ok: false,
      problem: { type: "clash", path: "intro.tex", existing: "intro.tex" },
    })
    expect(plainView(a)).toEqual(now)
    const both = { files: new Set([intro!, other!]), settings: false }
    expect(a.restoreFrom(old, both)).toEqual(ok)
    expect(plainView(a)).toEqual(plainView(old))
  })

  test("without its main file it takes that of the other copy", () => {
    const a = projectWith("old.tex", "new.tex")
    const added = idOf(a, "new.tex")
    a.setMain(idOf(a, "old.tex"))
    const old = copyOf(a)
    old.deleteFile(added)
    a.setMain(added)
    const some = { files: new Set([added]), settings: false }
    expect(a.restoreFrom(old, some)).toEqual(ok)
    expect(a.view.main?.path).toBe("old.tex")
  })

  test("does not double files if two people do it", () => {
    const a = projectWith("x.tex")
    const saved = plainView(a)
    const old = copyOf(a)
    a.deleteFile(idOf(a, "x.tex"))
    const b = copyOf(a)
    a.restoreFrom(old)
    b.restoreFrom(old)
    sync(a.doc, b.doc)
    expect(plainView(a)).toEqual(saved)
    expect(plainView(b)).toEqual(saved)
  })

  test("keeps a clash as it was", () => {
    const [a, b] = pair()
    a.addFiles([{ path: "x", text: "a" }])
    b.addFiles([{ path: "x", text: "b" }])
    sync(a.doc, b.doc)
    const saved = plainView(a)
    const old = copyOf(a)
    for (const file of a.view.files) a.deleteFile(file.id)
    a.restoreFrom(old)
    expect(plainView(a)).toEqual(saved)
  })

  test("leaves our target and main file if the other's are broken", () => {
    const [project, broken] = pair()
    broken.doc.getMap("meta").set("target", "x")
    broken.doc.getMap("meta").set("main", 5)
    const before = plainView(project)
    project.restoreFrom(broken)
    expect(plainView(project)).toEqual(before)
  })
})
