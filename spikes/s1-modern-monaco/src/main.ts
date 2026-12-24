import { probe } from "./probe.ts"
import { setup } from "#setup"
import { latex, typst } from "./samples.ts"

type Monaco = Awaited<ReturnType<typeof setup>>
type Editor = ReturnType<Monaco["editor"]["create"]>
const $ = (id: string) => document.getElementById(id)!
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(what: string, f: () => T, ms = 15000): Promise<NonNullable<T>> {
  const end = performance.now() + ms
  for (;;) {
    const v = f()
    if (v) return v as NonNullable<T>
    if (performance.now() > end) throw new Error("timeout: " + what)
    await sleep(5)
  }
}
/** Colour of the first rendered token that contains this text. */
function colour(editor: Editor, text: string) {
  for (const el of editor.getDomNode()!.querySelectorAll<HTMLElement>(".view-line span[class*=mtk]"))
    if (el.textContent!.replaceAll("\u00a0", " ").includes(text)) return getComputedStyle(el).color
  return null
}
const background = (e: Editor) =>
  getComputedStyle(e.getDomNode()!.querySelector(".monaco-editor-background")!).backgroundColor

const times: Record<string, number> = {}
const mark = (name: string) => (times[name] = Math.round(performance.now()))
const results: Record<string, unknown> = {}
const failed: string[] = []
function check(name: string, ok: unknown, detail?: unknown) {
  results[name] = { ok: Boolean(ok), detail }
  if (!ok) failed.push(name)
}

