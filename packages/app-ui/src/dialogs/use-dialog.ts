import { useCallback, useState } from "react"

/**
 * What a dialog is about, kept while it fades out, so that it does not change
 * before it is gone.
 */
export function useDialog<T>() {
  const [state, setState] = useState<{ open: boolean; about: T | null }>({
    open: false,
    about: null,
  })
  const show = useCallback((about: T) => setState({ open: true, about }), [])
  const close = useCallback(
    () => setState(({ about }) => ({ open: false, about })),
    []
  )
  /** Changes what it is about, whether it is open or not. */
  const update = useCallback(
    (change: (about: T | null) => T | null) =>
      setState(({ open, about }) => ({ open, about: change(about) })),
    []
  )
  return { ...state, show, update, close }
}
