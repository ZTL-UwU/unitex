import { Message, ProjectsNotRead, UploadDialog, useText } from "@unitex/app-ui"
import { useStore } from "@unitex/workspace"
import type { ListReport } from "@unitex/workspace/shell"
import { ProjectsPage as SharedProjectsPage } from "@unitex/workspace/site"
import { TriangleAlertIcon } from "lucide-react"
import { useCallback, useState } from "react"

import type { Input } from "../messages.ts"
import { useComputerSettings, useRefusedLink } from "./computer-settings.tsx"
import { desktop } from "./desktop.ts"
import { useDesktopMenu } from "./menu.ts"
import { servers, type DesktopSite } from "./servers.ts"
import { storage } from "./storage.ts"
import { useServers } from "./use-servers.tsx"

const noSites: DesktopSite[] = []

const repair = (how: Input<"repairStorage">) => () =>
  void desktop.repairStorage(how).then(
    // The storage of this page remembers that it failed.
    (isRepaired) => isRepaired && location.reload(),
    console.error
  )

export function ProjectsPage() {
  const text = useText()
  const settings = useComputerSettings()
  const menu = useDesktopMenu(settings.show)
  const refused = useRefusedLink()
  const [report, setReport] = useState<ListReport | null>(null)
  const sites = useStore(servers).sites ?? noSites
  const onProblem = useCallback(
    (detail: string) => setReport({ title: text.somethingFailed, detail }),
    [text]
  )
  const { notice, section, dialogs } = useServers(sites, onProblem)
  return (
    <>
      <SharedProjectsPage
        storage={storage}
        sites={sites}
        menu={menu}
        localPage={(id) => ({ to: `/projects/${id}` })}
        notice={
          (notice || refused.report) && (
            <>
              {notice}
              {refused.report && (
                <Message
                  layout="bar"
                  icon={<TriangleAlertIcon className="text-warning!" />}
                  title={refused.report.title}
                  detail={refused.report.detail}
                  onClose={refused.close}
                />
              )}
            </>
          )
        }
        report={report}
        onReport={setReport}
        uploadDialog={UploadDialog}
        unreadable={(problem) => {
          const isDamaged = problem === "damaged"
          return (
            <ProjectsNotRead
              problem={problem}
              onRetry={repair("reopen")}
              onShowFile={isDamaged ? repair("show") : undefined}
              onStartWithout={isDamaged ? repair("setAside") : undefined}
            />
          )
        }}
      >
        {section}
      </SharedProjectsPage>
      {settings.dialog()}
      {dialogs}
    </>
  )
}
