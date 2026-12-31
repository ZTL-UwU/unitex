import { TooltipProvider } from "@unitex/ui/components/tooltip"
import { type ReactNode, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { commands, page, userEvent } from "vitest/browser"

import "../sample/sample.css"
import {
  type HistoryData,
  HistoryButton,
  type HistoryRange,
  type HistoryScreenProps,
  PagesDoNotBuild,
  PagesInstead,
  type RestoreAnswer,
  type SourceLink,
} from "../src/index.ts"
import type { RestoreStep } from "@unitex/history"
import type { FileId } from "@unitex/project-model"
import { now } from "../sample/data.ts"
import { type Scenario, scenarios, Stage } from "../sample/stage.tsx"
import { people, Weave } from "../sample/weave.ts"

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

function open(
  scenario: Scenario = "ready",
  overrides?: Partial<HistoryScreenProps>
) {
  root.render(
    <StrictMode>
      <TooltipProvider>
        <Stage scenario={scenario} log={log} overrides={overrides} />
      </TooltipProvider>
    </StrictMode>
  )
}
const press = (keys: string) => userEvent.keyboard(keys)
const button = (name: string | RegExp, exact = false) =>
  page.getByRole("button", { name, exact })
const find = (selector: string) => document.querySelector<HTMLElement>(selector)
const textIn = (selector: string) => () => find(selector)?.textContent ?? ""
/** The card that was brought into view. */
const active = textIn("[data-bar][data-active]")
/** For screen readers. */
const said = textIn("[data-said]")
const current = textIn("[data-times] [aria-current=true]")
const done = textIn("[data-done]")
const tomWrites = () => find("[data-tom]")!.click()
/** It has to be on something in the history, and never on the page. */
const hasFocus = () =>
  document.activeElement !== document.body &&
  box.contains(document.activeElement)

/** Menus and calendars fade out, and are still there while they do. */
const popupsGone = () =>
  expect.poll(() => find("[role=menu], [role=dialog]")).toBeNull()

/** An answer that comes when the test wants it. */
function later<T>() {
  let give!: (value: T) => void
  let fail!: (reason: Error) => void
  const promise = new Promise<T>((resolve, reject) => {
    give = resolve
    fail = reject
  })
  return { promise, give, fail }
}
/** A history that is given and not changed by the sample. */
function ready(
  change: Partial<HistoryData>,
  range: HistoryRange = { from: 48, to: null },
  weave = new Weave()
): Partial<HistoryScreenProps> {
  const history = { ...weave.view(), ...change }
  const comparison = weave.compare(range.from, range.to ?? weave.latest)
  const shown = { range, comparison }
  return { status: { type: "ready", history, range, shown } }
}
/** Something that a rejected promise says in the console is wanted here. */
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {})

