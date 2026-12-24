// Loaded first. Records what the page does, so the checks can prove it.
export const probe = {
  workers: [] as {
    url: string
    name?: string
    sent: string[]
    replies: number
    errors: string[]
  }[],
  warnings: [] as string[],
  errors: [] as string[],
  csp: [] as string[],
}
const RealWorker = globalThis.Worker
globalThis.Worker = class extends RealWorker {
  #log
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options)
    const log = {
      url: String(url),
      name: options?.name,
      sent: [] as string[],
      replies: 0,
      errors: [] as string[],
    }
    this.#log = log
    probe.workers.push(log)
    this.addEventListener("message", (e) => {
      if (e.data?.seqReply || e.data?.type === 1) log.replies++
    })
    this.addEventListener("error", (e) => {
      log.errors.push(e.message || "error event")
    })
  }
  override postMessage(message: any, transfer?: any) {
    if (message?.method) this.#log.sent.push(message.method)
    super.postMessage(message, transfer)
  }
}
for (const [level, list] of [
  ["warn", probe.warnings],
  ["error", probe.errors],
] as const) {
  const real = console[level]
  console[level] = (...args) => {
    list.push(args.map(String).join(" ").slice(0, 300))
    real(...args)
  }
}
addEventListener("unhandledrejection", (e) => {
  probe.errors.push("unhandled: " + String(e.reason?.stack ?? e.reason).slice(0, 900))
})
addEventListener("error", (e) => {
  probe.errors.push("uncaught: " + e.message)
})
document.addEventListener("securitypolicyviolation", (e) => {
  const line = `${e.effectiveDirective} ${e.blockedURI} ${e.sample}`
  if (!probe.csp.includes(line)) probe.csp.push(line)
})
;(globalThis as any).s1csp = () => probe.csp
