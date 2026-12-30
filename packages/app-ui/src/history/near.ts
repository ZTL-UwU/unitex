import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"

type Observe = (
  element: Element,
  onChange: (isNear: boolean) => void
) => () => void

const NearContext = createContext<Observe | null>(null)
export const NearProvider = NearContext.Provider

/** Tells what is in view in a box that scrolls, or less than a screen away. */
export function useNearness(box: RefObject<HTMLElement | null>): Observe {
  const observer = useRef<IntersectionObserver>(null)
  const listeners = useRef(new Map<Element, (isNear: boolean) => void>())
  useEffect(
    () => () => {
      observer.current?.disconnect()
      observer.current = null
    },
    []
  )
  return useCallback(
    (element, onChange) => {
      observer.current ??= new IntersectionObserver(
        (entries) => {
          for (const { target, isIntersecting } of entries)
            listeners.current.get(target)?.(isIntersecting)
        },
        { root: box.current, rootMargin: "800px 0px" }
      )
      listeners.current.set(element, onChange)
      observer.current.observe(element)
      return () => {
        listeners.current.delete(element)
        observer.current?.unobserve(element)
      }
    },
    [box]
  )
}

export function useIsNear(element: RefObject<Element | null>): boolean {
  const observe = useContext(NearContext)
  const [isNear, setNear] = useState(false)
  useEffect(() => {
    if (!observe || !element.current) return
    return observe(element.current, (isNear) => {
      // What someone has selected has to stay as it is.
      if (isNear || document.getSelection()?.isCollapsed !== false)
        setNear(isNear)
    })
  }, [observe, element])
  return isNear
}
