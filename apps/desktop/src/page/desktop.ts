import {
  events,
  requests,
  type Bridge,
  type Desktop,
  type EventName,
  type RequestName,
} from "../messages.ts"

declare global {
  interface Window {
    /** From `preload.ts`. */
    unitexDesktop: Bridge
  }
}

type Anything = Record<string, (value?: unknown) => unknown>

/** The main process, with every answer and event checked. */
export function connect(bridge: Bridge): Desktop {
  const functions = bridge as unknown as Anything
  const desktop: Anything = {}
  for (const name of Object.keys(requests) as RequestName[]) {
    const { output } = requests[name]
    desktop[name] = async (input) => output.parse(await functions[name]!(input))
  }
  for (const name of Object.keys(events) as EventName[]) {
    const on = `on${name[0]!.toUpperCase()}${name.slice(1)}`
    desktop[on] = (listener) =>
      functions[on]!((value: unknown) =>
        (listener as (value: unknown) => void)(events[name].parse(value))
      )
  }
  return desktop as unknown as Desktop
}

export const desktop = connect(window.unitexDesktop)
