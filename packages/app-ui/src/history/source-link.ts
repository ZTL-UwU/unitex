import type { FileId } from "@unitex/project-model"

import type { SourceLink, SourcePlace } from "./types.ts"

/** What is behind a `SourceLink`. The source is not always in view. */
export interface SourceLinkOwner {
  link: SourceLink
  /** Connects the box that scrolls. Returns what ends it. */
  attach(box: HTMLElement): () => void
}

/** Knows which line of the source is where. */
export function makeSourceLink(): SourceLinkOwner {
  const listeners = new Set<(place: SourcePlace) => void>()
  let box: HTMLElement | null = null
  /** Only what someone scrolls leads. The other one follows it. */
  let isLeading = false
  return {
    link: {
      onScroll: (listener) => {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
      scrollTo: ({ file, line }) => {
        const section = box?.querySelector(`[data-file="${CSS.escape(file)}"]`)
        if (!box || !section) return
        isLeading = false
        box.scrollTop += topOfLine(section, line) - rectOf(box).top - HEADER
      },
    },
    attach: (element) => {
      box = element
      const lead = () => {
        isLeading = true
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
        for (const start of starts) element.removeEventListener(start, lead)
        element.removeEventListener("scroll", onScroll)
      }
    },
  }
}

/** Of the header of a file, which stays at the top. */
const HEADER = 37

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

/** The place of a line, or of the nearest one before it that is in view. */
function topOfLine(section: Element, line: number): number {
  const block = blocksIn(section).findLast(({ from }) => from <= line)
  if (!block) return rectOf(section).top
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
