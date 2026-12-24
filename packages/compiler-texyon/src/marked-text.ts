/**
 * A file's text together with places where the engine's copy has one space
 * more. TeX drops spaces at the end of a line and before `\begin{document}`, so
 * no page changes. But the engine sees an edit, and typesets again from there.
 *
 * A space stays where it is while the user types, because taking it away would
 * be an edit too, perhaps far from the user's.
 */
export class MarkedText {
  #text: string
  /** Ascending offsets into the text. */
  #marks: number[] = []
  #marked: string | null = null

  constructor(text: string) {
    this.#text = text
  }

  get text() {
    return this.#text
  }

  /** What the engine gets. */
  get marked(): string {
    if (this.#marked === null) {
      let from = 0
      let marked = ""
      for (const mark of this.#marks) {
        marked += this.#text.slice(from, mark) + " "
        from = mark
      }
      this.#marked = marked + this.#text.slice(from)
    }
    return this.#marked
  }

  replace(text: string) {
    const before = this.#text
    if (text === before) return
    const shorter = Math.min(text.length, before.length)
    let start = 0
    while (start < shorter && text[start] === before[start]) start++
    let end = 0
    while (end < shorter - start && text.at(-1 - end) === before.at(-1 - end)) {
      end++
    }
    const added = text.length - before.length
    this.#marks = this.#marks.flatMap((mark) => {
      // One right where text was added stays behind it, at the end of the line.
      if (mark < start) return [mark]
      return mark >= before.length - end ? [mark + added] : []
    })
    this.#text = text
    this.#marked = null
  }

  /** Adds a space, or takes away the one that is there. */
  toggle(offset: number) {
    this.#marks = this.#marks.includes(offset)
      ? this.#marks.filter((mark) => mark !== offset)
      : [...this.#marks, offset].sort((a, b) => a - b)
    this.#marked = null
  }

  /** A line as the engine gets it, and which characters in it are ours. */
  line(line: number): { text: string; added: number[] } | null {
    const end = this.endOfLine(line)
    if (end === null) return null
    const start = this.#text.lastIndexOf("\n", end - 1) + 1
    let text = this.#text.slice(start, end)
    const added: number[] = []
    for (const mark of this.#marks) {
      if (mark < start || mark > end) continue
      const at = mark - start + added.length
      text = `${text.slice(0, at)} ${text.slice(at)}`
      added.push(at)
    }
    return { text, added }
  }

  /** Where a line ends, counted from 1. Null if there is no such line. */
  endOfLine(line: number): number | null {
    let start = 0
    for (let i = 1; i < line; i++) {
      start = this.#text.indexOf("\n", start) + 1
      if (start === 0) return null
    }
    const end = this.#text.indexOf("\n", start)
    const offset = end === -1 ? this.#text.length : end
    return this.#text[offset - 1] === "\r" ? offset - 1 : offset
  }
}
