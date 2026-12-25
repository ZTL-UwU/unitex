import {
  ChangedOutside,
  FilesNotWritten,
  FolderTrouble,
  Message,
  OutsideChangesDialog,
  useComputerText,
  useDialog,
  useText,
} from "@unitex/app-ui"
import { createStore, useStore } from "@unitex/workspace"
import type {
  ComputerParts,
  OpenOnComputer,
} from "@unitex/workspace/opened-project"
import { TriangleAlertIcon } from "lucide-react"
import { useCallback, useMemo, useState, useSyncExternalStore } from "react"

import type { Choices, Compilers, Conflict, Input } from "../messages.ts"
import type { ProjectKey } from "../project-key.ts"
import { useComputerSettings } from "./computer-settings.tsx"
import { desktop } from "./desktop.ts"
import { folderDocument } from "./folder-document.ts"
import { nothingToSay, syncFolder, type FolderSync } from "./folder-sync.ts"

const noFolder = createStore(nothingToSay)

/**
 * What applies to one project on this computer: its folder, and whether its
 * document may run programs. The main process keeps both, and asks the person.
 */
export function useComputer(
  id: ProjectKey,
  { system }: Compilers,
  first: Choices
) {
  const text = useComputerText()
  const { somethingFailed } = useText()
  const [compilerChecks, setCompilerChecks] = useState(0)
  const settings = useComputerSettings(() =>
    setCompilerChecks((count) => count + 1)
  )
  const [choices, setChoices] = useState(first)
  const [problem, setProblem] = useState<string | null>(null)
  const [opened, setOpened] = useState<{
    it: OpenOnComputer
    sync: FolderSync
  } | null>(null)
  const sync = opened?.sync
  const document = useMemo(
    () => opened && folderDocument(opened.it.document),
    [opened]
  )
  const saveProblem = useSyncExternalStore(
    document?.subscribe ?? noFolder.subscribe,
    () => document?.getSaveProblem() ?? null
  )
  const state = useStore(sync ?? noFolder)
  const deciding = useDialog<true>()
  const [isBusy, setBusy] = useState(false)

  const ask = async (what: Input<"choices">["ask"]) => {
    const tell = settings.isOpen ? settings.setProblem : setProblem
    tell(null)
    try {
      const next = await desktop.choices({ project: id, ask: what })
      setChoices(next)
      if (next.problem) {
        const { title, detail } = text.folderProblem[next.problem]
        tell(detail ? `${title}. ${detail}` : `${title}.`)
      }
      if (next.isNameUnknown) tell(text.shellEscapeNameUnknown)
      if (next.isAccountUnknown) tell(text.accountUnknown)
      const isAboutFolder =
        what === "chooseFolder" ||
        what === "leaveFolder" ||
        what === "repairRecords"
      if (isAboutFolder) void sync?.retry()
    } catch (error) {
      console.error(error)
      // It can hold all the same, only not after a restart.
      const now = await desktop.choices({ project: id }).catch(() => choices)
      setChoices(now)
      const isTakenBack = what === "forbidShellEscape" && !now.shellEscape
      tell(isTakenBack ? text.takenBackUntilQuit : somethingFailed)
    }
  }
  const choose = () => void ask("chooseFolder")
  const leave = () => void ask("leaveFolder")
  const show = () => void ask("showFolder")

  const follow = useCallback(
    (it: OpenOnComputer) => {
      const sync = syncFolder({
        id,
        document: folderDocument(it.document),
        blobs: it.storage.blobs,
        ask: desktop.folder,
      })
      setOpened({ it, sync })
      const check = () => void sync.check()
      addEventListener("focus", check)
      addEventListener("pagehide", sync.flush)
      return () => {
        removeEventListener("focus", check)
        removeEventListener("pagehide", sync.flush)
        sync.stop()
        setOpened(null)
      }
    },
    [id]
  )

  const { folder, shellEscape } = choices
  const { conflicts, failed, skipped, notTaken } = state
  const isLatex = document?.project.view.target?.language === "latex"
  const parts: ComputerParts = {
    system,
    shellEscape,
    follow,
    compilerChecks,
    onOpenFolder: folder ? show : undefined,
    notice: (
      <>
        {problem && (
          <Message
            layout="bar"
            icon={<TriangleAlertIcon className="text-warning!" />}
            title={problem}
            onClose={() => setProblem(null)}
          />
        )}
        {folder && state.problem && (
          <FolderTrouble
            problem={state.problem}
            folder={folder}
            isStored={saveProblem === null}
            onRetry={() => void sync?.retry()}
            onStartOver={() => void sync?.retry(true)}
            onRepair={() => void ask("repairRecords")}
            onChoose={choose}
            onLeave={leave}
          />
        )}
        {conflicts.length > 0 && !state.problem && (
          <ChangedOutside
            count={conflicts.length}
            onDecide={() => deciding.show(true)}
          />
        )}
        {failed.length > 0 && !state.problem && (
          <FilesNotWritten files={failed} onRetry={() => void sync?.check()} />
        )}
      </>
    ),
  }
  return {
    parts,
    showSettings: settings.show,
    dialogs: (
      <>
        {settings.dialog({
          folder,
          skipped,
          shellEscape: isLatex ? shellEscape : null,
          onChooseFolder: choose,
          onOpenFolder: show,
          onLeaveFolder: leave,
          onShellEscape: (isAllowed) =>
            void ask(isAllowed ? "allowShellEscape" : "forbidShellEscape"),
        })}
        <OutsideChangesDialog<Conflict>
          open={deciding.open && !state.problem}
          changes={conflicts}
          notTaken={notTaken}
          isBusy={isBusy}
          onKeep={(changes, which) => {
            setBusy(true)
            void sync?.resolve(changes, which).then(() => {
              setBusy(false)
              if (sync.getState().conflicts.length === 0) deciding.close()
            })
          }}
          onCheck={() => void sync?.check()}
          onClose={deciding.close}
          onFocusAfter={() => opened?.it.focusEditor()}
        />
      </>
    ),
  }
}
