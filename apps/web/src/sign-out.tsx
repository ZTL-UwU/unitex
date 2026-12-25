import { UnsentDialog, useDialog, useText, whyRefused } from "@unitex/app-ui"
import type { Account } from "@unitex/server-api"
import { fileNameOf, saveFile } from "@unitex/workspace"
import type { CopiedProject } from "@unitex/workspace/server"
import { useState } from "react"

import { copies, server } from "./server.ts"

/**
 * Signing out deletes the offline copies from this device. If the server does
 * not have everything in them yet, this asks first.
 */
export function useSignOut({
  onSignedOut,
  onProblem,
}: {
  /** Before this page hears of it, so that it can leave. */
  onSignedOut?: () => Promise<void>
  onProblem: (why: string) => void
}) {
  const text = useText()
  const unsent = useDialog<{ account: Account; projects: CopiedProject[] }>()
  const [isBusy, setBusy] = useState(false)
  /** What the last download did not have. */
  const [missing, setMissing] = useState<string[]>([])

  const tryTo = async (work: () => Promise<void>) => {
    if (isBusy) return
    setBusy(true)
    try {
      await work()
    } catch (error) {
      console.warn("Signing out did not work:", error)
      onProblem(whyRefused(error, text))
    } finally {
      setBusy(false)
    }
  }
  const signOut = (account: Account) =>
    tryTo(async () => {
      // Without the server, nobody can sign out.
      await server.client.getSession()
      const projects = await copies
        .unsentOf(account)
        .catch((error: unknown) => {
          // What cannot be read cannot be kept either.
          console.warn("The offline copies could not be read:", error)
          return []
        })
      setMissing([])
      if (projects.length > 0) unsent.show({ account, projects })
      else await copies.signOut(account, onSignedOut)
    })

  const dialog = (
    <UnsentDialog
      open={unsent.open}
      projects={unsent.about?.projects.map(({ name }) => name) ?? []}
      problem={
        missing.length > 0
          ? `${text.incompleteCopyDetail} ${missing.join(", ")}`
          : null
      }
      onDownload={() =>
        void tryTo(async () => {
          const { account, projects } = unsent.about!
          const { zip, missing } = await copies.download(account, projects)
          const [only, ...others] = projects
          const name = others.length > 0 || !only ? "unitex" : only.name
          saveFile(`${fileNameOf(name)}.zip`, zip, "application/zip")
          setMissing(missing)
        })
      }
      onSignOut={() => {
        unsent.close()
        void tryTo(() => copies.signOut(unsent.about!.account, onSignedOut))
      }}
      onClose={unsent.close}
    />
  )
  return { signOut: (account: Account) => void signOut(account), dialog }
}
