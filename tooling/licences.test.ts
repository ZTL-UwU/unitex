import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { build } from "vite"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { packages, permitted } from "./licence-packages.ts"
import { gzipSync, brotliCompressSync } from "node:zlib"
import { checkNotices, checkOutput, checkWeb } from "./licences.ts"
import { luaEngines, type EngineName } from "./licence-engines.ts"
import type { Output } from "./licence-manifest.ts"

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "unitex-"))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})
function put(path: string, content: string | Buffer) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

function dependency(license?: string, name = "fixture", version = "1.0.0") {
  put(
    "apps/web/package.json",
    JSON.stringify({
      name: "web",
      version: "1",
      license: "MIT",
      dependencies: { wrapper: "1" },
    })
  )
  put(
    "node_modules/wrapper/package.json",
    JSON.stringify({
      name: "wrapper",
      version: "1",
      license: "MIT",
      dependencies: { [name]: version },
    })
  )
  put(
    "node_modules/" + name + "/package.json",
    JSON.stringify({ name, version, license })
  )
}

test.each(["AGPL-3.0-only", "LGPL-2.1-only", "Unrecognised", undefined])(
  "rejects %s with its dependency path",
  (license) => {
    dependency(license)
    expect(() => packages(root).check()).toThrow(
      /web@1 -> wrapper@1 -> fixture@1.0.0\/package.json/
    )
  }
)
test("follows required peers, and not optional ones", () => {
  dependency("GPL-3.0-only", "peer")
  const wrapper = {
    name: "wrapper",
    version: "1",
    license: "MIT",
    peerDependencies: { peer: "1" },
  }
  const file = "node_modules/wrapper/package.json"
  put(file, JSON.stringify(wrapper))
  expect(() => packages(root).check()).toThrow(/peer@1.0.0/)
  const peerDependenciesMeta = { peer: { optional: true } }
  put(file, JSON.stringify({ ...wrapper, peerDependenciesMeta }))
  packages(root).check()
})
test("MIT metadata cannot hide an AGPL file", () => {
  dependency("MIT")
  put(
    "node_modules/fixture/sub/LICENSE.txt",
    "GNU Affero General Public License"
  )
  expect(() => packages(root).check()).toThrow(
    /wrapper@1 -> fixture@1.0.0\/sub\/LICENSE.txt: GNU Affero/
  )
})
test.each([
  ["MIT OR GPL-2.0", true],
  ["MIT AND GPL-2.0", false],
  ["(Apache-2.0 OR GPL-3.0) AND ISC", true],
  ["MIT AND (GPL-2.0 OR LGPL-2.1)", false],
  ["MIT OR", false],
] as const)("SPDX %s", (expression, allowed) => {
  expect(permitted(expression)).toBe(allowed)
})
test("reviewed notice is pinned to one version and file", () => {
  dependency("MIT", "tm-grammars", "1.34.1")
  put("node_modules/tm-grammars/NOTICE", "GPL-3.0")
  packages(root).check()
  dependency("MIT", "tm-grammars", "1.34.2")
  expect(() => packages(root).check()).toThrow(/1.34.2\/NOTICE/)
})

