import { hashContent } from "@unitex/project-model"
import { describe, expect, test } from "vitest"

import {
  buildClientMessageSchema,
  buildServerMessageSchema,
  CompilerError,
  decodeMessage,
  encodeMessage,
  sessionRequestSchema,
  sessionResponseSchema,
  wireCompileEventSchema,
  type BuildRequest,
  type CompileEvent,
  type SessionRequest,
  type SessionResponse,
} from "../src/index.ts"
import { latexProject, main, options, write } from "./samples.ts"

describe("encodeMessage", () => {
  test("has the documented layout", () => {
    const frame = encodeMessage({
      a: new Uint8Array([7, 8]),
      b: [{ c: new Uint8Array([9]) }],
      d: undefined,
    })
    const json = '{"a":{"$bytes":2},"b":[{"c":{"$bytes":1}}]}'
    expect([...frame.subarray(0, 4)]).toEqual([0, 0, 0, json.length])
    expect(String.fromCharCode(...frame.subarray(4, 4 + json.length))).toBe(
      json
    )
    expect([...frame.subarray(4 + json.length)]).toEqual([7, 8, 9])
  })

  test("returns what went in", () => {
    const message = {
      2: new Uint8Array([2]),
      text: "论文 🙂 \u0000",
      1: new Uint8Array([1]),
      nested: [null, true, 1.5, { empty: new Uint8Array() }],
    }
    const frame = encodeMessage(message)
    expect(decodeMessage(frame)).toEqual(message)
    // As when a socket library hands out a part of a larger buffer.
    const larger = new Uint8Array(frame.length + 10)
    larger.set(frame, 5)
    expect(decodeMessage(larger.subarray(5, 5 + frame.length))).toEqual(message)
  })

  test.each([
    ["a map", new Map()],
    ["another array type", new Uint16Array(1)],
    ["a function", { close() {} }],
    ["NaN", { x: NaN }],
    ["the reserved key", { $bytes: 1 }],
  ])("refuses %s", (_, message) => {
    expect(() => encodeMessage(message)).toThrow(TypeError)
  })

  test("refuses damaged frames", () => {
    const frame = encodeMessage({ a: new Uint8Array([1, 2, 3]) })
    const withJson = (json: string) =>
      Uint8Array.from([
        0,
        0,
        0,
        json.length,
        ...Array.from(json, (c) => c.charCodeAt(0)),
      ])
    for (const damaged of [
      new Uint8Array(),
      frame.subarray(0, 3),
      frame.subarray(0, 10),
      frame.subarray(0, -1),
      new Uint8Array([...frame, 0]),
      new Uint8Array([255, 255, 255, 255, 1]),
      new Uint8Array([0, 0, 0, 1, 0xff]),
      withJson('{"$bytes":-1}'),
      withJson('{"$bytes":1e99}'),
      withJson('{"$bytes":"1"}'),
      withJson("{"),
    ]) {
      expect(() => decodeMessage(damaged)).toThrow()
    }
  })

  test("a message cannot reach a prototype", () => {
    const json = '{"__proto__":{"polluted":1}}'
    const frame = Uint8Array.from([
      0,
      0,
      0,
      json.length,
      ...Array.from(json, (c) => c.charCodeAt(0)),
    ])
    const message = decodeMessage(frame) as object
    expect(Object.getPrototypeOf(message)).toBe(Object.prototype)
    expect("polluted" in {}).toBe(false)
  })
})

