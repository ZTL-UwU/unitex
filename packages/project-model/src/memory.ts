import { hashContent, type Bytes, type ContentHash } from "./bytes.ts"
import {
  foldParts,
  isFoldingWorth,
  MAX_HISTORY_BYTES,
  MAX_NAMED_VERSIONS,
  sizeOfParts,
  type HistoryPart,
  type NamedVersion,
} from "./history.ts"
import type { ProjectId, VersionId } from "./ids.ts"
import {
  momentAt,
  recordParts,
  whereToFold,
  type UnrecordedContent,
} from "./local-history.ts"
import {
  TooManyVersionsError,
  type BlobStore,
  type DocumentStore,
  type ProjectList,
  type ProjectRecord,
  type ProjectStorage,
  type StoredBlob,
  type StoredDocument,
  type StoredHistory,
} from "./storage.ts"

/** Storage that is gone when the object is. For tests and as a model to read. */
export function createMemoryStorage(): ProjectStorage {
  return {
    projects: new MemoryProjectList(),
    documents: new MemoryDocumentStore(),
    blobs: new MemoryBlobStore(),
  }
}

export class MemoryProjectList implements ProjectList {
  private readonly records = new Map<ProjectId, ProjectRecord>()

  async list() {
    return Array.from(this.records.values(), (record) => ({ ...record }))
  }

  async get(id: ProjectId) {
    const record = this.records.get(id)
    return record ? { ...record } : null
  }

  async put(record: ProjectRecord) {
    this.records.set(record.id, { ...record })
  }

  async delete(id: ProjectId) {
    this.records.delete(id)
  }
}

interface MemoryDocument {
  /** What `compact` made of all updates until then. */
  state: { seq: number; update: Bytes } | null
  /** When that was last changed. */
  changedAt: number
  /** Those after the state, in order. */
  updates: { seq: number; at: number; update: Bytes }[]
  /** They have what is in the state, or there are none. */
  parts: HistoryPart[]
  versions: Map<VersionId, NamedVersion>
  completeSince: number
  /** The size of the history when folding it was not worth it. */
  triedAt: number
}

export class MemoryDocumentStore implements DocumentStore {
  private readonly documents = new Map<ProjectId, MemoryDocument>()
  private lastNumber = 0
  private readonly maxHistoryBytes: number

  constructor({ maxHistoryBytes = MAX_HISTORY_BYTES } = {}) {
    this.maxHistoryBytes = maxHistoryBytes
  }

  async append(project: ProjectId, update: Uint8Array) {
    let document = this.documents.get(project)
    if (!document) {
      document = {
        state: null,
        changedAt: 0,
        updates: [],
        parts: [],
        versions: new Map(),
        completeSince: 0,
        triedAt: 0,
      }
      this.documents.set(project, document)
    }
    document.updates.push({
      seq: ++this.lastNumber,
      at: Date.now(),
      update: new Uint8Array(update),
    })
  }

  async load(project: ProjectId): Promise<StoredDocument> {
    const { state, updates = [] } = this.documents.get(project) ?? {}
    const all = [...(state ? [state] : []), ...updates]
    return {
      updates: all.map(({ update }) => new Uint8Array(update)),
      cursor: all.at(-1)?.seq ?? 0,
    }
  }

  async compact(
    project: ProjectId,
    cursor: number,
    state: Uint8Array,
    keep: "history" | "nothing"
  ) {
    const document = this.documents.get(project)
    if (!document) return
    const updates = document.updates.filter(({ seq }) => seq <= cursor)
    const last = updates.at(-1) ?? document.state
    if (last?.seq !== cursor) return
    if (keep === "nothing") {
      document.parts = []
      document.versions.clear()
      document.completeSince = 0
      document.triedAt = 0
      document.changedAt = updates.at(-1)?.at ?? document.changedAt
    } else if (updates.length > 0) {
      this.record(document, updates)
    }
    document.state = { seq: cursor, update: new Uint8Array(state) }
    document.updates = document.updates.filter(({ seq }) => seq > cursor)
  }

