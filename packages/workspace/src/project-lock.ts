import type { ProjectId } from "@unitex/project-model"

/**
 * Tells windows apart from ones that were closed or crashed: the browser gives
 * a lock back when its window is gone.
 */
const lockName = (id: ProjectId, scope: string) =>
  `unitex-project-${scope && `${scope}-`}${id}`

/**
 * Runs `work` when fewer than two others run, in all windows together. The
 * server refuses a third upload of one account. `scope` is that account, so
 * that nobody waits for another server, which may be slow.
 */
export function whenUploadsAllow(
  scope: string,
  work: () => Promise<void>
): Promise<void> {
  const slot = (number: 1 | 2) => `unitex-upload-${number} ${scope}`
  return navigator.locks.request(slot(1), { ifAvailable: true }, (lock) =>
    lock ? work() : navigator.locks.request(slot(2), () => work())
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
