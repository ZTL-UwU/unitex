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
import { checkNotices, checkOutput } from "./licences.ts"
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
  checkOutput(root, join(root, "apps/web"), join(root, "apps/web/dist"), off)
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
  output(files)
  expect(() => output(files, true)).toThrow(/Texyon disabled/)
  files["shared.js"].imports.push("lazy.js")
  expect(() => output(files)).toThrow(/lazy.js.*static imports/)
})
test("the driver for LuaLaTeX is only allowed on demand, with or without Texyon", () => {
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
  output(files)
  output(files, true)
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

// The placeholder page doesn't call the loader yet. Exercise the real Vite
// config and loader directly so the off build cannot pass vacuously.
async function bundle(flag: string | undefined) {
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
        input: "src/load-texyon.ts",
        preserveEntrySignatures: "strict",
        output: { entryFileNames: "entry.js" },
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
  const off = await bundle("off")
  checkOutput(process.cwd(), resolve("apps/web"), off, true)
  expect(
    Object.keys(
      JSON.parse(readFileSync(off + ".licences.json", "utf8"))
    ).filter((name) => name !== "third-party-notices.txt")
  ).toEqual(["entry.js"])
  expect(readFileSync(join(off, "entry.js"), "utf8")).toContain("null")
})
test("invalid build flag stops Vite", async () => {
  await expect(bundle("false")).rejects.toThrow(/UNITEX_TEXYON must be/)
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
