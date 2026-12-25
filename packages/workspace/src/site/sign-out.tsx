import { UnsentDialog, useDialog, useText, whyRefused } from "@unitex/app-ui"
import type { Account } from "@unitex/server-api"
import { useState, type RefObject } from "react"

import { fileNameOf, saveFile } from "../device-files.ts"
import type { UnsentWork } from "../server/account-copies.ts"
import type { CopiedProject } from "../server/copies.ts"
import type { Site } from "./site.tsx"

interface Unsent {
  site: Site
  account: Account
  projects: CopiedProject[]
  /** A window did not answer, so nobody knows what is in it. */
  isSilent?: boolean
  /** What the person wants all the same. */
  goOn: () => Promise<void>
}

/** What the server does not have yet. What cannot be read cannot be kept. */
const findUnsent = ({ copies }: Site, account: Account) =>
  copies.unsentOf(account).catch((error: unknown): UnsentWork => {
    console.warn("The offline copies could not be read:", error)
    return { projects: [], isSilent: false }
  })
/** Only the projects. It does not say if a window did not answer. */
export const listUnsent = async (site: Site, account: Account) =>
  (await findUnsent(site, account)).projects

/** Asks before something deletes edits that no server has. */
export function useUnsentDialog({
  detail,
  confirm,
  focusAfter,
  onProblem,
}: {
  /** In place of the words about signing out. */
  detail?: string
  confirm?: string
  /** Takes the focus after confirming, if what had it before goes away. */
  focusAfter?: RefObject<HTMLElement | null>
  onProblem: (why: string) => void
}) {
  const text = useText()
  const unsent = useDialog<Unsent>()
  const [isBusy, setBusy] = useState(false)
  /** What the last download did not have. */
  const [missing, setMissing] = useState<string[]>([])

  const tryTo = async (work: () => Promise<void>) => {
    if (isBusy) return
    setBusy(true)
    try {
      await work()
    } catch (error) {
      console.warn("Leaving a server did not work:", error)
      onProblem(whyRefused(error, text))
    } finally {
      setBusy(false)
    }
  }
  return {
    /** One thing at a time, with its problems in `onProblem`. */
    tryTo,
    show(about: Unsent) {
      setMissing([])
      unsent.show(about)
    },
    dialog: (
      <UnsentDialog
        open={unsent.open}
        projects={unsent.about?.projects.map(({ name }) => name) ?? []}
        isSilent={unsent.about?.isSilent}
        detail={detail}
        confirm={confirm}
        focusAfter={focusAfter}
        problem={
          missing.length > 0
            ? `${text.incompleteCopyDetail} ${missing.join(", ")}`
            : null
        }
        onDownload={() =>
          void tryTo(async () => {
            const { site, account, projects } = unsent.about!
            const { zip, missing } = await site.copies.download(
              account,
              projects
            )
            const [only, ...others] = projects
            const name = others.length > 0 || !only ? "unitex" : only.name
            saveFile(`${fileNameOf(name)}.zip`, zip, "application/zip")
            setMissing(missing)
          })
        }
        onConfirm={() => {
          unsent.close()
          void tryTo(unsent.about!.goOn)
        }}
        onClose={unsent.close}
      />
    ),
  }
}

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
  const { show, tryTo, dialog } = useUnsentDialog({ onProblem })
  return {
    signOut: (site: Site, account: Account) =>
      void tryTo(async () => {
        // Without the server, nobody can sign out.
        await site.connection.client.getSession()
        const { projects, isSilent } = await findUnsent(site, account)
        const goOn = () => site.copies.signOut(account, onSignedOut)
        if (projects.length > 0 || isSilent) {
          show({ site, account, projects, isSilent, goOn })
        } else await goOn()
      }),
    dialog,
  }
}
