import type { TexlabState } from "@unitex/app-ui"
import { createStore } from "@unitex/workspace"

import { desktop } from "./desktop.ts"

/** Whether this computer has TexLab. A download goes on while people work. */
export const texlabState = createStore<TexlabState>({
  is: "unsupported",
  download: null,
})

export async function findTexlab(): Promise<void> {
  const is = await desktop.findTexlab()
  const { download } = texlabState.getState()
  // What went wrong before is over.
  texlabState.set({ is, download: download === "running" ? download : null })
}

export async function downloadTexlab(): Promise<void> {
  texlabState.set({ download: "running" })
  try {
    const result = await desktop.downloadTexlab()
    if (result === "done")
      return texlabState.set({ is: "downloaded", download: null })
    texlabState.set({ download: result === "cancelled" ? null : result })
  } catch (error) {
    texlabState.set({ download: "failed" })
    throw error
  }
}
