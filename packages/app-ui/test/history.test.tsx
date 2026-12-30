import { TooltipProvider } from "@unitex/ui/components/tooltip"
import { StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { commands, page, userEvent } from "vitest/browser"

import "../sample/sample.css"
import { now } from "../sample/data.ts"
import { type Scenario, scenarios, Stage } from "../sample/stage.tsx"

let root: Root
let box: HTMLElement
const log = vi.fn()

beforeEach(async () => {
  vi.useFakeTimers({ now, toFake: ["Date"] })
  await page.viewport(1366, 850)
  box = document.createElement("div")
  box.style.height = "100vh"
  document.body.append(box)
  root = createRoot(box)
  log.mockClear()
})
afterEach(() => {
  root.unmount()
  box.remove()
  document.documentElement.classList.remove("dark")
  vi.useRealTimers()
})

function open(scenario: Scenario = "ready") {
  root.render(
    <StrictMode>
      <TooltipProvider>
        <Stage scenario={scenario} log={log} />
      </TooltipProvider>
    </StrictMode>
  )
}
const press = (keys: string) => userEvent.keyboard(keys)
const button = (name: string | RegExp) => page.getByRole("button", { name })
const find = (selector: string) => document.querySelector<HTMLElement>(selector)
const textIn = (selector: string) => () => find(selector)?.textContent ?? ""
const active = textIn("[data-bar][data-active]")
const current = textIn("[data-times] [aria-current=true]")
const done = textIn("[data-done]")
const tomWrites = () => find("[data-tom]")!.click()
/** It has to be on something in the history, and never on the page. */
const hasFocus = () =>
  document.activeElement !== document.body &&
  box.contains(document.activeElement)

describe("going through the changes", () => {
  test("it opens with what others did since the last visit", async () => {
    open()
    await expect.poll(current).toContain("Since your last visit")
    expect(current()).toContain("Aiko and Tom")
    await expect.poll(active).toContain("Aiko Tanaka added this")
    await expect.element(page.getByText("1 of 13")).toBeVisible()
    expect(hasFocus()).toBe(true)
  })

  test("J and K, and F7 with and without Shift", async () => {
    open()
    await expect.element(page.getByText("1 of 13")).toBeVisible()
    await press("jj")
    await expect.element(page.getByText("3 of 13")).toBeVisible()
    await press("k{F7}{F7}")
    await expect.element(page.getByText("4 of 13")).toBeVisible()
    await press("{Shift>}{F7}{/Shift}")
    await expect.element(page.getByText("3 of 13")).toBeVisible()
    // From the first to the last one.
    await press("kkk")
    await expect.element(page.getByText("13 of 13")).toBeVisible()
    await expect
      .poll(() => {
        const bar = find("[data-bar][data-active]")!.getBoundingClientRect()
        const view = find("[data-source]")!.getBoundingClientRect()
        return bar.top >= view.top && bar.bottom <= view.bottom
      })
      .toBe(true)
  })

  test("screen readers are told what was chosen", async () => {
    open()
    await expect.element(page.getByText("1 of 13")).toBeVisible()
    await press("j")
    await expect
      .element(page.getByText(/^introduction\.tex: Tom Reyes changed only/))
      .toBeInTheDocument()
  })

  test("1, 2 and 3 choose the view, and B the state of the pages", async () => {
    open()
    const pages = page.getByRole("region", { name: "Pages" })
    await expect.element(pages).toBeVisible()
    await press("1")
    await expect.element(pages).not.toBeInTheDocument()
    await press("3")
    await expect.element(pages).toBeVisible()
    expect(find("[data-source]")).toBeNull()
    expect(hasFocus()).toBe(true)
    await press("2b")
    await expect.element(pages).toMatchTextContent(/before/)
    expect(find("[data-source]")).not.toBeNull()
  })

  test("without pages there is nothing to switch", async () => {
    open("noPages")
    await expect.poll(active).toContain("added this")
    expect(find("[aria-label=Show]")).toBeNull()
    await press("3")
    expect(find("[data-source]")).not.toBeNull()
  })

  test("F6 goes through the parts of the window", async () => {
    open()
    await expect.poll(active).toContain("added this")
    const seen = new Set<Element | null>()
    for (let i = 0; i < 5; i++) {
      await press("{F6}")
      expect(hasFocus()).toBe(true)
      seen.add(document.activeElement!.closest("[data-region]"))
    }
    expect(seen.has(find("[data-times]"))).toBe(true)
    expect(seen.has(find("[data-source]"))).toBe(true)
  })

  test("the editor opens at the line of the change", async () => {
    open()
    await expect.poll(active).toContain("added this")
    await button("More for introduction.tex").click()
    await page.getByRole("menuitem", { name: "Open in the editor" }).click()
    expect(log).toHaveBeenCalledWith("open", "intro", 8)
  })

  test("Esc goes back one step at a time", async () => {
    open()
    await expect.poll(active).toContain("added this")
    await press("/")
    await expect.poll(() => document.activeElement?.tagName).toBe("INPUT")
    await press("tide")
    await press("{Escape}")
    await expect
      .poll(() => (document.activeElement as HTMLInputElement).value)
      .toBe("")
    expect(log).not.toHaveBeenCalledWith("close")
    await press("{Escape}")
    expect(log).toHaveBeenCalledWith("close")
  })
})

describe("the times", () => {
  test("the old comparison stays until the new one is there", async () => {
    open("slow")
    await expect.poll(active).toContain("Aiko Tanaka added this")
    await button(/^Submitted to JGR/).click()
    await expect.poll(current).toContain("Submitted to JGR")
    expect(active()).toContain("Aiko Tanaka added this")
    await expect.poll(active).toContain("You reworded this")
  })

  test("a sitting shows what was done in it", async () => {
    open()
    await button(/^Discussion.*10:20/).click()
    expect(log).toHaveBeenLastCalledWith("range", { from: 47, to: 48 })
  })

  test("months unfold", async () => {
    open()
    const row = button(/^Text deleted in Results|^cover-letter/)
    await expect.element(button(/^July/)).toBeVisible()
    await expect.element(row).not.toBeInTheDocument()
    await button(/^July/).click()
    await expect.element(row.first()).toBeVisible()
  })

  test("deleted text is found, and goes back where it was", async () => {
    open()
    await button(/^Deleted text/).click()
    await button(/^Profiles were rejected/).click()
    await expect.poll(active).toContain("Tom Reyes deleted this")
    await button("Put back").click()
    await expect.poll(done).toContain("Put back. Nothing else changed.")
    await expect
      .element(button(/^Profiles were rejected/))
      .not.toBeInTheDocument()
    expect(hasFocus()).toBe(true)
  })

  test("a filter leaves only the times of a file", async () => {
    open()
    await button("More for salinity.pdf").click()
    await page
      .getByRole("menuitem", { name: "Only times with this file" })
      .click()
    await expect.element(button(/^New picture in salinity/)).toBeVisible()
    await expect.element(button(/^Discussion/)).not.toBeInTheDocument()
    await button(/^Remove the filter/).click()
    await expect.element(button(/^Discussion/).first()).toBeVisible()
    await expect.poll(hasFocus).toBe(true)
  })

  test("a passage shows all its wordings", async () => {
    open()
    await button("History of this passage").first().click()
    await expect
      .element(page.getByRole("heading", { name: "This passage" }))
      .toBeVisible()
    await expect.element(page.getByText(/changed 4 times/)).toBeVisible()
    await button(/^Tom.*12 May/).click()
    await expect.poll(active).toContain("Tom Reyes reworded this 12 May")
  })

  test("a version gets a name, another one, and none", async () => {
    open()
    await button("Name version").click()
    const field = page.getByRole("textbox", { name: "Name" })
    await field.fill("Submitted to JGR")
    await press("{Enter}")
    await expect.element(page.getByText(/already a version/)).toBeVisible()
    await field.fill("Draft")
    await press("{Enter}")
    const row = button(/^Draft/)
    await expect.element(row).toBeVisible()

    await button("Actions for Draft").click()
    await page.getByRole("menuitem", { name: /Rename/ }).click()
    await field.fill("Final")
    await press("{Enter}")
    await expect.element(button(/^Final/)).toBeVisible()

    await button("Actions for Final").click()
    await page.getByRole("menuitem", { name: /Delete/ }).click()
    await button("Delete").click()
    await expect.element(button(/^Final/)).not.toBeInTheDocument()
    await expect.poll(hasFocus).toBe(true)
  })
})

describe("bringing back", () => {
  test("a change goes and comes back with Ctrl+Z", async () => {
    open()
    await button("Take out").first().click()
    await expect.poll(done).toContain("Taken out. Nothing else changed.")
    await expect.poll(() => document.activeElement?.textContent).toBe("Undo")
    expect(find("[data-source]")!.textContent).not.toContain(
      "Recent work shows"
    )
    await press("{Control>}z{/Control}")
    await expect.poll(active).toContain("Aiko Tanaka added this")
    expect(find("[data-source]")!.textContent).toContain("Recent work shows")
    expect(hasFocus()).toBe(true)
  })

  test("in an old comparison it goes into today's text", async () => {
    open()
    await button(/^Discussion.*10:20/).click()
    await expect.poll(active).toContain("You")
    find("[data-active] [data-revert]")!.click()
    await expect
      .element(page.getByText(/in today’s text\./).first())
      .toBeVisible()
    expect(log).toHaveBeenLastCalledWith("range", { from: 47, to: null })
  })

  test("the project, and back", async () => {
    open()
    await button(/^Submitted to JGR/).click()
    await button("Restore project…").click()
    const dialog = page.getByRole("dialog")
    await expect.element(dialog).toMatchTextContent(/Before restoring/)
    await dialog.getByRole("checkbox", { name: "main.tex" }).click()
    await expect.element(dialog).toMatchTextContent(/would not build/)
    await button("Restore main.tex too").click()
    await expect.element(dialog).not.toMatchTextContent(/would not build/)
    await dialog.getByRole("button", { name: "Restore project" }).click()
    await expect
      .element(page.getByText("The project is as in “Submitted to JGR” again."))
      .toBeVisible()
    await expect.poll(() => document.activeElement?.textContent).toBe("Undo")
    await expect.poll(current).toContain("Before restoring")
    await expect.element(button("From: Before restoring")).toBeVisible()
    await press("{Enter}")
    await expect.poll(current).toContain("Submitted to JGR")
    await expect.element(button(/^Before restoring/)).not.toBeInTheDocument()
    expect(hasFocus()).toBe(true)
  })

  test("someone writes while the dialog is open", async () => {
    open()
    await button("Restore project…").click()
    const dialog = page.getByRole("dialog")
    await expect.element(dialog).toBeVisible()
    tomWrites()
    await expect
      .element(dialog)
      .toMatchTextContent(/Tom has just written in results\.tex/)
    const confirm = dialog.getByRole("button", { name: "Restore anyway" })
    // A click that was meant for what was there before does nothing.
    ;(confirm.element() as HTMLElement).click()
    expect(log).not.toHaveBeenCalledWith(
      "restore",
      expect.anything(),
      expect.anything()
    )
    await button("Leave results.tex as it is").click()
    await button("Restore 4 files").click()
    await expect.element(page.getByText(/4 files are as in/)).toBeVisible()
    const [, , files] = log.mock.calls.findLast(([what]) => what === "restore")!
    expect(files).not.toContain("results")
  })
})

describe("states", () => {
  test("viewers see named versions, no names and no actions", async () => {
    open("viewer")
    await expect.poll(current).toContain("After first review")
    await expect.poll(active).toContain("Added this")
    expect(document.body.textContent).not.toMatch(/Aiko|Tom Reyes|Restore/)
    expect(find("[data-revert]")).toBeNull()
  })
  test("one person sees no names", async () => {
    open("alone")
    await expect.poll(active).toContain("Added this")
    expect(document.body.textContent).not.toMatch(/Ines|You\b/)
  })
  test("loading again after a failure", async () => {
    open("failed")
    await button("Try again").click()
    await expect.poll(active).toContain("added this")
    await expect.poll(hasFocus).toBe(true)
  })
  test("two moments with the same text", async () => {
    open()
    await button("Name version").click()
    await page.getByRole("textbox", { name: "Name" }).fill("Today")
    await press("{Enter}")
    await button(/^Today/).click()
    await expect
      .element(page.getByText("The project is the same at both times."))
      .toBeVisible()
    expect(hasFocus()).toBe(true)
  })
})

test("thousands of lines are only drawn where someone looks", async () => {
  open("long")
  await expect.poll(active).toContain("added this")
  const source = find("[data-source]")!
  await button(/^6 files/).click()
  await page
    .getByRole("menuitemcheckbox", { name: "Show unchanged text too" })
    .click()
  await expect.poll(() => source.scrollHeight).toBeGreaterThan(100_000)
  await expect
    .poll(() => source.querySelectorAll("[data-line]").length)
    .toBeLessThan(700)
  // The browser and screen readers find all of it.
  expect(source.textContent).toContain("Cast 5990 went down")

  const height = source.scrollHeight
  source.scrollTop = height / 2
  await expect
    .poll(() => {
      const { top } = source.getBoundingClientRect()
      return document
        .elementFromPoint(source.getBoundingClientRect().left + 100, top + 300)
        ?.closest("[data-line]")
    })
    .toBeTruthy()
  // Drawing them has moved nothing.
  expect(Math.abs(source.scrollHeight - height)).toBeLessThan(30)
})

describe("on a phone", () => {
  beforeEach(() => page.viewport(390, 844))

  test("the times have the whole screen", async () => {
    open()
    await expect.poll(active).toContain("added this")
    expect(find("[data-times]")).toBeNull()
    await button(/^Your last visit → Now/).click()
    await button(/^Submitted to JGR/).click()
    await expect.poll(active).toContain("You reworded this")
    expect(find("[data-times]")).toBeNull()
    expect(document.documentElement.scrollWidth).toBe(390)
    await expect.poll(hasFocus).toBe(true)
  })
  test("changes or pages", async () => {
    open()
    await button("Pages").click()
    await expect
      .element(page.getByText("Here will be the pages."))
      .toBeVisible()
    expect(find("[data-source]")).toBeNull()
  })
})

describe("accessibility", () => {
  const all = Object.keys(scenarios) as Scenario[]
  for (const theme of ["light", "dark"]) {
    test.each(all)(`${theme}: %s`, async (scenario) => {
      document.documentElement.classList.toggle("dark", theme === "dark")
      open(scenario)
      await expect.poll(() => box.textContent).not.toBe("")
      if (find("[data-source]"))
        await expect.poll(() => find("[data-line] [style]")).not.toBeNull()
      expect(await commands.findProblems()).toEqual([])
    })
    test(`${theme}: all of a long comparison, and the dialog`, async () => {
      document.documentElement.classList.toggle("dark", theme === "dark")
      open()
      await button(/^Submitted to JGR/).click()
      await expect.poll(active).toContain("You reworded this")
      await expect.poll(() => find("[data-line] [style]")).not.toBeNull()
      const source = find("[data-source]")!
      for (let i = 0; i < 4; i++) {
        source.scrollTop = (source.scrollHeight * i) / 4
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(await commands.findProblems()).toEqual([])
      }
      await button("Restore project…").click()
      await expect.element(page.getByRole("dialog")).toBeVisible()
      // After it has faded in.
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(await commands.findProblems()).toEqual([])
    })
  }
})
