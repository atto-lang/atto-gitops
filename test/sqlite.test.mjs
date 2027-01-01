import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {initial_record,open_reconciler} from '../src/durable.mjs';
import {provision_sqlite,open_sqlite} from '../src/sqlite.mjs';
const scope='1'.repeat(64),other='2'.repeat(64),a='a'.repeat(64),b='b'.repeat(64),d='d'.repeat(64),p='e'.repeat(64);
const request=(epoch=0n,baseline=a)=>({expected_epoch:epoch,baseline,desired:d,plan:p});
if(process.argv[2]==='worker'){
 const [path,mode]=process.argv.slice(3),store=open_sqlite(path,scope);
 if(mode==='uncommitted'){
  const old=store.read();let next=old;
  const model=open_reconciler(scope,{read:()=>old,compare_and_swap:(_o,n)=>{next=n;return true}});
  assert.equal(model.reserve(request()).status,'RESERVED');
  const db=new DatabaseSync(path);db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
  assert.equal(db.prepare('UPDATE journal_v1 SET record=? WHERE scope=? AND record=?').run(next,scope,old).changes,1);
  process.send({stage:'uncommitted'});setInterval(()=>{},1000);
 }else if(mode==='committed'){
  const r=open_reconciler(scope,{read:store.read,compare_and_swap:(old,next)=>{
   assert.equal(store.compare_and_swap(old,next),true);
   process.send({stage:'committed-before-ack'});
   // Real process dies before the outer adapter gets a successful CAS result.
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
   return true;
  }});
  r.reserve(request());throw Error('unexpected continuation');
 }else if(mode==='race'){
  const captured=store.read();process.send({stage:'ready'});
  process.once('message',()=>{
   const r=open_reconciler(scope,{read:()=>captured,compare_and_swap:store.compare_and_swap});
   const result=r.reserve(request());store.close();process.send({status:result.status,hasTicket:Object.hasOwn(result,'ticket')},()=>process.exit(0));
  });
 }else throw Error('unknown worker mode');
}else{
 const root=mkdtempSync(join(tmpdir(),'atto-sqlite-'));let checks=0,crashes=0,races=0;
 const eq=(x,y)=>{assert.deepEqual(x,y);checks++};
 const rejects=f=>{assert.throws(f);checks++};
 const status=(r,s)=>{eq(r.status,s);eq(r.deployment_authorized,false)};
 const children=new Set();
 function child(path,mode){
  const c=fork(fileURLToPath(import.meta.url),['worker',path,mode],{stdio:['ignore','ignore','inherit','ipc']});children.add(c);c.once('exit',()=>children.delete(c));
  const exit=new Promise((resolve,reject)=>{c.once('exit',(code,signal)=>resolve({code,signal}));c.once('error',reject)});
  const msg=()=>new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('worker timeout')),10000);c.once('message',m=>{clearTimeout(t);resolve(m)});c.once('error',e=>{clearTimeout(t);reject(e)})});
  return {c,exit,msg};
 }
 function use(path,fn,id=scope){const s=open_sqlite(path,id);try{return fn(open_reconciler(id,s),s)}finally{s.close()}}
 try{
  const absent=join(root,'absent.db');rejects(()=>open_sqlite(absent,scope));eq(existsSync(absent),false);
  for(const mode of ['uncommitted','committed']){
   const path=join(root,mode+'.db');provision_sqlite(path,scope,a);rejects(()=>provision_sqlite(path,scope,b));
   const worker=child(path,mode);eq((await worker.msg()).stage,mode==='uncommitted'?'uncommitted':'committed-before-ack');
   worker.c.kill('SIGKILL');eq((await worker.exit).signal,'SIGKILL');crashes++;
   use(path,r=>{
    if(mode==='uncommitted'){eq(r.snapshot().epoch,0n);eq(r.snapshot().active,null);status(r.reserve(request()),'RESERVED')}
    else{eq(r.snapshot().epoch,1n);eq(r.snapshot().active.phase,'PENDING');status(r.reserve(request(1n)),'REJECTED')}
    status(r.mark_interrupted(),'UNKNOWN');const t=r.snapshot().active.ticket;
    status(r.report(t,'APPLIED',b),'REJECTED');status(r.recover(t,'APPLIED',b),'APPLIED');
   });
   use(path,r=>{eq(r.snapshot(),{epoch:1n,observed:b,active:null});status(r.reserve(request()),'REJECTED');status(r.reserve(request(1n,b)),'RESERVED')});
  }
  for(let i=0;i<12;i++){
   const path=join(root,'race-'+i+'.db');provision_sqlite(path,scope,a);
   const workers=Array.from({length:4},()=>child(path,'race'));
   for(const m of await Promise.all(workers.map(w=>w.msg())))eq(m.stage,'ready');
   const results=workers.map(w=>w.msg());workers.forEach(w=>w.c.send('go'));
   const got=await Promise.all(results);
   eq(got.filter(x=>x.status==='RESERVED'&&x.hasTicket).length,1);
   eq(got.filter(x=>x.status==='CONFLICT'&&!x.hasTicket).length,3);
   for(const e of await Promise.all(workers.map(w=>w.exit)))eq(e,{code:0,signal:null});
   use(path,r=>{eq(r.snapshot().epoch,1n);eq(r.snapshot().active.phase,'PENDING')});races++;
  }
  const path=join(root,'scopes.db');provision_sqlite(path,scope,a);provision_sqlite(path,other,b);
  const t=use(path,r=>r.reserve(request()).ticket);
  use(path,r=>{eq(r.snapshot().epoch,0n);eq(r.snapshot().observed,b);status(r.report(t,'APPLIED',a),'REJECTED')},other);
  use(path,r=>{status(r.report(t,'NOT_APPLIED',a),'NOT_APPLIED');status(r.report(t,'APPLIED',b),'REJECTED')});
  rejects(()=>open_sqlite(path,'3'.repeat(64)));
  const db=new DatabaseSync(path);db.prepare('DELETE FROM journal_v1 WHERE scope=?').run(scope);db.close();rejects(()=>open_sqlite(path,scope));
  const v=new DatabaseSync(':memory:');const sqlite=v.prepare('SELECT sqlite_version() AS v').get().v;v.close();
  console.log(JSON.stringify({checks,crashes,races,competing_processes:races*4,node:process.version,sqlite,scope:'LOCAL_SQLITE_PROCESS_CRASH_REFERENCE'}));
 }finally{for(const c of children)c.kill('SIGKILL');rmSync(root,{recursive:true,force:true})}
}
