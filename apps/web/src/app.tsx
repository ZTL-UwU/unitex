import { CannotOpen } from "@unitex/app-ui"
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router"

import { ProjectsPage } from "./projects-page.tsx"

const goHome = () => void router.navigate({ to: "/" })
const reload = () => location.reload()

const root = createRootRoute({
  component: () => (
    <div className="h-svh bg-sidebar">
      <Outlet />
    </div>
  ),
  notFoundComponent: () => (
    <CannotOpen problem="address" onAllProjects={goHome} />
  ),
  errorComponent: () => (
    <div className="h-svh bg-sidebar">
      <CannotOpen problem="crashed" onReload={reload} />
    </div>
  ),
})
const projects = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: ProjectsPage,
})
// The editor and the preview load with this page.
const project = createRoute({
  getParentRoute: () => root,
  path: "/projects/$id",
}).lazy(() => import("./project-page.tsx").then(({ Route }) => Route))

const router = createRouter({
  routeTree: root.addChildren([projects, project]),
  // Starts loading when someone points at a link.
  defaultPreload: "intent",
})
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}

export function App() {
  // Without it, browsers have no storage locks and no hashes for us.
  if (!isSecureContext) {
    return (
      <div className="h-svh bg-sidebar">
        <CannotOpen problem="insecure" />
      </div>
    )
  }
  return <RouterProvider router={router} />
}
