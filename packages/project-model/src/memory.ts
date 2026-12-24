import { hashContent, type Bytes, type ContentHash } from "./bytes.ts"
import type { ProjectId, VersionId } from "./ids.ts"
import type {
  BlobStore,
  DocumentStore,
  ProjectList,
  ProjectRecord,
  ProjectStorage,
  SavedVersion,
  StoredBlob,
  StoredDocument,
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

type MemoryDocument = {
  /** By number, in rising order. */
  updates: Map<number, Bytes>
  versions: Map<VersionId, { version: SavedVersion; state: Bytes }>
}

export class MemoryDocumentStore implements DocumentStore {
  private readonly documents = new Map<ProjectId, MemoryDocument>()
  private lastNumber = 0

  private open(project: ProjectId): MemoryDocument {
    let document = this.documents.get(project)
    if (!document) {
      document = { updates: new Map(), versions: new Map() }
      this.documents.set(project, document)
    }
    return document
  }

  async append(project: ProjectId, update: Uint8Array) {
    this.open(project).updates.set(++this.lastNumber, new Uint8Array(update))
  }

  async load(project: ProjectId): Promise<StoredDocument> {
    const updates = this.documents.get(project)?.updates ?? new Map()
    return {
      updates: Array.from(updates.values(), (bytes) => new Uint8Array(bytes)),
      cursor: Math.max(0, ...updates.keys()),
    }
  }

  async compact(project: ProjectId, cursor: number, state: Uint8Array) {
    const updates = this.documents.get(project)?.updates
    if (!updates?.has(cursor)) return
    for (const number of updates.keys()) {
      if (number < cursor) updates.delete(number)
    }
    // Replacing a value keeps its place in the map, now the first.
    updates.set(cursor, new Uint8Array(state))
  }

  async delete(project: ProjectId) {
    this.documents.delete(project)
  }

  async saveVersion(
    project: ProjectId,
    version: SavedVersion,
    state: Uint8Array
  ) {
    this.open(project).versions.set(version.id, {
      version: { ...version },
      state: new Uint8Array(state),
    })
  }

  async listVersions(project: ProjectId) {
    const versions = this.documents.get(project)?.versions.values() ?? []
    return Array.from(versions, ({ version }) => ({ ...version })).sort(
      (a, b) => b.createdAt - a.createdAt
    )
  }

  async loadVersion(project: ProjectId, id: VersionId) {
    const saved = this.documents.get(project)?.versions.get(id)
    return saved ? new Uint8Array(saved.state) : null
  }

  async deleteVersion(project: ProjectId, id: VersionId) {
    this.documents.get(project)?.versions.delete(id)
  }
}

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
