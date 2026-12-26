import { gunzipSync } from "fflate"
import { expect, test, vi } from "vitest"
import { assetUrls } from "../src/assets.ts"
import { engineHash, texliveVersion } from "../src/pinned.ts"
import { runProgram, type Program } from "../src/program.ts"
import { References } from "../src/references.ts"
import { Store } from "../src/store.ts"
import { Texlive } from "../src/texlive.ts"
import { texliveLayer } from "../src/texlive-layer.ts"

const bytes = (s: string) => new TextEncoder().encode(s)
const read = async (id: string) =>
  new Uint8Array(await (await fetch("/api/v1/texlive/" + id)).arrayBuffer())
async function setup() {
  const objects = new Map<string, Uint8Array>()
  const open = () =>
    new Texlive(texliveVersion, engineHash, (id) => objects.get(id)!)
  const manifest = await read(texliveVersion)
  objects.set(texliveVersion, manifest)
  const { index } = JSON.parse(new TextDecoder().decode(manifest)) as {
    index: string
  }
  objects.set(index, await read(index))
  const texlive = open()
  const path = texlive.search("plain.bst", "/texmf-dist/bibtex/")!
  const pack = texlive.find(path)!
  if (pack === "folder") throw new Error(path)
  const rows = JSON.parse(
    new TextDecoder().decode(gunzipSync(objects.get(index)!))
  ) as [string, number, unknown][]
  const hash = rows[pack.pack]![0]
  objects.set(hash, await read(hash))
  const spill = (data: Uint8Array) => (start: number, end: number) =>
    data.subarray(start, end)
  const store = new Store(spill, texliveLayer(texlive, spill))
  const run = vi.fn(async (job: Program) =>
    runProgram(
      await WebAssembly.compileStreaming(fetch(assetUrls()[job.name])),
      job
    )
  )
  const refs = new References(texlive, run)
  const files = { folder: "/out", root: "/src", main: "book.tex", name: "book" }
  const update = () => refs.update(store, files, () => false)
  return { store, run, update }
}

