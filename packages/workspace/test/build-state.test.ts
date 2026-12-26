import type { SchedulerState } from "@unitex/compiler-api/scheduler"
import { createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, test } from "vitest"

import type { CompileState } from "../src/compile-session.ts"
import { useBuildState } from "../src/window/build-state.ts"

const stateOf = (status: SchedulerState["status"]): CompileState => ({
  problem: null,
  choice: null,
  finalChoice: null,
  luaMismatch: false,
  fileProblems: [],
  live: {
    status,
    stage: null,
    failure: null,
    result: { ok: true, revision: 1, late: false },
    diagnostics: { items: [] },
  } as unknown as SchedulerState,
})

const root = createRoot(document.createElement("div"))

test("says that a build runs only if it takes a while", async () => {
  const seen: (string | null)[] = []
  function Status({ compile }: { compile: CompileState }) {
    const { stage } = useBuildState(compile)
    if (stage !== seen.at(-1)) seen.push(stage)
    return null
  }
  const show = (status: SchedulerState["status"]) =>
    root.render(createElement(Status, { compile: stateOf(status) }))
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

  show("idle")
  for (let i = 0; i < 4; i++) {
    show("compiling")
    await wait(150)
    show("idle")
    await wait(20)
  }
  expect(seen).toEqual([null])
  show("compiling")
  await wait(700)
  show("idle")
  await wait(50)
  expect(seen).toEqual([null, "running", null])
  root.unmount()
})
