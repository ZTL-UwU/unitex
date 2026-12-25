import { beforeEach, expect, test, vi } from "vitest"

import { answerRequests, type Answers } from "./messages.ts"

type Handler = (event: unknown, value?: unknown) => Promise<unknown>
const handlers = vi.hoisted(() => new Map<string, Handler>())
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handler: Handler) => handlers.set(name, handler),
  },
}))

const setTheme = vi.fn<Answers["setTheme"]>()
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

test("does not tell the page why something failed", async () => {
  setTheme.mockRejectedValue(new Error("/home/someone/file"))
  await expect(ask("setTheme", ours, "dark")).rejects.toThrow(/^Failed$/)
})
