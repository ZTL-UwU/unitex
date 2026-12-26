// Random copies, drops and restores of a memory give back exactly what was there.
import fs from "node:fs"; import { Blocks } from "../h4/blocks.js"
let file=Buffer.alloc(3e8);const memory=new WebAssembly.Memory({initial:512}),m=new Uint8Array(memory.buffer),B=new Blocks({write:(a,d)=>file.set(d,a),read:(a,d)=>d.set(file.subarray(a,a+d.length))},new WebAssembly.Module(fs.readFileSync("../web/hash.wasm")));B.use(memory);B.limit=2.5e8
let seed=7;const r=(n)=>{seed=(Math.imul(seed,1103515245)+12345)>>>0;return (seed>>>8)%n},shots=[];let refused=0,loads=0
for(let k=0;k<1500;k++){for(let i=r(400);i>0;i--){const b=r(8192)*4096;if(r(5)===0)m.fill(0,b,b+4096);else if(r(5)===0)m.copyWithin(b,r(8192)*4096,0),m.copyWithin(b,4096*r(8000),0+4096*r(1));else for(let j=0;j<40;j++)m[b+r(4096)]=r(256)}
 const bytes=(4000+r(4192))*4096
 if(shots.length<14&&r(3)){const s=B.save(bytes);if(!s)refused++;else shots.push([s,Buffer.from(m.slice(0,s.ids.length*4096))])}
 else if(shots.length){const i=r(shots.length),[s,want]=shots[i];if(r(2)){B.load(s,m.length);loads++;if(Buffer.compare(want,Buffer.from(m.buffer,0,want.length)))throw new Error("differs "+k);if(m.subarray(want.length).some(x=>x))throw new Error("tail")}else{B.drop(s);shots.splice(i,1)}}
 if(B.table.size!==B.used)throw new Error("count")}
for(const [s] of shots.splice(0))B.drop(s);console.log("ok",{loads,refused,used:B.used,left:B.table.slots.filter(x=>x>=0).length})
