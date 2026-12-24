import { projectPath } from "@unitex/project-model"
import { expect, test } from "vitest"

import { MemoryWatch } from "../src/memory.ts"
import { archiveName } from "../src/packages.ts"
import { isTypstWorker, typstWorkerPolicy } from "../src/policy.ts"

test("names the archive of a package", () => {
  expect(archiveName("@preview/cetz:0.3.4")).toBe("cetz-0.3.4.tar.gz")
  expect(archiveName("@preview/a-b2-c:10.0.12")).toBe("a-b2-c-10.0.12.tar.gz")
})

test.each([
  "@local/cetz:0.3.4",
  "@preview/cetz",
  "@preview/cetz:0.3",
  "@preview/cetz:0.3.4-rc1",
  "@preview/cetz:latest",
  "@preview/../secret:1.0.0",
  "@preview/a/b:1.0.0",
  "@preview/a%2fb:1.0.0",
  "@preview/a?b:1.0.0",
  "@preview/A:1.0.0",
  "@preview/a:1.0.0\n",
  "@preview/a:1.0.0/../x",
  "x@preview/a:1.0.0",
  `@preview/${"a".repeat(65)}:1.0.0`,
  "",
])("makes no URL from %j", (name) => {
  expect(archiveName(name)).toBeNull()
})

test("only the worker's script gets the worker's policy", () => {
  expect(isTypstWorker("/assets/typst-worker-B1x_9-aZ.js")).toBe(true)
  expect(isTypstWorker("/base/assets/typst-worker-B1x9aZ.js")).toBe(true)
  for (const path of [
    "/",
    "/assets/index-B1x9aZ.js",
    "/assets/typst-worker-B1x9aZ.js.html",
    "/assets/my-typst-worker-B1x9aZ.js",
    "/typst-worker-/index.html",
  ]) {
    expect(isTypstWorker(path), path).toBe(false)
  }
  expect(typstWorkerPolicy).toContain("default-src 'none'")
  expect(typstWorkerPolicy).not.toContain("connect-src")
})

test("a project cannot have a file where the packages are", () => {
  expect(() => projectPath(":packages/@preview/a:1.0.0/lib.typ")).toThrow()
})

test("a worker is replaced when it has grown, but not while it settles", () => {
  const MiB = 2 ** 20
  const watch = new MemoryWatch()
  for (let i = 1; i <= 20; i++) expect(watch.hasGrown(i * 40 * MiB)).toBe(false)
  expect(watch.hasGrown(1056 * MiB)).toBe(false)
  expect(watch.hasGrown(1057 * MiB)).toBe(true)
})
