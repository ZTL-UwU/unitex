import { CannotOpen } from "@unitex/app-ui"
import { projectIdSchema } from "@unitex/project-model"
import { createLazyRoute, useNavigate } from "@tanstack/react-router"

import { engines } from "./engines.ts"
import { OpenedProject } from "./opened-project.tsx"
import { storage } from "./storage.ts"

export const Route = createLazyRoute("/projects/$id")({
  component: ProjectPage,
})

function ProjectPage() {
  const navigate = useNavigate()
  const id = projectIdSchema.safeParse(Route.useParams().id).data
  return id ? (
    <OpenedProject key={id} id={id} home={storage} engines={engines} />
  ) : (
    <CannotOpen
      problem="not-found"
      onAllProjects={() => void navigate({ to: "/" })}
    />
  )
}
