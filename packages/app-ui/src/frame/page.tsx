import { cn } from "@unitex/ui/lib/utils"
import type { ComponentProps, ReactNode } from "react"

import { Message } from "../states/message.tsx"
import { useText } from "../text.ts"

/** The panel below a `TopBar` that holds a page. */
export function Page({ children }: { children?: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 sm:p-2 sm:pt-0">
      <main className="size-full overflow-y-auto bg-background max-sm:border-t sm:rounded-xl sm:panel-edge">
        {children}
      </main>
    </div>
  )
}

/** In place of a page that cannot be shown. Screen readers read it out. */
export function PageMessage(message: ComponentProps<typeof Message>) {
  return (
    <Page>
      <div role="alert" className="size-full">
        <Message {...message} />
      </div>
    </Page>
  )
}

/** A page with one narrow column, such as a form. */
export function FormPage({
  title,
  detail,
  children,
}: {
  title: ReactNode
  detail?: ReactNode
  children: ReactNode
}) {
  return (
    <Page>
      <div className="mx-auto flex max-w-sm flex-col gap-6 px-4 py-8 sm:py-16">
        <div className="flex flex-col gap-1.5">
          <PageTitle>{title}</PageTitle>
          {detail && (
            <p className="text-sm wrap-anywhere text-muted-foreground">
              {detail}
            </p>
          )}
        </div>
        {children}
      </div>
    </Page>
  )
}

export function PageTitle({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <h2
      className={cn(
        "text-2xl font-semibold tracking-tight wrap-anywhere",
        className
      )}
    >
      {children}
    </h2>
  )
}

/** While the server has not said who is signed in. */
export function PageLoading() {
  const text = useText()
  return (
    <Page>
      <p
        role="status"
        // Mostly this takes no time, and a text that flashes would be in the way.
        className="flex size-full animate-in items-center justify-center text-sm text-muted-foreground delay-500 fade-in-0 fill-mode-backwards"
      >
        {text.connecting}
      </p>
    </Page>
  )
}
