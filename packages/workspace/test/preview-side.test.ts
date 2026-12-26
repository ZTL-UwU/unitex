import { createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"

import type { CompileSession } from "../src/compile-session.ts"
import { PreviewSide } from "../src/window/preview-side.tsx"

vi.mock("@unitex/preview", () => ({
  PreviewControls: () => null,
  PreviewPages: () => "Pages",
  PreviewNotice: () => null,
  usePreviewValue: (preview: unknown, select: (state: unknown) => unknown) =>
    select(preview),
}))

const part = "An error keeps the rest of the pages from showing"
const old = "This preview is from before the error"
const nothing = "Pages"

test.each([
  ["only the first pages of a text with an error", part, [1, 1], false],
  ["the first pages from before the error", part, [1, 2], false],
  ["all pages from before the error", old, [1, 2], true],
  ["the first pages of a text without the error", nothing, [2, 1], false],
  ["all pages of a text with an error", nothing, [1, 1], true],
] as const)(
  "%s",
  async (_, expected, [previewRevision, revision], complete) => {
    const items = [{ severity: "error" }]
    const result = { ok: false, revision }
    const live = { result, previewRevision, diagnostics: { items } }
    const state = { choice: { chosen: {}, alternatives: [] }, live }
    const compile = {
      getState: () => state,
      subscribe: () => () => {},
      preview: { kind: "drawn-pages", complete },
    } as unknown as CompileSession
    const container = document.createElement("div")
    const root = createRoot(container)
    try {
      const props = { compile, engines: [], target: null, notArrived: [] }
      const nobody = () => {}
      root.render(
        createElement(PreviewSide, {
          ...props,
          onChooseEngine: nobody,
          isOnline: true,
          onDownload: nobody,
          canDownload: false,
        })
      )
      await vi.waitFor(
        () => expect(container.textContent).toContain("Pages"),
        // The first one can take over a second on a busy computer.
        { timeout: 4_000 }
      )
      expect(container.textContent).toBe(
        expected === nothing ? nothing : `${expected}${nothing}`
      )
    } finally {
      root.unmount()
    }
  }
)
