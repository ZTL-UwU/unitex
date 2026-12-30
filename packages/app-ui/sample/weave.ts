import type {
  Author,
  Change,
  ChangeKind,
  Comparison,
  DeletedPassage,
  DiffRow,
  FileComparison,
  MissingFile,
  Moment,
  Piece,
  Place,
  RestoreStep,
  SearchResult,
  Sitting,
  Wording,
} from "@unitex/history"
import type {
  BlobReference,
  FileId,
  NamedVersion,
  ProjectPath,
} from "@unitex/project-model"

import type { HistoryData, HistoryPerson } from "../src/index.ts"
import * as data from "./data.ts"

/**
 * A small stand-in for `@unitex/history`, only for the sample and the tests.
 * It works on the weave of `data.ts` and not on Yjs.
 */

export const people: readonly HistoryPerson[] = [
  { id: "ines", name: "Ines Moreau", color: 1 },
  { id: "tom", name: "Tom Reyes", color: 2 },
  { id: "aiko", name: "Aiko Tanaka", color: 3 },
]
export const me = "ines"
const byInitial = { I: "ines", T: "tom", A: "aiko" } as const

/** In which sittings a piece was there: from, up to, who wrote, who deleted. */
type Span = [from: number, to: number, came: Author, went: Author]
interface Token {
  id: number
  text: string
  spans: Span[]
  move?: string
}
interface File {
  id: FileId
  names: [number, string][]
  renamedBy: Record<number, Author>
  born: number
  /** In which sittings it was gone. */
  gone: Span[]
  tokens: Token[]
  pictures: [number, string, Author][] | null
}
interface Unit {
  token: Token
  text: string
  before: boolean
  after: boolean
}
interface Row {
  kind: DiffRow["kind"]
  units: Unit[]
  /** All of a stretch whose line breaks changed. */
  source?: Unit[]
  change?: Draft
}
interface Draft {
  key: string
  rows: Row[]
  authors: Set<Author>
  place: string
}

const tokenize = (text: string) =>
  text.match(/\n|[^\S\n]+|\\?[A-Za-z0-9]+|[^A-Za-z0-9\s]/g) ?? []
const isWord = (text: string) => text.trim() !== ""
const countWords = (text: string) =>
  (text.match(/[A-Za-z0-9]{2,}/g) ?? []).length
const visible = ({ spans }: Token, s: number) =>
  spans.some(([from, to]) => from <= s && s < to)
const exists = (file: File, s: number) =>
  s >= file.born && !file.gone.some(([from, to]) => from <= s && s < to)
const pathAt = (file: File, s: number) =>
  (file.names.findLast(([at]) => at <= s) ?? file.names[0]!)[1] as ProjectPath
const pictureAt = (file: File, s: number) =>
  file.pictures?.findLast(([at]) => at <= s) ?? null
const textAt = (file: File, s: number) =>
  file.tokens
    .filter((token) => visible(token, s))
    .map(({ text }) => text)
    .join("")
const isDifferent = ({ before, after }: Unit) => before !== after
const squeeze = (text: string) => text.replace(/\s+/g, " ").trim()

export interface WeaveOptions {
  /** Only one person ever wrote. */
  isAlone?: boolean
  /** With a file of thousands of lines. */
  isLong?: boolean
  /** A new file has the old name of another, and a change cannot be undone. */
  isBlocked?: boolean
  /** The history has a gap before this moment. */
  completeSince?: Moment
}

const newIntro: data.SampleFile = {
  id: "new-intro",
  names: [[51, "intro.tex"]],
  text: "«51T»% Ideas for the introduction\n",
}

function longFile(): data.SampleFile {
  const text = Array.from({ length: 6000 }, (_, i) => {
    const line = `Cast ${i + 1} went down to ${8 + (i % 17)} metres`
    if (i % 400 === 0) return `«30T»\\section{Casts from ${i + 1}}\n`
    if (i % 25 === 7) return `«30T»${line}«51A» in the wake of the boat«30T».\n`
    if (i % 25 === 9) return `«30T-50T»${line}.\n«50T»${line}, and up again.\n`
    return `«30T»${line}, at a fall speed of 0.${60 + (i % 9)} m/s.\n`
  })
  return {
    id: "casts",
    names: [[30, "appendix/casts.tex"]],
    text: text.join(""),
  }
}

/** In reading order. */
const order =
  "main intro methods stations results salinity discussion refs sty cover"

