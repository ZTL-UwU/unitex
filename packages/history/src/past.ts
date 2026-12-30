import {
  Project,
  type BlobReference,
  type FileId,
  type HistoryPart,
  type ProjectPath,
} from "@unitex/project-model"
import * as Y from "yjs"

import { ClockRanges } from "./ranges.ts"
import type { Author, Moment } from "./types.ts"
import {
  lastUntil,
  isThere,
  sideAt,
  sorted,
  stretchesOf,
  weaveOf,
  type Record,
  type Source,
  type Weave,
} from "./weave.ts"

/** Updates that belong together. The project existed before and after it. */
export interface Window {
  first: number
  seq: Moment
  start: number
  end: number
  users: Author[]
}

/** A file at one moment. */
export type FileThen = { id: FileId; path: ProjectPath } & (
  | { kind: "text"; text: Y.Text; blob: null }
  | { kind: "binary"; text: null; blob: BlobReference }
)

/** The files at one moment, by ID, and the main one. */
export interface FilesThen {
  files: ReadonlyMap<FileId, FileThen>
  main: FileThen | null
}

/** A value that a Yjs map had for some time. */
interface Slot {
  from: Moment
  to: Moment
  by: Source
  goneBy: Source | null
  item: Y.Item
  /** Yjs puts values that one client set in a row into one item. */
  index: number
}

/** Something that happened to an entry of a file, other than to its text. */
export interface FileEvent {
  seq: Moment
  source: Source
  key: "path" | "blob" | "file"
}

/**
 * The document with all that was ever in it, and who did what when.
 *
 * All updates go into one document that forgets nothing. The parts then say of
 * every character and every value of a map since when and until when it was
 * there, so every moment can be read from this one document.
 */
export class Past {
  private readonly doc = new Y.Doc({ gc: false })
  private readonly sources: Source[] = []
  private readonly inserted = new Map<number, ClockRanges>()
  private readonly deleted = new Map<number, ClockRanges>()
  private readonly record: Record = {
    sources: this.sources,
    inserted: this.inserted,
    deleted: this.deleted,
  }
  private windowList: Window[] = []
  /** The index of the first source of each window. */
  private firstSources: number[] = []

  private readonly weaves = new Map<Y.Text, Weave>()
  private slots = new Map<Y.Map<unknown>, Map<string, Slot[]>>()
  /** When something other than text changed. */
  private structure: Moment[] = []
  private readonly filesThen = new Map<Moment, FilesThen>()

  get windows(): readonly Window[] {
    return this.windowList
  }

  get latest(): Moment {
    return this.windowList.at(-1)?.seq ?? 0
  }

