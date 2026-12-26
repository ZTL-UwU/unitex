import { LuaPreview } from "@unitex/app-ui"
import { createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"

import type { CompileSession } from "../src/compile-session.ts"
import { PreviewSide } from "../src/window/preview-side.tsx"
test("a viewer can dismiss the notice but cannot change the project", async () => {
  const container = document.createElement("div")
  const root = createRoot(container)
  const onClose = vi.fn()
  try {
    root.render(createElement(LuaPreview, { onClose, needsOther: false }))
    await vi.waitFor(() => expect(container.textContent).toContain("LuaLaTeX"))
    const buttons = container.querySelectorAll("button")
    expect(buttons).toHaveLength(1)
    buttons[0]!.click()
    expect(onClose).toHaveBeenCalledOnce()
  } finally {
    root.unmount()
  }
})

vi.mock("@unitex/preview", () => ({
  PreviewControls: () => null,
  PreviewPages: () => null,
  PreviewNotice: () => "Incomplete",
  usePreviewValue: (preview: unknown, select: (state: unknown) => unknown) =>
    select(preview),
}))

test.each([
  ["missing", "image.png is not here yet"],
  ["old", "This preview is from before the error"],
  ["incomplete", "Incomplete"],
  ["current", "This document asks for another compiler than LuaLaTeX."],
])("prioritizes the notice for %s pages", async (kind, expected) => {
  const state = {
    choice: { chosen: {} },
    luaMismatch: true,
    live: {
      result: { ok: kind !== "old", revision: 2 },
      previewRevision: 1,
      diagnostics: { items: [{ severity: "error" }] },
    },
  }
  const compile = {
    getState: () => state,
    subscribe: () => () => {},
    preview: {
      kind: "pdf",
      complete: true,
      incomplete: kind === "incomplete",
    },
  } as unknown as CompileSession
  const container = document.createElement("div")
  const root = createRoot(container)
  try {
    root.render(
      createElement(PreviewSide, {
        compile,
        engines: [],
        target: { language: "latex", engine: "lualatex", texlive: "2026" },
        onChooseEngine: () => {},
        notArrived: kind === "missing" ? ["image.png"] : [],
        isOnline: true,
        onDownload: () => {},
        canDownload: false,
      })
    )
    await vi.waitFor(() => expect(container.textContent).toContain(expected))
  } finally {
    root.unmount()
  }
})