export class Weave {
  latest = data.sittings.length
  sittings = data.sittings.map(([start, minutes]) => ({
    start,
    end: start + minutes * 60_000,
  }))
  versions: NamedVersion[] = data.versions.map(
    ({ at, name, when, by }, index) => ({
      id: `version-${index}` as NamedVersion["id"],
      seq: at,
      name,
      createdAt: when,
      createdBy: byInitial[by],
    })
  )
  private files: File[]
  private nextId = 0
  private undone: (() => void)[] | null = null
  /** Answers until something changes. */
  private memory = new Map<string, unknown>()

  private options: WeaveOptions

  constructor(options: WeaveOptions = {}) {
    this.options = options
    const files = data.files.map((file) => this.read(file))
    this.files = order
      .split(" ")
      .map((id) => files.find((file) => file.id === id)!)
    if (options.isBlocked) this.files.push(this.read(newIntro))
    if (options.isLong) this.files.push(this.read(longFile()))
  }
  private authorOf = (initial: string) =>
    this.options.isAlone ? me : byInitial[initial as data.Initial]

  private read(file: data.SampleFile): File {
    const tokens: Token[] = []
    for (const part of (file.text ?? "").split("«").slice(1)) {
      const [, from, came, to, went, move, text] = part.match(
        /^(\d+)([ITA])(?:-(\d+)([ITA]))?(?:~(\w+))?»([^]*)$/
      )!
      for (const word of tokenize(text!)) {
        const span: Span = [
          Number(from),
          to ? Number(to) : Infinity,
          this.authorOf(came!),
          went ? this.authorOf(went) : null,
        ]
        tokens.push({ id: ++this.nextId, text: word, spans: [span], move })
      }
    }
    return {
      id: file.id as FileId,
      names: file.names,
      renamedBy: Object.fromEntries(
        Object.entries(file.renamedBy ?? {}).map(([at, by]) => [
          at,
          this.authorOf(by),
        ])
      ),
      born: file.names[0]![0],
      gone: file.gone
        ? [[file.gone[0], Infinity, null, this.authorOf(file.gone[1])]]
        : [],
      tokens,
      pictures:
        file.pictures?.map(([at, name, by]) => [at, name, this.authorOf(by)]) ??
        null,
    }
  }

  private remember<T>(key: string, make: () => T): T {
    if (!this.memory.has(key)) this.memory.set(key, make())
    return this.memory.get(key) as T
  }
  private startOf = (s: number) => this.sittings[s - 1]?.start ?? data.now
  private endOf = (s: number) => this.sittings[s - 1]?.end ?? data.now
  private find = (id: FileId) => this.files.find((file) => file.id === id)!

  compare = (from: Moment, to: Moment): Comparison =>
    this.remember(`compare ${from} ${to}`, () => {
      const files = this.files.flatMap((file) => {
        const compared = this.compareFile(file, from, to)
        return compared && compared.changes.length > 0 ? compared : []
      })
      const ends = new Map<string, Change[]>()
      for (const { file, change, move } of files.flatMap((file) =>
        file.moves.map((move) => ({ file, ...move }))
      )) {
        void file
        ends.set(move, [...(ends.get(move) ?? []), change])
      }
      for (const [a, b] of ends.values()) {
        if (!a || !b) continue
        a.twin = b.id
        b.twin = a.id
      }
      return {
        from,
        to,
        files: files.map(({ moves: _, ...file }): FileComparison => file),
      }
    })

