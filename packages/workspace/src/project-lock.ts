import type { ProjectId } from "@unitex/project-model"

/**
 * Tells windows apart from ones that were closed or crashed: the browser gives
 * a lock back when its window is gone.
 */
const lockName = (id: ProjectId, scope: string) =>
  `unitex-project-${scope && `${scope}-`}${id}`

/** One upload at a time holds each, in all windows together. */
const uploadSlots = ["unitex-upload-1", "unitex-upload-2"]

/**
 * Runs `work` when fewer than two others run. The server refuses a third upload
 * of one account.
 */
export function whenUploadsAllow(work: () => Promise<void>): Promise<void> {
  const [first, second] = uploadSlots as [string, string]
  return navigator.locks.request(first, { ifAvailable: true }, (lock) =>
    lock ? work() : navigator.locks.request(second, () => work())
  )
}

/**
 * Many windows can hold a project open. Returns how to let go of it. Copies of
 * two accounts are not the same project, so each has a `scope`.
 */
export function holdOpen(id: ProjectId, scope = ""): Promise<() => void> {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(
        lockName(id, scope),
        { mode: "shared" },
        () => new Promise<void>((release) => resolve(release))
      )
      .catch(reject)
  })
}

/** Runs `work` while no window has the project open, or returns false. */
export async function whileClosed(
  id: ProjectId,
  work: () => Promise<void>,
  {
    patience = 0,
    scope = "",
  }: {
    /** How long a window that is closing gets. */
    patience?: number
    scope?: string
  } = {}
): Promise<boolean> {
  const options = patience
    ? { signal: AbortSignal.timeout(patience) }
    : { ifAvailable: true }
  let hasWorked = false
  try {
    await navigator.locks.request(
      lockName(id, scope),
      options,
      async (lock) => {
        if (!lock) return
        hasWorked = true
        await work()
      }
    )
  } catch (error) {
    if (hasWorked || !(error instanceof DOMException)) throw error
  }
  return hasWorked
}
