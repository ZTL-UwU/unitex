import { Button } from "@unitex/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@unitex/ui/components/dialog"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@unitex/ui/components/item"
import { Spinner } from "@unitex/ui/components/spinner"
import type { ReactNode } from "react"

import { PathList } from "../dialogs/confirm-dialog.tsx"
import { Problem, Section, useFocusIfLost } from "../dialogs/dialog-parts.tsx"
import { useText } from "../text.ts"
import { InstallLink, SiteLink } from "./no-compiler.tsx"
import { useComputerText, type ComputerText } from "./text.ts"
import type {
  ComputerCompiler,
  SkippedReason,
  System,
  TexlabState,
  TexyonState,
} from "./types.ts"

/** What applies to the open project here. */
export interface ProjectOnComputer {
  /** Where it is also written to. */
  folder: string | null
  /** Its files that are not written there. */
  skipped: readonly { path: string; reason: SkippedReason }[]
  /** Whether the document may run programs. Null if it is not LaTeX. */
  shellEscape: boolean | null
  onChooseFolder: () => void
  onOpenFolder: () => void
  onLeaveFolder: () => void
  /** The system asks the person before it is allowed. */
  onShellEscape: (isAllowed: boolean) => void
}

/** What is only for this person on this computer, and never synced. */
export function ComputerSettingsDialog({
  open,
  problem,
  project,
  system,
  compilers,
  descriptions,
  sites,
  texlab,
  texyon,
  onCheckCompilers,
  onForgetSite,
  onDownloadTexlab,
  onCancelTexlab,
  onDownloadTexyon,
  onClose,
}: {
  open: boolean
  /** Why the last thing did not work. */
  problem: string | null
  /** Left out if none is open. */
  project?: ProjectOnComputer
  /** Null until the compilers are known. */
  system: System | null
  compilers: readonly ComputerCompiler[]
  /** Files of the person's own that should describe a compiler, but do not. */
  descriptions: readonly { file: string; reason: string }[]
  /** Those that open without asking. */
  sites: readonly string[]
  texlab: TexlabState
  texyon: TexyonState
  onCheckCompilers: () => void
  onForgetSite: (site: string) => void
  /** Does not ask again: the dialog says what it is. */
  onDownloadTexlab: () => void
  onCancelTexlab: () => void
  /** Asks first. */
  onDownloadTexyon: () => void
  onClose: () => void
}) {
  const general = useText()
  const text = useComputerText()
  const title = useFocusIfLost(open, sites)
  const latex = compilers.filter(({ language }) => language === "latex")
  const needsLatex = latex.every(({ state }) => state && state.is !== "found")
    ? system
    : null
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{general.computerSettings}</DialogTitle>
          <DialogDescription>{text.computerSettingsDetail}</DialogDescription>
        </DialogHeader>
        <Problem>{problem}</Problem>
        {project && (
          <Section title={text.thisProject}>
            <ProjectRows {...project} />
          </Section>
        )}
        <Section title={text.compilers}>
          <ItemGroup aria-label={text.compilers} className="gap-2!">
            {compilers.map((compiler) => (
              <Row
                key={compiler.id}
                title={compiler.name}
                detail={compilerState(compiler, text)}
              >
                {compiler.state?.is === "broken" && (
                  <Said>{compiler.state.detail}</Said>
                )}
              </Row>
            ))}
            {descriptions.map(({ file, reason }) => (
              <Row key={file} title={text.unusableDescription(file)}>
                <Said>{reason}</Said>
              </Row>
            ))}
          </ItemGroup>
          {needsLatex && (
            <p className="text-sm text-muted-foreground">
              {general.installLatex[needsLatex]}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={onCheckCompilers}>
              {general.checkAgain}
            </Button>
            {needsLatex && <InstallLink system={needsLatex} />}
          </div>
        </Section>
        {texlab.is !== "unsupported" && (
          <TexlabSection
            is={texlab.is}
            download={texlab.download}
            onDownload={onDownloadTexlab}
            onCancel={onCancelTexlab}
          />
        )}
        {texyon !== "hidden" && (
          <Section title={text.texyon}>
            <p className="text-sm text-muted-foreground">
              {text.texyonDetail} {text.texyonState[texyon]}
            </p>
            {texyon !== "agreed" && (
              <Button
                size="sm"
                variant="outline"
                className="self-start"
                onClick={onDownloadTexyon}
              >
                {text.downloadTexyon}
              </Button>
            )}
          </Section>
        )}
        <Section ref={title} title={text.links}>
          <p className="text-sm text-muted-foreground">
            {sites.length > 0 ? text.sitesDetail : text.noSites}
          </p>
          {sites.length > 0 && (
            <ItemGroup aria-label={text.links} className="gap-0!">
              {sites.map((site) => (
                <Row
                  key={site}
                  title={site}
                  actions={
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={text.forgetSite(site)}
                      onClick={() => onForgetSite(site)}
                    >
                      {text.forget}
                    </Button>
                  }
                />
              ))}
            </ItemGroup>
          )}
        </Section>
      </DialogContent>
    </Dialog>
  )
}

/** Says what TexLab is and where it comes from before anyone downloads it. */
function TexlabSection({
  is,
  download,
  onDownload,
  onCancel,
}: {
  is: Exclude<TexlabState["is"], "unsupported">
  download: TexlabState["download"]
  onDownload: () => void
  onCancel: () => void
}) {
  const general = useText()
  const text = useComputerText()
  const isRunning = download === "running"
  const buttons =
    is === "downloaded" ? [] : isRunning ? ["download", "cancel"] : ["download"]
  const title = useFocusIfLost(true, buttons)
  return (
    <Section ref={title} title={text.texlab}>
      <p className="text-sm text-muted-foreground">
        {text.texlabDetail} <span role="status">{text.texlabState[is]}</span>
      </p>
      <Problem>
        {download && !isRunning ? text.texlabProblem[download] : null}
      </Problem>
      <div className="flex flex-wrap gap-2">
        {buttons.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            disabled={isRunning}
            focusableWhenDisabled
            onClick={onDownload}
          >
            {isRunning && (
              <Spinner role="presentation" aria-label={undefined} aria-hidden />
            )}
            {isRunning ? text.downloadingTexlab : text.downloadTexlab}
          </Button>
        )}
        {isRunning && (
          <Button size="sm" variant="outline" onClick={onCancel}>
            {general.cancel}
          </Button>
        )}
        <SiteLink href="https://github.com/latex-lsp/texlab">
          {text.aboutTexlab}
        </SiteLink>
      </div>
    </Section>
  )
}