async function run() {
  mark("script")
  const monaco = await setup()
  mark("init")
  const E = monaco.editor

  // 1. Models before any editor, and the undo methods C2 replaces.
  const texModel = E.createModel(latex, "latex", monaco.Uri.parse("unitex://p/main.tex"))
  const typModel = E.createModel(typst, "typst", monaco.Uri.parse("unitex://p/main.typ"))
  check("model before editor", E.getEditors().length === 0 && texModel.getValue() === latex, {
    canUndo: texModel.canUndo(),
    canRedo: texModel.canRedo(),
  })
  const m = E.createModel("abc", "plaintext")
  m.pushStackElement()
  m.pushEditOperations([], [{ range: new monaco.Range(1, 4, 1, 4), text: "d" }], () => null)
  const steps = [m.canUndo(), m.getValue()]
  await m.undo()
  steps.push(m.getValue(), m.canRedo())
  await m.redo()
  steps.push(m.getValue())
  check("model undo methods", JSON.stringify(steps) === JSON.stringify([true, "abcd", "abc", true, "abcd"]), steps)
  m.dispose()

  // 2. Two editors.
  const options = { automaticLayout: true, minimap: { enabled: false } }
  const a = E.create($("a"), { ...options, model: texModel })
  const b = E.create($("b"), { ...options, model: typModel })
  mark("editor")
  await until("text", () => a.getDomNode()?.querySelector(".view-line span"))
  mark("text")
  const plain = getComputedStyle(a.getDomNode()!.querySelector(".view-lines")!).color
  await until("latex tokens", () => {
    const c = colour(a, "section")
    return c && c !== colour(a, " Text")
  }).catch(() => {})
  mark("latexHighlighted")
  await until("typst tokens", () => {
    const c = colour(b, "set")
    return c && c !== colour(b, "[")
  }).catch(() => {})
  mark("typstHighlighted")
  check("two editors", E.getEditors().length === 2 && a.getModel() === texModel && b.getModel() === typModel)

  // 3. Highlighting, by rendered colour.
  // Tokenizing goes on in the background, so wait for the last coloured lines.
  await until("last latex line", () => colour(a, "key") !== colour(a, " Text"), 1500).catch(() => {})
  await until("last typst line", () => colour(b, "text") !== colour(b, "after"), 1500).catch(() => {})
  mark("allHighlighted")
  if (location.search.includes("timing")) return { failed, times, results, probe }
  const tex = Object.fromEntries(
    ["section", "a comment", " Text", "def", '"s"', "key", "after"].map((t) => [t, colour(a, t)])
  )
  check("LaTeX", tex.section !== tex[" Text"] && tex["a comment"] !== tex[" Text"], { plain, ...tex })
  check("LaTeX embedded", tex.def !== tex[" Text"] && tex.key !== tex[" Text"] && tex.def !== tex.key)
  const typ = Object.fromEntries(
    ["set", "page", "// c", "Heading", "def", "after", "text"].map((t) => [t, colour(b, t)])
  )
  check("Typst", typ.set !== typ.after && typ["// c"] !== typ.after, typ)
  check("Typst embedded", typ.def !== typ.after)
  check("Typst after a code block", typ.text !== typ.after, [typ.text, typ.after])

  // Lines are placed with style attributes, squiggles are data: images.
  const tops = [...a.getDomNode()!.querySelectorAll<HTMLElement>(".view-line")].map((e) => e.getBoundingClientRect().top)
  check("line layout", tops.length > 8 && new Set(tops).size === tops.length, `${new Set(tops).size} of ${tops.length} lines apart`)
  E.setModelMarkers(texModel, "s1", [{ severity: monaco.MarkerSeverity.Error, message: "x", startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 9 }])
  const squiggle = await until("marker", () => a.getDomNode()!.querySelector(".squiggly-error"), 1500).catch(() => null)
  check("error marker", squiggle, squiggle && [getComputedStyle(squiggle).backgroundImage, getComputedStyle(squiggle, "::before").backgroundImage].join().slice(0, 60))

  // 4. Themes.
  const before = [background(a), background(b), colour(a, "section"), colour(b, "set")]
  E.setTheme("github-dark")
  await sleep(100)
  await until("dark", () => background(a) !== before[0]).catch(() => {})
  await sleep(300)
  const after = [background(a), background(b), colour(a, "section"), colour(b, "set")]
  E.setTheme("github-light")
  const now = () => [background(a), background(b), colour(a, "section"), colour(b, "set")]
  await until("light", () => now().join() === before.join(), 3000).catch(() => {})
  const back = now()
  check(
    "theme switch",
    after.every((c, i) => c && c !== before[i]) && after[0] === after[1] && back.join() === before.join(),
    { before, after }
  )

  // 5. Diff view, which needs the worker.
  const original = E.createModel("one\ntwo\nthree\n", "latex")
  const modified = E.createModel("one\n2\nthree\nfour\n", "latex")
  const diff = E.createDiffEditor($("diff"), { ...options, renderSideBySide: true })
  diff.setModel({ original, modified })
  const changes = await until("diff", () => diff.getLineChanges()).catch(() => null)
  mark("diff")
  await sleep(200)
  check("diff view", changes?.length === 2 && document.querySelectorAll("#diff .line-insert, #diff .char-insert").length > 0, changes?.length)
  const worker = probe.workers[0]
  check(
    "editor worker",
    probe.workers.length === 1 && worker.replies > 0 && !worker.errors.length &&
      worker.sent.includes("$computeDiff") && !probe.warnings.some((w) => w.includes("main thread")),
    { ...worker, sent: [...new Set(worker?.sent)], count: probe.workers.length }
  )

  // 6. Find widget and its icon font.
  a.focus()
  a.setPosition({ lineNumber: 1, column: 1 })
  await a.getAction("actions.find")!.run()
  const find = await until("find", () => a.getDomNode()!.querySelector<HTMLElement>(".find-widget.visible")).catch(() => null)
  const input = find?.querySelector("textarea")
  if (input) {
    input.focus()
    input.value = "minted"
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }
  await until("matches", () => find?.querySelector(".matchesCount")?.textContent?.match(/of 4/)).catch(() => {})
  await until("icon font", () => [...document.fonts].some((f) => f.family.includes("codicon") && f.status === "loaded"), 1500).catch(() => {})
  const fonts = [...document.fonts].map((f) => `${f.family}:${f.status}`)
  check("find widget", find?.querySelector(".matchesCount")?.textContent?.match(/of 4/), {
    count: find?.querySelector(".matchesCount")?.textContent,
    fonts,
  })
  check("icon font", fonts.some((f) => /codicon"?:loaded/.test(f)), fonts)
  a.trigger("s1", "closeFindWidget", null)

  // 7. Passing `theme` to create(), as the README does.
  const mini = E.create($("scratch"), { value: latex, language: "latex", theme: "github-dark" })
  await sleep(500)
  results["theme option of create()"] = {
    background: background(mini),
    section: colour(mini, "section"),
    wanted: after,
  }
  mini.getModel()!.dispose()
  mini.dispose()
  E.setTheme("github-light")

  diff.dispose()
  original.dispose()
  modified.dispose()
  results["other editors after disposing the diff"] = E.getEditors().length

  // The harness drives real key presses through these.
  Object.assign(globalThis, {
    s1: {
      focus() {
        const end = typModel.getFullModelRange()
        b.setPosition({ lineNumber: end.endLineNumber, column: end.endColumn })
        b.focus()
      },
      value: () => typModel.getValue(),
      restore: () => typModel.setValue(typst),
      calls: [] as string[],
      takeOverUndo() {
        const calls = (globalThis as any).s1.calls
        for (const name of ["undo", "redo", "pushStackElement"] as const) {
          const real = typModel[name].bind(typModel)
          typModel[name] = () => {
            calls.push(name)
            if (name === "pushStackElement") return real()
          }
        }
        typModel.canUndo = () => (calls.push("canUndo"), true)
        typModel.canRedo = () => (calls.push("canRedo"), true)
      },
      findVisible: () => Boolean(b.getDomNode()!.querySelector(".find-widget.visible")),
      leak,
      finish() {
        a.dispose(); b.dispose(); texModel.dispose(); typModel.dispose()
        return { editors: E.getEditors().length, models: E.getModels().length, dom: document.querySelectorAll(".monaco-editor").length }
      },
      state: () => ({ probe, styles: document.querySelectorAll("style").length }),
    },
  })

  const refs: WeakRef<object>[] = []
  async function leak(rounds: number, kind = "editor") {
    for (let i = 0; i < rounds; i++) await once(refs, kind)
    await sleep(300)
    return refs.length
  }
  let count = 0
  const uri = () => monaco.Uri.parse(`unitex://p/leak-${count++}.tex`)
  async function once(into: WeakRef<object>[], kind: string) {
    const host = document.createElement("div")
    host.style.height = "200px"
    $("scratch").append(host)
    // Without a URI, createModel() stores a string, which breaks the word highlighter.
    const model = E.createModel(latex, "latex", uri())
    const other = E.createModel(latex + "x", "latex", uri())
    let view
    if (kind === "editor") view = E.create(host, { ...options, model })
    else {
      view = E.createDiffEditor(host, options)
      view.setModel({ original: other, modified: model })
      if (kind === "diff-detached") {
        await sleep(40)
        view.setModel(null)
      }
    }
    await sleep(40)
    view.dispose()
    model.dispose()
    other.dispose()
    host.remove()
    into.push(new WeakRef(view), new WeakRef(model), new WeakRef(host))
  }
  ;(globalThis as any).s1.alive = () => {
    const alive = { created: refs.length / 3, view: 0, model: 0, host: 0 }
    refs.forEach((r, i) => { if (r.deref()) alive[(["view", "model", "host"] as const)[i % 3]]++ })
    refs.length = 0
    return alive
  }
  return { failed, times, results, probe, resources: performance.getEntriesByType("resource").map((r) => r.name) }
}

;(globalThis as any).s1run = run().catch((e) => ({
  crashed: String(e?.stack ?? e), failed: [...failed, "crashed"], times, results, probe,
}))
