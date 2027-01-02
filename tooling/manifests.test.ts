import { createHash } from "node:crypto"
import { globSync, readFileSync } from "node:fs"
import { basename, dirname } from "node:path"
import { gunzipSync } from "node:zlib"

import { describe, expect, test } from "vitest"

import { testPlan } from "./test-plan.ts"

type Manifest = {
  name: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

const root = new URL("..", import.meta.url).pathname
const read = (file: string) => readFileSync(root + file, "utf8")
const load = (file: string) => JSON.parse(read(file)) as Manifest
const workspace = JSON.parse(read("package.json")) as {
  packageManager: string
  workspaces: { catalog: Record<string, string> }
}
const files = globSync("{apps,packages}/*/package.json", { cwd: root })

const runtime = (m: Manifest) => ({
  ...m.dependencies,
  ...m.peerDependencies,
  ...m.optionalDependencies,
})

/** Packages whose manifest lists a dependency. */
const users = (name: string, pick: (m: Manifest) => object | undefined) =>
  files.filter((file) => name in (pick(load(file)) ?? {})).map(dirname)

test("finds the workspace packages", () => {
  expect(files.length).toBeGreaterThanOrEqual(15)
})

test.each(files)("%s is named after its folder", (file) => {
  expect(load(file).name).toBe(`@unitex/${basename(dirname(file))}`)
})

describe.each(["package.json", ...files])("%s", (file) => {
  const manifest = load(file)

  test("takes versions from the catalog or the workspace", () => {
    const all = { ...runtime(manifest), ...manifest.devDependencies }
    const loose = Object.entries(all).filter(
      ([, version]) => version !== "catalog:" && version !== "workspace:*"
    )
    expect(loose).toEqual([])
  })
})

test("the catalog pins exact versions", () => {
  const { catalog } = workspace.workspaces
  expect(Object.keys(catalog).length).toBeGreaterThan(20)
  // A package that we built, in this repository or in a release of it, with its
  // checksum in the lockfile.
  const built =
    /^(?:file:)?((?:tooling|https:\/\/github\.com\/ZTL-UwU\/unitex\/releases\/download)\/\S+-\d+\.\d+\.\d+(?:-[\w.]+)?\.tgz)$/
  const lockfile = read("bun.lock")
  for (const [name, version] of Object.entries(catalog)) {
    const [, file] = built.exec(version) ?? []
    if (file) {
      const [, resolved] = lockfile.split(
        `\n    "${name}": ["${name}@${file}", `
      )
      expect(resolved, name).toMatch(/^\{\}, "sha512-[\w+/]{86}=="\],/)
    } else expect(version, name).toMatch(/^\d+\.\d+\.\d+(-[\w.]+)?$/)
  }
})

/** Both drivers for LuaLaTeX: the package, its engine and the engine's binary. */
const drivers = [
  ["compiler-rtex", "rtex-engine", "host.wasm"],
  ["compiler-tex", "tex-engine", "luatex.wasm"],
] as const

test.each(drivers)(
  "%s names the engine that is installed",
  (name, pkg, wasm) => {
    const folder = `packages/${name}/`
    const engine = `${folder}node_modules/@unitex/${pkg}/`
    const { version } = JSON.parse(read(`${engine}package.json`)) as {
      version: string
    }
    const binary = readFileSync(`${root}${engine}${wasm}`)
    const pinned = read(`${folder}src/pinned.ts`)
    expect(pinned).toContain(`engineVersion = "${version}"`)
    expect(pinned).toContain(createHash("sha256").update(binary).digest("hex"))
    const { catalog } = workspace.workspaces
    expect(catalog["@unitex/" + pkg]).toContain(`-${version}.tgz`)
    expect(read(`${folder}THIRD_PARTY_NOTICES.txt`)).toContain(
      `${pkg}-${version}-source.tar`
    )
    const [, bundle] = /texliveVersion =\s*"([0-9a-f]{64})"/.exec(pinned) ?? []
    expect(read("tooling/licenses/texlive.txt")).toContain(`Bundle ${bundle}\n`)
  }
)

test.each(drivers)(
  "%s loads files ahead that are in the pinned bundle",
  (name) => {
    const folder = `packages/${name}/`
    const { texliveVersion, always, names, objects } = JSON.parse(
      read(`${folder}src/ahead.json`)
    ) as {
      texliveVersion: string
      always: number
      names: Record<string, string>
      objects: string[]
    }
    // If this fails after a new bundle, run tooling/texlive/ahead.mjs again.
    expect(read(`${folder}src/pinned.ts`)).toContain(`"${texliveVersion}"`)
    const load = (hash: string) =>
      readFileSync(`${root}${folder}test/texlive/${hash}`)
    const { index } = JSON.parse(load(texliveVersion).toString()) as {
      index: string
    }
    const packs = JSON.parse(gunzipSync(load(index)).toString()) as [string][]
    expect(objects.slice(0, 2)).toEqual([texliveVersion, index])
    const known = new Set(packs.map(([hash]) => hash))
    expect(objects.slice(2).filter((hash) => !known.has(hash))).toEqual([])
    expect(new Set(objects).size).toBe(objects.length)
    // Without the ones for everyone, which each document gets anyway.
    const numbers = Object.values(names).flatMap((list) =>
      list.split(" ").map(Number)
    )
    expect(new Set(numbers).size).toBe(objects.length - always)
    expect(Math.min(...numbers)).toBe(always)
    expect(Math.max(...numbers)).toBe(objects.length - 1)
  }
)

