import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron"

import {
  requests,
  type EventName,
  type EventValue,
  type Input,
  type Output,
  type RequestName,
} from "../messages.ts"
import { isOurPage } from "./address.ts"

export type Answers = {
  [Name in RequestName]: (
    input: Input<Name>,
    sender: WebContents
  ) => Output<Name> | Promise<Output<Name>>
}

/**
 * Only the page itself may ask, and not a frame in it or a page that somehow
 * took its place. Electron gives no frame if it is gone already.
 */
const isFromPage = ({ senderFrame }: IpcMainInvokeEvent) =>
  senderFrame !== null &&
  senderFrame.parent === null &&
  isOurPage(senderFrame.origin)

/** Answers the page's requests, each once its input fits the schema. */
export function answerRequests(answers: Answers): void {
  for (const name of Object.keys(requests) as RequestName[]) {
    const answer = answers[name] as (
      input: unknown,
      sender: WebContents
    ) => unknown
    ipcMain.handle(name, async (event, value: unknown) => {
      if (!isFromPage(event)) throw refusal(name, "it is not from the app")
      const input = requests[name].input.safeParse(value)
      if (!input.success) throw refusal(name, input.error.message)
      try {
        return await answer(input.data, event.sender)
      } catch (error) {
        throw failure(name, error)
      }
    })
  }
}

function refusal(name: RequestName, why: string): Error {
  console.warn(`Refused ${name}: ${why}`)
  return new Error("Refused")
}

/**
 * The page does not get the error, whose text can name files and more. What it
 * should know belongs into the answer.
 */
function failure(name: RequestName, error: unknown): Error {
  console.error(`${name} failed:`, error)
  return new Error("Failed")
}

export function tell<Name extends EventName>(
  page: WebContents,
  name: Name,
  value: EventValue<Name>
): void {
  page.send(name, value)
}
