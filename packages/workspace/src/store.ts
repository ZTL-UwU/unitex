import { useSyncExternalStore } from "react"

/** State outside React. `getState` is the same object until it changes. */
export interface Store<T> {
  getState(): T
  subscribe(listener: () => void): () => void
}

export function createStore<T extends object>(initial: T) {
  const listeners = new Set<() => void>()
  let state = initial
  return {
    getState: () => state,
    set(changes: Partial<T>) {
      state = { ...state, ...changes }
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

export function useStore<T>({ subscribe, getState }: Store<T>): T {
  return useSyncExternalStore(subscribe, getState)
}
