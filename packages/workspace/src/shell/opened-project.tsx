import { ConfirmDialog, useText } from "@unitex/app-ui"
import { useBlocker, useNavigate } from "@tanstack/react-router"
import { useCallback, useState } from "react"

import type { SaveProblem } from "../document-session.ts"
import {
  ProjectWindow,
  type ProjectWindowProps,
} from "../window/project-window.tsx"
export type {
  ComputerParts,
  OpenOnComputer,
} from "../window/project-window.tsx"
import type { ShellMenu } from "./shell-menu.tsx"

/**
 * The window of a project, with what the shells add to every one. The list of
 * projects has to be at `/`.
 */
export function OpenedProject({
  menu,
  ...props
}: Pick<
  ProjectWindowProps,
  | "home"
  | "id"
  | "engines"
  | "connectLatexServer"
  | "typstPackagesUrl"
  | "accountMenu"
  | "place"
  | "report"
  | "onCloseReport"
  | "computer"
> & {
  menu: ShellMenu
}) {
  const text = useText()
  const navigate = useNavigate()
  const [saveProblem, setSaveProblem] = useState<SaveProblem | null>(null)
  const { status, proceed, reset } = useBlocker({
    shouldBlockFn: () => true,
    disabled: saveProblem === null,
    // The document's own session asks before the page is left.
    enableBeforeUnload: false,
    withResolver: true,
  })
  const goHome = useCallback(() => void navigate({ to: "/" }), [navigate])
  return (
    <>
      <ProjectWindow
        {...props}
        onAllProjects={goHome}
        app={menu.app}
        onSaveProblem={setSaveProblem}
      />
      {menu.dialog}
      <ConfirmDialog
        open={status === "blocked"}
        destructive
        title={text.leaveUnsaved}
        detail={text.leaveUnsavedDetail}
        confirm={text.leave}
        cancel={text.stay}
        onConfirm={() => proceed?.()}
        onClose={() => reset?.()}
      />
    </>
  )
}
