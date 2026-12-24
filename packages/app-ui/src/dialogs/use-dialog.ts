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
  return { ...state, show, close }
}
