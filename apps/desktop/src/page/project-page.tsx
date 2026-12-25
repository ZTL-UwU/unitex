import { CannotOpen, OpeningProject } from "@unitex/app-ui"
import { projectIdSchema, type ProjectId } from "@unitex/project-model"
import { OpenedProject } from "@unitex/workspace/opened-project"
import { createLazyRoute, useNavigate } from "@tanstack/react-router"
import { useEffect, useMemo, useState } from "react"

import type { Choices, Compilers } from "../messages.ts"
import { useRefusedLink } from "./computer-settings.tsx"
import { desktop } from "./desktop.ts"
import { enginesFor } from "./engines.ts"
import { useDesktopMenu } from "./menu.ts"
import { storage } from "./storage.ts"
import { connectTexlab } from "./texlab.ts"
import { useComputer } from "./use-computer.tsx"

export const Route = createLazyRoute("/projects/$id")({
  component: ProjectPage,
})

function ProjectPage() {
  const navigate = useNavigate()
  const id = projectIdSchema.safeParse(Route.useParams().id).data
  return id ? (
    <ProjectHere key={id} id={id} />
  ) : (
    <CannotOpen
      problem="not-found"
      onAllProjects={() => void navigate({ to: "/" })}
    />
  )
}

/** First asks what applies to the project on this computer. */
function ProjectHere({ id }: { id: ProjectId }) {
  const [here, setHere] = useState<
    { compilers: Compilers; choices: Choices } | { error: unknown } | null
  >(null)
  useEffect(() => {
    Promise.all([desktop.getCompilers(), desktop.choices({ project: id })])
      .then(([compilers, choices]) => setHere({ compilers, choices }))
      .catch((error: unknown) => setHere({ error }))
  }, [id])
  if (!here) return <OpeningProject />
  // The page around this one shows it.
  if ("error" in here) throw here.error
  return <ProjectWithCompilers id={id} {...here} />
}

function ProjectWithCompilers({
  id,
  compilers,
  choices,
}: {
  id: ProjectId
  compilers: Compilers
  choices: Choices
}) {
  const computer = useComputer(id, compilers, choices)
  const menu = useDesktopMenu(computer.showSettings)
  const refused = useRefusedLink()
  const engines = useMemo(() => enginesFor(id, compilers), [id, compilers])
  return (
    <>
      <OpenedProject
        id={id}
        home={storage}
        engines={engines}
        connectLatexServer={connectTexlab}
        menu={menu}
        report={refused.report}
        onCloseReport={refused.close}
        computer={computer.parts}
      />
      {computer.dialogs}
    </>
  )
}