  private compareFile(file: File, a: number, b: number) {
    const was = exists(file, a)
    const is = exists(file, b)
    if (!was && !is) return null
    const id = file.id
    const changes: Change[] = []
    const moves: { change: Change; move: string }[] = []
    const ofFile = (kind: ChangeKind, by: Author, at: number, place: Place) => {
      const change: Change = {
        id: `${id}:${kind}`,
        file: id,
        kind,
        authors: [by],
        start: this.startOf(at),
        end: this.startOf(at),
        place,
        added: "",
        removed: "",
        twin: null,
        was: kind === "renamed" ? pathAt(file, a) : null,
        revert: this.canRevertFile(file, kind, a),
      }
      changes.push(change)
      return change.id
    }
    const path = pathAt(file, is ? b : a)
    const picture = (s: number) =>
      exists(file, s) ? toBlob(pictureAt(file, s)?.[1]) : null
    const result = {
      id,
      path,
      was: null as ProjectPath | null,
      status: "changed" as FileComparison["status"],
      rows: null as DiffRow[] | null,
      before: picture(a),
      after: picture(b),
      changes,
      moves,
    }
    if (!was || !is) {
      const kind = is ? "new-file" : "deleted-file"
      result.status = is ? "new" : "deleted"
      const gone = file.gone.find(([from, to]) => from <= b && b < to)
      const change = is
        ? ofFile(
            kind,
            file.tokens[0]?.spans[0]?.[2] ?? file.pictures?.[0]?.[2] ?? null,
            file.born,
            { type: "added", path }
          )
        : ofFile(kind, gone?.[3] ?? null, gone?.[0] ?? this.latest, {
            type: "deleted",
            path,
          })
      if (!file.pictures) {
        const lines = textAt(file, is ? b : a)
          .replace(/\n$/, "")
          .split("\n")
        result.rows = lines.map((text, index) => ({
          kind: is ? "added" : "removed",
          line: is ? index + 1 : null,
          lineBefore: is ? null : index + 1,
          pieces: [{ text, state: is ? "added" : "removed" }],
          change,
        }))
      }
      return result
    }
    if (pathAt(file, a) !== path) {
      result.was = pathAt(file, a)
      const [at] = file.names.findLast(([at]) => at <= b)!
      ofFile("renamed", file.renamedBy[at] ?? me, at, {
        type: "renamed",
        path,
        was: result.was,
      })
    }
    if (file.pictures) {
      const now = pictureAt(file, b)!
      if (pictureAt(file, a)![1] !== now[1])
        ofFile("picture", now[2], now[0], { type: "picture", path })
      return result
    }

    const units = file.tokens.flatMap((token): Unit[] => {
      const before = visible(token, a)
      const after = visible(token, b)
      return before || after ? [{ token, text: token.text, before, after }] : []
    })
    const rows = chunks(units).flatMap(rowsOf)
    const drafts = this.gather(rows, a, b, path)
    const ids = new Map<Draft, string>()
    for (const draft of drafts) {
      const all = draft.rows.flatMap(({ units, source }) => source ?? units)
      const changed = [
        ...new Map(
          all.filter(isDifferent).map((unit) => [unit.token, unit])
        ).values(),
      ]
      const events = changed.map((unit) => eventOf(unit, a, b)?.at ?? 0)
      const added = quote(changed.filter(({ after }) => after))
      const removed = quote(changed.filter(({ after }) => !after))
      const move = changed.find(({ token }) => token.move)?.token.move
      const change: Change = {
        id: `${id}:${changed[0]!.token.id}`,
        file: id,
        kind: draft.rows.every(({ kind }) => kind === "reflowed")
          ? "reflowed"
          : move
            ? added
              ? "moved-here"
              : "moved-away"
            : !removed
              ? changed.every(({ token }) => token.spans.length > 1)
                ? "returned"
                : "added"
              : added
                ? "reworded"
                : "removed",
        authors: [...draft.authors],
        start: this.startOf(Math.min(...events)),
        end: this.startOf(Math.max(...events)),
        place: draft.place
          ? { type: "heading", text: draft.place }
          : { type: "file", path },
        added,
        removed,
        twin: null,
        was: null,
        revert: this.canRevert(
          file,
          changed.map(({ token }) => token),
          a,
          b
        ),
      }
      changes.push(change)
      if (move) moves.push({ change, move })
      ids.set(draft, change.id)
    }
    result.rows = numbered(rows, ids)
    return result
  }

