import { z } from "zod"

/**
 * Everything that the page and the main process say to each other. To add a
 * message, declare it here. The compiler then asks for its line in
 * `preload.ts` and, for a request, for its answer in `main/main.ts`.
 *
 * Whoever receives a message checks it with the schema here. Binary data is a
 * `Uint8Array`: use `bytesSchema` of `@unitex/project-model`.
 *
 * Whatever a request allows, a script that got into the page can do too. So
 * ask for what people want done, such as "open this project", and not for
 * powers, such as "write this file".
 */

/** What the page asks for, and the answer that it gets. */
export const requests = {
  getVersion: { input: z.undefined(), output: z.string() },
  /** The window's buttons, menus and dialogs follow the page. */
  setTheme: {
    input: z.enum(["light", "dark", "system"]),
    output: z.undefined(),
  },
}

/** What the main process tells the page. */
export const events = {
  /** Someone chose "About unitex" in the menu. */
  aboutChosen: z.undefined(),
}

type Requests = typeof requests
type Events = typeof events
export type RequestName = keyof Requests
export type EventName = keyof Events

export type Input<Name extends RequestName> = z.output<Requests[Name]["input"]>
export type Output<Name extends RequestName> = z.output<
  Requests[Name]["output"]
>
export type EventValue<Name extends EventName> = z.output<Events[Name]>

/** No argument for a message that carries nothing. */
type Argument<Value> = [undefined] extends [Value] ? [] : [value: Value]

/** The functions that the preload script gives the page, and nothing else. */
export type Bridge = {
  [Name in RequestName]: (
    ...input: Argument<z.input<Requests[Name]["input"]>>
  ) => Promise<unknown>
} & {
  [Name in EventName as `on${Capitalize<Name>}`]: (
    listener: (value: unknown) => void
  ) => () => void
}

/** The same functions, once the page has checked what comes back. */
export type Desktop = {
  [Name in RequestName]: (
    ...input: Argument<z.input<Requests[Name]["input"]>>
  ) => Promise<Output<Name>>
} & {
  /** Returns how to stop listening. */
  [Name in EventName as `on${Capitalize<Name>}`]: (
    listener: (value: EventValue<Name>) => void
  ) => () => void
}
