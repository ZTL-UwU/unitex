import type { PGlite } from "@electric-sql/pglite"

/** Messages that leave a query unfinished until `Sync`. */
const parts = new Set(Array.from("PBDECH", (type) => type.charCodeAt(0)))

/**
 * `pglite-socket` 0.3.5 takes turns between connections after every message, but
 * most queries are several messages. So one connection can get the answer to
 * another one's query. It takes no turns during a transaction, so this makes it
 * believe that a query is one.
 */
export function keepQueriesWhole(db: PGlite): PGlite {
  let isUnfinished = false
  const run = db.execProtocolRawStream.bind(db)
  const isInTransaction = db.isInTransaction.bind(db)
  db.execProtocolRawStream = (message, options) => {
    isUnfinished = parts.has(message[0]!)
    return run(message, options)
  }
  db.isInTransaction = () => isUnfinished || isInTransaction()
  return db
}
