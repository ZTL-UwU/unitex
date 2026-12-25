import { Button } from "@unitex/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@unitex/ui/components/dialog"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
} from "@unitex/ui/components/item"
import { cn } from "@unitex/ui/lib/utils"
import {
  LogOutIcon,
  PlusIcon,
  ServerIcon,
  ServerOffIcon,
  UnplugIcon,
  UserIcon,
  UserPlusIcon,
} from "lucide-react"
import { useId, type RefObject } from "react"

import { MoreMenu } from "../menu.tsx"
import { useText } from "../text.ts"
import { useComputerText } from "./text.ts"

export interface ListedServer {
  id: string
  /** Its address, without `https://`. */
  name: string
  /** Null while it is asked. */
  state:
    | null
    | { is: "signed-in"; email: string; isAdmin: boolean }
    /** `isFirst`: nobody has an account there yet. */
    | { is: "signed-out"; isFirst: boolean }
    | { is: "problem"; title: string; detail: string }
}

/** The servers that the person added, below the projects. */
export function ServersSection({
  servers,
  addButton,
  onAdd,
  onSignIn,
  onAccount,
  onInvite,
  onSignOut,
  onRetry,
  onRemove,
}: {
  servers: readonly ListedServer[]
  /** Takes the focus after a server was removed. */
  addButton: RefObject<HTMLButtonElement | null>
  onAdd: () => void
  onSignIn: (id: string) => void
  onAccount: (id: string) => void
  onInvite: (id: string) => void
  onSignOut: (id: string) => void
  onRetry: (id: string) => void
  onRemove: (id: string) => void
}) {
  const general = useText()
  const text = useComputerText()
  const title = useId()

  const actionsFor = ({ id, state }: ListedServer) => [
    ...(state?.is === "signed-in"
      ? [
          {
            label: general.account,
            icon: <UserIcon />,
            onSelect: () => onAccount(id),
          },
          ...(state.isAdmin
            ? [
                {
                  label: general.inviteToServer,
                  icon: <UserPlusIcon />,
                  onSelect: () => onInvite(id),
                },
              ]
            : []),
          {
            label: general.signOut,
            icon: <LogOutIcon />,
            onSelect: () => onSignOut(id),
          },
        ]
      : []),
    {
      label: text.removeServer,
      icon: <UnplugIcon />,
      destructive: true,
      onSelect: () => onRemove(id),
    },
  ]

  return (
    <section aria-labelledby={title} className="mt-4 flex flex-col gap-3">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h3 id={title} className="text-base font-medium">
          {text.servers}
        </h3>
        <Button ref={addButton} size="sm" variant="outline" onClick={onAdd}>
          <PlusIcon data-icon="inline-start" />
          {text.addServer}
        </Button>
      </div>
      {servers.length === 0 ? (
        <p className="max-w-prose text-sm text-muted-foreground">
          {text.serversDetail}
        </p>
      ) : (
        <ItemGroup
          aria-labelledby={title}
          className="-mx-3 w-auto gap-0.5! max-sm:-mx-2"
        >
          {servers.map((server) => {
            const { id, name, state } = server
            return (
              <Item
                key={id}
                role="listitem"
                size="xs"
                className="min-h-14 flex-nowrap gap-3 px-3 max-sm:px-2"
              >
                <ItemMedia className="size-8 rounded-lg bg-muted text-muted-foreground">
                  {state?.is === "problem" ? (
                    <ServerOffIcon className="size-4 text-warning" />
                  ) : (
                    <ServerIcon className="size-4" />
                  )}
                </ItemMedia>
                <ItemContent className="min-w-0 gap-0">
                  <span className="truncate font-medium" title={name}>
                    {name}
                  </span>
                  <span
                    className={cn(
                      "text-xs wrap-anywhere",
                      state?.is !== "problem" && "text-muted-foreground"
                    )}
                  >
                    {state === null
                      ? general.connecting
                      : state.is === "signed-in"
                        ? text.signedInAs(state.email)
                        : state.is === "problem"
                          ? state.title
                          : state.isFirst
                            ? text.noAccountYet
                            : text.notSignedIn}
                  </span>
                  {state?.is === "problem" && (
                    <span className="max-w-prose text-xs wrap-anywhere text-muted-foreground">
                      {state.detail}
                    </span>
                  )}
                </ItemContent>
                <ItemActions>
                  {state?.is === "signed-out" && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={text.ofServer(
                        state.isFirst ? general.createAccount : general.signIn,
                        name
                      )}
                      onClick={() => onSignIn(id)}
                    >
                      {state.isFirst ? general.createAccount : general.signIn}
                    </Button>
                  )}
                  {state?.is === "problem" && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={text.ofServer(general.tryAgain, name)}
                      onClick={() => onRetry(id)}
                    >
                      {general.tryAgain}
                    </Button>
                  )}
                  <MoreMenu
                    label={text.serverActions(name)}
                    items={actionsFor(server)}
                  />
                </ItemActions>
              </Item>
            )
          })}
        </ItemGroup>
      )}
    </section>
  )
}

/** While someone signs in with their own browser. */
export function InBrowserDialog({
  open,
  server,
  onCancel,
}: {
  open: boolean
  server: string
  onCancel: () => void
}) {
  const { cancel } = useText()
  const text = useComputerText()
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{text.continueInBrowser}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {text.continueInBrowserDetail(server)}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {cancel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
