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
import {
  InBrowser,
  InvitationPage,
  SignInPage,
  SignUpPage,
} from "./server-pages.tsx"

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
      <InBrowser />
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

/** Apart from `/projects/`, because another project can have the same ID. */
const serverProject = createRoute({
  getParentRoute: () => root,
  path: "/servers/$server/projects/$id",
}).lazy(() =>
  import("./project-page.tsx").then(({ ServerRoute }) => ServerRoute)
)
const signIn = createRoute({
  getParentRoute: () => root,
  path: "/servers/$server/sign-in",
  component: SignInPage,
})
const signUp = createRoute({
  getParentRoute: () => root,
  path: "/servers/$server/sign-up",
  component: SignUpPage,
})
const invitation = createRoute({
  getParentRoute: () => root,
  path: "/servers/$server/invite",
  component: InvitationPage,
})

const router = createRouter({
  routeTree: root.addChildren([
    projects,
    project,
    serverProject,
    signIn,
    signUp,
    invitation,
  ]),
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
