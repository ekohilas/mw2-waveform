// cpu case, many fresh page pairs: which part of the difference shows up between page loads? args: rootA rootB pairs
import {serve,launch,openPlayer} from '../../lib/player.mjs';
const [,,A,B,n=6]=process.argv;const F=[21,61,101,141,181,221,251,301,345,381,421,461];
const s=[await serve(A),await serve(B)],b=await launch(),med=v=>v.sort((a,b)=>a-b)[v.length>>1],out=[];
for(let k=0;k<+n;k++){const p=[];for(const i of k%2?[1,0]:[0,1])p[i]=await openPlayer(b,s[i].url,{scale:2});
 const one=q=>q.evaluate(F=>{const{player}=window,gl=player.renderer.gl,px=new Uint8Array(4);gl.drawArrays=gl.drawArraysInstanced=gl.clear=()=>{};const fin=()=>{gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px)};fin();const t=performance.now();for(const i of F)player.renderOutputFrame(i);fin();return performance.now()-t},F);
 for(let i=0;i<5;i++)for(const q of p)await one(q);
 const r=[];for(let i=0;i<40;i++){const t=[];for(const j of i%2?[1,0]:[0,1])t[j]=await one(p[j]);r.push(t[1]/t[0]);}
 out.push(med(r));for(const q of p)await q.close();}
console.log(out.map(x=>x.toFixed(3)).join(' '),' geomean',Math.exp(out.reduce((a,x)=>a+Math.log(x),0)/out.length).toFixed(3));
await b.close();for(const x of s)await x.close();
