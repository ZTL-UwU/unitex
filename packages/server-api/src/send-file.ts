import type { Bytes } from "@unitex/project-model"

import type { Client } from "./client.ts"

/**
 * Uploads a file the way that the server wants: to the server, or to where it
 * keeps its files. `put` sends the bytes to a link of the server with `PUT`, and
 * rejects if they were not taken.
 */
export async function sendFile(
  client: Pick<Client, "beginUpload" | "uploadFile" | "finishUpload">,
  { params, body }: Parameters<Client["uploadFile"]>[0],
  put: (link: string, body: Bytes) => Promise<unknown>
): Promise<void> {
  const answer = await client.beginUpload({
    params,
    body: { size: body.byteLength },
  })
  if (answer.to !== "link") {
    if (answer.to === "server") await client.uploadFile({ params, body })
    return
  }
  await put(answer.link, body)
  await client.finishUpload({ params })
}
