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
  const { link } = await client.beginUpload({
    params,
    body: { size: body.byteLength },
  })
  if (link === null) return client.uploadFile({ params, body })
  await put(link, body)
  await client.finishUpload({ params })
}
