import type { Role } from "@unitex/server-api"
import { Button } from "@unitex/ui/components/button"
import { LinkIcon, UnlinkIcon, UserCheckIcon } from "lucide-react"
import { useState, type ReactNode } from "react"

import { FormPage, PageMessage } from "../frame/page.tsx"
import { Segmented } from "../segmented.tsx"
import type { FormProblem } from "../server-problem.ts"

import { useText } from "../text.ts"
import { ServerForm, type SubmitForm } from "./form.tsx"
import { SignInForm, SignUpForm, type Provider } from "./sign-in.tsx"

export interface OpenedInvitation {
  invitedBy: string
  /** Null if it only creates an account. */
  project: {
    name: string
    role: Role
    /** What whoever is signed in is in it already, or null. */
    ownRole: Role | null
  } | null
  /** Null if it never expires. */
  expiresAt: Date | null
}

/** A valid invitation, with what someone has to do to accept it. */
export function InvitationScreen({
  server,
  invitation: { invitedBy, project, expiresAt },
  account,
  providers,
  onSignIn,
  onSignUp,
  onJoin,
  onOtherAccount,
}: {
  /** Its address, where people use several. */
  server?: string
  invitation: OpenedInvitation
  /** Whoever is signed in. */
  account: { name: string; email: string } | null
  providers: Provider[]
  /** These two also accept the invitation. */
  onSignIn: SubmitForm
  onSignUp: SubmitForm
  onJoin: () => Promise<FormProblem | null>
  onOtherAccount: () => void
}) {
  const text = useText()
  const ownRole = (account && project?.ownRole) ?? null
  const role = ownRole ?? project?.role
  const [way, setWay] = useState<"signUp" | "signIn">("signUp")
  return (
    <FormPage
      title={
        !project
          ? text.invitedToServer
          : ownRole
            ? text.alreadyIn(`“${project.name}”`)
            : text.invitedTo(`“${project.name}”`)
      }
      detail={server}
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
        <Fact label={text.invitedBy}>{invitedBy}</Fact>
        {role && (
          <Fact label={text.yourRole} detail={text.roleDetail[role]}>
            {text.role[role]}
          </Fact>
        )}
        {expiresAt && (
          <Fact label={text.worksUntil}>{text.date(expiresAt)}</Fact>
        )}
        {account && (
          <Fact label={text.signedInAs} detail={account.email}>
            {account.name}
          </Fact>
        )}
      </dl>
      {ownRole && (
        <p className="text-sm text-muted-foreground">{text.alreadyInDetail}</p>
      )}
      {account ? (
        <div className="flex flex-col gap-3">
          <ServerForm
            submit={ownRole ? text.openProject : text.join}
            onSubmit={onJoin}
          >
            {null}
          </ServerForm>
          <Button variant="outline" onClick={onOtherAccount}>
            {text.useOtherAccount}
          </Button>
        </div>
      ) : (
        <>
          <Segmented
            aria-label={text.account}
            segments={[
              { value: "signUp", label: text.createAccount },
              { value: "signIn", label: text.signIn },
            ]}
            value={way}
            onChange={setWay}
            className="w-full"
          />
          {way === "signUp" ? (
            <SignUpForm
              submit={project ? text.createAccountAndJoin : undefined}
              providers={providers}
              onSignUp={onSignUp}
            />
          ) : (
            <SignInForm
              submit={project ? text.signInAndJoin : undefined}
              providers={providers}
              onSignIn={onSignIn}
            />
          )}
        </>
      )}
    </FormPage>
  )
}

function Fact({
  label,
  detail,
  children,
}: {
  label: string
  detail?: string
  children: string
}) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">
        {children}
        {detail && (
          <span className="block text-xs text-muted-foreground">{detail}</span>
        )}
      </dd>
    </>
  )
}

/**
 * - `invalid`: used, taken back or expired. The server does not say which.
 * - `missing`: the address has none, as after a reload.
 * - `not-needed`: it creates an account, and this person has one.
 */
export type InvitationProblem = "invalid" | "missing" | "not-needed"

export function InvitationProblemScreen({
  problem,
  actions,
}: {
  problem: InvitationProblem
  actions: ReactNode
}) {
  const text = useText()
  const [icon, title, detail] = {
    invalid: [
      <UnlinkIcon />,
      text.invitationInvalid,
      text.invitationInvalidDetail,
    ],
    missing: [
      <LinkIcon />,
      text.invitationMissing,
      text.invitationMissingDetail,
    ],
    "not-needed": [
      <UserCheckIcon />,
      text.invitationNotNeeded,
      text.invitationNotNeededDetail,
    ],
  }[problem] as [ReactNode, string, string]
  return (
    <PageMessage icon={icon} title={title} detail={detail} actions={actions} />
  )
}