test("compiler-tex knows the hash of each font cache in the bundle", () => {
  const folder = "packages/compiler-tex/"
  const load = (hash: string) =>
    readFileSync(`${root}${folder}test/texlive/${hash}`)
  const { texliveVersion } = JSON.parse(read(`${folder}src/ahead.json`)) as {
    texliveVersion: string
  }
  const { index } = JSON.parse(load(texliveVersion).toString()) as {
    index: string
  }
  const packs = JSON.parse(gunzipSync(load(index)).toString()) as [
    string,
    0 | 1,
    [string, number][],
  ][]
  const isCache = (path: string) => path.endsWith(".luc")
  const caches = packs.flatMap(([, , paths]) =>
    paths.map(([path]) => `@${path}`).filter(isCache)
  )
  const review = JSON.parse(read(`${folder}src/lua/review.json`)) as {
    files: Record<string, string>
  }
  // Without it, a document with this font never stops early.
  expect(Object.keys(review.files).filter(isCache).sort()).toEqual(
    caches.sort()
  )
})

test("the container image installs the same packages and versions", () => {
  const dockerfile = read("Dockerfile")
  // Its installation is cached, so it copies each manifest on its own.
  const copied = [...dockerfile.matchAll(/^COPY (\S+\/package\.json) /gm)]
  expect(copied.map(([, file]) => file).sort()).toEqual([...files].sort())
  const node = read(".node-version").trim()
  const versions = [...dockerfile.matchAll(/^FROM node:([\d.]+)/gm)]
  expect(versions.map(([, version]) => version)).toEqual([node])
  const bun = workspace.packageManager.replace("@", ":")
  expect(dockerfile).toContain(`FROM oven/${bun}-alpine@sha256:`)
  // Bun's own image has no licence file.
  const licence = `tooling/licenses/${bun.replace(":", "-")}.txt`
  expect(dockerfile).toContain(`COPY --from=build /src/${licence} `)
  expect(read(licence)).toContain("JavaScriptCore")
  expect(dockerfile).toContain(`COPY --from=oven/${bun}-slim@sha256:`)
})

test("only the approved packages depend on Monaco and the LaTeX engines", () => {
  const without = (name: string, ...allowed: string[]) =>
    users(name, (m) => ({ ...runtime(m), ...m.devDependencies })).filter(
      (folder) => !allowed.includes(folder)
    )

  expect(
    without("monaco-editor", "packages/editor", "packages/monaco-yjs")
  ).toEqual([])
  expect(without("@texyon/wasm", "packages/compiler-texyon")).toEqual([])
  expect(without("@unitex/compiler-texyon", "apps/web", "apps/server")).toEqual(
    []
  )
  expect(without("@unitex/rtex-engine", "packages/compiler-rtex")).toEqual([])
  expect(without("@unitex/tex-engine", "packages/compiler-tex")).toEqual([])
  expect(without("@unitex/compiler-rtex", "apps/web", "apps/server")).toEqual(
    []
  )
  expect(without("@unitex/compiler-tex", "apps/web", "apps/server")).toEqual([])
  // For the policy of their scripts, which is ours. The build contains that, so
  // installing the server does not bring the engines along.
  const server = runtime(load("apps/server/package.json"))
  expect(server).not.toHaveProperty("@unitex/compiler-texyon")
  expect(server).not.toHaveProperty("@unitex/compiler-rtex")
  expect(server).not.toHaveProperty("@unitex/compiler-tex")

  const binding = runtime(load("packages/monaco-yjs/package.json"))
  expect(binding).not.toHaveProperty("monaco-editor")
})

test("the server image passes the engine switches to the build and check", () => {
  const docker = read("Dockerfile")
  const compose = read("compose.yaml")
  for (const key of ["UNITEX_RTEX", "UNITEX_TEX", "UNITEX_TEXYON"]) {
    expect(docker.split("RUN bun run --cwd apps/web build")[0]).toContain(
      "ARG " + key + "=on"
    )
    expect(compose).toContain(key + ": ${" + key + ":-on}")
  }
  expect(docker).toContain("node tooling/licences.ts --server")
  expect(testPlan(["tooling/licences.ts"]).multi).toBe(true)
  expect(read(".github/workflows/ci.yml")).toContain(
    "uses: ./.github/workflows/multi-user.yml"
  )
})