  private record(
    document: MemoryDocument,
    updates: UnrecordedContent["updates"]
  ) {
    const last = document.parts.at(-1)
    const mayGoOn = last && last.seq > document.completeSince
    const moments = Array.from(document.versions.values(), ({ seq }) => seq)
    const { parts, recordedSince } = recordParts(
      { ...unrecorded(document), updates },
      moments,
      { last: mayGoOn ? last : undefined }
    )
    if (mayGoOn) document.parts.pop()
    document.parts.push(...parts)
    document.completeSince = recordedSince ?? document.completeSince

    // Others have to do this later and in turns, because it can take seconds.
    const cut = whereToFold(
      document.parts.map(({ seq, update }) => ({ seq, size: update.length })),
      document.completeSince,
      this.maxHistoryBytes,
      document.triedAt
    )
    if (cut === null) return
    const old = document.parts.filter(({ seq }) => seq <= cut)
    const folded = foldParts(old, [...moments, cut])
    if (!isFoldingWorth(old, folded, document.completeSince)) {
      document.triedAt = sizeOfParts(document.parts)
      return
    }
    document.parts = [
      ...folded,
      ...document.parts.filter(({ seq }) => seq > cut),
    ]
    document.completeSince = cut
    document.triedAt = 0
  }

  async loadHistory(project: ProjectId, after = 0): Promise<StoredHistory> {
    const document = this.documents.get(project)
    if (!document) return { parts: [], versions: [], completeSince: 0 }
    const versions = [...document.versions.values()]
    const { parts, recordedSince } = recordParts(
      unrecorded(document),
      versions.map(({ seq }) => seq),
      { after }
    )
    return {
      parts: [
        ...document.parts
          .filter(({ seq }) => seq > after)
          .map((part) => ({ ...part, update: new Uint8Array(part.update) })),
        ...parts,
      ],
      versions: versions
        .sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt)
        .map((version) => ({ ...version })),
      completeSince: recordedSince ?? document.completeSince,
    }
  }

  async nameVersion(
    project: ProjectId,
    { id, name, seq }: { id: VersionId; name: string; seq: number | null }
  ): Promise<NamedVersion> {
    const document = this.documents.get(project)
    const existing = document?.versions.get(id)
    if (existing) return { ...existing }
    const moment =
      document &&
      momentAt(
        seq,
        document.parts.findLast(({ first }) => first <= (seq ?? Infinity)),
        unrecorded(document)
      )
    if (!moment) throw new Error("There is nothing to name")
    if (document.versions.size >= MAX_NAMED_VERSIONS) {
      throw new TooManyVersionsError()
    }
    const createdAt = Date.now()
    const version = { id, seq: moment, name, createdAt, createdBy: null }
    document.versions.set(id, version)
    return { ...version }
  }

  async renameVersion(project: ProjectId, id: VersionId, name: string) {
    const version = this.documents.get(project)?.versions.get(id)
    if (version) version.name = name
  }

  async deleteVersion(project: ProjectId, id: VersionId) {
    this.documents.get(project)?.versions.delete(id)
  }

  async delete(project: ProjectId) {
    this.documents.delete(project)
  }
}

const unrecorded = (document: MemoryDocument): UnrecordedContent => ({
  base: document.parts.length > 0 ? null : document.state,
  updates: document.updates,
  changedAt: document.changedAt,
})

export class MemoryBlobStore implements BlobStore {
  /** Visible so that tests can damage a file. */
  readonly stored = new Map<ContentHash, { bytes: Bytes; storedAt: number }>()

  async put(content: Uint8Array) {
    const bytes = new Uint8Array(content)
    const hash = await hashContent(bytes)
    this.stored.set(hash, { bytes, storedAt: Date.now() })
    return hash
  }

  async get(hash: ContentHash) {
    const blob = this.stored.get(hash)
    if (!blob) return null
    if ((await hashContent(blob.bytes)) !== hash) {
      throw new Error(`Stored file ${hash} is damaged`)
    }
    return new Uint8Array(blob.bytes)
  }

  async has(hash: ContentHash) {
    return this.stored.has(hash)
  }

  async delete(hash: ContentHash) {
    this.stored.delete(hash)
  }

  async *list(): AsyncGenerator<StoredBlob> {
    for (const [hash, { bytes, storedAt }] of [...this.stored]) {
      yield { hash, size: bytes.length, storedAt }
    }
  }
}
