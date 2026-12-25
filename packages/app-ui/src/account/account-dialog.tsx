import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@unitex/ui/components/dialog"
import { CircleCheckIcon } from "lucide-react"
import { useState } from "react"

import { Message } from "../states/message.tsx"
import { useText } from "../text.ts"
import { checkForm } from "./check-form.ts"
import { PasswordField, ServerForm, type SubmitForm } from "./form.tsx"

export function AccountDialog({
  open,
  account,
  providerName,
  onChangePassword,
  onClose,
}: {
  open: boolean
  account: { name: string; email: string }
  /** People who come from there have no password here. */
  providerName?: string
  onChangePassword: SubmitForm
  onClose: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="pr-8 wrap-anywhere">
            {account.name}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {account.email}
          </DialogDescription>
        </DialogHeader>
        <ChangePassword
          email={account.email}
          providerName={providerName}
          onSubmit={onChangePassword}
        />
      </DialogContent>
    </Dialog>
  )
}

/** Mounts with the dialog, so it starts afresh each time. */
function ChangePassword({
  email,
  providerName,
  onSubmit,
}: {
  email: string
  providerName?: string
  onSubmit: SubmitForm
}) {
  const text = useText()
  /** Counts, so that each success empties the form. */
  const [changes, setChanges] = useState(0)
  return (
    <section aria-labelledby="change-password" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 id="change-password" className="font-medium">
          {text.changePassword}
        </h3>
        <p className="text-muted-foreground">
          {text.changePasswordDetail}
          {providerName && ` ${text.noPasswordWith(providerName)}`}
        </p>
      </div>
      {changes > 0 && (
        <Message
          layout="bar"
          icon={<CircleCheckIcon />}
          title={text.passwordChanged}
          detail={text.passwordChangedDetail}
        />
      )}
      <ServerForm
        key={changes}
        submit={text.changePassword}
        onSubmit={async (values) => {
          const problem =
            checkForm("changePassword", values, text) ??
            (await onSubmit(values))
          if (!problem) setChanges(changes + 1)
          return problem
        }}
      >
        {/* Tells password managers which entry to change. */}
        <input
          hidden
          readOnly
          type="email"
          name="email"
          autoComplete="username"
          value={email}
        />
        <PasswordField
          name="current"
          label={text.currentPassword}
          autoComplete="current-password"
        />
        <PasswordField
          name="next"
          label={text.newPassword}
          hint={text.newPasswordDetail}
          autoComplete="new-password"
        />
      </ServerForm>
    </section>
  )
}
