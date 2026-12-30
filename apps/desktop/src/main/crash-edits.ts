import * as Y from "yjs"

/** Comes in each step and goes in the next, so that folding is worth it. */
const passage = " passage".repeat(8)

/** What the writer of the crash test does in its step `i`, from 1. */
export function edit(text: Y.Text, i: number) {
  if (i > 1) text.delete(text.length - passage.length, passage.length)
  text.insert(text.length, `${i} ${passage}`)
  if (i % 3 === 0) text.delete(0, 1)
}

/** The text after so many steps. */
export function textAfter(steps: number): string {
  const text = new Y.Doc().getText()
  for (let i = 1; i <= steps; i++) edit(text, i)
  return text.toString()
}

/** All that was ever in it. */
export const writtenAfter = (steps: number) =>
  Array.from({ length: steps }, (_, i) => `${i + 1} ${passage}`).join("")
