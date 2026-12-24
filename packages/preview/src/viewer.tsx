import { useEffect, useRef, useSyncExternalStore } from "react"

import type { PreviewController, PreviewState } from "./view/viewer.ts"

/** The pages. Fills its parent, which has a fixed size and does not scroll. */
export function PreviewPages({ preview }: { preview: PreviewController }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => preview.mount(box.current!), [preview])
  return <div ref={box} className="size-full" />
}

/** One thing of the state. Renders again only when that changes. */
export function usePreviewValue<T extends string | number | boolean | null>(
  preview: PreviewController,
  select: (state: PreviewState) => T
): T {
  return useSyncExternalStore(
    (listener) => preview.subscribe(listener),
    () => select(preview.getState())
  )
}

/** All of the state, which changes with every page that scrolls by. */
export function usePreviewState(preview: PreviewController): PreviewState {
  return useSyncExternalStore(
    (listener) => preview.subscribe(listener),
    () => preview.getState()
  )
}
