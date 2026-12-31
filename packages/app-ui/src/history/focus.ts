import {
  type RefObject,
  useCallback,
  useEffect,
  useReducer,
  useRef,
} from "react"

/**
 * Keeps the focus inside when what had it goes away, so that the keys go on
 * working. It then goes to the region that it was in, or to `root`.
 */
export function useKeepFocus(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = root.current
    if (!element) return
    let region: HTMLElement | null = null
    const onFocusIn = ({ target }: FocusEvent) => {
      region = (target as Element).closest<HTMLElement>("[data-region]")
    }
    /** A dialog or a menu has it now, or something else on the page. */
    const isElsewhere = () => {
      const now = document.activeElement
      return now !== null && now !== document.body
    }
    const observer = new MutationObserver(() => {
      if (isElsewhere() || document.querySelector("[role=menu], [role=dialog]"))
        return
      ;(region?.isConnected ? region : element).focus({ preventScroll: true })
    })
    element.addEventListener("focusin", onFocusIn)
    observer.observe(element, { childList: true, subtree: true })
    return () => {
      element.removeEventListener("focusin", onFocusIn)
      observer.disconnect()
    }
  }, [root])
}

/**
 * Focuses what is not drawn yet. Returns a function that takes selectors, and
 * waits for the first of them that is there until people do something else.
 */
export function useFocusNext(root: RefObject<HTMLElement | null>) {
  const wanted = useRef<readonly string[]>(null)
  // The target can be there already, and then nothing else would draw again.
  const [, drawAgain] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    if (!wanted.current) return
    const target = wanted.current
      .map((each) => root.current?.querySelector<HTMLElement>(each))
      .find((found) => !!found)
    if (!target) return
    wanted.current = null
    target.focus({ preventScroll: true })
  })
  useEffect(() => {
    const element = root.current
    const forget = () => (wanted.current = null)
    element?.addEventListener("keydown", forget, true)
    element?.addEventListener("pointerdown", forget, true)
    return () => {
      element?.removeEventListener("keydown", forget, true)
      element?.removeEventListener("pointerdown", forget, true)
    }
  }, [root])
  return useCallback((...selectors: string[]) => {
    wanted.current = selectors
    drawAgain()
  }, [])
}
