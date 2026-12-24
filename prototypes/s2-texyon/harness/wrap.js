// Runs before Texyon's worker, to read the size of its WASM memory.
let memory = null;
for (const name of ["instantiateStreaming", "instantiate"]) {
  const original = WebAssembly[name];
  WebAssembly[name] = async (...args) => {
    const result = await original.apply(WebAssembly, args);
    memory = (result.instance ?? result).exports.memory ?? memory;
    return result;
  };
}
const channel = new BroadcastChannel("s2-memory");
channel.onmessage = ({ data }) => {
  if (data === "read") channel.postMessage({ wasm: memory?.buffer.byteLength ?? 0 });
};
