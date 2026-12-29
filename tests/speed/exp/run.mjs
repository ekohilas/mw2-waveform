// TEMPORARY: which part of this change makes the JavaScript per frame slower on GitHub's machines?
import {execFileSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
const root=path.resolve(import.meta.dirname,'../../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'exp-')),base=process.env.SPEED_BASE||'origin/main';
const make=(name,ref,edit=()=>{})=>{const d=path.join(tmp,name);fs.mkdirSync(d);
 if(ref)execFileSync('sh',['-c',`git archive ${ref} web | tar -x -C ${d}`],{cwd:root});else fs.cpSync(path.join(root,'web'),path.join(d,'web'),{recursive:true});
 edit((f,a,b)=>{const p=path.join(d,'web/webgl2',f),s=fs.readFileSync(p,'utf8');if(!s.includes(a))throw new Error(`${name}: ${a}`);fs.writeFileSync(p,s.replace(a,()=>b));},d);return d;};
const B=make('base',base);
const sub='const fresh = part.value.subarray(Math.min(skip, part.value.length));',nosub='const fresh = skip ? part.value.subarray(Math.min(skip, part.value.length)) : part.value;';
const V={
 same:make('same',base),
 new:make('new'),
 nosubarray:make('nosub',null,r=>r('download.js',sub,nosub)),
 nogenerator:make('nogen',null,(r)=>{r('pack.js','const chunks = download(url, response);','const reader = (await response).body.getReader(), chunks = { next: () => reader.read() };');}),
 baseplusimport:make('imp',base,(r,d)=>{fs.copyFileSync(path.join(root,'web/webgl2/download.js'),path.join(d,'web/webgl2/download.js'));r('pack.js',"import { wholeTint } from './codec.js';","import { wholeTint } from './codec.js';\nimport './download.js';");}),
};
for(const [k,d] of Object.entries(V))console.log(k.padEnd(15),execFileSync('node',[path.join(import.meta.dirname,'ab.mjs'),B,d,process.argv[2]||'10'],{encoding:'utf8'}).trim());
process.exitCode = 1;                        // so that nobody merges this