  /** Neighbouring rows by the same people are one change. */
  private gather(rows: Row[], a: number, b: number, path: string): Draft[] {
    const drafts: Draft[] = []
    let last: (Draft & { at: number; isBlank: boolean }) | null = null
    for (const row of rows) {
      if (row.kind === "same") {
        last = null
        continue
      }
      const changed = (row.source ?? row.units).filter(isDifferent)
      const isBlank = !row.units.some(({ text }) => isWord(text))
      const authors = authorsOf(changed, a, b)
      const at = Math.max(
        0,
        ...changed.map((unit) => eventOf(unit, a, b)?.at ?? 0)
      )
      const move = row.units.find(({ token }) => token.move)?.token.move ?? ""
      const key = [...authors, row.kind === "reflowed", move].join()
      if (
        last &&
        (isBlank || (last.key === key && !(last.isBlank && last.at !== at)))
      ) {
        last.rows.push(row)
      } else {
        last = { key, at, isBlank, rows: [row], authors, place: "" }
        drafts.push(last)
      }
      last.isBlank = isBlank
      row.change = last
    }
    let place = ""
    for (const row of rows) {
      const line = row.units.map(({ text }) => text).join("")
      const heading = /\\(?:sub)*section\{([^}]*)\}/.exec(line)?.[1]
      if (heading && row.kind !== "removed") place = heading
      if (line.startsWith("\\begin{abstract")) place = "Abstract"
      if (line.startsWith("\\end{abstract")) place = ""
      if (row.change) row.change.place ||= place || path.split("/").at(-1)!
    }
    const isReal = (draft: Draft) =>
      draft.rows.some(
        ({ kind, units }) =>
          kind === "reflowed" ||
          units.some((unit) => isDifferent(unit) && isWord(unit.text))
      )
    for (const draft of drafts)
      if (!isReal(draft)) for (const row of draft.rows) row.change = undefined
    return drafts.filter(isReal)
  }

  private canRevert(
    file: File,
    tokens: Token[],
    a: number,
    b: number
  ): Change["revert"] {
    const s = this.latest
    if (!exists(file, s)) return "file-gone"
    if (this.options.isBlocked && b === s && file.id === "intro")
      return "changed-since"
    if (tokens.every((token) => visible(token, a) === visible(token, s)))
      return tokens.some((token) => visible(token, a)) ? "done" : "gone"
    const isOverwritten = tokens.some(
      (token) => visible(token, b) && !visible(token, s)
    )
    return b < s && isOverwritten && tokens.some((t) => visible(t, a))
      ? "changed-since"
      : "possible"
  }
  private canRevertFile(
    file: File,
    kind: ChangeKind,
    a: number
  ): Change["revert"] {
    const s = this.latest
    const isThere = exists(file, s)
    if (kind === "new-file") return isThere ? "possible" : "gone"
    if (kind === "deleted-file") return isThere ? "done" : "possible"
    if (!isThere) return "file-gone"
    const isBack =
      kind === "renamed"
        ? pathAt(file, s) === pathAt(file, a)
        : pictureAt(file, s)?.[1] === pictureAt(file, a)?.[1]
    return isBack ? "done" : "possible"
  }

  listSittings = (): readonly Sitting[] =>
    this.remember("sittings", () =>
      this.sittings.flatMap(({ start, end }, index): Sitting[] => {
        const to = index + 1
        const { files } = this.compare(to - 1, to)
        const amounts = new Map<string, { place: Place; amount: number }>()
        const authors = new Map<Author, number>()
        for (const change of files.flatMap(({ changes }) => changes)) {
          const amount =
            change.kind === "new-file" || change.kind === "picture"
              ? 60
              : countWords(change.added) + countWords(change.removed) + 4
          const key = JSON.stringify(change.place)
          const known = amounts.get(key)?.amount ?? 0
          amounts.set(key, { place: change.place, amount: known + amount })
          for (const author of change.authors)
            authors.set(author, (authors.get(author) ?? 0) + amount)
        }
        const places = [...amounts.values()].sort((x, y) => y.amount - x.amount)
        const changes = files.flatMap(({ changes }) => changes)
        if (!places[0] && to === this.latest) return []
        return [
          {
            from: to - 1,
            to,
            start,
            end,
            authors: [...authors].sort((x, y) => y[1] - x[1]).map(([a]) => a),
            files: files.map(({ id }) => id),
            title: places[0]
              ? {
                  place: places[0].place,
                  others: places.length - 1,
                  onlyDeleted: changes.every(({ kind }) => kind === "removed"),
                }
              : null,
          },
        ]
      })
    )

  deletedPassages = (): readonly DeletedPassage[] =>
    this.remember("deleted", () => {
      const found: DeletedPassage[] = []
      for (const file of this.files) {
        const path = pathAt(file, this.latest)
        const gone = file.gone.find(([, to]) => to === Infinity)
        if (gone && !file.pictures) {
          found.push({
            id: `file:${file.id}`,
            file: file.id,
            path,
            text: textAt(file, gone[0] - 1),
            sitting: gone[0],
            change: `${file.id}:deleted-file`,
            at: this.startOf(gone[0]),
            author: gone[3],
            wholeFile: true,
            replaced: false,
          })
          continue
        }
        let run: { tokens: Token[]; at: number; by: Author } | null = null
        let before = 0
        const close = (next: number) => {
          if (!run) return
          const text = run.tokens.map(({ text }) => text).join("")
          const { at, by, tokens } = run
          run = null
          if (countWords(text) < 6) return
          const inComparison = this.compare(at - 1, this.latest)
            .files.find(({ id }) => id === file.id)
            ?.changes.find(({ removed }) => removed.includes(squeeze(text)))
          found.push({
            id: String(tokens[0]!.id),
            file: file.id,
            path,
            text: text.trim(),
            sitting: at,
            change: inComparison?.id ?? "",
            at: this.startOf(at),
            author: by,
            wholeFile: false,
            replaced: before === at || next === at,
          })
        }
        for (const token of file.tokens) {
          const [from, to, , went] = token.spans.at(-1) ?? [0, 0, null, null]
          if (visible(token, this.latest) || token.move) {
            if (!isWord(token.text)) continue
            close(from)
            before = from
            continue
          }
          const current = run as { at: number; by: Author } | null
          if (current && (current.at !== to || current.by !== went)) close(0)
          run ??= { tokens: [], at: to, by: went }
          run.tokens.push(token)
        }
        close(0)
      }
      return found.sort((x, y) => y.at - x.at)
    })

  search = (query: string): SearchResult =>
    this.remember(`search ${query}`, () => {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean)
      const isFound = (text: string) =>
        words.every((word) => text.toLowerCase().includes(word))
      const added: SearchResult["added"] = []
      const sittings: Moment[] = []
      for (const sitting of this.listSittings().toReversed()) {
        const { place } = sitting.title ?? {}
        if (place?.type === "heading" && isFound(place.text))
          sittings.push(sitting.to)
        for (const { id, path, changes } of this.compare(
          sitting.from,
          sitting.to
        ).files) {
          for (const change of changes) {
            if (!change.added || !isFound(change.added)) continue
            added.push({
              sitting: sitting.to,
              change: change.id,
              at: sitting.start,
              authors: change.authors,
              file: id,
              path,
              text: change.added,
            })
          }
        }
      }
      const deleted = this.deletedPassages().filter(({ text }) => isFound(text))
      return { deleted, added, sittings }
    })

  wordings = (comparison: Comparison, change: string): Wording[] => {
    const { from, to } = comparison
    const file = comparison.files.find(({ changes }) =>
      changes.some(({ id }) => id === change)
    )
    if (!file) return []
    const { tokens } = this.find(file.id)
    const lines = file.rows?.filter((row) => row.change === change) ?? []
    // The paragraph around the first of them.
    const first = tokens.findIndex(({ id }) => `${file.id}:${id}` === change)
    if (first < 0 || lines.length === 0) return []
    const isBreak = (index: number) =>
      tokens[index]?.text === "\n" && tokens[index + 1]?.text === "\n"
    let start = first
    while (start > 0 && !isBreak(start - 1)) start--
    let end = first
    while (end < tokens.length && !isBreak(end)) end++
    const passage = tokens
      .slice(start, end)
      .filter((token) => visible(token, from) || visible(token, to))
    const moments = new Set(
      passage.flatMap(({ spans }) =>
        spans.flatMap(([from, to]) => (to === Infinity ? [from] : [from, to]))
      )
    )
    // Without those that only changed spaces.
    const wordings = [...moments]
      .filter((s) =>
        passage.some(
          (token) =>
            isWord(token.text) && visible(token, s - 1) !== visible(token, s)
        )
      )
      .sort((x, y) => y - x)
    return wordings.map((s, index): Wording => {
      const units = passage.flatMap((token): Unit[] => {
        const before = visible(token, s - 1)
        const after = visible(token, s)
        return before || after
          ? [{ token, text: token.text, before, after }]
          : []
      })
      const changed = new Set(
        units.filter(isDifferent).map(({ token }) => `${file.id}:${token.id}`)
      )
      return {
        sitting: s,
        change:
          this.compare(s - 1, s)
            .files.flatMap(({ changes }) => changes)
            .find(({ id }) => changed.has(id))?.id ?? null,
        at: this.startOf(s),
        authors: [...authorsOf(units.filter(isDifferent), s - 1, s)],
        pieces: piecesOf(units),
        isFirst: index === wordings.length - 1,
      }
    })
  }

  restorePlan = (moment: Moment): RestoreStep[] =>
    this.remember(`plan ${moment}`, () =>
      this.compare(moment, this.latest).files.map((file) => {
        const { changes, id, path, was, status } = file
        const words = (side: "added" | "removed") =>
          changes
            .filter(({ kind }) => kind !== "reflowed")
            .reduce((sum, change) => sum + countWords(change[side]), 0)
        const target = was ?? path
        return {
          file: id,
          path,
          inTheWay:
            status === "new"
              ? []
              : this.files
                  .filter(
                    (other) =>
                      other !== this.find(id) &&
                      exists(other, this.latest) &&
                      pathAt(other, this.latest) === target
                  )
                  .map(({ id }) => id),
          effect:
            status === "new"
              ? "goes-away"
              : status === "deleted"
                ? "comes-back"
                : "changes",
          willBe: was,
          picture: changes.some(({ kind }) => kind === "picture"),
          wordsBack: words("removed"),
          wordsGone: words("added"),
        }
      })
    )

  missingAfter = (
    moment: Moment,
    picked: ReadonlySet<FileId>
  ): MissingFile[] => {
    const at = (file: File) => (picked.has(file.id) ? moment : this.latest)
    const there = this.files.filter((file) => exists(file, at(file)))
    const paths = new Set(there.map((file) => pathAt(file, at(file))))
    return there.flatMap((file) => {
      const text = textAt(file, at(file))
      const asked = text.matchAll(
        /\\(input|includegraphics)(?:\[[^\]]*\])?\{([^}]*)\}/g
      )
      return [...asked].flatMap(([, command, name]): MissingFile[] => {
        const path = (command === "input" ? `${name}.tex` : name) as ProjectPath
        if (paths.has(path)) return []
        const lost = this.files.find(({ names }) =>
          names.some(([, name]) => name === path)
        )
        return [
          {
            by: pathAt(file, at(file)),
            path,
            now: lost && exists(lost, at(lost)) ? pathAt(lost, at(lost)) : null,
            fix: [file, ...(lost ? [lost] : [])]
              .map(({ id }) => id)
              .filter((id) => !picked.has(id)),
          },
        ]
      })
    })
  }

  // Edits. All of them are in the present sitting.

  /** Returns what undoes it. */
  private edit(run: () => void): () => void {
    const undone: (() => void)[] = (this.undone = [])
    run()
    this.undone = null
    this.memory.clear()
    return () => {
      for (const undo of undone.toReversed()) undo()
      this.memory.clear()
    }
  }
  private put(token: Token, isThere: boolean, by: Author) {
    if (visible(token, this.latest) === isThere) return
    const { spans } = token
    this.undone!.push(() => (token.spans = spans))
    const s = this.latest
    const last = spans.at(-1)
    if (isThere) {
      token.spans =
        last?.[1] === s
          ? [...spans.slice(0, -1), [last[0], Infinity, last[2], null]]
          : [...spans, [s, Infinity, by, null]]
    } else {
      token.spans =
        last![0] === s
          ? spans.slice(0, -1)
          : [...spans.slice(0, -1), [last![0], s, last![2], by]]
    }
  }
  private putFile(
    file: File,
    moment: Moment,
    what: "all" | "name" | "picture"
  ) {
    const { names, pictures, gone } = file
    this.undone!.push(() => Object.assign(file, { names, pictures, gone }))
    const s = this.latest
    if (what === "all") {
      for (const token of file.tokens)
        this.put(token, visible(token, moment), me)
      if (exists(file, moment) !== exists(file, s)) {
        file.gone = exists(file, moment)
          ? gone.map(([from, to, a, b]) => [from, Math.min(to, s), a, b])
          : [...gone, [s, Infinity, null, me]]
        if (!exists(file, moment)) return
      }
    }
    const path = pathAt(file, moment)
    if (what !== "picture" && path !== pathAt(file, s))
      file.names = [...names, [s, path]]
    const picture = pictureAt(file, moment)
    if (what !== "name" && picture && picture[1] !== pictureAt(file, s)![1])
      file.pictures = [...pictures!, [s, picture[1], me]]
  }

  revert = (comparison: Comparison, id: string) => {
    const changes = comparison.files.flatMap(({ changes }) => changes)
    const change = changes.find((change) => change.id === id)!
    if (change.revert !== "possible")
      return { ok: false as const, reason: change.revert }
    const undo = this.edit(() => {
      const both = [change, changes.find(({ id }) => id === change.twin)]
      for (const one of both) {
        if (!one) continue
        const file = this.find(one.file)
        if (one.kind === "renamed" || one.kind === "picture") {
          const what = one.kind === "renamed" ? "name" : "picture"
          this.putFile(file, comparison.from, what)
        } else if (one.kind === "new-file" || one.kind === "deleted-file") {
          this.putFile(file, comparison.from, "all")
        } else {
          for (const token of this.tokensOf(comparison, one))
            this.put(token, visible(token, comparison.from), me)
        }
      }
    })
    return { ok: true as const, undo }
  }
  /** Those from its first to its last one. */
  private tokensOf({ from, to }: Comparison, change: Change): Token[] {
    const file = this.find(change.file)
    const path = pathAt(file, to)
    const units = file.tokens.flatMap((token): Unit[] => {
      const before = visible(token, from)
      const after = visible(token, to)
      return before || after ? [{ token, text: token.text, before, after }] : []
    })
    const drafts = this.gather(chunks(units).flatMap(rowsOf), from, to, path)
    for (const { rows } of drafts) {
      const tokens = rows
        .flatMap(({ units, source }) => source ?? units)
        .filter(isDifferent)
        .map(({ token }) => token)
      if (`${file.id}:${tokens[0]?.id}` === change.id) return tokens
    }
    return []
  }

  restore = (moment: Moment, files: ReadonlySet<FileId>) => {
    const before = this.latest
    const end = Date.now()
    const { versions, sittings } = this
    this.versions = [...versions, this.version("Before restoring", before)]
    this.sittings = [
      ...sittings.slice(0, -1),
      { ...sittings.at(-1)!, end },
      { start: end, end },
    ]
    this.latest++
    const undo = this.edit(() => {
      for (const id of files) this.putFile(this.find(id), moment, "all")
    })
    return {
      ok: true as const,
      before,
      undo: () => {
        undo()
        Object.assign(this, { versions, sittings, latest: before })
      },
    }
  }
  version = (name: string, seq: Moment): NamedVersion => ({
    id: `version-${++this.nextId}` as NamedVersion["id"],
    seq,
    name,
    createdAt: Date.now(),
    createdBy: me,
  })
  name = (name: string, moment: Moment | null) => {
    const version = this.version(name, moment ?? this.latest)
    this.versions = [...this.versions, version]
  }
  rename = (id: string, name: string) => {
    this.versions = this.versions.map((version) =>
      version.id === id ? { ...version, name } : version
    )
  }
  forget = (id: string) => {
    this.versions = this.versions.filter((version) => version.id !== id)
  }

  /** Someone writes behind a word in the present text. */
  write = (id: string, behind: string, text: string, by: Author) =>
    this.edit(() => {
      const file = this.find(id as FileId)
      const index = file.tokens.findLastIndex(
        (token) => token.text === behind && visible(token, this.latest)
      )
      const tokens = file.tokens
      this.undone!.push(() => (file.tokens = tokens))
      file.tokens = tokens.toSpliced(
        index + 1,
        0,
        ...tokenize(text).map((text) => ({
          id: ++this.nextId,
          text,
          spans: [[this.latest, Infinity, by, null] satisfies Span],
        }))
      )
    })

  view = (): HistoryData => ({
    latest: this.latest,
    earliest: 0,
    completeSince:
      this.options.completeSince === undefined
        ? null
        : {
            moment: this.options.completeSince,
            at: this.startOf(this.options.completeSince),
          },
    sittings: this.listSittings(),
    versions: this.versions,
    deletedPassages: this.deletedPassages(),
    files: this.files
      .map((file) => ({
        id: file.id,
        path: pathAt(file, this.latest),
        exists: exists(file, this.latest),
      }))
      .sort((x, y) => Number(y.exists) - Number(x.exists)),
    people: this.options.isAlone ? people.slice(0, 1) : people,
    lastVisit: {
      seq: data.lastVisit,
      at: this.endOf(data.lastVisit),
      changedBy: this.options.isAlone ? [] : ["aiko", "tom"],
    },
    search: this.search,
    wordings: this.wordings,
    restorePlan: this.restorePlan,
    missingAfter: this.missingAfter,
  })
}

