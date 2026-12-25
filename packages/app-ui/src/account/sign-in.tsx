import { Alert, AlertDescription } from "@unitex/ui/components/alert"
import { CloudAlertIcon, TriangleAlertIcon } from "lucide-react"
import type { ReactNode } from "react"

import { FormPage } from "../frame/page.tsx"
import { useText } from "../text.ts"
import { checkForm } from "./check-form.ts"
import {
  EmailField,
  PasswordField,
  ServerForm,
  TextField,
  type FormValues,
  type SubmitForm,
} from "./form.tsx"

/** The sign-in provider of a server. */
export interface Provider {
  name: string
  /** Leaves the page if it works. */
  onContinue: SubmitForm
}

/**
 * - `first`: there is no account yet, so the next one needs the setup code.
 * - `invitation`, `provider`: other people cannot create one with a password.
 */
export type SignUpMode = "first" | "invitation" | "provider" | "open"

const otherWay = (label: (name: string) => string, provider?: Provider) =>
  provider && { label: label(provider.name), onSubmit: provider.onContinue }

export function SignInForm({
  submit,
  provider,
  autoFocus,
  onSignIn,
}: {
  submit?: string
  provider?: Provider
  autoFocus?: boolean
  onSignIn: SubmitForm
}) {
  const text = useText()
  return (
    <ServerForm
      submit={submit ?? text.signIn}
      onSubmit={async (values) =>
        checkForm("signIn", values, text) ?? (await onSignIn(values))
      }
      other={otherWay(text.continueWith, provider)}
    >
      <EmailField autoFocus={autoFocus} />
      <PasswordField
        name="password"
        label={text.password}
        autoComplete="current-password"
      />
    </ServerForm>
  )
}

export function SignUpForm({
  submit,
  needsSetupCode = false,
  provider,
  autoFocus,
  onSignUp,
}: {
  submit?: string
  needsSetupCode?: boolean
  provider?: Provider
  autoFocus?: boolean
  onSignUp: SubmitForm
}) {
  const text = useText()
  const checkCode = (values: FormValues) =>
    needsSetupCode && !values["setupCode"]?.trim()
      ? { field: "setupCode", message: text.setupCodeNeeded }
      : null
  return (
    <ServerForm
      submit={submit ?? text.createAccount}
      onSubmit={async (values) =>
        checkForm("signUp", values, text) ?? (await onSignUp(values))
      }
      other={otherWay(
        text.continueWith,
        provider && {
          name: provider.name,
          onContinue: async (values) =>
            checkCode(values) ?? (await provider.onContinue(values)),
        }
      )}
    >
      {needsSetupCode && (
        <TextField
          name="setupCode"
          label={text.setupCode}
          hint={text.setupCodeDetail}
          autoFocus={autoFocus}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
        />
      )}
      <TextField
        name="name"
        label={text.yourName}
        hint={text.yourNameDetail}
        autoFocus={autoFocus && !needsSetupCode}
        autoComplete="name"
        spellCheck={false}
      />
      <EmailField />
      <PasswordField
        name="password"
        label={text.password}
        hint={text.newPasswordDetail}
        autoComplete="new-password"
      />
    </ServerForm>
  )
}

/** Why the provider sent someone back without signing them in. */
function ProviderProblem({ children }: { children?: string }) {
  if (!children) return null
  return (
    <Alert role="alert">
      <TriangleAlertIcon className="text-warning!" />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}

const linkClasses =
  "font-medium text-foreground underline underline-offset-4 outline-none rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50"

export function SignInScreen({
  server,
  mode,
  provider,
  problem,
  isWaiting = false,
  signUpLink,
  onSignIn,
}: {
  /** Its address, where people use several. */
  server?: string
  mode: SignUpMode
  provider?: Provider
  /** From the provider. */
  problem?: string
  /** This device has changes that need someone to sign in again. */
  isWaiting?: boolean
  signUpLink: (label: string, className: string) => ReactNode
  onSignIn: SubmitForm
}) {
  const text = useText()
  return (
    <FormPage title={text.signIn} detail={server}>
      <ProviderProblem>{problem}</ProviderProblem>
      {isWaiting && (
        <Alert role="note">
          <CloudAlertIcon className="text-warning!" />
          <AlertDescription>{text.unsentWaiting}</AlertDescription>
        </Alert>
      )}
      <SignInForm autoFocus provider={provider} onSignIn={onSignIn} />
      <p className="text-sm text-muted-foreground">
        {mode === "open" ? (
          <>
            {text.noAccount} {signUpLink(text.createAccount, linkClasses)}
          </>
        ) : mode === "provider" && provider ? (
          text.accountByProvider(provider.name)
        ) : (
          text.accountByInvitation
        )}
      </p>
    </FormPage>
  )
}

export function SignUpScreen({
  server,
  isFirst,
  provider,
  problem,
  signInLink,
  onSignUp,
}: {
  /** Its address, where people use several. */
  server?: string
  /** The first account of a server. Nobody can sign in yet. */
  isFirst: boolean
  provider?: Provider
  problem?: string
  signInLink: (label: string, className: string) => ReactNode
  onSignUp: SubmitForm
}) {
  const text = useText()
  return (
    <FormPage
      title={isFirst ? text.firstAccount : text.createAccount}
      detail={isFirst ? text.firstAccountDetail(server) : server}
    >
      <ProviderProblem>{problem}</ProviderProblem>
      <SignUpForm
        autoFocus
        needsSetupCode={isFirst}
        provider={provider}
        onSignUp={onSignUp}
      />
      {!isFirst && (
        <p className="text-sm text-muted-foreground">
          {text.haveAccount} {signInLink(text.signIn, linkClasses)}
        </p>
      )}
    </FormPage>
  )
}
