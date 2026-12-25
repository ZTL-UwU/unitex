import { globSync, readFileSync } from "node:fs"
import { basename, dirname } from "node:path"

import { describe, expect, test } from "vitest"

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

describe.each(["package.json", ...files])("%s", (file) => {
  const manifest = load(file)

  test("is named after its folder", () => {
    if (file === "package.json") return
    expect(manifest.name).toBe(`@unitex/${basename(dirname(file))}`)
  })

  test("takes versions from the catalog or the workspace", () => {
    const all = { ...runtime(manifest), ...manifest.devDependencies }
    const loose = Object.entries(all).filter(
      ([, version]) => version !== "catalog:" && version !== "workspace:*"
    )
    expect(loose).toEqual([])
  })
})

test("the catalog pins exact versions", () => {
  const catalog = /^catalog:\n((?: {2}.*\n?)+)/m.exec(
    read("pnpm-workspace.yaml")
  )![1]!
  const lines = catalog
    .split("\n")
    .filter((line) => line.trim() && !line.trim().startsWith("#"))
  expect(lines.length).toBeGreaterThan(20)
  // A package that we built, in this repository, with its checksum in the lockfile.
  const built = /^ {2}([\w-]+): (file:tooling\/\S+-\d+\.\d+\.\d+-[\w.]+\.tgz)$/
  const lockfile = read("pnpm-lock.yaml")
  for (const line of lines) {
    const [, name, file] = built.exec(line) ?? []
    if (name && file) {
      const [, checksum] = lockfile.split(`\n  ${name}@${file}:\n`)
      expect(checksum).toMatch(
        /^ {4}resolution: \{integrity: sha512-[\w+/]{86}==,/
      )
    } else expect(line).toMatch(/^ {2}\S+: "?\d+\.\d+\.\d+(-[\w.]+)?"?$/)
  }
})

test("the container image installs the same packages and versions", () => {
  const dockerfile = read("Dockerfile")
  // Its installation is cached, so it copies each manifest on its own.
  const copied = [...dockerfile.matchAll(/^COPY (\S+\/package\.json) /gm)]
  expect(copied.map(([, file]) => file).sort()).toEqual([...files].sort())
  const node = read(".node-version").trim()
  const versions = [...dockerfile.matchAll(/^FROM node:([\d.]+)/gm)]
  expect(versions.map(([, version]) => version)).toEqual([node, node])
  const { packageManager } = JSON.parse(read("package.json")) as {
    packageManager: string
  }
  expect(dockerfile).toContain(` ${packageManager.split("+")[0]}\n`)
})

test("only the approved packages depend on Monaco and Texyon", () => {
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
  // For the policy of its scripts, which is ours. The build contains that, so
  // installing the server does not bring the engine along.
  expect(runtime(load("apps/server/package.json"))).not.toHaveProperty(
    "@unitex/compiler-texyon"
  )

  const binding = runtime(load("packages/monaco-yjs/package.json"))
  expect(binding).not.toHaveProperty("monaco-editor")
})
