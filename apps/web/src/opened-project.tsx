import { ConfirmDialog, useText } from "@unitex/app-ui"
import type { SaveProblem } from "@unitex/workspace"
import {
  ProjectWindow,
  type ProjectWindowProps,
} from "@unitex/workspace/window"
import { useBlocker, useNavigate } from "@tanstack/react-router"
import { useCallback, useState } from "react"

import { useShellMenu } from "./shell-menu.tsx"

/** The window of a project, with what this shell adds to every one. */
export function OpenedProject(
  props: Pick<
    ProjectWindowProps,
    "home" | "id" | "engines" | "accountMenu" | "report" | "onCloseReport"
  >
) {
  const text = useText()
  const navigate = useNavigate()
  const { items, themeMenu, dialog } = useShellMenu()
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
        menuItems={items}
        themeMenu={themeMenu}
        onSaveProblem={setSaveProblem}
      />
      {dialog}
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
