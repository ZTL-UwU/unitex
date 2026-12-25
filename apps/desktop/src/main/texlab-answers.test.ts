import { beforeEach, expect, test, vi } from "vitest"

import { answerTexlab } from "./texlab-answers.ts"
import { texlabRelease } from "./texlab-download.ts"

const fetch = vi.hoisted(() => vi.fn())
vi.mock("electron", () => ({
  app: { getPath: () => "/none", on: () => {} },
  session: { fromPartition: () => ({ fetch }) },
}))
beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}))

test.skipIf(!texlabRelease)(
  "downloads again right after a cancel",
  async () => {
    fetch.mockImplementationOnce(
      (_: string, { signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("Aborted")))
        )
    )
    fetch.mockRejectedValueOnce(new Error("No network"))
    const answers = answerTexlab(() => [])
    const download = () => answers.downloadTexlab(undefined, null as never)
    const first = download()
    const joined = download()
    void answers.cancelTexlabDownload(undefined, null as never)
    const second = download()
    expect(await Promise.all([first, joined])).toEqual([
      "cancelled",
      "cancelled",
    ])
    expect(await second).toBe("offline")
    expect(fetch).toHaveBeenCalledTimes(2)
  }
)
