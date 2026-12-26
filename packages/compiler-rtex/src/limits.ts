/**
 * What one document can use. Anyone who can edit a project writes programs that
 * run here, so nothing may grow without an end.
 */
const MB = 2 ** 20

/** Memory of one engine. The largest document that we know needs 334 MB. */
export const engineMemory = 1536 * MB
/** Files that a document writes. */
export const writtenFiles = 50_000
export const writtenBytes = 1024 * MB
/** One of those files, which is in memory while a document works on it. */
export const fileBytes = 256 * MB
/** What a run leaves for the others: its PDF, its log and such. */
export const resultBytes = 256 * MB
/** Of those, what a worker keeps in memory. */
export const heldBytes = 24 * MB
/** What a run remembers of its reads. The largest document needs some 1,500. */
export const rememberedPaths = 20_000
/** What an engine says on its way. The log file is apart from this. */
export const outputLength = 4 * MB
/** One message of the engine to the core, and all that wait to be read. */
export const frameBytes = 32 * MB
export const waitingFrameBytes = 64 * MB
/** Snapshots of a full run, in the browser's file system. */
export const snapshotBytes = 1536 * MB
/** Without that file system, they are in memory, so there are only few. */
export const snapshotMemory = 256 * MB

/** How long a run can get ready in ms, before the core asks for its pages. */
export const preparationTime = 30_000
