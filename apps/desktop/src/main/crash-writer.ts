import type { ProjectId } from "@unitex/project-model"
import { desktopStorage } from "../storage.ts"
import { sqlite } from "./sqlite.ts"

const db = sqlite(process.argv[2]!)
const project = process.argv[3] as ProjectId
const { documents, blobs } = desktopStorage({
  storage: async (request) => db.request(request),
})
for (let i = 1; i <= 255; i++) {
  const update = Uint8Array.of(i)
  await documents.append(project, update)
  process.send!({ op: "append", i })
  const { cursor, updates } = await documents.load(project)
  await documents.compact(project, cursor, Buffer.concat(updates))
  process.send!({ op: "compact", i })
  const file = new Uint8Array(64 * 1024).fill(i)
  file.set(new TextEncoder().encode(project))
  const hash = await blobs.put(file)
  process.send!({ op: "file", i, hash })
}