describe("going through the changes", () => {
  test("it opens with what others did since the last visit", async () => {
    open()
    await expect.poll(current).toContain("Since your last visit")
    expect(current()).toContain("Aiko and Tom")
    await expect.poll(active).toContain("Aiko Tanaka · Today, 08:50")
    await expect.element(page.getByText("9 changes")).toBeVisible()
    expect(hasFocus()).toBe(true)
  })

  test("the name of the file covers no half of a line", async () => {
    open()
    await expect.poll(active).toContain("Revert")
    const covered = () => {
      const edge = find("[data-source]")!.getBoundingClientRect().top + 37
      const line = [...document.querySelectorAll("[data-index]")]
        .map((line) => line.getBoundingClientRect())
        .find(({ bottom }) => bottom > edge + 1)
      return line && Math.max(0, Math.round(edge - line.top))
    }
    await expect.poll(covered).toBe(0)
  })

  test("J and K, and F7 with and without Shift", async () => {
    open()
    await expect.poll(active).toContain("Aiko")
    await press("jj")
    await expect.poll(said).toContain("(3 of 9)")
    await press("k{F7}{F7}")
    await expect.poll(said).toContain("(4 of 9)")
    await press("{Shift>}{F7}{/Shift}")
    await expect.poll(said).toContain("(3 of 9)")
    // From the first to the last one.
    await press("kkk")
    await expect.poll(said).toContain("(9 of 9)")
    await expect
      .poll(() => {
        const bar = find("[data-bar][data-active]")!.getBoundingClientRect()
        const view = find("[data-source]")!.getBoundingClientRect()
        return bar.top >= view.top && bar.bottom <= view.bottom
      })
      .toBe(true)
  })

  test("the next change is that after what someone scrolled to", async () => {
    open()
    await expect.poll(active).toContain("Aiko")
    const source = find("[data-source]")!
    const cards = [...document.querySelectorAll("[data-bar]")]
    const topOf = (card: Element) =>
      card.getBoundingClientRect().top - source.getBoundingClientRect().top
    // The fifth card is out of view, and what follows it is not.
    const goPast = () => (source.scrollTop += topOf(cards[4]!) + 60)
    goPast()
    await press("j")
    await expect.poll(said).toContain("(6 of 9)")
    goPast()
    await press("k")
    await expect.poll(said).toContain("(5 of 9)")
    // Now it is in view.
    await press("k")
    await expect.poll(said).toContain("(4 of 9)")
    source.scrollTop = 0
    await press("j")
    await expect.poll(said).toContain("(2 of 9)")
  })

  test("after a revert, the next change is the one that followed", async () => {
    open()
    await expect.poll(active).toContain("Aiko")
    await press("jj")
    await expect.poll(said).toContain("(3 of 9)")
    const about = async (keys: string) => {
      await press(keys)
      await expect.poll(said).toContain(" of ")
      return said()
    }
    const after = (await about("j")).replace(/ \(.*/, "")
    await press("k")
    await expect.poll(said).toContain("(3 of 9)")
    find("[data-bar][data-active] [data-revert]")!.click()
    await expect.poll(done).toContain("Reverted")
    expect(await about("j")).toBe(`${after} (3 of 8)`)
    await press("k")
    await expect.poll(said).toContain("(2 of 8)")
  })

  test("a click on a line chooses nothing", async () => {
    open()
    await expect.poll(active).toContain("Aiko")
    const first = active()
    const source = find("[data-source]")!
    const top = source.scrollTop
    const line = "[data-file=results] [data-index][data-change]"
    await expect.poll(() => find(line)).not.toBeNull()
    find(line)!.click()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(active()).toBe(first)
    expect(source.scrollTop).toBe(top)
  })

  test("screen readers are told what is in view", async () => {
    open()
    await expect.poll(active).toContain("Aiko")
    await press("j")
    await expect
      .poll(said)
      .toBe(
        "introduction.tex: Tom Reyes, Yesterday, 15:05, only line breaks (2 of 9)"
      )
  })

  test("a moved text leads to its other end", async () => {
    open()
    await button("discussion.tex", true).click()
    await expect.poll(active).toContain("moved from results.tex")
    await button("results.tex", true).click()
    await expect.poll(active).toContain("moved to discussion.tex")
  })

  test("the pages are beside the source, and B chooses their state", async () => {
    open()
    const pages = page.getByRole("region", { name: "Pages" })
    await expect.element(pages).toBeVisible()
    expect(find("[data-source]")).not.toBeNull()
    await press("b")
    await expect.element(pages).toMatchTextContent(/before/)
  })

  test("without pages there is only the source", async () => {
    open("noPages")
    await expect.poll(active).toContain("Revert")
    expect(page.getByRole("region", { name: "Pages" }).query()).toBeNull()
  })

  test("F6 goes through the parts of the window", async () => {
    open()
    await expect.poll(active).toContain("Revert")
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
    await expect.poll(active).toContain("Revert")
    await button("More for introduction.tex").click()
    await page.getByRole("menuitem", { name: "Open in the editor" }).click()
    expect(log).toHaveBeenCalledWith("open", "intro", 8)
  })

  test("Esc goes back one step at a time", async () => {
    open()
    await expect.poll(active).toContain("Revert")
    await button("History of this passage").first().click()
    const heading = (name: string) => page.getByRole("heading", { name })
    await expect.element(heading("This passage")).toBeVisible()
    await expect.poll(hasFocus).toBe(true)
    await press("{Escape}")
    await expect.element(heading("History")).toBeVisible()
    // The times of what is in view.
    await expect.poll(current).toContain("references.bib")
    await expect
      .poll(() => document.activeElement?.getAttribute("aria-current"))
      .toBe("true")
    expect(log).not.toHaveBeenCalledWith("close")
    await press("{Escape}")
    expect(log).toHaveBeenCalledWith("close")
  })
})

describe("the times", () => {
  test("the old comparison stays until the new one is there", async () => {
    open("slow")
    await expect.poll(active).toContain("Aiko Tanaka · ")
    await button(/^Submitted to JGR/).click()
    await expect.poll(current).toContain("Submitted to JGR")
    expect(active()).toContain("Aiko Tanaka · ")
    await expect.poll(active).toContain("You · ")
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
    await button(/^July/).click()
    await button(/^Text deleted in/)
      .first()
      .click()
    await expect.poll(active).toContain("Revert")
    const deleted = () =>
      [...document.querySelectorAll("[data-source] del")].map(
        ({ textContent }) => textContent
      )
    const [gone] = deleted()
    expect(gone).toBeTruthy()
    await button("Revert").first().click()
    await expect.poll(done).toContain("Reverted in today’s text")
    await expect.poll(deleted).not.toContain(gone)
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
    // Of the first one, all is new, so nothing is marked.
    const first = button(/^You wrote this, 30 Oct 2025/)
    await expect.element(first).toBeVisible()
    expect(first.element().querySelector("ins, del")).toBeNull()
    await button(/^Tom.*12 May/).click()
    await expect.poll(active).toContain("Tom Reyes · 12 May")
  })

  test("a version gets a name, another one, and none", async () => {
    open()
    await button("Add tag").click()
    const field = page.getByRole("textbox", { name: "Name" })
    await field.fill("Submitted to JGR")
    await press("{Enter}")
    await expect.element(page.getByText(/already a tag/)).toBeVisible()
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
  test("a card takes back all that is under it, and Undo all of that", async () => {
    open()
    const text = () => find("[data-source]")!.textContent
    const card = () =>
      [...document.querySelectorAll("[data-bar]")].find((card) =>
        card.textContent.includes("Aiko and Tom")
      )
    await expect.poll(card).toBeTruthy()
    const all = [
      "while the tidal range",
      "The head of the estuary shows no such jump",
      "Near the bed, dissipation",
      "The step falls on the same tide",
    ]
    for (const part of all) expect(text()).toContain(part)
    card()!.querySelector<HTMLElement>("[data-revert]")!.click()
    await expect.poll(done).toContain("Reverted")
    expect(log.mock.calls.find(([what]) => what === "revert")).toHaveLength(6)
    for (const part of all) expect(text()).not.toContain(part)
    await button("Undo").click()
    await expect.poll(card).toBeTruthy()
    for (const part of all) expect(text()).toContain(part)
  })

  test("a change goes and comes back with Ctrl+Z", async () => {
    open()
    await button("Revert").first().click()
    await expect.poll(done).toContain("Reverted")
    await expect.poll(() => document.activeElement?.textContent).toBe("Undo")
    expect(find("[data-source]")!.textContent).not.toContain(
      "Recent work shows"
    )
    await press("{Control>}z{/Control}")
    await expect.poll(active).toContain("Aiko Tanaka · ")
    expect(find("[data-source]")!.textContent).toContain("Recent work shows")
    expect(hasFocus()).toBe(true)
  })

  test("in an old comparison it goes into today's text", async () => {
    open()
    await button(/^Discussion.*10:20/).click()
    await expect.poll(active).toContain("You")
    find("[data-active] [data-revert]")!.click()
    await expect
      .element(page.getByText(/in today’s text/).first())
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

describe("what others still have to answer", () => {
  const field = () => page.getByRole("textbox", { name: "Name" })

  test("a name that cannot be saved", async () => {
    const error = quiet()
    open("ready", { onNameVersion: () => Promise.reject(new Error("no")) })
    await button("Add tag").click()
    await field().fill("Draft")
    await press("{Enter}")
    await expect
      .element(page.getByRole("dialog"))
      .toMatchTextContent(/That did not work/)
    expect(document.activeElement).toBe(field().element())
    error.mockRestore()
  })

  test("a new name and a deletion that fail", async () => {
    const error = quiet()
    open("ready", {
      onRenameVersion: () => Promise.reject(new Error("no")),
      onDeleteVersion: () => Promise.reject(new Error("no")),
    })
    await button("Actions for Submitted to JGR").click()
    await page.getByRole("menuitem", { name: "Rename" }).click()
    await field().fill("Draft")
    await press("{Enter}")
    await expect.element(page.getByText(/That did not work/)).toBeVisible()
    await press("{Escape}")
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument()

    await button("Actions for Submitted to JGR").click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
    await button("Delete").click()
    await expect.element(page.getByText(/That did not work/)).toBeVisible()
    error.mockRestore()
  })

  test("a late answer leaves a dialog alone that was opened again", async () => {
    const answers = [later<string | null>(), later<string | null>()]
    const onNameVersion = vi.fn(() => answers.shift()!.promise)
    const [first, second] = answers
    open("ready", { onNameVersion })
    for (const name of ["One", "Two"]) {
      await button("Add tag").click()
      await field().fill(name)
      await press("{Enter}{Escape}")
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument()
    }
    await button("Add tag").click()
    await field().fill("Three")
    first!.give(null)
    await expect.element(page.getByText("Saved as One")).toBeInTheDocument()
    second!.give("Refused.")
    await expect.element(page.getByText("Refused.")).toBeInTheDocument()
    await expect.element(field()).toHaveValue("Three")
  })

  test("the moment that gets a name is that of when it was asked", async () => {
    const onNameVersion = vi.fn(() => null)
    const past = { from: 47, to: 48 }
    open("ready", { ...ready({}, past), onNameVersion })
    await button("Add tag").click()
    await field().fill("Draft")
    open("ready", { ...ready({}), onNameVersion })
    await press("{Enter}")
    await expect.poll(() => onNameVersion.mock.calls).toEqual([["Draft", 48]])
  })

  const dialog = page.getByRole("dialog")
  const inDialog = (name: string) => dialog.getByRole("button", { name })
  const restored = page.getByText(/^The project is as in/)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100))

  test("a restore without an answer can be closed", async () => {
    const onRestoreDialog = vi.fn()
    const never = new Promise<RestoreAnswer>(() => {})
    open("ready", { onRestore: () => never, onRestoreDialog })
    for (const close of [
      () => inDialog("Close").click(),
      () => press("{Escape}"),
    ]) {
      await button("Restore project…").click()
      // Nothing is left of the one before.
      await expect.element(inDialog("Cancel")).toBeVisible()
      await inDialog("Restore project").click()
      await expect.element(inDialog("Close")).toBeEnabled()
      await expect.element(inDialog("Restore project")).toBeDisabled()
      await close()
      await expect.element(dialog).not.toBeInTheDocument()
    }
    expect(onRestoreDialog.mock.calls).toEqual([
      [true],
      [false],
      [true],
      [false],
    ])
  })

  test("a restore that ends after closing is told, with Undo", async () => {
    const answer = later<RestoreAnswer>()
    const undo = vi.fn()
    const onRangeChange = vi.fn()
    open("ready", { onRestore: () => answer.promise, onRangeChange })
    await button("Restore project…").click()
    await inDialog("Restore project").click()
    await inDialog("Close").click()
    await expect.element(dialog).not.toBeInTheDocument()
    find("[data-source]")!.focus()
    answer.give({ ok: true, before: 52, undo })
    await expect.element(restored).toBeVisible()
    await settle()
    expect(document.activeElement).toBe(find("[data-source]"))
    await button("Undo").click()
    expect(undo).toHaveBeenCalledOnce()
    await expect.element(restored).not.toBeInTheDocument()
    expect(hasFocus()).toBe(true)
    expect(onRangeChange).not.toHaveBeenCalled()
  })

  test("why a restore failed is also told after closing", async () => {
    const error = quiet()
    const refused = { ok: false, reason: "refused" } as const
    const cases: [string, (answer: ReturnType<typeof later>) => void][] = [
      [
        "because someone wrote something",
        (answer) => answer.give({ ok: false, reason: "written-meanwhile" }),
      ],
      ["Check your connection", (answer) => answer.fail(new Error("no"))],
      [
        "This file no longer exists",
        (answer) =>
          answer.give({
            ...refused,
            problem: { type: "not-found" },
            inTheWay: null,
          }),
      ],
      [
        "The project needs results.tex",
        (answer) =>
          answer.give({
            ...refused,
            problem: { type: "no-main" },
            inTheWay: "results",
          }),
      ],
    ]
    for (const [words, end] of cases) {
      const answer = later<unknown>()
      open("ready", {
        onRestore: () => answer.promise as Promise<RestoreAnswer>,
      })
      await button("Restore project…").click()
      await inDialog("Restore project").click()
      await press("{Escape}")
      await expect.element(dialog).not.toBeInTheDocument()
      end(answer)
      await expect
        .poll(() => box.textContent)
        .toMatch(new RegExp(`Nothing was restored.*${words}`))
    }
    error.mockRestore()
  })

  test("a late answer leaves the next restore alone", async () => {
    const [first, second] = [later<RestoreAnswer>(), later<RestoreAnswer>()]
    const answers = [first, second]
    open("ready", { onRestore: () => answers.shift()!.promise })
    await button("Restore project…").click()
    await inDialog("Restore project").click()
    await press("{Escape}")
    await expect.element(dialog).not.toBeInTheDocument()
    await button("Restore project…").click()
    await inDialog("Restore project").click()
    first.give({ ok: false, reason: "failed" })
    await expect.poll(() => box.textContent).toContain("Nothing was restored")
    await expect.element(inDialog("Restore project")).toBeDisabled()
    await expect.element(dialog).not.toMatchTextContent(/Nothing was restored/)
    second.give({ ok: false, reason: "failed" })
    await expect.element(dialog).toMatchTextContent(/Nothing was restored/)
    await expect.element(inDialog("Restore project")).toBeEnabled()
  })

  test("nothing is told once the role was lost", async () => {
    const answer = later<RestoreAnswer>()
    const onRestore = () => answer.promise
    open("ready", { onRestore })
    await button("Restore project…").click()
    await inDialog("Restore project").click()
    open("ready", { onRestore, access: "read" })
    await expect.element(dialog).not.toBeInTheDocument()
    open("ready", { onRestore })
    await button("Restore project…").click()
    await expect.element(inDialog("Restore project")).toBeEnabled()
    await inDialog("Cancel").click()
    answer.give({ ok: true, before: 52, undo: () => {} })
    await settle()
    expect(restored.elements()).toHaveLength(0)
  })

  test("the files stay as they are while a restore runs", async () => {
    const answer = later<RestoreAnswer>()
    open("ready", { onRestore: () => answer.promise })
    await button("Restore project…").click()
    const results = dialog.getByRole("checkbox", {
      name: "chapters/results.tex",
    })
    await results.click()
    await expect.element(results).not.toBeChecked()
    await inDialog("Restore 4 files").click()
    await expect.element(results).toHaveAttribute("aria-disabled", "true")
    await dialog.getByText("chapters/results.tex").click({ force: true })
    await expect.element(results).not.toBeChecked()
    // What others write is still shown, but can only be left out later.
    tomWrites()
    answer.give({ ok: false, reason: "failed" })
    await expect.element(results).not.toHaveAttribute("aria-disabled")
  })

  test("going offline ends the dialog, and ignores its answer", async () => {
    const answer = later<RestoreAnswer>()
    const calls = {
      onRestore: () => answer.promise,
      onRestoreDialog: vi.fn(),
      onRangeChange: vi.fn(),
    }
    open("ready", calls)
    await button("Restore project…").click()
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Restore project" })
      .click()
    open("ready", { ...calls, status: { type: "offline" } })
    await expect.element(page.getByText(/needs a connection/)).toBeVisible()
    expect(calls.onRestoreDialog.mock.calls).toEqual([[true], [false]])
    answer.give({ ok: true, before: 52, undo: () => {} })
    await answer.promise
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(calls.onRangeChange).not.toHaveBeenCalled()
  })
})

describe("what cannot be brought back", () => {
  const dialog = page.getByRole("dialog")
  const confirm = (name: string) => dialog.getByRole("button", { name })

  test("another file is in the way, and can go too", async () => {
    open("blocked")
    await button(/^Submitted to JGR/).click()
    await button("Restore project…").click()
    await expect.element(confirm("Restore project")).toBeEnabled()
    await dialog.getByRole("checkbox", { name: "intro.tex" }).click()
    await expect
      .element(dialog)
      .toMatchTextContent(/There is another intro\.tex now/)
    await expect.element(confirm("Restore 10 files")).toBeDisabled()
    await confirm("Restore intro.tex too").click()
    await expect.element(dialog).not.toMatchTextContent(/in the way/)
    await expect.element(confirm("Restore project")).toHaveFocus()
    await press("{Enter}")
    await expect.element(page.getByText(/is as in “Submitted/)).toBeVisible()
  })

  test("a file that is not in the plan can only be left alone", async () => {
    const weave = new Weave({ isBlocked: true })
    const restorePlan = (moment: number) =>
      weave.restorePlan(moment).filter(({ path }) => path !== "intro.tex")
    open("ready", ready({ restorePlan }, { from: 24, to: null }, weave))
    await button("Restore project…").click()
    await expect.element(dialog).toMatchTextContent(/in the way/)
    await confirm("Leave introduction.tex as it is").click()
    await expect.element(dialog).not.toMatchTextContent(/in the way/)
    await expect.element(confirm("Restore 9 files")).toBeEnabled()
  })

  test("what was only found when restoring", async () => {
    open("ready", {
      onRestore: () => ({
        ok: false,
        reason: "refused",
        problem: {
          type: "clash",
          path: "main.tex" as never,
          existing: "main.tex" as never,
        },
        inTheWay: "results" as never,
      }),
    })
    await button("Restore project…").click()
    await dialog.getByRole("checkbox", { name: "chapters/results.tex" }).click()
    await confirm("Restore 4 files").click()
    await expect.element(dialog.getByRole("alert")).toBeVisible()
    await confirm("Restore results.tex too").click()
    await expect.element(confirm("Restore project")).toHaveFocus()
    expect(dialog.getByRole("alert").elements()).toHaveLength(0)
  })

  test("the project would have no main file", async () => {
    open("ready", {
      onRestore: () => ({
        ok: false,
        reason: "refused",
        problem: { type: "no-main" },
        inTheWay: "results" as never,
      }),
    })
    await button("Restore project…").click()
    await confirm("Restore project").click()
    await expect
      .element(dialog)
      .toMatchTextContent(/The project needs results\.tex/)
    await confirm("Leave results.tex as it is").click()
    await expect.element(confirm("Restore 4 files")).toHaveFocus()
  })

  /** introduction.tex is blocked by intro.tex, and that by results.tex. */
  function openChain(change: (plan: RestoreStep[]) => RestoreStep[]) {
    const weave = new Weave({ isBlocked: true })
    const results = "results" as FileId
    const restorePlan = (moment: number) =>
      change(
        weave
          .restorePlan(moment)
          .map((step) =>
            step.path === "intro.tex" ? { ...step, inTheWay: [results] } : step
          )
      )
    open("ready", ready({ restorePlan }, { from: 24, to: null }, weave))
  }

  test("what is in the way of others in turn comes along", async () => {
    // They want each other's names, so this goes round in a circle.
    openChain((plan) =>
      plan.map((step) =>
        step.file === "results"
          ? { ...step, inTheWay: ["new-intro" as FileId] }
          : step
      )
    )
    await button("Restore project…").click()
    await dialog.getByRole("checkbox", { name: "intro.tex" }).click()
    await dialog.getByRole("checkbox", { name: /results\.tex/ }).click()
    await confirm("Restore intro.tex and results.tex too").click()
    await expect.element(dialog).not.toMatchTextContent(/in the way/)
    await expect.element(confirm("Restore project")).toHaveFocus()
  })

  test("a file that has to stay is not offered in turn", async () => {
    openChain((plan) => plan.filter(({ file }) => file !== "results"))
    await button("Restore project…").click()
    await dialog.getByRole("checkbox", { name: "intro.tex" }).click()
    expect(confirm("Restore intro.tex too").elements()).toHaveLength(0)
    await confirm("Leave introduction.tex as it is").click()
    await expect.element(dialog).not.toMatchTextContent(/in the way/)
  })

  test("a change of now that is mixed with others", async () => {
    open("blocked")
    await expect.poll(active).toContain("Revert")
    const revert = button("Revert").first()
    await expect.element(revert).toBeDisabled()
    await expect
      .element(revert)
      .toHaveAccessibleDescription("Mixed with other changes")
  })
})

describe("while other moments are on their way", () => {
  /** 48 to now is in view, and 24 to 31 was chosen. */
  function loading(more: Partial<HistoryScreenProps> = {}) {
    const props = ready({}, { from: 48, to: null })
    const status = props.status as Extract<
      HistoryScreenProps["status"],
      { type: "ready" }
    >
    const next = { ...status, range: { from: 24, to: 31 } }
    open("ready", { status: next, ...more })
  }

  test("what is done is done with what is in view", async () => {
    const onRevert = vi.fn()
    loading({ onRevert })
    await expect.poll(active).toContain("Aiko Tanaka · ")
    await expect
      .element(page.getByRole("region", { name: "Pages" }))
      .toMatchTextContent(/48 to now/)
    find("[data-active] [data-revert]")!.click()
    expect(onRevert).not.toHaveBeenCalled()
    await button("More for introduction.tex").click()
    await page.getByRole("menuitem", { name: "Open in the editor" }).click()
    expect(log).toHaveBeenCalledWith("open", "intro", 8)
    await button("More for introduction.tex").click()
    await page.getByRole("menuitem", { name: "Restore this file…" }).click()
    await expect
      .element(page.getByRole("dialog"))
      .toMatchTextContent(/Restore introduction\.tex to “Your last visit”/)
  })
})

test("a chosen change that is gone makes room for another", async () => {
  const weave = new Weave()
  open("ready", ready({}, undefined, weave))
  await expect.element(page.getByText("9 changes")).toBeVisible()
  const comparison = weave.compare(48, weave.latest)
  const { id } = comparison.files[0]!.changes[0]!
  expect(weave.revert(comparison, [id]).ok).toBe(true)
  open("ready", ready({}, undefined, weave))
  await expect.element(page.getByText("8 changes")).toBeVisible()
  await expect.poll(active).toContain("Tom Reyes")
})

describe("keys", () => {
  test("arrows pass the months of a filtered list", async () => {
    open()
    await button("More for results.tex").click()
    await page
      .getByRole("menuitem", { name: "Only times with this file" })
      .click()
    await expect.element(button(/^November/)).toBeDisabled()
    const rows = [
      ...document.querySelectorAll("[data-times] [data-row]:not(:disabled)"),
    ]
    await expect.poll(() => document.activeElement).toBe(rows[0])
    for (const row of rows.slice(1)) {
      await press("{ArrowDown}")
      expect(document.activeElement).toBe(row)
    }
  })
})

describe("whoever may only read", () => {
  test("sees no sittings, even if the history has them", async () => {
    open("ready", {
      ...ready({}, { from: 31, to: null }),
      access: "read",
    })
    await expect.poll(current).toContain("After first review")
    expect(box.textContent).not.toMatch(/Today|Aiko|Restore/)
    await button(/^From:/).click()
    expect(page.getByRole("menuitem").elements()).toHaveLength(2)
  })

  test("loses the rest when the role changes", async () => {
    const undo = vi.fn()
    const calls = { onRevert: () => ({ ok: true as const, undo }) }
    open("ready", calls)
    await button("Revert").first().click()
    await expect.poll(done).toContain("Reverted")
    await button("Restore project…").click()
    await expect.element(page.getByRole("dialog")).toBeVisible()

    open("ready", { ...calls, access: "read" })
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument()
    expect(log).toHaveBeenCalledWith("range", { from: 31, to: null })
    await expect.poll(current).toContain("After first review")
    expect(find("[data-undo]")).toBeNull()
    await press("{Control>}z{/Control}")
    expect(undo).not.toHaveBeenCalled()

    open("ready", calls)
    await expect.element(button("Restore project…")).toBeVisible()
    expect(find("[role=dialog]")).toBeNull()
  })
})

describe("choosing moments", () => {
  test("two versions with one name are both there", async () => {
    const error = quiet()
    const [first, second] = new Weave().versions
    open(
      "ready",
      ready({ versions: [first!, { ...second!, name: first!.name }] })
    )
    await button(/^From:/).click()
    await expect
      .poll(() => page.getByRole("menuitem", { name: /^Submitted/ }).elements())
      .toHaveLength(2)
    expect(error).not.toHaveBeenCalled()
    error.mockRestore()
  })

  test("from one version to another", async () => {
    open()
    await button(/^From:/).click()
    await page.getByRole("menuitem", { name: /^Submitted to JGR/ }).click()
    expect(log).toHaveBeenLastCalledWith("range", { from: 24, to: null })
    await popupsGone()
    await button(/^To:/).click()
    await page.getByRole("menuitem", { name: /^After first review/ }).click()
    expect(log).toHaveBeenLastCalledWith("range", { from: 24, to: 31 })
  })

  test("another day, from its start or up to its end", async () => {
    open()
    const pick = async (side: string, day: RegExp) => {
      await button(new RegExp(`^${side}:`)).click()
      await page.getByRole("menuitem", { name: "Another day…" }).click()
      await button(day).click()
      await popupsGone()
    }
    await pick("From", /December 22/)
    expect(log).toHaveBeenLastCalledWith("range", { from: 45, to: null })
    await pick("To", /December 23/)
    expect(log).toHaveBeenLastCalledWith("range", { from: 45, to: 47 })
    await expect.poll(hasFocus).toBe(true)
  })

  test("a day that a wrong clock put into the future", async () => {
    const weave = new Weave()
    const { sittings } = weave.view()
    const start = new Date(2027, 0, 2, 9).getTime()
    const last = { ...sittings.at(-1)!, start, end: start }
    open("ready", ready({ sittings: [...sittings.slice(0, -1), last] }))
    await expect.element(page.getByText("Sat 2 Jan")).toBeVisible()
    await button("Go to a day").click()
    await button(/next month/i).click()
    await expect.element(button(/January 2nd/)).toBeEnabled()
  })

  test("a filter by person and one by file of the same name", async () => {
    const error = quiet()
    open(
      "ready",
      ready({
        people: people.map((person) =>
          person.id === "tom" ? { ...person, name: "results.tex" } : person
        ),
      })
    )
    for (const role of [0, 1]) {
      await button("Filter", true).click()
      const choice = page.getByRole("menuitemradio", { name: "results.tex" })
      await choice.nth(role).click()
    }
    await expect
      .poll(() => button("Remove the filter results.tex").elements())
      .toHaveLength(2)
    expect(error).not.toHaveBeenCalled()
    error.mockRestore()
  })
})

test("the source and the pages scroll together", async () => {
  open()
  await expect.poll(active).toContain("Revert")
  const link = log.mock.calls.findLast(
    ([what]) => what === "source"
  )![1] as SourceLink
  const listener = vi.fn()
  const stop = link.onScroll(listener)
  const source = find("[data-source]")!
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

  link.scrollTo({ file: "results" as never, line: 18 })
  await settle()
  const line = find("[data-file=results] [data-line='18']")!
  const top = line.getBoundingClientRect().top
  expect(Math.abs(top - source.getBoundingClientRect().top - 37)).toBeLessThan(
    2
  )
  // It only follows, so it does not lead.
  expect(listener).not.toHaveBeenCalled()

  source.dispatchEvent(new WheelEvent("wheel", { bubbles: true }))
  source.scrollTop += 30
  await expect.poll(() => listener.mock.lastCall?.[0].file).toBe("results")
  expect(listener.mock.lastCall![0].line).toBeGreaterThanOrEqual(18)
  stop()
  listener.mockClear()
  source.scrollTop += 60
  await settle()
  expect(listener).not.toHaveBeenCalled()
})

describe("on a computer that draws late", () => {
  /** Draws what came near. */
  let draw: () => void
  beforeEach(() => {
    const Real = IntersectionObserver
    const isSlow = new Promise<void>((resolve) => (draw = resolve))
    vi.stubGlobal(
      "IntersectionObserver",
      class extends Real {
        constructor(
          callback: IntersectionObserverCallback,
          options?: IntersectionObserverInit
        ) {
          super(
            (entries, observer) =>
              void isSlow.then(() => callback(entries, observer)),
            options
          )
        }
      }
    )
  })
  afterEach(() => void vi.unstubAllGlobals())

  const line = "[data-file=results] [data-line='18']"
  const below = (selector: string) =>
    find(selector)!.getBoundingClientRect().top -
    find("[data-source]")!.getBoundingClientRect().top
  /** The pages ask for a line that is not drawn. */
  async function follow() {
    open()
    await expect.poll(active).toContain("Revert")
    const link = log.mock.calls.findLast(
      ([what]) => what === "source"
    )![1] as SourceLink
    expect(find(line)).toBeNull()
    link.scrollTo({ file: "results" as never, line: 18 })
  }

  test("the source finds the line", async () => {
    await follow()
    draw()
    await expect.poll(() => find(line)).not.toBeNull()
    await expect.poll(() => Math.abs(below(line) - 37)).toBeLessThan(2)
  })

  test("the source stays where people went meanwhile", async () => {
    await follow()
    const bar = "[data-file=results] [data-bar][data-active]"
    for (let i = 0; i < 13 && !find(bar); i++) {
      await press("j")
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    draw()
    await expect.poll(() => find(line)).not.toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 150))
    // It can be a row lower, so that no line above it is cut.
    expect(below(bar)).toBeGreaterThan(108)
    expect(below(bar)).toBeLessThan(140)
  })
})

describe("the button in the editor", () => {
  test("opens the history", async () => {
    open("button")
    await button(/: Tom Reyes and Aiko Tanaka changed this/).click()
    await expect.poll(current).toContain("Since your last visit")
  })
  test("says the names of many, also with spaces around them", async () => {
    const names = [" Ana Ruiz", "Tom Reyes ", "Ana Weber"]
    const onOpen = vi.fn()
    root.render(
      <HistoryButton
        changes={{
          people: names.map((name) => ({ id: name, name, color: 1 })),
          since: new Date(now - 60 * 60_000),
        }}
        onOpen={onOpen}
      />
    )
    const history = button(
      "Project history: Ana Ruiz, Tom and Ana Weber changed this since 13:20"
    )
    await history.click()
    expect(onOpen).toHaveBeenCalled()
  })
  test("has no dot if nobody changed anything", async () => {
    root.render(
      <HistoryButton
        changes={{ people: [], since: new Date(now) }}
        onOpen={() => {}}
      />
    )
    await expect.element(button("Project history")).toBeVisible()
    expect(find("[data-dot]")).toBeNull()
  })
})

describe("states", () => {
  test("viewers see tags, no names and no actions", async () => {
    open("viewer")
    await expect.poll(current).toContain("After first review")
    await expect.poll(() => find("[data-bar]")).not.toBeNull()
    expect(document.body.textContent).not.toMatch(/Aiko|Tom Reyes|Restore/)
    expect(find("[data-revert]")).toBeNull()
    // Their keys still go from one change to the next.
    await press("j")
    await expect.poll(said).toMatch(/^\S+\.\w+(: [A-Z][^:]*)? \(2 of \d+\)$/)
  })
  test("without anything new, the last visit is not offered", async () => {
    const { latest, lastVisit } = new Weave().view()
    const seen = { ...lastVisit!, seq: latest, changedBy: [] }
    open("ready", ready({ lastVisit: seen }, { from: 47, to: 48 }))
    await expect.element(button(/^Submitted to JGR/)).toBeVisible()
    await expect
      .element(button(/^Since your last visit/))
      .not.toBeInTheDocument()
    await button(/^From:/).click()
    await expect
      .element(page.getByRole("menuitem", { name: "Start of today" }))
      .toBeVisible()
    await expect
      .element(page.getByRole("menuitem", { name: /^Your last visit/ }))
      .not.toBeInTheDocument()
  })
  test("one person sees their avatar and no names", async () => {
    open("alone")
    await expect.poll(active).toMatch(/^IMToday, 08:50/)
    expect(document.body.textContent).not.toMatch(/Ines|You\b/)
    const avatars = (of: string) =>
      [...document.querySelectorAll(`${of} [data-slot=avatar]`)].map(
        (avatar) => avatar.textContent
      )
    expect(new Set(avatars("[data-times]"))).toEqual(new Set(["IM"]))
    expect(avatars("[data-bar][data-active]")).toEqual(["IM"])
  })
  test("a new project has no filters that lead nowhere", async () => {
    const { files, sittings } = new Weave().view()
    open(
      "ready",
      ready({
        files: files.slice(0, 1),
        sittings: sittings.slice(-1),
        people: [],
      })
    )
    await expect.element(button(/^Since your last visit/)).toBeVisible()
    for (const name of ["Filter", "Go to a day"])
      await expect.element(button(name)).not.toBeInTheDocument()
  })
  test("loading again after a failure", async () => {
    open("failed")
    await button("Try again").click()
    await expect.poll(active).toContain("Revert")
    await expect.poll(hasFocus).toBe(true)
  })
  test("without a connection nothing can be changed", async () => {
    open("cutOff")
    await expect.poll(active).toContain("Revert")
    await expect
      .element(page.getByText("Offline", { exact: true }))
      .toBeVisible()
    for (const name of ["Add tag", "Restore project…", "Revert"])
      await expect.element(button(name).first()).toBeDisabled()
    await button(/^Submitted to JGR/).click()
    await expect.poll(active).toContain("You · ")
  })
  test("two moments with the same text", async () => {
    open()
    await button("Add tag").click()
    await page.getByRole("textbox", { name: "Name" }).fill("Today")
    await press("{Enter}")
    await button(/^Today/).click()
    await expect
      .element(page.getByRole("status").getByText("No changes"))
      .toBeVisible()
    expect(hasFocus()).toBe(true)
  })
})

test("thousands of lines are only drawn where someone looks", async () => {
  open("long")
  await expect.poll(active).toContain("Revert")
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
    await expect.poll(active).toContain("Revert")
    expect(find("[data-times]")).toBeNull()
    await button(/^Your last visit → Now/).click()
    await button(/^Submitted to JGR/).click()
    await expect.poll(active).toContain("You · ")
    expect(find("[data-times]")).toBeNull()
    expect(document.documentElement.scrollWidth).toBe(390)
    await expect.poll(hasFocus).toBe(true)
  })
  test("Esc closes the changes, whatever the list shows", async () => {
    open()
    await button("History of this passage").first().click()
    await button(/^Tom.*12 May/).click()
    await expect.poll(active).toContain("Tom Reyes · 12 May")
    await press("{Escape}")
    expect(log).toHaveBeenCalledWith("close")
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
      // Half faded in, a text has too little contrast. A spinner never ends.
      await Promise.allSettled(
        document
          .getAnimations()
          .filter(({ effect }) => effect?.getTiming().iterations !== Infinity)
          .map(({ finished }) => finished)
      )
      expect(await commands.findProblems()).toEqual([])
    })
    test(`${theme}: all of a long comparison, and the dialog`, async () => {
      document.documentElement.classList.toggle("dark", theme === "dark")
      open()
      await button(/^Submitted to JGR/).click()
      await expect.poll(active).toContain("You · ")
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

describe("pages that do not build", () => {
  const show = (part: ReactNode) =>
    root.render(<TooltipProvider>{part}</TooltipProvider>)
  const error = { path: "main.tex", line: 3, message: "Missing $ inserted" }

  test("the search can be stopped, and its end is told", async () => {
    const onStop = vi.fn()
    const part = { moment: "Draft", reason: "errors" as const, onStop }
    show(<PagesDoNotBuild {...part} errors={[error]} isSearching />)
    await expect
      .element(page.getByText("main.tex, line 3: Missing $ inserted"))
      .toBeVisible()
    await button("Stop").click()
    expect(onStop).toHaveBeenCalledOnce()
    show(<PagesDoNotBuild {...part} errors={[error]} isSearching={false} />)
    await expect.poll(() => button("Stop").query()).toBeNull()
  })

  test("only the first errors are told, and whose pages these are", async () => {
    const errors = [error, error, error, error]
    show(<PagesInstead moment="Draft" instead="Second" errors={errors} />)
    await expect
      .element(page.getByText("These are the pages of “Second”"))
      .toBeVisible()
    await expect.element(page.getByText("and 2 more errors")).toBeVisible()
  })
})
