import { type FocusEvent, type KeyboardEvent, useCallback, useRef } from "react"

/**
 * F6 and Shift+F6 move between the `[data-region]` elements inside, as in
 * other desktop apps. An editor uses the Tab key itself, so this is the way out
 * of it. Focus returns to where it last was in that region.
 */
export function useRegionFocus() {
  const last = useRef(new WeakMap<Element, HTMLElement>())
  /** What had it last in one of them. */
  const lastIn = useCallback(
    (region: Element | null) => (region && last.current.get(region)) ?? null,
    []
  )
  const handlers = {
    onFocus: (event: FocusEvent<HTMLElement>) => {
      const region = event.target.closest("[data-region]")
      if (region) last.current.set(region, event.target)
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== "F6" || event.defaultPrevented) return
      const regions = [
        ...event.currentTarget.querySelectorAll<HTMLElement>("[data-region]"),
      ].filter((region) => !region.closest("[inert]") && region.offsetWidth > 0)
      if (regions.length === 0) return
      event.preventDefault()

      const here = document.activeElement?.closest<HTMLElement>("[data-region]")
      const index = here ? regions.indexOf(here) : -1
      const step = event.shiftKey ? -1 : 1
      const from = index === -1 && event.shiftKey ? 0 : index
      const region = regions.at((from + step) % regions.length)!
      const target = last.current.get(region)
      const usable = target?.isConnected && !target.closest("[inert]")
      ;(usable ? target : region).focus()
    },
  }
  return { handlers, lastIn }
}
