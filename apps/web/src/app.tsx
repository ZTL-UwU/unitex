import { CannotOpen } from "@unitex/app-ui"
import { readSignInSearch } from "@unitex/workspace/site"
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  RouterProvider,
} from "@tanstack/react-router"

import { ProjectsPage } from "./projects-page.tsx"
import { InvitationPage, SignInPage, SignUpPage } from "./server-pages.tsx"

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
  beforeLoad({ search }) {
    // The server sends people here if it does not know where they came from.
    const { error, provider } = readSignInSearch(search)
    if (error) throw redirect({ to: "/sign-in", search: { error, provider } })
  },
  component: ProjectsPage,
})
// The editor and the preview load with this page.
const project = createRoute({
  getParentRoute: () => root,
  path: "/projects/$id",
}).lazy(() => import("./project-page.tsx").then(({ Route }) => Route))

const signIn = createRoute({
  getParentRoute: () => root,
  path: "/sign-in",
  validateSearch: readSignInSearch,
  component: SignInPage,
})
const signUp = createRoute({
  getParentRoute: () => root,
  path: "/sign-up",
  validateSearch: readSignInSearch,
  component: SignUpPage,
})
const invitation = createRoute({
  getParentRoute: () => root,
  path: "/invite",
  component: InvitationPage,
})
/** Apart from `/projects/`, whose addresses only work in this browser. */
const serverProject = createRoute({
  getParentRoute: () => root,
  path: "/server/projects/$id",
}).lazy(() => import("./server-project-page.tsx").then(({ Route }) => Route))

const router = createRouter({
  routeTree: root.addChildren([
    projects,
    project,
    signIn,
    signUp,
    invitation,
    serverProject,
  ]),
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
