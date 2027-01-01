// Per-worker scratch space. It is ours and MIT, and imports nothing, so that the
// app can delete abandoned files without loading the engine.

const folder = "unitex-tex-checkpoints"
const lockName = (name: string) => folder + "/" + name

interface ScratchFile {
  read(buffer: Uint8Array, options: { at: number }): number
  write(buffer: Uint8Array, options: { at: number }): number
  truncate(length: number): void
  close(): void
}

async function directory(options?: FileSystemGetDirectoryOptions) {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(folder, options)
}

/** Deletes the files that no worker uses any more. Safe to call at any time. */
export async function cleanCheckpointFiles(): Promise<void> {
  try {
    const dir = await directory()
    for await (const name of (
      dir as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }
    ).keys()) {
      if (!/^worker-[a-f0-9-]{36}$/.test(name)) continue
      await navigator.locks.request(
        lockName(name),
        { ifAvailable: true },
        async (lock) => {
          if (lock) await dir.removeEntry(name).catch(() => {})
        }
      )
    }
  } catch {
    // There is none, or OPFS or Web Locks are unavailable in this context.
  }
}

/**
 * Whether the browser seems to keep the file in memory, as Chromium does in
 * private windows. It says so nowhere, and its quota is the same. But then each
 * read asks another process, which takes 70 µs instead of 1 or 2. Firefox needs
 * about 10 everywhere.
 */
export function isInMemory(
  file: Pick<ScratchFile, "read" | "write" | "truncate">,
  now = () => performance.now()
): boolean {
  const byte = new Uint8Array(1)
  file.write(byte, { at: 0 })
  let fastest = Infinity
  // Whatever else the computer does can only make some of them slower.
  for (let i = 0; i < 5; i++) {
    const start = now()
    for (let n = 0; n < 100; n++) file.read(byte, { at: 0 })
    fastest = Math.min(fastest, now() - start)
  }
  file.truncate(0)
  return fastest > 3
}

/** Hold the lock from before creation until after removal. If the worker
 * dies, the next sweep can acquire its lock and reclaim the file. */
export async function withCheckpointFile<T>(
  run: (file?: ScratchFile) => Promise<T>
): Promise<T> {
  await cleanCheckpointFiles()
  let entered = false
  try {
    const name = "worker-" + crypto.randomUUID()
    return await navigator.locks.request(lockName(name), async () => {
      const dir = await directory({ create: true })
      const handle = await dir.getFileHandle(name, { create: true })
      try {
        const file = await (
          handle as FileSystemFileHandle & {
            createSyncAccessHandle(): Promise<ScratchFile>
          }
        ).createSyncAccessHandle()
        entered = true
        try {
          return await run(file)
        } finally {
          file.close()
        }
      } finally {
        await dir.removeEntry(name).catch(() => {})
      }
    })
  } catch (error) {
    if (entered) throw error
    return run()
  }
}

/**
 * The file for the checkpoints of this worker, and how large it can be. It stays
 * open for as long as the worker lives. None if anything goes wrong with it.
 */
export async function openCheckpointFile(): Promise<{
  file: ScratchFile | undefined
  room: number
  /** Each use of the file takes long: see `isInMemory`. */
  isSlow: boolean
}> {
  const nothing: StorageEstimate = {}
  const estimate = navigator.storage?.estimate().catch(() => nothing)
  const { quota = 0, usage = 0 } = (await estimate) ?? nothing
  // The projects keep some space too.
  const room = Math.max(0, quota - usage) / 2
  return new Promise((resolve) => {
    withCheckpointFile((file) => {
      const isSlow = !!file && isInMemory(file)
      // A private window stores the file in RAM in another process. Give
      // that space to the worker instead and release the handle and lock.
      if (isSlow) {
        resolve({ file: undefined, room: 0, isSlow })
        return Promise.resolve()
      }
      resolve({ file, room, isSlow })
      return new Promise<never>(() => {})
    }).catch(() => resolve({ file: undefined, room: 0, isSlow: false }))
  })
}
