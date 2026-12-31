import type { FileId } from "@unitex/project-model"

import type { SourceLink, SourcePlace } from "./types.ts"

/** What is behind a `SourceLink`. The source is not always in view. */
export interface SourceLinkOwner {
  link: SourceLink
  /** Connects the box that scrolls. Returns what ends it. */
  attach(box: HTMLElement): () => void
  /** Something else was brought into view, so it stays there. */
  letGo(): void
  /** What was just brought into view is where it should be. */
  rest(): void
  /**
   * The card that the reader is at, and whether they are past it: its top is out
   * of view, or what was just reverted follows. Null without the source, or if
   * nobody scrolled since `rest` and that brought a card into view.
   */
  cardInView(): { change: string | null; isPast: boolean } | null
}

/** Knows which line of the source is where. */
export function makeSourceLink(): SourceLinkOwner {
  const listeners = new Set<(place: SourcePlace) => void>()
  let box: HTMLElement | null = null
  /** Only what someone scrolls leads. The other one follows it. */
  let isLeading = false
  let restAt: number | null = null
  /** Waits until the lines are drawn where it scrolled to. */
  const drawing = new MutationObserver(() => {
    const place = awaited
    stopWaiting()
    if (place) scrollTo(place)
  })
  let awaited: SourcePlace | null = null
  const stopWaiting = () => {
    awaited = null
    drawing.disconnect()
  }
  const scrollTo = (place: SourcePlace) => {
    stopWaiting()
    const section = box?.querySelector(
      `[data-file="${CSS.escape(place.file)}"]`
    )
    if (!box || !section) return
    isLeading = false
    const block = blockOf(section, place.line)
    box.scrollTop +=
      (block ? topOfLine(block, place.line) : rectOf(section).top) -
      rectOf(box).top -
      HEADER
    // Until then it is only about there.
    if (block && block.lines().length === 0) {
      awaited = place
      drawing.observe(block.element, { childList: true })
    }
  }
  return {
    link: {
      onScroll: (listener) => {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
      scrollTo,
    },
    letGo: stopWaiting,
    rest: () => {
      restAt = box?.scrollTop ?? null
    },
    cardInView: () => {
      if (!box || restAt === null) return null
      const top = rectOf(box).top
      const all = [
        ...box.querySelectorAll<HTMLElement>(
          "[data-bar][data-change], [data-done]"
        ),
      ]
      const isDone = ({ dataset }: HTMLElement) => dataset.done !== undefined
      const isResting = Math.abs(box.scrollTop - restAt) < 1
      const index = isResting
        ? all.findIndex(isDone)
        : all.findLastIndex(
            (card) => rectOf(card).top <= top + lookAt(box!) + LINE
          )
      if (isResting && index < 0) return null
      const here = all[index]
      const isAfter = here !== undefined && isDone(here)
      const card = isAfter ? all[index - 1] : here
      return {
        change: card?.dataset.change ?? null,
        isPast:
          card !== undefined && (isAfter || rectOf(card).top < top + HEADER),
      }
    },
    attach: (element) => {
      box = element
      // The first one is brought into view before this.
      restAt = element.scrollTop
      const lead = () => {
        isLeading = true
        stopWaiting()
      }
      const onScroll = () => {
        if (!isLeading || listeners.size === 0) return
        const place = placeAtTop(element)
        if (place) for (const listener of listeners) listener(place)
      }
      const starts = ["wheel", "pointerdown", "touchstart", "keydown"] as const
      for (const start of starts)
        element.addEventListener(start, lead, { passive: true })
      element.addEventListener("scroll", onScroll, { passive: true })
      return () => {
        box = null
        restAt = null
        stopWaiting()
        for (const start of starts) element.removeEventListener(start, lead)
        element.removeEventListener("scroll", onScroll)
      }
    },
  }
}

/** Heights in pixels of the name of a file, and of a row of its text. */
export const HEADER = 37
export const LINE = 21

/** How far below the top something is shown that people should look at. */
export const lookAt = (box: HTMLElement) =>
  Math.min(110, box.clientHeight * 0.25)

const rectOf = (element: Element) => element.getBoundingClientRect()
const lineOf = ({ dataset }: HTMLElement) => Number(dataset.line)

/** The blocks of lines in a file. Those far away have no lines in them. */
const blocksIn = (section: Element) =>
  [...section.querySelectorAll<HTMLElement>("[data-from]")].map((element) => ({
    element,
    from: Number(element.dataset.from),
    count: Number(element.dataset.lines),
    lines: () => [...element.querySelectorAll<HTMLElement>("[data-line]")],
  }))

type Block = ReturnType<typeof blocksIn>[number]

const blockOf = (section: Element, line: number) =>
  blocksIn(section).findLast(({ from }) => from <= line)

/** The place of a line, or of the nearest one before it that is in view. */
function topOfLine(block: Block, line: number): number {
  const drawn = block.lines().findLast((other) => lineOf(other) <= line)
  if (drawn) return rectOf(drawn).top
  const { top, height } = rectOf(block.element)
  return top + height * Math.min(1, (line - block.from) / block.count)
}

function placeAtTop(box: HTMLElement): SourcePlace | null {
  const top = rectOf(box).top + HEADER
  const isBelow = (element: Element) => rectOf(element).bottom > top
  const section = [...box.querySelectorAll<HTMLElement>("[data-file]")].find(
    isBelow
  )
  if (!section) return null
  const block = blocksIn(section).find(({ element }) => isBelow(element))
  const drawn = block?.lines().find(isBelow)
  return {
    file: section.dataset.file as FileId,
    line: drawn ? lineOf(drawn) : (block?.from ?? 1),
  }
}