/** Which picture of the sample it is. */
export const pictureOf = (blob: BlobReference) => blob.hash as string
const toBlob = (name: string | undefined) =>
  name === undefined
    ? null
    : ({ hash: name, size: 1_000 } as unknown as BlobReference)

function eventOf({ token, after }: Unit, a: number, b: number) {
  if (after) {
    const span = token.spans.find(([from, to]) => from <= b && b < to)
    return span && { at: span[0], by: span[2] }
  }
  const span = token.spans.findLast(([, to]) => a < to && to <= b)
  return span && { at: span[1], by: span[3] }
}
function authorsOf(changed: readonly Unit[], a: number, b: number) {
  const words = changed.filter(({ text }) => isWord(text))
  const units = words.length > 0 ? words : changed
  return new Set(units.map((unit) => eventOf(unit, a, b)?.by ?? null))
}

/** Up to each line break that was always there. */
function chunks(units: readonly Unit[]): Unit[][] {
  const chunks: Unit[][] = [[]]
  for (const unit of units) {
    chunks.at(-1)!.push(unit)
    if (unit.text === "\n" && unit.before && unit.after) chunks.push([])
  }
  return chunks.filter(({ length }) => length > 0)
}
function lines(units: readonly Unit[]): Unit[][] {
  const lines: Unit[][] = [[]]
  for (const unit of units) {
    lines.at(-1)!.push(unit)
    if (unit.text === "\n") lines.push([])
  }
  return lines.filter(({ length }) => length > 0)
}
function rowsOf(chunk: Unit[]): Row[] {
  if (!chunk.some(isDifferent)) return [{ kind: "same", units: chunk }]
  const before = lines(chunk.filter((unit) => unit.before))
  const after = lines(chunk.filter((unit) => unit.after))
  const text = (lines: Unit[][]) =>
    squeeze(
      lines
        .flat()
        .map(({ text }) => text)
        .join("")
    )
  if (text(before) === text(after) && before.length > 0)
    return after.map((units) => ({ kind: "reflowed", units, source: chunk }))
  const size = (units: Unit[]) =>
    units.reduce((sum, { text }) => sum + text.trim().length, 0)
  if (
    before.length === 1 &&
    after.length === 1 &&
    size(chunk.filter(isDifferent)) <= size(chunk) / 2
  )
    return [{ kind: "mixed", units: chunk }]

  const place = new Map(chunk.map((unit, index) => [unit, index]))
  const isSame = (units: Unit[]) => !units.some(isDifferent)
  const all: Row[] = [
    ...before
      .filter((units) => !isSame(units))
      .map((units): Row => ({ kind: "removed", units })),
    ...after.map((units): Row => ({
      kind: isSame(units) ? "same" : "added",
      units,
    })),
  ].sort((x, y) => place.get(x.units[0]!)! - place.get(y.units[0]!)!)
  const rows: Row[] = []
  let added: Row[] = []
  for (const row of all) {
    if (row.kind === "added") {
      added.push(row)
      continue
    }
    if (row.kind === "same") {
      rows.push(...added)
      added = []
    }
    rows.push(row)
  }
  return [...rows, ...added]
}

