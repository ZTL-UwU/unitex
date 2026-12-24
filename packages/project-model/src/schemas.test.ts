import { expect, test } from "vitest"

import {
  agreeOnApiVersion,
  API_RANGE,
  bytesSchema,
  documentFileSchema,
  documentMetaSchema,
  hashContent,
  projectSnapshotSchema,
  requirementSchema,
  serverVersionSchema,
  targetSchema,
} from "./index.ts"

const latex = { language: "latex", engine: "pdflatex", texlive: "2026" }
const typst = { language: "typst", version: "0.14.2" }
const file = "00000000-0000-4000-8000-00000000000f"

test("a target names an engine and a version", () => {
  expect(targetSchema.parse(latex)).toEqual(latex)
  expect(targetSchema.parse(typst)).toEqual(typst)
  for (const wrong of [
    { ...latex, engine: "latexmk" },
    { ...latex, texlive: "latest" },
    { ...latex, texlive: "2026; rm" },
    { ...typst, version: "../0.14.2" },
    { ...typst, language: "markdown" },
  ]) {
    expect(targetSchema.safeParse(wrong).success).toBe(false)
  }
})

test("nothing synced has room for a command or a toolchain", () => {
  const command = ["sh", "-c", "id"]
  for (const extra of [
    { toolchain: "my-texlive" },
    { build: command },
    { probe: command },
    { shellEscape: true },
  ]) {
    const target = { ...latex, ...extra }
    expect(targetSchema.safeParse(target).success).toBe(false)
    expect(
      requirementSchema.safeParse({ ...target, main: "main.tex" }).success
    ).toBe(false)
    const meta = { schemaVersion: 1, target: latex, main: file }
    expect(documentMetaSchema.safeParse(meta).success).toBe(true)
    expect(documentMetaSchema.safeParse({ ...meta, ...extra }).success).toBe(
      false
    )
    expect(documentMetaSchema.safeParse({ ...meta, target }).success).toBe(
      false
    )
  }
})

test("a file is text or binary, with a checked path", async () => {
  const blob = { hash: await hashContent(new Uint8Array([1])), size: 1 }
  const accepts = (value: unknown) =>
    documentFileSchema.safeParse(value).success
  expect(accepts({ path: "main.tex", text: "" })).toBe(true)
  expect(accepts({ path: "a.png", blob })).toBe(true)
  expect(accepts({ path: "a.png" })).toBe(false)
  expect(accepts({ path: "a.png", text: "", blob })).toBe(false)
  expect(accepts({ path: "../a.png", blob })).toBe(false)
  expect(accepts({ path: "a", blob: { ...blob, hash: "../x" } })).toBe(false)
})

test("a snapshot survives structured clone", async () => {
  const bytes = new Uint8Array([1, 2, 3])
  const snapshot = {
    requirement: { ...typst, main: "main.typ" },
    files: [
      { path: "main.typ", content: { kind: "text", text: "= Hi" } },
      {
        path: "a.png",
        content: { kind: "binary", hash: await hashContent(bytes), bytes },
      },
    ],
  }
  expect(projectSnapshotSchema.parse(structuredClone(snapshot))).toEqual(
    snapshot
  )
})

test("bytes are Uint8Array only", () => {
  expect(bytesSchema.safeParse(new Uint8Array(2)).success).toBe(true)
  expect(bytesSchema.safeParse(new ArrayBuffer(2)).success).toBe(false)
  expect(bytesSchema.safeParse(new Uint16Array(2)).success).toBe(false)
  expect(bytesSchema.safeParse([1, 2]).success).toBe(false)
})

test("an app and a server agree on the newest version both speak", () => {
  const app = { min: 2, max: 4 }
  expect(agreeOnApiVersion({ min: 1, max: 3 }, app)).toEqual({
    ok: true,
    version: 3,
  })
  expect(agreeOnApiVersion({ min: 4, max: 9 }, app)).toEqual({
    ok: true,
    version: 4,
  })
  expect(agreeOnApiVersion({ min: 1, max: 1 }, app)).toEqual({
    ok: false,
    outdated: "server",
  })
  expect(agreeOnApiVersion({ min: 5, max: 5 }, app)).toEqual({
    ok: false,
    outdated: "app",
  })
  expect(agreeOnApiVersion(API_RANGE).ok).toBe(true)
})

test("an app can read the version answer of a later server", () => {
  const answer = { product: "unitex", release: "9.0", api: { min: 7, max: 9 } }
  expect(serverVersionSchema.parse({ ...answer, later: true })).toEqual(answer)
  expect(
    serverVersionSchema.safeParse({ ...answer, api: { min: 9, max: 7 } })
      .success
  ).toBe(false)
})

declare function structuredClone<T>(value: T): T