function output(files: Record<string, Output>, off = false) {
  put("apps/web/dist.licences.json", JSON.stringify(files))
  checkOutput(
    root,
    join(root, "apps/web"),
    join(root, "apps/web/dist"),
    new Set(off ? [] : ["texyon"])
  )
}
const main = { sources: ["main.ts"], entry: true, imports: [] }
test("checks sources even when minification removed the header", () => {
  put("apps/web/main.ts", "// SPDX-License-Identifier: AGPL-3.0-only")
  put("apps/web/dist/app.js", "run()")
  expect(() => output({ "app.js": main })).toThrow(/app.js.*main.ts.*AGPL/)
})
test("checks output bytes and allows a dedicated notices file", () => {
  put("apps/web/dist/third-party-notices.txt", "GPL-2.0")
  output({})
  put("apps/web/main.ts", "")
  put("apps/web/dist/a.dat", "\0AGPL-3.0-only")
  expect(() => output({ "a.dat": main })).toThrow(/a.dat.*AGPL/)
})
test("a bundled dev dependency still needs a licence", () => {
  put(
    "node_modules/dev/package.json",
    JSON.stringify({ name: "dev", version: "1", license: "GPL-3.0" })
  )
  put("node_modules/dev/code.js", "")
  put("apps/web/dist/app.js", "")
  expect(() =>
    output({
      "app.js": { ...main, sources: ["../../node_modules/dev/code.js"] },
    })
  ).toThrow(/app.js.*dev@1.*GPL/)
})
const texyonLink = "https://github.com/texyon-org/texyon/tree/" + "a".repeat(40)
const texyonOffer = "Texyon source\n" + texyonLink
const texyonTerms = "Texyon terms\n" + texyonLink
function addTexyon(files: Record<string, Output>) {
  put("packages/compiler-texyon/THIRD_PARTY_NOTICES.txt", texyonTerms)
  put("packages/compiler-texyon/code.ts", "// AGPL-3.0")
  put("apps/web/dist/lazy.js", "")
  files["lazy.js"] = {
    sources: ["../../packages/compiler-texyon/code.ts"],
    entry: false,
    imports: [],
  }
}
test("only a lazy engine is allowed, including through nested static imports", () => {
  put("packages/compiler-texyon/code.ts", "// AGPL-3.0")
  put("apps/web/main.ts", "")
  for (const name of ["app", "shared", "lazy"])
    put("apps/web/dist/" + name + ".js", "")
  const lazy = {
    sources: ["../../packages/compiler-texyon/code.ts"],
    entry: false,
    imports: [],
  }
  const files = {
    "app.js": { ...main, imports: ["shared.js"] },
    "shared.js": { ...main, entry: false, imports: [] as string[] },
    "lazy.js": lazy,
  }
  addTexyon(files)
  put(
    "apps/web/dist/third-party-notices.txt",
    texyonOffer + "\n\n" + texyonTerms
  )
  output(files)
  expect(() => output(files, true)).toThrow(/Texyon disabled/)
  files["shared.js"].imports.push("lazy.js")
  expect(() => output(files)).toThrow(/lazy.js.*static imports/)
})
test("storage may load at startup but the driver may not", () => {
  put("packages/compiler-rtex/src/driver.ts", "// GPL-3.0")
  put("packages/compiler-rtex/src/storage.ts", "")
  put("apps/web/main.ts", "")
  put("apps/web/dist/app.js", "")
  put("apps/web/dist/lazy.js", "// GPL-3.0")
  const files = {
    "app.js": {
      ...main,
      sources: ["main.ts", "../../packages/compiler-rtex/src/storage.ts"],
      imports: [] as string[],
    },
    "lazy.js": {
      sources: ["../../packages/compiler-rtex/src/driver.ts"],
      entry: false,
      imports: [],
    },
  }
  expect(() => output(files, true)).toThrow(/realtime-tex disabled/)
  files["app.js"].imports.push("lazy.js")
  expect(() => output(files)).toThrow(/lazy.js.*realtime-tex in static imports/)
})
test("the driver for LuaLaTeX may depend on its engine", () => {
  const engine = "@unitex/rtex-engine"
  put(
    `packages/compiler-rtex/node_modules/${engine}/package.json`,
    JSON.stringify({ name: engine, version: "1", license: "GPL-3.0-or-later" })
  )
  put(
    "packages/compiler-rtex/package.json",
    JSON.stringify({
      name: "@unitex/compiler-rtex",
      version: "1",
      license: "MIT",
      dependencies: { [engine]: "1" },
    })
  )
  packages(root).check()
})
test("compiler-tex may depend on @unitex/tex-engine and is kept out of startup, server, and desktop builds", () => {
  const engine = "@unitex/tex-engine"
  put(
    `packages/compiler-tex/node_modules/${engine}/package.json`,
    JSON.stringify({ name: engine, version: "1", license: "GPL-3.0-or-later" })
  )
  put(
    "packages/compiler-tex/package.json",
    JSON.stringify({
      name: "@unitex/compiler-tex",
      version: "1",
      license: "MIT",
      dependencies: { [engine]: "1" },
    })
  )
  packages(root).check()

  // Neither compiler-rtex nor another package may depend on @unitex/tex-engine.
  put(
    "node_modules/@unitex/tex-engine/package.json",
    JSON.stringify({ name: engine, version: "1", license: "GPL-3.0-or-later" })
  )
  put(
    "packages/compiler-rtex/package.json",
    JSON.stringify({
      name: "@unitex/compiler-rtex",
      version: "1",
      license: "MIT",
      dependencies: { [engine]: "1" },
    })
  )
  expect(() => packages(root).check()).toThrow(/only its driver/)

  // Conversely, compiler-tex may not depend on @unitex/rtex-engine.
  put(
    "packages/compiler-rtex/package.json",
    JSON.stringify({
      name: "@unitex/compiler-rtex",
      version: "1",
      license: "MIT",
      dependencies: { "@unitex/rtex-engine": "1" },
    })
  )
  put(
    "node_modules/@unitex/rtex-engine/package.json",
    JSON.stringify({
      name: "@unitex/rtex-engine",
      version: "1",
      license: "GPL-3.0-or-later",
    })
  )
  put(
    "packages/compiler-tex/package.json",
    JSON.stringify({
      name: "@unitex/compiler-tex",
      version: "1",
      license: "MIT",
      dependencies: { "@unitex/rtex-engine": "1" },
    })
  )
  expect(() => packages(root).check()).toThrow(/only its driver/)

  // Keep compiler-tex out of startup code.
  put("packages/compiler-tex/src/runner.ts", "// GPL-3.0")
  put("packages/compiler-tex/src/storage.ts", "")
  put("apps/web/main.ts", "")
  put("apps/web/dist/app.js", "")
  put("apps/web/dist/lazy.js", "// GPL-3.0")
  const files = {
    "app.js": {
      ...main,
      sources: ["main.ts", "../../packages/compiler-tex/src/storage.ts"],
      imports: [] as string[],
    },
    "lazy.js": {
      sources: ["../../packages/compiler-tex/src/runner.ts"],
      entry: false,
      imports: [],
    },
  }
  expect(() => output(files)).toThrow(/lazy.js.*unitex's TeX engine disabled/)
  files["app.js"].imports.push("lazy.js")
  expect(() => output(files)).toThrow(/unitex's TeX engine in static imports/)

  // Refused in server and desktop builds even lazily.
  for (const app of ["server", "desktop"]) {
    const shell = join(root, "apps", app)
    put(`apps/${app}/dist/lazy.js`, "")
    put(
      `apps/${app}/dist.licences.json`,
      JSON.stringify({
        "lazy.js": {
          entry: false,
          imports: [],
          sources: ["../../packages/compiler-tex/src/runner.ts"],
        },
      })
    )
    expect(() =>
      checkOutput(root, shell, join(shell, "dist"), new Set())
    ).toThrow(/unitex's TeX engine disabled/)
  }
})
test("identifies the renamed TeX fixture and GPL Liberation fonts by content", () => {
  for (const path of [
    "compiler-texyon/test/packages.ttb",
    "preview/node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf",
  ]) {
    const bytes = readFileSync(resolve("packages", path))
    put("packages/" + path, bytes)
    put("apps/web/dist/copy", bytes)
    expect(() => output({})).toThrow(/copy.*GPL/)
  }
})
test("vendored fonts and grammars need notices", () => {
  expect(() => checkNotices(root)).toThrow(/LICENSES.txt/)
  checkNotices(process.cwd())
})

// Build the real loaders together without the rest of the app.
async function bundle(flag: string | undefined, rtex = flag, tex = flag) {
  vi.stubEnv("UNITEX_RTEX", rtex)
  vi.stubEnv("UNITEX_TEX", tex)
  vi.stubEnv("UNITEX_TEXYON", flag)
  const outDir = join(root, "dist")
  await build({
    root: resolve("apps/web"),
    logLevel: "silent",
    build: {
      outDir,
      emptyOutDir: true,
      copyPublicDir: false,
      reportCompressedSize: false,
      rolldownOptions: {
        input: {
          first: "src/load-texyon.ts",
          rtex: "src/load-rtex.ts",
          tex: "src/load-tex.ts",
        },
        preserveEntrySignatures: "strict",
        output: { entryFileNames: "[name].js" },
      },
    },
  })
  return outDir
}
const all: ReadonlySet<EngineName> = new Set(["rtex", "tex", "texyon"])
test("default build records real workers and engine, off build removes them", async () => {
  const on = await bundle(undefined)
  const manifest = readFileSync(on + ".licences.json", "utf8")
  expect(manifest).toContain("texyon-worker.ts")
  expect(manifest).toContain("texyon_wasm.wasm")
  checkOutput(process.cwd(), resolve("apps/web"), on, all)
  expect(manifest).toContain("rtex-worker.ts")
  expect(manifest).toContain("/tex-worker.ts")
  const off = await bundle("off")
  checkOutput(process.cwd(), resolve("apps/web"), off, new Set())
  expect(
    Object.keys(
      JSON.parse(readFileSync(off + ".licences.json", "utf8"))
    ).filter((name) => name !== "third-party-notices.txt")
  ).toHaveLength(3)
  for (const name of ["rtex.js", "tex.js", "first.js"])
    expect(readFileSync(join(off, name), "utf8")).toContain("null")
})
test("our own engine builds without the others", async () => {
  const dir = await bundle("off", "off", "on")
  const web = resolve("apps/web")
  checkOutput(process.cwd(), web, dir, new Set(["tex"]))
  const notices = readFileSync(join(dir, "third-party-notices.txt"), "utf8")
  expect(notices).toMatch(/releases\/tag\/tex-engine-/)
  expect(notices).not.toMatch(/releases\/tag\/rtex-engine-/)
  expect(() => checkOutput(process.cwd(), web, dir, new Set())).toThrow(
    /unitex's TeX engine disabled/
  )
})
test("invalid build flag stops Vite", async () => {
  await expect(bundle(undefined, "false")).rejects.toThrow(
    /UNITEX_RTEX must be/
  )
  await expect(bundle("false", "on")).rejects.toThrow(/UNITEX_TEXYON must be/)
  await expect(bundle("on", "on", "")).rejects.toThrow(/UNITEX_TEX must be/)
})

test("a second licence cannot hide behind an MIT header", () => {
  dependency("MIT")
  put(
    "node_modules/fixture/licenses/other.txt",
    "SPDX-License-Identifier: MIT\nSPDX-License-Identifier: AGPL-3.0-only"
  )
  expect(() => packages(root).check()).toThrow(/other.txt.*AGPL/)
})
test("index.html cannot preload an otherwise lazy engine", () => {
  put("packages/compiler-texyon/code.ts", "")
  put("apps/web/index.html", '<link rel="modulepreload" href="/lazy.js">')
  put("apps/web/dist/index.html", '<link rel="modulepreload" href="/lazy.js">')
  put("apps/web/dist/lazy.js", "")
  expect(() =>
    output({
      "index.html": { sources: ["index.html"], imports: [], entry: false },
      "lazy.js": {
        sources: ["../../packages/compiler-texyon/code.ts"],
        imports: [],
        entry: false,
      },
    })
  ).toThrow(/static imports/)
})

type Lua = keyof typeof luaEngines
/** A web app with these engines, each in a few small files. */
function engineBuild(...names: Lua[]) {
  const web = join(root, "apps/web")
  const dir = join(web, "dist")
  const files: Record<string, Output> = {}
  const offers: string[] = []
  const texts: string[] = []
  const add = (name: string, bytes: string, file: Partial<Output>) => {
    put("apps/web/dist/" + name, bytes)
    files[name] = { entry: false, imports: [], sources: [], ...file }
    return files[name]
  }
  for (const name of names) {
    const { package: pkg, binaries, scripts } = luaEngines[name]
    const driver = "packages/compiler-" + name
    const engine = "node_modules/@unitex/" + pkg
    const version = "1.2.3"
    put(
      engine + "/package.json",
      JSON.stringify({ name: "@unitex/" + pkg, version })
    )
    put(engine + "/NOTICES.txt", `GNU GENERAL PUBLIC LICENSE of ${name}`)
    put(engine + "/NOTICES-rust.html", "<h2>Rust terms</h2>")
    const code = scripts.map((file) => file.replace("**/*", "latex/style.tex"))
    for (const file of code) put(`${engine}/${file}`, `${file} of ${name}`)
    const offer = `https://github.com/ZTL-UwU/unitex/releases/tag/${pkg}-${version}\nas ${pkg}-${version}-source.tar\n`
    put(driver + "/THIRD_PARTY_NOTICES.txt", `Notices of ${name}\n${offer}`)
    const title =
      name === "rtex"
        ? "LuaHBTeX and realtime-tex source"
        : "Source of the LuaHBTeX in unitex's own engine"
    offers.push(`${title}\n${offer}\n`)
    texts.push(
      `GNU GENERAL PUBLIC LICENSE of ${name}\nRust terms\nNotices of ${name}\n${offer}`
    )
    for (const file of [
      `apps/web/src/load-${name}.ts`,
      driver + "/src/driver.ts",
      `${driver}/src/${name}-worker.ts`,
    ])
      put(file, "")
    add(`${name}-entry.js`, `${name}-entry.js`, {
      entry: true,
      dynamicImports: [`${name}-driver.js`],
      sources: [`src/load-${name}.ts`],
    })
    const { imports } = add(`${name}-driver.js`, `${name}-driver.js`, {
      imports: [`${name}-worker.js`],
      sources: [`../../${driver}/src/driver.ts`],
    })
    add(`${name}-worker.js`, `${name}-worker.js`, {
      sources: [
        `../../${driver}/src/${name}-worker.ts`,
        ...code.map((file) => `../../${engine}/${file}`),
      ],
    })
    for (const binary of binaries) {
      put(`${engine}/${binary}`, binary)
      add(binary, binary, { sources: [`../../${engine}/${binary}`] })
      imports.push(binary)
    }
    put(driver + "/makeindex/makeindex.wasm", "makeindex.wasm")
    const { sources = [] } = files["makeindex.wasm"] ?? {}
    add("makeindex.wasm", "makeindex.wasm", {
      sources: [...sources, `../../${driver}/makeindex/makeindex.wasm`],
    })
    imports.push("makeindex.wasm")
  }
  const notices = offers.join("") + texts.join("")
  put("apps/web/dist/third-party-notices.txt", notices)
  function check() {
    put("apps/web/dist.licences.json", JSON.stringify(files))
    checkOutput(root, web, dir, new Set<EngineName>([...names, "texyon"]))
  }
  return { check, files, notices, dir }
}
const rtexBuild = () => engineBuild("rtex")

test.each([
  ["rtex", ["host.wasm", "core.wasm", "hash.wasm"]],
  ["tex", ["luatex.wasm"]],
] as const)(
  "requires the driver of %s, its worker and binaries",
  (name, binaries) => {
    const { dir, check } = engineBuild(name)
    check()
    for (const file of [
      `${name}-driver.js`,
      `${name}-worker.js`,
      ...binaries,
      "makeindex.wasm",
      "third-party-notices.txt",
    ]) {
      const path = join(dir, file)
      const bytes = readFileSync(path)
      rmSync(path)
      expect(check).toThrow(/Missing|source offer/)
      writeFileSync(path, bytes)
    }
    put("apps/web/dist/" + binaries[0], "wrong version")
    expect(check).toThrow(/changed engine file/)
  }
)

test("both engines share MakeIndex, and nothing else", () => {
  const { check, files, notices } = engineBuild("rtex", "tex")
  check()
  put(
    "apps/web/dist/third-party-notices.txt",
    notices.replace("as tex-engine-1.2.3-source.tar", "")
  )
  expect(check).toThrow(/source offer/)
  put("apps/web/dist/third-party-notices.txt", notices)
  const { sources } = files["rtex-worker.js"]!
  sources.push("../../packages/compiler-tex/src/tex-worker.ts")
  expect(check).toThrow(/mixed LaTeX engines/)
  sources.pop()
  files["rtex-driver.js"]!.imports.push("luatex.wasm")
  expect(check).toThrow(/unexpected import/)
})

test("only the drivers of these engines have MakeIndex", () => {
  const { check, files } = engineBuild("rtex", "tex")
  put("apps/web/dist/other.js", "")
  put("apps/web/src/other.ts", "")
  const other = { entry: false, imports: [], sources: ["src/other.ts"] }
  files["other.js"] = other
  check()
  files["other.js"] = { ...other, imports: ["makeindex.wasm"] }
  expect(check).toThrow(/other.js: unexpected import/)
  files["other.js"] = { ...other, dynamicImports: ["makeindex.wasm"] }
  expect(check).toThrow(/other.js: unexpected import/)
})

test.each([
  "GNU GENERAL PUBLIC LICENSE",
  "Rust terms",
  "Notices of rtex",
  "releases/tag/rtex-engine-1.2.3",
  "rtex-engine-1.2.3-source.tar",
])("requires %s in the shipped notices", (part) => {
  const { check, notices } = rtexBuild()
  put(
    "apps/web/dist/third-party-notices.txt",
    notices.replace(part, "old version")
  )
  expect(check).toThrow(/missing (notices|source offer)/)
})

test("checks the version independently of the driver's own offer", () => {
  const { check } = rtexBuild()
  put(
    "node_modules/@unitex/rtex-engine/package.json",
    JSON.stringify({ name: "@unitex/rtex-engine", version: "1.2.4" })
  )
  expect(check).toThrow(/source offer for rtex-engine-1.2.4/)
})

test("requires a dynamic import and rejects service worker prefetch", () => {
  const { check, files } = rtexBuild()
  files["rtex-entry.js"]!.dynamicImports = []
  expect(check).toThrow(/dynamic import/)
  files["rtex-entry.js"]!.dynamicImports = ["rtex-driver.js"]
  put("apps/web/public/sw.js", 'const FIRST = ["/rtex-worker.js"]')
  put("apps/web/dist/sw.js", 'const FIRST = ["/rtex-worker.js"]')
  expect(check).toThrow(/static imports/)
})

test.each(["host.wasm", "tex/latex/style.tex of rtex", "host.mjs of rtex"])(
  "rejects a renamed copy of %s, even alongside another engine",
  (bytes) => {
    const { check, files } = rtexBuild()
    put("apps/web/public/copy", bytes)
    put("apps/web/dist/copy", bytes)
    expect(check).toThrow(/unattributed copy/)
    put("packages/compiler-texyon/code.ts", "")
    files.copy = {
      sources: ["../../packages/compiler-texyon/code.ts"],
      imports: [],
      entry: false,
    }
    expect(check).toThrow(/unattributed copy/)
    expect(() => output(files, true)).toThrow(/realtime-tex disabled/)
  }
)

test("even an attributed engine file cannot ship in another lazy chunk", () => {
  const { check, files } = rtexBuild()
  put("apps/web/dist/other.js", "other")
  files["other.js"] = {
    ...files["rtex-worker.js"]!,
    sources: ["../../node_modules/@unitex/rtex-engine/host.mjs"],
  }
  expect(check).toThrow(/Unexpected engine output/)
})

test("rejects a renamed copy of the compiled worker in public", () => {
  const { check } = rtexBuild()
  put("apps/web/public/.copy", "rtex-worker.js")
  put("apps/web/dist/.copy", "rtex-worker.js")
  expect(check).toThrow(/Duplicate engine output/)
})

test("rejects a copied engine source even after bundling", () => {
  const { check, files } = rtexBuild()
  put("apps/web/src/copied.ts", "host.mjs of rtex")
  files["rtex-entry.js"]!.sources.push("src/copied.ts")
  expect(check).toThrow(/copied.ts copies/)
})

test("the worker must contain the host script and TeX helpers", () => {
  const { check, files } = rtexBuild()
  files["rtex-worker.js"]!.sources.pop()
  expect(check).toThrow(/missing .*style.tex/)
  files["rtex-worker.js"]!.sources.pop()
  expect(check).toThrow(/missing .*host.mjs/)
})

test("another lazy chunk may not load the engine", () => {
  const { check, files } = rtexBuild()
  files["other.js"] = { sources: [], imports: ["rtex-worker.js"], entry: false }
  expect(check).toThrow(/unexpected import/)
})

test("the compiled worker must match the build manifest", () => {
  const { check, files } = rtexBuild()
  files["rtex-worker.js"]!.sha256 = "wrong"
  expect(check).toThrow(/changed engine script/)
})

test.each(["server", "desktop"])(
  "the %s cannot ship even a lazy driver",
  (app) => {
    const shell = join(root, "apps", app)
    put("packages/compiler-rtex/src/driver.ts", "")
    put(`apps/${app}/dist/lazy.js`, "")
    put(
      `apps/${app}/dist.licences.json`,
      JSON.stringify({
        "lazy.js": {
          entry: false,
          imports: [],
          sources: ["../../packages/compiler-rtex/src/driver.ts"],
        },
      })
    )
    expect(() =>
      checkOutput(root, shell, join(shell, "dist"), new Set())
    ).toThrow(/realtime-tex disabled/)
  }
)

test.each(["@unitex/rtex-engine", "@unitex/tex-engine", "@texyon/wasm"])(
  "rejects another dependency on a hoisted %s",
  (name) => {
    dependency("MIT", name)
    expect(() => packages(root).check()).toThrow(/wrapper@1.*only its driver/)
  }
)

test("grammar notices also match on Windows", () => {
  dependency("MIT", "tm-grammars", "1.34.1")
  put(
    "packages/editor/THIRD_PARTY_NOTICES.txt",
    "Grammar: latex\r\nGrammar: bibtex\r\n"
  )
  put("node_modules/tm-grammars/latex.json", "{}")
  put("apps/web/dist/grammar.js", "{}")
  output({
    "grammar.js": {
      ...main,
      sources: ["../../node_modules/tm-grammars/latex.json"],
    },
  })
})

test.each([
  [true, true, true],
  [true, false, true],
  [true, true, false],
  [true, false, false],
  [false, true, false],
  [false, true, true],
  [false, false, true],
  [false, false, false],
])("checks image switches rtex=%s tex=%s texyon=%s", (rtex, tex, texyon) => {
  vi.stubEnv("UNITEX_RTEX", rtex ? "on" : "off")
  vi.stubEnv("UNITEX_TEX", tex ? "on" : "off")
  vi.stubEnv("UNITEX_TEXYON", texyon ? "on" : "off")
  const { files, notices } = engineBuild(
    ...(rtex ? (["rtex"] as const) : []),
    ...(tex ? (["tex"] as const) : [])
  )
  if (texyon) addTexyon(files)
  const start = notices.indexOf("GNU GENERAL")
  const text = texyon
    ? [
        notices.slice(0, Math.max(start, 0)) + texyonOffer,
        notices.slice(Math.max(start, 0)),
        texyonTerms,
      ].join("\n\n")
    : notices
  put("apps/web/dist/third-party-notices.txt", text.replaceAll("\n", "\r\n"))
  put("apps/web/dist.licences.json", JSON.stringify(files))
  checkWeb(root, false)
  if (!texyon) {
    addTexyon(files)
    put("apps/web/dist.licences.json", JSON.stringify(files))
    expect(() => checkWeb(root, false)).toThrow(/Texyon disabled/)
  }
})

test.each([
  "",
  texyonOffer + "\n\ntruncated",
  "other\n" + texyonOffer + "\n\n" + texyonTerms,
])("requires Texyon's source first and full notices (%#)", (text) => {
  const files = {}
  addTexyon(files)
  put("apps/web/dist/third-party-notices.txt", text)
  expect(() => output(files)).toThrow(/missing (source offer|notices)/)
})

test("requires the LuaHBTeX offer at the top", () => {
  const { notices, check } = rtexBuild()
  put("apps/web/dist/third-party-notices.txt", "other\n" + notices)
  expect(check).toThrow(/source offer at the top/)
})
test.each([
  "<link rel=modulepreload href=/rtex-worker.js>",
  "<script>import('/rtex-worker.js')</script>",
])("detects startup via %s", (html) => {
  const { check } = rtexBuild()
  put("apps/web/public/index.html", html)
  put("apps/web/dist/index.html", html)
  expect(check).toThrow(/static imports/)
})
test("cannot mix both engines in one chunk", () => {
  const { check, files } = rtexBuild()
  put("packages/compiler-texyon/code.ts", "")
  files["rtex-worker.js"]!.sources.push(
    "../../packages/compiler-texyon/code.ts"
  )
  expect(check).toThrow(/mixed LaTeX engines/)
})
test("the driver has to reference its worker", () => {
  const { check, files } = rtexBuild()
  files["rtex-driver.js"]!.imports.shift()
  expect(check).toThrow(/Missing worker reference/)
})
test("another chunk cannot dynamically import the driver", () => {
  const { check, files } = rtexBuild()
  files.other = {
    entry: false,
    imports: [],
    dynamicImports: ["rtex-driver.js"],
    sources: [],
  }
  expect(check).toThrow(/unexpected import/)
})
test("rejects a leftover engine reference when disabled", () => {
  put("apps/web/main.ts", "")
  put("apps/web/dist/app.js", "createRtexDriver()")
  expect(() => output({ "app.js": main }, true)).toThrow(
    /realtime-tex disabled/
  )
})
test("only the server may bundle Texyon's policy at startup", () => {
  put("packages/compiler-texyon/src/policy.ts", "policy")
  for (const app of ["server", "web"]) {
    const shell = join(root, "apps", app)
    put(`apps/${app}/dist/app.js`, "run()")
    put(
      `apps/${app}/dist.licences.json`,
      JSON.stringify({
        "app.js": {
          ...main,
          sources: ["../../packages/compiler-texyon/src/policy.ts"],
        },
      })
    )
    const check = () => checkOutput(root, shell, join(shell, "dist"), new Set())
    if (app === "server") check()
    else expect(check).toThrow(/Texyon disabled/)
  }
})
test.each(["gz", "br"])("rejects precompressed copies (%s)", (ext) => {
  const { check } = rtexBuild()
  const bytes = (ext === "gz" ? gzipSync : brotliCompressSync)(
    Buffer.from("host.wasm")
  )
  put("apps/web/public/other." + ext, bytes)
  put("apps/web/dist/other." + ext, bytes)
  expect(check).toThrow(/unattributed copy/)
})
test.each(["main.ts", "dist/app.js"])(
  "rejects inline WebAssembly in %s",
  (file) => {
    put("apps/web/main.ts", "")
    put("apps/web/dist/app.js", "")
    put("apps/web/" + file, "AGFzbQ" + "A".repeat(2000))
    expect(() => output({ "app.js": main }, true)).toThrow(/inline WebAssembly/)
  }
)
