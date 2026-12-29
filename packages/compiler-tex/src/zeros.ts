import { binary } from "./zeros-wasm.ts"

// Keep synchronous instantiation local to a compiler worker. Nothing
// crosses the engine's memory boundary except the explicitly copied bytes.
interface Codec {
  memory: WebAssembly.Memory
  input(): number
  output(): number
  init(): void
  encode(size: number): number
  decode(size: number): number
}

export function createCodec() {
  const bytes = Uint8Array.from(atob(binary), (c) => c.charCodeAt(0))
  const mod = new WebAssembly.Instance(new WebAssembly.Module(bytes))
    .exports as unknown as Codec
  mod.init()
  return {
    scratchBytes: mod.memory.buffer.byteLength,
    raw: new Uint8Array(mod.memory.buffer, mod.input(), 65536),
    packed: new Uint8Array(mod.memory.buffer, mod.output(), 65536),
    encode: mod.encode,
    decode: mod.decode,
  }
}
