import { CannotOpen, ConfirmDialog, useText } from "@unitex/app-ui"
import { projectIdSchema } from "@unitex/project-model"
import type { SaveProblem } from "@unitex/workspace"
import { ProjectWindow } from "@unitex/workspace/window"
import {
  createLazyRoute,
  useBlocker,
  useNavigate,
} from "@tanstack/react-router"
import { useCallback, useState } from "react"

import { engines } from "./engines.ts"
import { useShellMenu } from "./shell-menu.tsx"
import { storage } from "./storage.ts"

export const Route = createLazyRoute("/projects/$id")({
  component: ProjectPage,
})

function ProjectPage() {
  const text = useText()
  const navigate = useNavigate()
  const id = projectIdSchema.safeParse(Route.useParams().id).data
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

  if (!id) return <CannotOpen problem="not-found" onAllProjects={goHome} />
  return (
    <>
      <ProjectWindow
        key={id}
        id={id}
        storage={storage}
        engines={engines}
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
