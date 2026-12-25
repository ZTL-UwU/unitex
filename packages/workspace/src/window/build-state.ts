import type { BuildStage, BuildTrouble } from "@unitex/app-ui"
import type { Diagnostic } from "@unitex/compiler-api"
import { useEffect, useState } from "react"

import type { CompileState } from "../compile-session.ts"

/** How long a build may take before the button says that one runs. */
const MOMENT = 500

/** Making a PDF has a sign of its own. */
export function busyStage({
  choice,
  problem,
  live,
}: CompileState): BuildStage | null {
  if (!live) return choice || problem ? null : "loading"
  if (live.status === "opening") return live.stage ?? "loading"
  return live.status === "compiling" ? (live.stage ?? "running") : null
}

export const countOf = (
  items: readonly Diagnostic[],
  severity: Diagnostic["severity"]
) => items.filter((item) => item.severity === severity).length

function troubleOf({
  live,
  choice,
  problem,
}: CompileState): BuildTrouble | null {
  if (choice?.problem && choice.unavailable.some((e) => e.missing.length > 0)) {
    return "missing"
  }
  if (live?.failure) {
    return live.failure.failure.reason === "missing" ? "missing" : "failed"
  }
  return problem || (choice && !choice.chosen) ? "not-built" : null
}

/** Steady while someone types: a quick build changes nothing but its result. */
export function useBuildState(compile: CompileState): {
  stage: BuildStage | null
  trouble: BuildTrouble | null
} {
  const stage = busyStage(compile)
  const isSlow = useIsLong(stage !== null)
  const trouble = troubleOf(compile)
  const isFirst = !trouble && !compile.live?.result
  return { stage: isSlow || isFirst ? stage : null, trouble }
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