test("session requests survive every transport", async () => {
  const bytes = new Uint8Array([1, 2])
  const hash = await hashContent(bytes)
  const project = latexProject()
  const image = {
    path: main,
    content: { kind: "binary" as const, hash, bytes },
  }
  project.files.push(image)
  const requests: SessionRequest[] = [
    { type: "probe", id: 0, driver: "latexmk" },
    { type: "open", id: 1, session: 1, driver: "latexmk", project, options },
    {
      type: "update",
      session: 1,
      changes: [write("x"), { type: "write", ...image }],
    },
    { type: "compile", id: 2, session: 1, request: { revision: 1 } },
    { type: "cancel", session: 1 },
    { type: "export", id: 3, session: 1, format: "pdf" },
    {
      type: "sourceToPage",
      id: 4,
      session: 1,
      location: { path: main, line: 1 },
    },
    {
      type: "pageToSource",
      id: 5,
      session: 1,
      location: { page: 0, x: 1, y: 1 },
    },
    { type: "commands", id: 6, session: 1 },
    { type: "drawPages", id: 7, session: 1, pages: [0], scale: 2 },
    { type: "prepare", id: 8, session: 1, location: { path: main, line: 1 } },
    { type: "close", id: 9, session: 1 },
  ]
  for (const request of requests) {
    expect(sessionRequestSchema.parse(structuredClone(request))).toEqual(
      request
    )
    const decoded = decodeMessage(encodeMessage(request))
    expect(sessionRequestSchema.parse(decoded)).toEqual(request)
  }
})

test("a page cannot send a command or a bad path to the desktop app", () => {
  const open = {
    type: "open",
    id: 1,
    session: 1,
    driver: "latexmk",
    project: latexProject(),
    options,
  }
  const accepts = (value: unknown) =>
    sessionRequestSchema.safeParse(value).success
  expect(accepts(open)).toBe(true)
  expect(accepts({ ...open, driver: ["sh", "-c", "id"] })).toBe(false)
  expect(accepts({ ...open, build: ["sh"] })).toBe(false)
  expect(accepts({ ...open, options: { ...options, build: ["sh"] } })).toBe(
    false
  )
  const change = { ...write("x"), path: "../../.bashrc" }
  expect(accepts({ type: "update", session: 1, changes: [change] })).toBe(false)
})

test("session responses are checked by their method", () => {
  const error = new CompilerError({ reason: "crash", detail: "boom" })
  const responses: SessionResponse[] = [
    { type: "reply", id: 1, method: "open", value: ["commands"] },
    { type: "reply", id: 2, method: "close", value: null },
    { type: "reply", id: 3, method: "pageToSource", value: null },
    { type: "event", id: 4, event: { type: "log", text: "x" } },
    { type: "error", id: 5, error: error.data },
  ]
  for (const response of responses) {
    expect(sessionResponseSchema.parse(structuredClone(response))).toEqual(
      response
    )
  }
  expect(
    sessionResponseSchema.safeParse({ ...responses[1], method: "export" })
      .success
  ).toBe(false)
})

describe("server builds", () => {
  const build: BuildRequest = {
    type: "build",
    id: 1,
    project: "00000000-0000-4000-8000-00000000000a" as BuildRequest["project"],
    document: new Uint8Array([0, 0]),
    revision: 4,
    rebuild: false,
    clean: false,
  }

  test("a request survives the wire", () => {
    const decoded = decodeMessage(encodeMessage(build))
    expect(buildClientMessageSchema.parse(decoded)).toEqual(build)
  })

  test.each([
    { shellEscape: true },
    { toolchain: "mine" },
    { build: ["sh"] },
    { main: "other.tex" },
    { project: "../other" },
  ])("a request with %j is refused", (extra) => {
    expect(
      buildClientMessageSchema.safeParse({ ...build, ...extra }).success
    ).toBe(false)
  })

  test("events and refusals survive the wire", () => {
    const pdf: CompileEvent = {
      type: "preview",
      revision: 4,
      output: {
        kind: "pdf",
        data: new Uint8Array([1, 2, 3]),
        synctex: { data: new Uint8Array([4]), root: "/work" },
      },
    }
    for (const message of [
      { type: "event", id: 1, event: pdf },
      { type: "event", id: 1, event: { type: "progress", stage: "queued" } },
      { type: "refused", id: 1, reason: "not-synced" },
    ]) {
      const decoded = decodeMessage(encodeMessage(message))
      expect(buildServerMessageSchema.parse(decoded)).toEqual(message)
    }
  })

  test("bitmaps do not fit in", () => {
    const event = {
      type: "preview",
      revision: 1,
      output: {
        kind: "bitmap-pages",
        full: true,
        complete: true,
        pageCount: 0,
        incomplete: false,
        pages: [],
      },
    }
    expect(wireCompileEventSchema.safeParse(event).success).toBe(false)
  })
})

declare function structuredClone<T>(value: T): T
