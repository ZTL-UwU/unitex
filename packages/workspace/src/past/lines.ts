import type {
  PageBox,
  PageLocation,
  SourceLocation,
} from "@unitex/compiler-api"
import type { PageText } from "@unitex/preview"
import type { FileId, ProjectPath } from "@unitex/project-model"

import {
  type Language,
  matchWords,
  printed,
  tokensOf,
  visible,
  wordsOf,
} from "./words.ts"

/** What a line of the source became. */
export interface LinePlace {
  /** All of it, or the rows on the page that it is in. */
  boxes: readonly PageBox[]
  /** Words of which it is known. `start` and `end` count from 0 in the line. */
  words: readonly {
    start: number
    end: number
    /** Its number on the pages, so that neighbours can be told. */
    at: number
    boxes: readonly PageBox[]
  }[]
  /** The line with spaces in place of what leaves nothing on a page. */
  visible: string
  /** Pictures that it shows, as they are written there. */
  pictures: readonly string[]
}
/** By file, and by line from 1. Lines that are on no page are missing. */
export type PageLines = ReadonlyMap<FileId, ReadonlyMap<number, LinePlace>>

export interface SourceFile {
  id: FileId
  path: ProjectPath
  text: string
}
/** The engine's own answers. They can be of a place nearby. */
export interface EngineJumps {
  sourceToPage(location: SourceLocation): Promise<PageBox[]>
  pageToSource(location: PageLocation): Promise<SourceLocation | null>
}

const readable = {
  latex: /\.(tex|ltx|latex|tikz|pgf)$/i,
  typst: /\.typ$/i,
}
const pictureOf = /\\includegraphics\*?(?:\[[^\]\n]*\])?\{([^}\n]*)\}/g

/** Lines asked for at the same time. */
const batch = 64
/** Over this, a document takes too long. Its marks may then lack some lines. */
const maxLines = 20_000

/**
 * Finds every line of a built state on its pages. Null if `isCurrent` says that
 * nobody waits for it any more.
 *
 * LaTeX's engines know which line each place on a page is from. They answer with
 * something close if they do not know, so each answer is asked back. Typst's do
 * not tell, so there it is only the words.
 */
export async function findLines({
  language,
  main,
  files,
  texts,
  jumps,
  isCurrent,
}: {
  language: Language
  main: ProjectPath
  files: readonly SourceFile[]
  texts: readonly PageText[]
  /** Null if the engine has none, as with Typst. */
  jumps: EngineJumps | null
  isCurrent: () => boolean
}): Promise<PageLines | null> {
  const sources = files.filter(({ path }) => readable[language].test(path))
  const words = wordsOf(texts)
  const tokens = sources.flatMap((file) =>
    tokensOf(file.text, language).map((token) => ({ ...token, file }))
  )
  const found = matchWords(
    tokens.map(({ text }) => text),
    words.map(({ text }) => text)
  )
  const wordsIn = new Map<string, LinePlace["words"][number][]>()
  for (const [i, { file, line, start, end }] of tokens.entries()) {
    const at = found[i]!
    if (at < 0) continue
    const key = `${file.id} ${line}`
    const list = wordsIn.get(key) ?? []
    list.push({ start, end, at, boxes: words[at]!.boxes })
    wordsIn.set(key, list)
  }

  const result = new Map<FileId, Map<number, LinePlace>>()
  const add = (file: FileId, line: number, place: LinePlace) => {
    if (place.boxes.length === 0) return
    const lines = result.get(file) ?? new Map<number, LinePlace>()
    result.set(file, lines.set(line, place))
  }
  if (language === "typst" || !jumps) {
    // Without the engine, words in LaTeX could be from anywhere.
    if (language === "typst") {
      for (const { id, text } of sources) {
        for (const [line, seen] of visible(text, language)
          .split("\n")
          .entries()) {
          const own = wordsIn.get(`${id} ${line + 1}`) ?? []
          const boxes = joined(own.map(({ at, boxes }) => ({ at, boxes })))
          add(id, line + 1, {
            boxes,
            words: own,
            visible: seen,
            pictures: [],
          })
        }
      }
    }
    return result
  }

  const wanted = sources
    .flatMap((file) => linesOf(file, main))
    .slice(0, maxLines)
  for (let i = 0; i < wanted.length; i += batch) {
    if (!isCurrent()) return null
    await Promise.all(
      wanted.slice(i, i + batch).map(async (one) => {
        const { file, line, visible, pictures } = one
        const { id, path } = file
        const answer = await jumps.sourceToPage({ path, line })
        const boxes = await confirmed(answer, { path, line }, jumps)
        const own = (wordsIn.get(`${id} ${line}`) ?? []).filter((word) =>
          word.boxes.every((box) => boxes.some((other) => isIn(box, other)))
        )
        add(id, line, { boxes, words: own, visible, pictures })
      })
    )
  }
  return isCurrent() ? result : null
}

