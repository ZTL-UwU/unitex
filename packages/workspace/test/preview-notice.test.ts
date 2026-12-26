import { LuaPreview } from "@unitex/app-ui"
import { createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"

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
