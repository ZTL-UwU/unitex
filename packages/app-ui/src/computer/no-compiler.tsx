import { Button } from "@unitex/ui/components/button"
import { ExternalLinkIcon, PackageXIcon } from "lucide-react"

import { Message } from "../states/message.tsx"
import { useText } from "../text.ts"
import type { System } from "./types.ts"

const downloads: Record<System, string> = {
  linux: "https://tug.org/texlive/",
  macos: "https://tug.org/mactex/",
  windows: "https://tug.org/texlive/windows.html",
}

/** Where to get a LaTeX compiler for this system. */
export function InstallLink({
  system,
  size = "sm",
}: {
  system: System
  size?: "xs" | "sm"
}) {
  const text = useText()
  return (
    <SiteLink href={downloads[system]} size={size}>
      {text.installLatexLink[system]}
    </SiteLink>
  )
}

/** A link to a website that looks like a button. */
export const SiteLink = ({
  href,
  size = "sm",
  children,
}: {
  href: string
  size?: "xs" | "sm"
  children: string
}) => (
  <Button
    size={size}
    variant="outline"
    nativeButton={false}
    render={<a href={href} target="_blank" rel="noreferrer" />}
  >
    {children}
    <ExternalLinkIcon data-icon="inline-end" />
  </Button>
)

/** In place of the preview: nothing on this computer builds LaTeX. */
export function NoCompiler({
  system,
  isBroken,
  onRetry,
  onSettings,
}: {
  system: System
  /** There is one, but it does not answer as it should. */
  isBroken: boolean
  onRetry: () => void
  /** Shows the compilers, and what is wrong with each. */
  onSettings: () => void
}) {
  const text = useText()
  return (
    <Message
      icon={<PackageXIcon />}
      title={isBroken ? text.brokenCompiler : text.noCompiler}
      detail={isBroken ? text.brokenCompilerDetail : text.installLatex[system]}
      actions={
        <>
          <Button
            size="sm"
            variant={isBroken ? "outline" : "default"}
            onClick={onRetry}
          >
            {text.checkAgain}
          </Button>
          {!isBroken && <InstallLink system={system} />}
          <Button
            size="sm"
            variant={isBroken ? "default" : "outline"}
            onClick={onSettings}
          >
            {text.showCompilers}
          </Button>
        </>
      }
    />
  )
}