  /** The end of a window that this falls on, or the one before. */
  momentAt(moment: Moment): Moment {
    let low = 0
    let high = this.windowList.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.windowList[middle]!.seq <= moment) low = middle + 1
      else high = middle
    }
    return this.windowList[low - 1]?.seq ?? 0
  }

  /** Someone who did something in the window that ends here. */
  sourceAt(moment: Moment): Source {
    const index = this.windowList.findLastIndex(({ seq }) => seq <= moment)
    const source = this.sources[this.firstSources[Math.max(0, index)] ?? 0]
    return source ?? { seq: moment, start: 0, end: 0, user: null }
  }

  /** Returns the first moment that is not as it was, or null if all are. */
  add(parts: readonly HistoryPart[]): Moment | null {
    const added = Array.from(parts).sort((a, b) => a.seq - b.seq)
    const first = added[0]
    // An answer that was overtaken by a later one says nothing new.
    if (!first || added.at(-1)!.seq < this.latest) return null

    let keep = this.windowList.length
    while (keep > 0 && this.windowList[keep - 1]!.seq >= first.first) keep--
    const cut = this.windowList[keep]
    let changedSource = this.firstSources[keep] ?? this.sources.length
    const changedFrom = Math.min(cut?.seq ?? Infinity, first.seq)
    if (cut && cut.first < first.first) {
      // The new parts begin inside this window. What it has from before them
      // is nowhere else, so it moves into their first window.
      const end = this.firstSources[keep + 1] ?? this.sources.length
      for (const source of this.sources.slice(changedSource, end)) {
        source.seq = first.seq
      }
      this.dropSources(end)
      this.windowList.length = keep + 1
      this.firstSources.length = keep + 1
      Object.assign(cut, {
        seq: first.seq,
        start: Math.min(cut.start, first.start),
        end: Math.max(cut.end, first.end),
        users: [...cut.users],
      })
    } else {
      this.dropSources(changedSource)
      this.windowList.length = keep
      this.firstSources.length = keep
    }
    changedSource = Math.min(changedSource, this.sources.length)

    const changed = new Set<unknown>()
    this.doc.transact((transaction) => {
      for (const { update } of added) Y.applyUpdate(this.doc, update)
      for (const type of transaction.changed.keys()) changed.add(type)
    })
    for (let i = 0; i < added.length;) {
      const { seq } = added[i]!
      const window = []
      while (added[i]?.seq === seq) window.push(added[i++]!)
      this.addWindow(window)
    }

    for (const [text, weave] of this.weaves) {
      // Yjs does not tell about changes in what is deleted.
      if (
        changed.has(text) ||
        text._item?.deleted ||
        weave.last >= changedSource
      ) {
        this.weaves.delete(text)
      }
    }
    this.readStructure()
    for (const moment of this.filesThen.keys()) {
      if (moment >= changedFrom) this.filesThen.delete(moment)
    }
    return changedFrom
  }

  private dropSources(from: number): void {
    if (from >= this.sources.length) return
    this.sources.length = from
    for (const ranges of [this.inserted, this.deleted]) {
      for (const client of ranges.values()) client.dropFrom(from)
    }
  }

  private addWindow(parts: readonly HistoryPart[]): void {
    const { first, seq } = parts[0]!
    const start = Math.min(...parts.map((part) => part.start))
    const end = Math.max(...parts.map((part) => part.end))
    let window = this.windowList.at(-1)
    if (window?.seq !== seq) {
      window = { first, seq, start, end, users: [] }
      this.windowList.push(window)
      this.firstSources.push(this.sources.length)
    } else {
      window.first = Math.min(window.first, first)
      window.start = Math.min(window.start, start)
      window.end = Math.max(window.end, end)
    }
    for (const { user } of parts) {
      if (!window.users.includes(user)) window.users.push(user)
    }
    const deletions = parts.map(({ start, end, user, update }) => {
      const index = this.sources.push({ seq, start, end, user }) - 1
      const { structs, ds } = Y.decodeUpdate(update)
      for (const struct of structs) {
        if (struct instanceof Y.Skip) continue
        const { client, clock } = struct.id
        rangesOf(this.inserted, client).add(clock, clock + struct.length, index)
      }
      let count = 0
      for (const ranges of ds.clients.values()) count += ranges.length
      return { index, clients: ds.clients, count }
    })
    // A client that reconnects repeats all deletions it knows, also those that
    // someone else has just made. So whoever says less is asked first.
    deletions.sort((a, b) => a.count - b.count)
    for (const { index, clients } of deletions) {
      for (const [client, ranges] of clients) {
        const own = rangesOf(this.deleted, client)
        for (const { clock, len } of ranges) own.add(clock, clock + len, index)
      }
    }
  }

  weave(text: Y.Text): Weave {
    let weave = this.weaves.get(text)
    if (!weave) this.weaves.set(text, (weave = weaveOf(text, this.record)))
    return weave
  }

  // ---- Files ----

  private get files(): Y.Map<unknown> {
    return this.doc.getMap("files")
  }

  private readStructure(): void {
    this.slots = new Map()
    const moments = new Set<Moment>()
    const read = (map: Y.Map<unknown>) => {
      const byKey = new Map<string, Slot[]>()
      this.slots.set(map, byKey)
      for (const [key, newest] of map._map) {
        const items: Y.Item[] = []
        for (let item: Y.Item | null = newest; item; item = item.left) {
          items.push(item)
        }
        const slots: Slot[] = []
        for (const item of items.reverse()) {
          for (const { by, goneBy, end } of stretchesOf(item, this.record)) {
            const source = this.sources[by]!
            const gone = goneBy === null ? null : this.sources[goneBy]!
            const from = source.seq
            const to = gone?.seq ?? Infinity
            const index = end - 1 - item.id.clock
            slots.push({ from, to, by: source, goneBy: gone, item, index })
            moments.add(from)
            if (gone) moments.add(gone.seq)
          }
          const type = typeOf(item)
          if (type instanceof Y.Map) read(type as Y.Map<unknown>)
          else if (type instanceof Y.Text) {
            for (const { from, to } of this.weave(type).objects) {
              moments.add(from)
              moments.add(to)
            }
          }
        }
        byKey.set(key, slots)
      }
    }
    read(this.doc.getMap("meta"))
    read(this.files)
    moments.delete(Infinity)
    this.structure = sorted(moments)
  }

  /** The value of a map is always the last one that was set. */
  private slotAt(
    map: Y.Map<unknown>,
    key: string,
    moment: Moment
  ): Slot | null {
    const slots = this.slots.get(map)?.get(key) ?? []
    const slot = slots.findLast(({ from }) => from <= moment)
    return slot && isThere(slot, moment) ? slot : null
  }

  /** What `Project` makes of the files at that time. */
  filesAt(moment: Moment): FilesThen {
    const since = lastUntil(this.structure, moment) ?? 0
    let then = this.filesThen.get(since)
    if (!then) this.filesThen.set(since, (then = this.readFiles(since)))
    return then
  }

  /** When files came, went or changed other than in their text. */
  get structureMoments(): readonly Moment[] {
    return this.structure
  }

  private readFiles(moment: Moment): FilesThen {
    const doc = this.docAt(moment, false)
    const project = new Project(doc)
    const files = new Map<FileId, FileThen>()
    for (const file of project.view.files) {
      const { id, path } = file
      const entry = this.slotAt(this.files, id, moment)!
      const text =
        file.kind === "text" &&
        this.slotAt(typeOf(entry.item) as Y.Map<unknown>, "text", moment)
      files.set(
        id,
        file.kind === "text"
          ? {
              id,
              path,
              kind: "text",
              text: typeOf((text as Slot).item) as Y.Text,
              blob: null,
            }
          : { id, path, kind: "binary", text: null, blob: file.blob }
      )
    }
    const main = files.get(project.view.main?.id as FileId) ?? null
    project.close()
    doc.destroy()
    return { files, main }
  }

  projectAt(moment: Moment): Project {
    return new Project(this.docAt(moment, true))
  }

  /**
   * A new document with what this one had then. Without the texts it is cheap,
   * and `Project` can still tell which files are valid and what they are called.
   */
  private docAt(moment: Moment, withTexts: boolean): Y.Doc {
    const doc = new Y.Doc()
    const copyMap = (from: Y.Map<unknown>, to: Y.Map<unknown>) => {
      for (const key of from._map.keys()) {
        const slot = this.slotAt(from, key, moment)
        if (slot) to.set(key, copyOf(slot))
      }
      return to
    }
    const copyOf = ({ item, index }: Slot): unknown => {
      const type = typeOf(item)
      if (type instanceof Y.XmlText) return new Y.XmlText()
      if (type instanceof Y.Map) {
        return copyMap(type as Y.Map<unknown>, new Y.Map())
      }
      if (type instanceof Y.Text) {
        const { runs, objects } = this.weave(type)
        const text = new Y.Text(withTexts ? sideAt(runs, moment).text : "")
        if (objects.some((object) => isThere(object, moment))) {
          text.insertEmbed(0, {})
        }
        return text
      }
      // Anything else is no valid value. Null is neither.
      return type || item.content instanceof Y.ContentDoc
        ? null
        : (item.content.getContent()[index] ?? null)
    }
    doc.transact(() => {
      copyMap(this.doc.getMap("meta"), doc.getMap("meta"))
      copyMap(this.files, doc.getMap("files"))
    })
    return doc
  }

  textAt(text: Y.Text, moment: Moment): string {
    return sideAt(this.weave(text).runs, moment).text
  }

  /** What happened to the entry of a file after `a` and until `b`. */
  eventsOf(id: FileId, a: Moment, b: Moment): FileEvent[] {
    const events: FileEvent[] = []
    const add = (slots: readonly Slot[] = [], key: FileEvent["key"]) => {
      for (const { from, to, by, goneBy } of slots) {
        if (a < from && from <= b) events.push({ seq: from, source: by, key })
        if (goneBy && a < to && to <= b) {
          events.push({ seq: to, source: goneBy, key })
        }
      }
    }
    const entries = this.slots.get(this.files)?.get(id)
    add(entries, "file")
    for (const { item } of entries ?? []) {
      const values = this.slots.get(typeOf(item) as Y.Map<unknown>)
      add(values?.get("path"), "path")
      add(values?.get("blob"), "blob")
    }
    return events.sort((x, y) => x.seq - y.seq)
  }

  /** Files that are gone, as they were last. */
  goneFiles(): { file: FileThen; last: Moment; gone: Moment }[] {
    const now = this.filesAt(this.latest)
    const missing = new Set(this.files._map.keys())
    for (const id of now.files.keys()) missing.delete(id)
    const found: { file: FileThen; last: Moment; gone: Moment }[] = []
    for (let i = this.structure.length - 1; i > 0 && missing.size > 0; i--) {
      const gone = this.structure[i]!
      const last = this.momentAt(gone - 1)
      const { files } = this.filesAt(last)
      for (const id of missing) {
        const file = files.get(id as FileId)
        if (!file) continue
        found.push({ file, last, gone })
        missing.delete(id)
      }
    }
    return found.sort(
      (x, y) => y.gone - x.gone || (x.file.path < y.file.path ? -1 : 1)
    )
  }
}

const typeOf = ({ content }: Y.Item) =>
  content instanceof Y.ContentType ? content.type : null

function rangesOf(
  clients: Map<number, ClockRanges>,
  client: number
): ClockRanges {
  let ranges = clients.get(client)
  if (!ranges) clients.set(client, (ranges = new ClockRanges()))
  return ranges
}
