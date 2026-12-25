import {
  ConfirmDialog,
  Message,
  ServersSection,
  TextDialog,
  useComputerText,
  useDialog,
  useText,
  type ListedServer,
} from "@unitex/app-ui"
import { Button } from "@unitex/ui/components/button"
import { useStores } from "@unitex/workspace"
import type { ServerState } from "@unitex/workspace/server"
import {
  listUnsent,
  serverProblemOf,
  useAccountActions,
  useGo,
  useUnsentDialog,
} from "@unitex/workspace/site"
import { ServerOffIcon } from "lucide-react"
import { useMemo, useRef } from "react"

import {
  invitationTokens,
  pagesOf,
  servers,
  type DesktopSite,
} from "./servers.ts"

/** The list of servers, what to say about them, and the dialogs for both. */
export function useServers(
  sites: readonly DesktopSite[],
  onProblem: (why: string) => void
) {
  const general = useText()
  const text = useComputerText()
  const go = useGo()
  const connections = useMemo(
    () => sites.map(({ connection }) => connection),
    [sites]
  )
  const states = useStores<ServerState>(connections)
  const adding = useDialog<true>()
  const addButton = useRef<HTMLButtonElement>(null)
  const removing = useDialog<{ site: DesktopSite; isWaiting: boolean }>()
  const { showAccount, invite, signOut, dialogs } = useAccountActions({
    onProblem,
  })
  const unsent = useUnsentDialog({
    detail: text.removeUnsentDetail,
    confirm: text.removeAnyway,
    focusAfter: addButton,
    onProblem,
  })

  const problemOf = (site: DesktopSite, i: number) =>
    serverProblemOf(site, states[i]!, general)
  const listed = sites.map((site, i): ListedServer => {
    const { id, name } = site
    const state = states[i]!
    const { account } = state
    const problem = problemOf(site, i)
    if (problem) return { id, name, state: { is: "problem", ...problem } }
    if (account) {
      const { email, isAdmin } = account
      return { id, name, state: { is: "signed-in", email, isAdmin } }
    }
    if (state.status !== "ready") return { id, name, state: null }
    const isFirst = state.options.signUp === "first"
    return { id, name, state: { is: "signed-out", isFirst } }
  })
  /** Only of servers whose projects they miss. The others are below. */
  const inTrouble = sites.flatMap((site, i) => {
    const problem = problemOf(site, i)
    return problem && states[i]!.account ? [{ site, problem }] : []
  })

  const add = async (written: string) => {
    if (!written) return text.serverNotAdded.address
    const { address, token } = readInvitation(written)
    const result = await servers.add(address).catch((error: unknown) => {
      console.error(error)
      return { problem: "failed" as const, to: undefined }
    })
    // They said no in the dialog of the system, and can change the address.
    if (result === null) return null
    if ("problem" in result) {
      const why = text.serverNotAdded[result.problem]
      return result.to ? `${why} ${text.movedTo(result.to)}` : why
    }
    const { site } = result
    adding.close()
    if (token) invitationTokens.set(site.id, token)
    await go(token ? pagesOf(site.id).invitation : site.pages.signIn())
    return null
  }

  const withSite =
    (work: (site: DesktopSite, state: ServerState) => void) => (id: string) => {
      const i = sites.findIndex((site) => site.id === id)
      if (sites[i]) work(sites[i], states[i]!)
    }
  const askToRemove = (site: DesktopSite, { account }: ServerState) =>
    void unsent.tryTo(async () => {
      const goOn = () => servers.remove(site)
      const projects = account ? await listUnsent(site, account) : []
      if (account && projects.length > 0) {
        return unsent.show({ site, account, projects, goOn })
      }
      removing.show({ site, isWaiting: await site.copies.isWaiting() })
    })

  const [first] = inTrouble
  return {
    notice: first && (
      <Message
        layout="bar"
        icon={<ServerOffIcon className="text-warning!" />}
        title={
          inTrouble.length === 1
            ? text.serverSays(first.site.name, first.problem.title)
            : text.serversInTrouble(inTrouble.map(({ site }) => site.name))
        }
        detail={
          inTrouble.length === 1
            ? first.problem.detail
            : text.serversInTroubleDetail
        }
        actions={
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              for (const { site } of inTrouble) void site.connection.refresh()
            }}
          >
            {general.tryAgain}
          </Button>
        }
      />
    ),
    section: (
      <ServersSection
        servers={listed}
        addButton={addButton}
        onAdd={() => adding.show(true)}
        onSignIn={withSite((site) => void go(site.pages.signIn()))}
        onAccount={withSite(
          (site, { account }) => account && showAccount(site, account)
        )}
        onInvite={withSite(invite)}
        onSignOut={withSite(
          (site, { account }) => account && signOut(site, account)
        )}
        onRetry={withSite((site) => void site.connection.refresh())}
        onRemove={withSite(askToRemove)}
      />
    ),
    dialogs: (
      <>
        {dialogs}
        {unsent.dialog}
        <TextDialog
          open={adding.open}
          title={text.addServer}
          detail={text.addServerDetail}
          label={text.serverAddress}
          hint={text.serverAddressHint}
          submit={text.add}
          onSubmit={add}
          onClose={adding.close}
        />
        <ConfirmDialog
          open={removing.open}
          destructive
          focusAfter={addButton}
          title={text.removeServerTitle(removing.about?.site.name ?? "")}
          detail={
            removing.about?.isWaiting
              ? `${text.removeServerDetail} ${text.removeWaitingDetail}`
              : text.removeServerDetail
          }
          confirm={text.removeServer}
          onConfirm={() => {
            removing.close()
            void unsent.tryTo(() => servers.remove(removing.about!.site))
          }}
          onClose={removing.close}
        />
      </>
    ),
  }
}

/** The token is only for the server's own page, and not part of its address. */
function readInvitation(written: string) {
  const at = written.indexOf("#")
  if (at < 0) return { address: written, token: "" }
  const address = written.slice(0, at)
  const isInvitation = /\/invite\/?$/.test(address)
  return { address, token: isInvitation ? written.slice(at + 1) : "" }
}
