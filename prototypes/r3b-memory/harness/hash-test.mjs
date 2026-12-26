import fs from "node:fs"
const memory=new WebAssembly.Memory({initial:512}),m=new Uint8Array(memory.buffer);for(let i=0;i<m.length;i++)m[i]=i%8192<4096?Math.random()*256:0
const go=(f)=>new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(f)),{env:{memory}}).exports,a=go("hash-old.wasm"),b=go("hash.wasm");const c=m.slice()
let bad=0,t=performance.now();for(let i=0;i<8192;i++){const x=BigInt.asUintN(64,a.hash(i*4096)),lo=b.hash(i*4096)>>>0,hi=b.high()>>>0;if(((BigInt(hi)<<32n)|BigInt(lo))!==x)bad++}
console.log("bad",bad,"memory changed",Buffer.compare(Buffer.from(c),Buffer.from(m)))
t=performance.now();for(let k=0;k<6;k++)for(let i=0;i<8192;i++){b.hash(i*4096);b.high()}console.log("200 MB in",(performance.now()-t).toFixed(1))
