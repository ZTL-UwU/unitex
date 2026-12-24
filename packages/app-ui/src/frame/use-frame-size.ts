import { useSyncExternalStore } from "react"

import type { FrameSize } from "./frame-context.ts"

const wide = "(min-width: 60rem)"
const medium = "(min-width: 40rem)"

function subscribe(onChange: () => void) {
  const queries = [matchMedia(wide), matchMedia(medium)]
  for (const query of queries) query.addEventListener("change", onChange)
  return () => {
    for (const query of queries) query.removeEventListener("change", onChange)
  }
}

function getSize(): FrameSize {
  if (matchMedia(wide).matches) return "wide"
  return matchMedia(medium).matches ? "medium" : "narrow"
}

export function useFrameSize(): FrameSize {
  return useSyncExternalStore(subscribe, getSize, () => "wide")
}