/** The lines that can have something on a page. */
function linesOf(file: SourceFile, main: ProjectPath) {
  const text = printed(file.text, "latex").split("\n")
  const raw = file.text.split("\n")
  const seen = visible(file.text, "latex").split("\n")
  const begin = raw.findIndex((line) =>
    /^[^%]*\\begin\s*\{document\}/.test(line)
  )
  const first = file.path === main ? begin : -1
  return raw.flatMap((line, i) => {
    if (i <= first || /^\s*(%|$)/.test(line)) return []
    const pictures = Array.from(line.matchAll(pictureOf), ([, name]) => name!)
    if (pictures.length === 0 && !/[\p{L}\p{N}]/u.test(text[i]!)) return []
    return [{ file, line: i + 1, visible: seen[i]!, pictures }]
  })
}

/** An engine gives at most a few rows for a line that is not a paragraph. */
const maxBoxes = 40
const step = 24

/** The parts of the boxes that lead back to this line. */
async function confirmed(
  boxes: readonly PageBox[],
  { path, line }: SourceLocation,
  { pageToSource }: EngineJumps
): Promise<PageBox[]> {
  const parts = await Promise.all(
    boxes.slice(0, maxBoxes).map(async (box) => {
      const { page, width, height } = box
      const count = Math.min(Math.max(Math.ceil(width / step), 1), 24)
      const part = width / count
      const answers = await Promise.all(
        Array.from({ length: count }, (_, i) =>
          pageToSource({
            page,
            x: box.x + (i + 0.5) * part,
            y: box.y + height / 2,
          })
        )
      )
      const isOwn = answers.map(
        (answer) => answer?.path === path && answer.line === line
      )
      const first = isOwn.indexOf(true)
      if (first < 0) return []
      const last = isOwn.lastIndexOf(true)
      const x = box.x + first * part
      return [{ ...box, x, width: (last - first + 1) * part }]
    })
  )
  return parts.flat()
}

const isIn = (box: PageBox, other: PageBox) => {
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  return (
    box.page === other.page &&
    // The confirmed part is only as exact as its steps.
    x >= other.x - step &&
    x <= other.x + other.width + step &&
    y >= other.y - 2 &&
    y <= other.y + other.height + 2
  )
}

export const onOneRow = (a: PageBox, b: PageBox) =>
  a.page === b.page &&
  Math.abs(a.y + a.height / 2 - b.y - b.height / 2) <
    0.5 * Math.min(a.height, b.height)

/** Words between two others that belong to neither, such as a reference. */
const maxGap = 6

/** One box for the words that follow each other on a row. */
export function joined(
  words: readonly { at: number; boxes: readonly PageBox[] }[],
  gap = maxGap
): PageBox[] {
  const boxes: PageBox[] = []
  let before = -Infinity
  for (const word of [...words].sort((a, b) => a.at - b.at)) {
    for (const [i, box] of word.boxes.entries()) {
      const last = boxes.at(-1)
      const isNext = i > 0 || word.at - before <= gap + 1
      if (last && isNext && onOneRow(last, box) && box.x >= last.x) {
        const y = Math.min(last.y, box.y)
        const right = Math.max(last.x + last.width, box.x + box.width)
        const bottom = Math.max(last.y + last.height, box.y + box.height)
        boxes[boxes.length - 1] = {
          ...last,
          y,
          width: right - last.x,
          height: bottom - y,
        }
      } else boxes.push(box)
    }
    before = word.at
  }
  return boxes
}
