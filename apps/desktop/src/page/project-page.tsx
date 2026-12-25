import { CannotOpen } from "@unitex/app-ui"
import { projectIdSchema } from "@unitex/project-model"
import { OpenedProject } from "@unitex/workspace/opened-project"
import { createLazyRoute, useNavigate } from "@tanstack/react-router"

import { engines } from "./engines.ts"
import { useDesktopMenu } from "./menu.ts"
import { storage } from "./storage.ts"
import { connectTexlab } from "./texlab.ts"

export const Route = createLazyRoute("/projects/$id")({
  component: ProjectPage,
})

function ProjectPage() {
  const navigate = useNavigate()
  const menu = useDesktopMenu()
  const id = projectIdSchema.safeParse(Route.useParams().id).data
  return id ? (
    <OpenedProject
      key={id}
      id={id}
      home={storage}
      engines={engines}
      connectLatexServer={connectTexlab}
      menu={menu}
    />
  ) : (
    <CannotOpen
      problem="not-found"
      onAllProjects={() => void navigate({ to: "/" })}
    />
  )
}
