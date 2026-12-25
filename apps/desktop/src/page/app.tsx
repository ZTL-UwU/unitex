import { CannotOpen } from "@unitex/app-ui"
import { useTheme } from "@unitex/workspace/shell"
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router"
import { useEffect } from "react"

import { desktop } from "./desktop.ts"
import { ProjectsPage } from "./projects-page.tsx"

const goHome = () => void router.navigate({ to: "/" })
const reload = () => location.reload()

/**
 * Moves the window on pages without a `TopBar`. It comes before the page, so
 * `no-drag` in the page takes its part out: see `desktop.css`.
 */
const TitleBar = () => (
  <div className="pointer-events-none fixed inset-x-0 top-0 h-11 [app-region:drag]" />
)

const root = createRootRoute({
  component: () => (
    <div className="h-svh bg-sidebar">
      <TitleBar />
      <Outlet />
    </div>
  ),
  notFoundComponent: () => (
    <CannotOpen problem="address" onAllProjects={goHome} />
  ),
  errorComponent: () => (
    <div className="h-svh bg-sidebar">
      <TitleBar />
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
  defaultPreload: "intent",
})
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}

export function App() {
  const { theme } = useTheme()
  useEffect(() => void desktop.setTheme(theme).catch(console.error), [theme])
  return <RouterProvider router={router} />
}