function piecesOf(units: readonly Unit[]): Piece[] {
  const pieces: Piece[] = []
  for (const { text, before, after } of units) {
    const state = before === after ? "same" : after ? "added" : "removed"
    const last = pieces.at(-1)
    const shown = text === "\n" ? " " : text
    if (last?.state === state) last.text += shown
    else pieces.push({ text: shown, state })
  }
  return pieces
}
function numbered(rows: readonly Row[], ids: ReadonlyMap<Draft, string>) {
  let line = 0
  let lineBefore = 0
  const reflowed = new Map<Unit[], number>()
  return rows.map(({ kind, units, source, change }): DiffRow => {
    let isBefore = kind !== "added"
    if (source) {
      // As many of them as there were lines.
      const left =
        reflowed.get(source) ??
        lines(source.filter(({ before }) => before)).length
      isBefore = left > 0
      reflowed.set(source, left - 1)
    }
    const row: DiffRow = {
      kind,
      line: kind === "removed" ? null : ++line,
      lineBefore: isBefore ? ++lineBefore : null,
      pieces: piecesOf(units.filter(({ text }) => text !== "\n")),
      change: (change && ids.get(change)) ?? null,
    }
    if (kind === "reflowed")
      row.pieces = [
        { text: row.pieces.map(({ text }) => text).join(""), state: "same" },
      ]
    return row
  })
}

/** Text on one line, with gaps. */
function quote(units: readonly Unit[]): string {
  let last = 0
  return squeeze(
    units
      .map(({ text, token }) => {
        const isGap = last > 0 && token.id - last > 12
        last = token.id
        return (isGap ? " … " : "") + text
      })
      .join("")
  )
}
