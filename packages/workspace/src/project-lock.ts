import type { ProjectId } from "@unitex/project-model"

/**
 * Tells windows apart from ones that were closed or crashed: the browser gives
 * a lock back when its window is gone.
 */
const lockName = (id: ProjectId) => `unitex-project-${id}`

/** Many windows can hold a project open. Returns how to let go of it. */
export function holdOpen(id: ProjectId): Promise<() => void> {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(
        lockName(id),
        { mode: "shared" },
        () => new Promise<void>((release) => resolve(release))
      )
      .catch(reject)
  })
}

/** Runs `work` while no window has the project open, or returns false. */
export function whileClosed(
  id: ProjectId,
  work: () => Promise<void>
): Promise<boolean> {
  return navigator.locks.request(
    lockName(id),
    { ifAvailable: true },
    async (lock) => {
      if (lock) await work()
      return lock !== null
    }
  )
}
