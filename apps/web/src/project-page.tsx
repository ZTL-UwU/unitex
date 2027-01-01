import { typstPackagesUrl } from "@unitex/compiler-typst/policy"
import { CannotOpen } from "@unitex/app-ui"
import { projectIdSchema } from "@unitex/project-model"
import { OpenedProject } from "@unitex/workspace/opened-project"
import { useShellMenu } from "@unitex/workspace/shell"
import { createLazyRoute, useNavigate } from "@tanstack/react-router"

import { engines } from "./engines.ts"
import { storage } from "./storage.ts"

export const Route = createLazyRoute("/projects/$id")({
  component: ProjectPage,
})

function ProjectPage() {
  const navigate = useNavigate()
  const menu = useShellMenu(__APP_VERSION__)
  const id = projectIdSchema.safeParse(Route.useParams().id).data
  return id ? (
    <OpenedProject
      key={id}
      id={id}
      home={storage}
      engines={engines}
      typstPackagesUrl={typstPackagesUrl}
      menu={menu}
    />
  ) : (
    <CannotOpen
      problem="not-found"
      onAllProjects={() => void navigate({ to: "/" })}
    />
  )
}
