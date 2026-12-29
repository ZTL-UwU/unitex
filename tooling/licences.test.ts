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
    off,
    undefined,
    false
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

  // Keep compiler-tex out of startup code (not tied to UNITEX_RTEX).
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
  // Allowed lazily in web even when rtex/texyon are off (has its own switch later).
  output(files, true)
  // Refused in static startup imports, with a non-rtex message.
  files["app.js"].imports.push("lazy.js")
  expect(() => output(files, true)).toThrow(/tex engine in static imports/)
  expect(() => output(files, true)).not.toThrow(/realtime-tex/)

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
    expect(() => checkOutput(root, shell, join(shell, "dist"), true)).toThrow(
      /tex engine not allowed/
    )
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

// Build both real loaders together without the rest of the app.
async function bundle(flag: string | undefined, rtex = flag) {
  vi.stubEnv("UNITEX_RTEX", rtex)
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
        input: { first: "src/load-texyon.ts", rtex: "src/load-rtex.ts" },
        preserveEntrySignatures: "strict",
        output: { entryFileNames: "[name].js" },
      },
    },
  })
  return outDir
}
test("default build records real workers and engine, off build removes them", async () => {
  const on = await bundle(undefined)
  const manifest = readFileSync(on + ".licences.json", "utf8")
  expect(manifest).toContain("texyon-worker.ts")
  expect(manifest).toContain("texyon_wasm.wasm")
  checkOutput(process.cwd(), resolve("apps/web"), on, false)
  expect(manifest).toContain("rtex-worker.ts")
  const off = await bundle("off")
  checkOutput(process.cwd(), resolve("apps/web"), off, true)
  expect(
    Object.keys(
      JSON.parse(readFileSync(off + ".licences.json", "utf8"))
    ).filter((name) => name !== "third-party-notices.txt")
  ).toHaveLength(2)
  expect(readFileSync(join(off, "rtex.js"), "utf8")).toContain("null")
  expect(readFileSync(join(off, "first.js"), "utf8")).toContain("null")
})
test("invalid build flag stops Vite", async () => {
  await expect(bundle(undefined, "false")).rejects.toThrow(
    /UNITEX_RTEX must be/
  )
  await expect(bundle("false", "on")).rejects.toThrow(/UNITEX_TEXYON must be/)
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

function rtexBuild() {
  const web = join(root, "apps/web")
  const dir = join(web, "dist")
  const driver = "packages/compiler-rtex"
  const engine = "node_modules/@unitex/rtex-engine"
  put(
    engine + "/package.json",
    JSON.stringify({ name: "@unitex/rtex-engine", version: "1.2.3" })
  )
  put(engine + "/NOTICES.txt", "GNU GENERAL PUBLIC LICENSE")
  put(engine + "/NOTICES-rust.html", "<h2>Rust terms</h2>")
  put(engine + "/host.mjs", "host code")
  put(engine + "/tex/latex/style.tex", "tex code")
  const offer =
    "https://github.com/ZTL-UwU/unitex/releases/tag/rtex-engine-1.2.3\nas rtex-engine-1.2.3-source.tar\n"
  put(driver + "/THIRD_PARTY_NOTICES.txt", "Driver notices\n" + offer)
  const notices =
    "LuaHBTeX and realtime-tex source\n" +
    offer +
    "\nGNU GENERAL PUBLIC LICENSE\nRust terms\nDriver notices\n" +
    offer
  put("apps/web/dist/third-party-notices.txt", notices)
  put("apps/web/src/load-rtex.ts", "")
  put(driver + "/src/driver.ts", "")
  put(driver + "/src/rtex-worker.ts", "")
  const files: Record<string, Output> = {
    "entry.js": {
      entry: true,
      imports: [],
      dynamicImports: ["driver.js"],
      sources: ["src/load-rtex.ts"],
    },
    "driver.js": {
      entry: false,
      imports: ["worker.js"],
      sources: ["../../" + driver + "/src/driver.ts"],
    },
    "worker.js": {
      entry: false,
      imports: [],
      sources: [
        "../../" + driver + "/src/rtex-worker.ts",
        "../../" + engine + "/host.mjs",
        "../../" + engine + "/tex/latex/style.tex",
      ],
    },
  }
  for (const file of Object.keys(files)) put("apps/web/dist/" + file, file)
  for (const name of [
    "host.wasm",
    "core.wasm",
    "hash.wasm",
    "makeindex.wasm",
  ]) {
    const owner = name === "makeindex.wasm" ? driver + "/makeindex" : engine
    put(owner + "/" + name, name)
    put("apps/web/dist/" + name, name)
    files[name] = {
      entry: false,
      imports: [],
      sources: ["../../" + owner + "/" + name],
    }
    files["driver.js"]!.imports.push(name)
  }
  function check() {
    put("apps/web/dist.licences.json", JSON.stringify(files))
    checkOutput(root, web, dir, false)
  }
  return { check, files, notices, dir }
}

test("requires the driver, its worker and all four binaries", () => {
  const { dir, check } = rtexBuild()
  check()
  for (const name of [
    "driver.js",
    "worker.js",
    "host.wasm",
    "core.wasm",
    "hash.wasm",
    "makeindex.wasm",
    "third-party-notices.txt",
  ]) {
    const path = join(dir, name)
    const bytes = readFileSync(path)
    rmSync(path)
    expect(check).toThrow(/Missing|source offer/)
    writeFileSync(path, bytes)
  }
  put("apps/web/dist/host.wasm", "wrong version")
  expect(check).toThrow(/changed engine file host.wasm/)
})

test.each([
  "GNU GENERAL PUBLIC LICENSE",
  "Rust terms",
  "Driver notices",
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
  files["entry.js"]!.dynamicImports = []
  expect(check).toThrow(/dynamic import/)
  files["entry.js"]!.dynamicImports = ["driver.js"]
  put("apps/web/public/sw.js", 'const FIRST = ["/worker.js"]')
  put("apps/web/dist/sw.js", 'const FIRST = ["/worker.js"]')
  expect(check).toThrow(/static imports/)
})

test.each(["host.wasm", "tex code", "host code"])(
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
    ...files["worker.js"]!,
    sources: ["../../node_modules/@unitex/rtex-engine/host.mjs"],
  }
  expect(check).toThrow(/Unexpected engine output/)
})

