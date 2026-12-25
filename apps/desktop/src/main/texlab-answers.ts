import { join } from "node:path"
import { app, session } from "electron"

import type { Output } from "../messages.ts"
import type { texlabRequests } from "../texlab.ts"
import type { Answers } from "./messages.ts"
import { downloadTexlab, texlabRelease } from "./texlab-download.ts"
import { createTexlab, findTexlab } from "./texlab.ts"

/**
 * Answers the page's messages about TexLab. Call it once the app is ready. No
 * program is started from `projectFolders`, which collaborators write to.
 */
export function answerTexlab(
  projectFolders: () => string[]
): Pick<Answers, keyof typeof texlabRequests> {
  const folder = join(app.getPath("userData"), "texlab")
  const find = () => findTexlab(folder, projectFolders())
  const texlab = createTexlab({
    folder,
    find: async () => (await find())?.program ?? null,
  })
  app.on("will-quit", () => texlab.close())
  // The page cannot say that the project is closed when it is gone itself.
  app.on("web-contents-created", (_, contents) => {
    contents.on("did-navigate", () => texlab.close())
    contents.on("render-process-gone", () => texlab.close())
    contents.on("destroyed", () => texlab.close())
  })

  let download: Promise<Output<"downloadTexlab">> | null = null
  let cancel = new AbortController()

  return {
    completeLatex: texlab.complete,
    explainLatex: texlab.explain,
    closeLatex: (project) => void texlab.close(project),
    findTexlab: async () =>
      (await find())?.origin ?? (texlabRelease ? "missing" : "unsupported"),
    async downloadTexlab() {
      if (!texlabRelease) return "failed"
      // One that was just cancelled takes a moment to end.
      while (download && cancel.signal.aborted) await download
      cancel = download ? cancel : new AbortController()
      download ??= downloadTexlab({
        folder,
        release: texlabRelease,
        // The page's own session has no way to a network.
        fetch: (address, init) =>
          session.fromPartition("downloads").fetch(address, init),
        signal: cancel.signal,
      }).finally(() => (download = null))
      const result = await download
      // The next question finds it.
      if (result === "done") texlab.close()
      return result
    },
    cancelTexlabDownload: () => void cancel.abort(),
  }
}
