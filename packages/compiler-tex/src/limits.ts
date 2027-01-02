/**
 * What one document can use. Anyone who can edit a project writes programs that
 * run here, so nothing may grow without an end.
 */
const MB = 2 ** 20

/** Memory of the engine. The largest document that we know needs 334 MB. */
export const engineMemory = 1024 * MB
/** Files that a run writes, and their size. They are in memory. */
export const writtenFiles = 50_000
export const writtenBytes = 384 * MB
/** What the engine prints. The log file is apart from this. */
export const outputLength = 4 * MB
/** What BibTeX or MakeIndex writes. */
export const programOutput = 4 * MB
/** Checkpoints in memory, with their lists and the versions of the files. */
export const checkpointMemory = 224 * MB
/** Where the file itself would take 256 MB of memory, keep the packets
 * here instead. There is no separate cache of recently used packets. */
export const privateCheckpointMemory = checkpointMemory + 256 * MB
/** Checkpoints in the browser's file system. */
export const checkpointFile = 2304 * MB

/** Runs until the references are settled. More would only go round. */
export const maxRuns = 6
/** How much of the time for a compile the runs can take. */
export const share = 0.9
