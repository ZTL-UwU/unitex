import { useMemo, useSyncExternalStore } from "react"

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

/** The states of several stores, in the same order. Keep the same list. */
export function useStores<T>(stores: readonly Store<T>[]): readonly T[] {
  return useStore(useMemo(() => joinStores(stores), [stores]))
}

function joinStores<T>(stores: readonly Store<T>[]): Store<readonly T[]> {
  let states = stores.map((store) => store.getState())
  return {
    subscribe(listener) {
      const stops = stores.map((store) => store.subscribe(listener))
      return () => stops.forEach((stop) => stop())
    },
    getState() {
      const next = stores.map((store) => store.getState())
      if (next.some((state, i) => state !== states[i])) states = next
      return states
    },
  }
}