function ProjectRows({
  folder,
  skipped,
  shellEscape,
  onChooseFolder,
  onOpenFolder,
  onLeaveFolder,
  onShellEscape,
}: ProjectOnComputer) {
  const general = useText()
  const text = useComputerText()
  return (
    <ItemGroup aria-label={text.thisProject} className="gap-4!">
      <Row
        title={text.projectFolder}
        detail={folder ? text.folderDetail : text.noFolder}
      >
        {folder && (
          <p className="font-mono text-xs wrap-anywhere select-text">
            {folder}
          </p>
        )}
        {folder && skipped.length > 0 && (
          <div className="text-sm">
            {text.notWritten(skipped.length)}
            <PathList
              items={skipped.map(({ path, reason }) => ({
                path,
                detail: text.skippedReason[reason],
              }))}
            />
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {folder && (
            <Button size="sm" variant="outline" onClick={onOpenFolder}>
              {general.openFolder}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={onChooseFolder}>
            {folder ? text.changeFolder : text.chooseFolder}
          </Button>
          {folder && (
            <Button size="sm" variant="outline" onClick={onLeaveFolder}>
              {text.leaveFolder}
            </Button>
          )}
        </div>
      </Row>
      {shellEscape !== null && (
        <Row
          title={text.shellEscape}
          detail={shellEscape ? text.shellEscapeOn : text.shellEscapeOff}
        >
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            onClick={() => onShellEscape(!shellEscape)}
          >
            {shellEscape ? text.takeBack : text.allow}
          </Button>
        </Row>
      )}
    </ItemGroup>
  )
}

/** One thing, and what goes with it below or at its end. */
function Row({
  title,
  detail,
  children,
  actions,
}: {
  title: string
  detail?: string
  children?: ReactNode
  actions?: ReactNode
}) {
  return (
    <Item role="listitem" size="xs" className="flex-nowrap gap-3 border-0 p-0">
      <ItemContent className="min-w-0 gap-2!">
        <div className="flex flex-col gap-0.5">
          <ItemTitle className="wrap-anywhere">{title}</ItemTitle>
          {detail && (
            <ItemDescription className="line-clamp-none">
              {detail}
            </ItemDescription>
          )}
        </div>
        {children}
      </ItemContent>
      {actions && <ItemActions>{actions}</ItemActions>}
    </Item>
  )
}

/** The words of a program. */
const Said = ({ children }: { children: string }) => (
  <pre
    tabIndex={0}
    className="max-h-32 overflow-y-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap"
  >
    {children}
  </pre>
)

function compilerState(
  { state, language }: ComputerCompiler,
  text: ComputerText
): string {
  switch (state?.is) {
    case undefined:
      return text.compilerIsAsked
    case "found":
      return state.version
        ? text.compilerVersion(state.version, language === "latex")
        : text.compilerUnknownVersion
    case "missing":
      return text.compilerMissing(state.programs)
    case "broken":
      return text.compilerBroken
  }
}
