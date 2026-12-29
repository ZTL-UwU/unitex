import * as Y from "yjs"

/** What the writer of the crash test does in its step `i`, from 1. */
export function edit(text: Y.Text, i: number) {
  text.insert(text.length, `${i} `)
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
  Array.from({ length: steps }, (_, i) => `${i + 1} `).join("")