// Our MIT examples. Expected bytes from bibtex 0.99e and makeindex 2.18,
// both from TeX Live 2026. Run each with book.aux or book.idx in its folder.
const samples = [
  {
    aux: "\\citation{key}\n\\bibstyle{plain}\n\\bibdata{refs}\n",
    idx: "\\indexentry{Banana}{2}\n\\indexentry{Apple}{1}\n",
    ind: "\\begin{theindex}\n\n  \\item Apple, 1\n\n  \\indexspace\n\n  \\item Banana, 2\n\n\\end{theindex}\n",
    bbl: "\\begin{thebibliography}{1}\n\n\\bibitem{key}\nAuthor.\n\\newblock {\\em Zebra}.\n\\newblock Press, 2026.\n\n\\end{thebibliography}\n",
    db: "@book{key,author={Author},title={Zebra},publisher={Press},year=2026}\n",
  },
  {
    aux: "\\citation{second,key}\n\\bibstyle{plain}\n\\bibdata{refs}\n",
    idx: "\\indexentry{Main!Sub}{2}\n\\indexentry{Main!Sub}{3}\n\\indexentry{Main!Sub}{4}\n",
    ind: "\\begin{theindex}\n\n  \\item Main\n    \\subitem Sub, 2--4\n\n\\end{theindex}\n",
    bbl: "\\begin{thebibliography}{1}\n\n\\bibitem{key}\nAuthor.\n\\newblock {\\em Zebra}.\n\\newblock Press, 2026.\n\n\\bibitem{second}\nR.~Test.\n\\newblock Stone.\n\\newblock {\\em Journal}, 2025.\n\n\\end{thebibliography}\n",
    db: "@book{key,author={Author},title={Zebra},publisher={Press},year=2026}\n@article{second,author={R. Test},title={Stone},journal={Journal},year=2025}\n",
  },
]
test.each(samples)(
  "references match the native files, including whitespace ($idx)",
  async ({ aux, idx, ind, bbl, db }) => {
    const { store, run, update } = await setup()
    store.put("/out/book.aux", bytes(aux + "\\@input{part.aux}\n"))
    store.put("/out/part.aux", bytes("\\@input{book.aux}\n"))
    store.put("/src/refs.bib", bytes(db))
    store.put("/out/book.idx", bytes(idx))
    expect(await update()).toEqual([])
    expect(store.read("/out/book.bbl")).toEqual(bytes(bbl))
    expect(store.read("/out/book.ind")).toEqual(bytes(ind))
    store.put("/out/book.aux", bytes(aux + "\\newlabel{a}{1}\n"))
    expect(await update()).toEqual([])
    expect(run).toHaveBeenCalledTimes(2)
    store.put("/src/refs.bib", bytes(db.replace("Zebra", "Horse")))
    await update()
    expect(run).toHaveBeenCalledTimes(3)
    expect(new TextDecoder().decode(store.read("/out/book.bbl")!)).toContain(
      "Horse"
    )
  }
)
test("references bound the inputs and the number of programs", async () => {
  const { store, run, update } = await setup()
  store.put("/out/book.idx", new Uint8Array(17 * 2 ** 20))
  expect(await update()).toMatchObject([
    { message: "MakeIndex was stopped because it needs too much memory." },
  ])
  expect(run).not.toHaveBeenCalled()
  store.removePath("/out/book.idx")
  for (let i = 0; i < 17; i++)
    store.put("/out/" + i + ".idx", bytes(samples[0]!.idx))
  expect(await update()).toMatchObject([
    {
      severity: "error",
      message:
        "The document has more parts than MakeIndex can handle here. Some may be missing.",
    },
  ])
  // The next pass keeps those, and makes the last one.
  expect(run).toHaveBeenCalledTimes(16)
  expect(await update()).toEqual([])
  expect(run).toHaveBeenCalledTimes(17)
})

test("auxiliary files that name each other end soon", async () => {
  const { store, run, update } = await setup()
  const all = Array.from({ length: 400 }, (_, i) => `\\@input{${i}.aux}\n`)
  for (const i of all.keys())
    store.put(`/out/${i}.aux`, bytes(all.join("") + "\\bibdata{refs}\n"))
  const start = performance.now()
  expect(await update()).toMatchObject([
    { message: expect.stringContaining("more parts than BibTeX") as string },
  ])
  expect(performance.now() - start).toBeLessThan(5000)
  expect(run).not.toHaveBeenCalled()
})

test("a clean run for an export finds the style of an index in the log", async () => {
  const { store, update } = await setup()
  store.put(
    "/out/book.log",
    bytes(
      "Package imakeidx Warning: Remember to run lualatex again after calling\n(imakeidx)                `makeindex -s mine book.idx'\n(imakeidx)                or call lualatex with -shell-escape.\n"
    )
  )
  store.put("/src/mine.ist", bytes('delim_0 " ... "\n'))
  store.put("/out/book.idx", bytes(samples[0]!.idx))
  expect(await update()).toEqual([])
  expect(new TextDecoder().decode(store.read("/out/book.ind")!)).toContain(
    "Apple ... 1"
  )
})

test("MakeIndex reads the recorded project style and reports a rejected entry", async () => {
  const { store, update } = await setup()
  store.put("/out/book.rtex-idxcmd", bytes("makeindex -s mine.ist book.idx\n"))
  store.put("/src/mine.ist", bytes('delim_0 " ... "\n'))
  store.put("/out/book.idx", bytes(samples[0]!.idx + "\\indexentry{Bad}{?}\n"))
  const diagnostics = await update()
  expect(new TextDecoder().decode(store.read("/out/book.ind")!)).toContain(
    "Apple ... 1"
  )
  expect(diagnostics).toMatchObject([
    { severity: "warning", range: { line: 3 } },
  ])
})
