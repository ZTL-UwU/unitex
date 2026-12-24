import type { BuildState } from "@unitex/app-ui"
import type { Diagnostic } from "@unitex/compiler-api"
import { useEffect, useState } from "react"

import type { CompileState } from "../compile-session.ts"

/** How long a build may take before the status says that one runs. */
const MOMENT = 500

type BusyState = "queued" | "loading" | "running"

export function busyState({ choice, problem, live }: CompileState) {
  if (!live) return choice || problem ? null : "loading"
  if (live.status === "opening") return live.stage ?? "loading"
  const isBusy = live.status === "compiling" || live.status === "exporting"
  return isBusy ? (live.stage ?? "running") : null
}

export const countOf = (
  items: readonly Diagnostic[],
  severity: Diagnostic["severity"]
) => items.filter((item) => item.severity === severity).length

function restingState({ live, choice }: CompileState): BuildState {
  if (choice?.problem && choice.unavailable.some((e) => e.missing.length > 0)) {
    return { state: "missing" }
  }
  if (!live) return { state: "idle" }
  if (live.failure) {
    const { reason } = live.failure.failure
    return { state: reason === "missing" ? "missing" : "failed" }
  }
  if (!live.result) return { state: "idle" }
  const { items } = live.diagnostics
  return {
    state: "done",
    errors: countOf(items, "error"),
    warnings: countOf(items, "warning"),
  }
}

/** Steady while someone types: a quick build changes nothing but its result. */
export function useBuildState(compile: CompileState): BuildState {
  const busy: BusyState | null = busyState(compile)
  const isSlow = useIsLong(busy !== null)
  const resting = restingState(compile)
  return busy && (isSlow || resting.state === "idle")
    ? { state: busy }
    : resting
}

function useIsLong(isOn: boolean): boolean {
  const [isLong, setLong] = useState(false)
  useEffect(() => {
    if (!isOn) return
    const timer = setTimeout(() => setLong(true), MOMENT)
    return () => {
      clearTimeout(timer)
      setLong(false)
    }
  }, [isOn])
  return isLong
}