test("rejects a renamed copy of the compiled worker in public", () => {
  const { check } = rtexBuild()
  put("apps/web/public/.copy", "worker.js")
  put("apps/web/dist/.copy", "worker.js")
  expect(check).toThrow(/Duplicate engine output/)
})

test("rejects a copied engine source even after bundling", () => {
  const { check, files } = rtexBuild()
  put("apps/web/src/copied.ts", "host code")
  files["entry.js"]!.sources.push("src/copied.ts")
  expect(check).toThrow(/copied.ts copies/)
})

test("the worker must contain the host script and TeX helpers", () => {
  const { check, files } = rtexBuild()
  files["worker.js"]!.sources.pop()
  expect(check).toThrow(/missing .*style.tex/)
  files["worker.js"]!.sources.pop()
  expect(check).toThrow(/missing host.mjs/)
})

test("another lazy chunk may not load the engine", () => {
  const { check, files } = rtexBuild()
  files["other.js"] = { sources: [], imports: ["worker.js"], entry: false }
  expect(check).toThrow(/unexpected import/)
})

test("the compiled worker must match the build manifest", () => {
  const { check, files } = rtexBuild()
  files["worker.js"]!.sha256 = "wrong"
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
    expect(() => checkOutput(root, shell, join(shell, "dist"), true)).toThrow(
      /realtime-tex disabled/
    )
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
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])("checks image switches rtex=%s texyon=%s", (rtex, texyon) => {
  vi.stubEnv("UNITEX_RTEX", rtex ? "on" : "off")
  vi.stubEnv("UNITEX_TEXYON", texyon ? "on" : "off")
  const { files, notices } = rtex
    ? rtexBuild()
    : { files: {} as Record<string, Output>, notices: "" }
  if (texyon) addTexyon(files)
  const text = texyon
    ? (rtex
        ? notices.replace("\n\n", "\n\n" + texyonOffer + "\n\n")
        : texyonOffer) +
      "\n\n" +
      texyonTerms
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
  "<link rel=modulepreload href=/worker.js>",
  "<script>import('/worker.js')</script>",
])("detects startup via %s", (html) => {
  const { check } = rtexBuild()
  put("apps/web/public/index.html", html)
  put("apps/web/dist/index.html", html)
  expect(check).toThrow(/static imports/)
})
test("cannot mix both engines in one chunk", () => {
  const { check, files } = rtexBuild()
  put("packages/compiler-texyon/code.ts", "")
  files["worker.js"]!.sources.push("../../packages/compiler-texyon/code.ts")
  expect(check).toThrow(/mixed LaTeX engines/)
})
test("the driver has to reference its worker", () => {
  const { check, files } = rtexBuild()
  files["driver.js"]!.imports.shift()
  expect(check).toThrow(/Missing worker reference/)
})
test("another chunk cannot dynamically import the driver", () => {
  const { check, files } = rtexBuild()
  files.other = {
    entry: false,
    imports: [],
    dynamicImports: ["driver.js"],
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
    const check = () => checkOutput(root, shell, join(shell, "dist"), true)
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
