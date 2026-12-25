import { beforeEach, expect, test, vi } from "vitest"

import { requests } from "../messages.ts"
import { maxBody, maxSocketMessage } from "../servers.ts"
import { answerRequests, type Answers } from "./messages.ts"

type Handler = (event: unknown, value?: unknown) => Promise<unknown>
const handlers = vi.hoisted(() => new Map<string, Handler>())
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handler: Handler) => handlers.set(name, handler),
  },
}))

const setTheme = vi.fn<Answers["setTheme"]>()
const choices = vi.fn<Answers["choices"]>()
const ours = { senderFrame: { parent: null, origin: "app://unitex" } }
const ask = (name: string, event: unknown, value?: unknown) =>
  handlers.get(name)!(event, value)

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
  setTheme.mockReset()
  answerRequests({
    getVersion: () => "1.2.3",
    setTheme,
    storage: vi.fn(),
    choices,
  } as unknown as Answers)
})

test("answers the page", async () => {
  expect(await ask("getVersion", ours)).toBe("1.2.3")
  await ask("setTheme", ours, "dark")
  expect(setTheme).toHaveBeenCalledWith("dark", undefined)
})

test("refuses other pages, frames and input that does not fit", async () => {
  for (const senderFrame of [
    null,
    { parent: null, origin: "https://example.com" },
    { parent: null, origin: "app://unitex.example" },
    { parent: null, origin: "null" },
    { parent: ours.senderFrame, origin: "app://unitex" },
  ]) {
    await expect(ask("setTheme", { senderFrame }, "dark")).rejects.toThrow(
      "Refused"
    )
  }
  for (const value of ["purple", undefined, {}, ["dark"]]) {
    await expect(ask("setTheme", ours, value)).rejects.toThrow("Refused")
  }
  expect(setTheme).not.toHaveBeenCalled()
})

test("a page cannot send a path or a program with what it asks for", async () => {
  const project = crypto.randomUUID()
  for (const more of [{ folder: "/home" }, { shellEscape: true }]) {
    const value = { project, ask: "chooseFolder", ...more }
    await expect(ask("choices", ours, value)).rejects.toThrow("Refused")
  }
  const open = {
    ...{ type: "open", id: 1, session: 2, driver: "latexmk" },
    project: { requirement: null, files: [] },
    options: { shellEscape: true, clean: false, timeoutMs: 1 },
    build: ["sh"],
  }
  for (const call of [open, { type: "probe", id: 1, driver: 1 }]) {
    await expect(ask("callCompiler", ours, { project, call })).rejects.toThrow(
      "Refused"
    )
  }
  expect(choices).not.toHaveBeenCalled()
})

test("counts all of the memory that comes with a few bytes", async () => {
  const sendToSocket = vi.fn()
  answerRequests({ sendToSocket } as unknown as Answers)
  const send = (data: Uint8Array) =>
    ask("sendToSocket", ours, { socket: 1, data })
  await send(new Uint8Array(maxSocketMessage))
  const large = new Uint8Array(maxSocketMessage + 1)
  await expect(send(large.subarray(0, 1))).rejects.toThrow("Refused")
  expect(sendToSocket).toHaveBeenCalledTimes(1)

  const input = requests.askServer.input
  const request = { server: crypto.randomUUID(), method: "PUT", path: "/" }
  const isTaken = (body: unknown) =>
    input.safeParse({ ...request, body }).success
  const file = new Uint8Array(maxBody + 1)
  expect(isTaken(new Uint8Array(maxBody))).toBe(true)
  expect(isTaken(file.subarray(0, 1))).toBe(false)
})

test("does not tell the page why something failed", async () => {
  setTheme.mockRejectedValue(new Error("/home/someone/file"))
  await expect(ask("setTheme", ours, "dark")).rejects.toThrow(/^Failed$/)
})
