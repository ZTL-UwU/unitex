import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { typstWorkerPolicy } from "@unitex/compiler-typst/policy"
import { tinymistWorkerPolicy } from "@unitex/language-typst/policy"
import { pagePolicy } from "@unitex/workspace/policy"
import { afterAll, beforeAll, expect, test } from "vitest"

import { serveBundle } from "./bundle.ts"

let folder: string
let serve: (request: Request) => Promise<Response>

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "unitex-bundle-"))
  const page = join(folder, "page")
  await mkdir(join(page, "assets"), { recursive: true })
  await writeFile(join(folder, "secret.txt"), "secret")
  await writeFile(join(page, "index.html"), "page")
  for (const name of ["app.js", "typst.wasm", "typst-worker-x.js"]) {
    await writeFile(join(page, "assets", name), name)
  }
  await writeFile(join(page, "assets/tinymist-worker-x.js"), "tinymist")
  await symlink(join(folder, "secret.txt"), join(page, "link.txt"))
  serve = serveBundle(page)
})
afterAll(() => rm(folder, { recursive: true }))

const get = (address: string, init?: RequestInit) =>
  serve(new Request(address, init))

test("serves files with their types and policies", async () => {
  for (const [path, type, policy] of [
    ["/", "text/html; charset=utf-8", pagePolicy],
    ["/assets/app.js", "text/javascript; charset=utf-8", pagePolicy],
    ["/assets/typst.wasm", "application/wasm", pagePolicy],
    [
      "/assets/typst-worker-x.js",
      "text/javascript; charset=utf-8",
      typstWorkerPolicy,
    ],
    [
      "/assets/tinymist-worker-x.js",
      "text/javascript; charset=utf-8",
      tinymistWorkerPolicy,
    ],
  ] as const) {
    const { status, headers } = await get(`app://unitex${path}`)
    expect(status, path).toBe(200)
    expect(headers.get("content-type"), path).toBe(type)
    expect(headers.get("content-security-policy"), path).toBe(policy)
  }
})

test("serves the page at the addresses inside it", async () => {
  const response = await get("app://unitex/projects/some-id?x=1.txt")
  expect(await response.text()).toBe("page")
})

test("serves nothing else", async () => {
  for (const address of [
    "app://unitex/missing.js",
    "app://unitex/../secret.txt",
    "app://unitex/assets/../../secret.txt",
    "app://unitex/%2e%2e/secret.txt",
    "app://unitex/..%2fsecret.txt",
    "app://unitex/..%5csecret.txt",
    "app://unitex/..\\secret.txt",
    `app://unitex/${join(folder, "secret.txt")}`,
    `app://unitex/%2f${join(folder, "secret.txt")}`,
    "app://unitex/link.txt",
    "app://unitex/secret.txt%00.js",
    "app://other/assets/app.js",
    "app://other/",
  ]) {
    expect((await get(address)).status, address).toBe(404)
  }
  const post = await get("app://unitex/", { method: "POST", body: "x" })
  expect(post.status).toBe(404)
})
