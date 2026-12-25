import { Message, useText } from "@unitex/app-ui"
import { useShellMenu, type ListReport } from "@unitex/workspace/shell"
import {
  ProjectsPage as SharedProjectsPage,
  useAccount,
  useServerProblem,
} from "@unitex/workspace/site"
import { ServerOffIcon } from "lucide-react"
import { useState } from "react"

import { server } from "./server.ts"
import { askToKeep, storage } from "./storage.ts"

const sites = [server]

export function ProjectsPage() {
  const text = useText()
  const menu = useShellMenu(__APP_VERSION__)
  const [report, setReport] = useState<ListReport | null>(null)
  const problem = useServerProblem(server)
  const { menu: accountMenu, dialogs } = useAccount(server, {
    onProblem: (detail) => setReport({ title: text.somethingFailed, detail }),
  })
  return (
    <>
      <SharedProjectsPage
        storage={storage}
        sites={sites}
        menu={menu}
        localPage={(id) => ({ to: `/projects/${id}` })}
        accountMenu={accountMenu}
        notice={
          problem && (
            <Message
              layout="bar"
              icon={<ServerOffIcon className="text-warning!" />}
              title={problem.title}
              detail={problem.detail}
              actions={problem.action}
            />
          )
        }
        report={report}
        onReport={setReport}
        onStored={askToKeep}
      />
      {dialogs}
    </>
  )
}
