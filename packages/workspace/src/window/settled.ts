import type { Connection } from "@unitex/app-ui"
import { useEffect, useRef, useState } from "react"

import { SHORT_LOSS_MS } from "../server/people.ts"

/** Short losses are over before anyone has to know. */
const DELAYS: Record<Connection, number> = {
  online: 0,
  offline: 2000,
  reconnecting: SHORT_LOSS_MS,
  // Over a slow line, something is on its way for as long as someone types.
  sending: SHORT_LOSS_MS,
}
/** Such as from "Offline" to "Reconnecting", which often takes no time. */
const NEXT_DELAY = 1000

/** What to show of a connection that changes often. */
export function useSettled(now: Connection): Connection {
  const [shown, setShown] = useState<Connection>("online")
  /**
   * The delays count from here. If each change began a new one, a connection
   * that comes and goes would never show.
   */
  const notOnlineSince = useRef(0)
  useEffect(() => {
    if (now === "online") notOnlineSince.current = 0
    else notOnlineSince.current ||= Date.now()
    if (now === shown) return
    const isNext = now !== "online" && shown !== "online"
    const waited = now === "online" ? 0 : Date.now() - notOnlineSince.current
    const wait = isNext ? NEXT_DELAY : DELAYS[now] - waited
    const timer = setTimeout(() => setShown(now), wait)
    return () => clearTimeout(timer)
  }, [now, shown])
  return shown
}
