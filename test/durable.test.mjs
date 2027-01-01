import assert from 'node:assert/strict';
import {initial_record,open_reconciler} from '../src/durable.mjs';
const s='1'.repeat(64),a='a'.repeat(64),b='b'.repeat(64),d='d'.repeat(64),p='e'.repeat(64),max=(1n<<64n)-1n;
const request=(epoch=0n,baseline=a)=>({expected_epoch:epoch,baseline,desired:d,plan:p});
function store(raw){
 let value=raw;
 const x={fault:null,hook:null,read:()=>value,compare_and_swap:(old,next)=>{
  if(x.hook){const f=x.hook;x.hook=null;f();}
  if(x.fault==='before')throw Error('before commit');
  if(old!==value)return false;
  value=next;
  if(x.fault==='after')throw Error('lost acknowledgment');
  return true;
 }};
 return x;
}
let checks=0;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++};
const status=(r,s)=>{eq(r.status,s);eq(r.deployment_authorized,false)};
for(const fault of ['before','after']){
 const db=store(initial_record(s,a));let r=open_reconciler(s,db);
 db.fault=fault;const x=r.reserve(request());status(x,'STORE_OUTCOME_UNKNOWN');eq(Object.hasOwn(x,'ticket'),false);
 db.fault=null;r=open_reconciler(s,db);
 if(fault==='before'){eq(r.snapshot().epoch,0n);status(r.reserve(request()),'RESERVED')}
 else{eq(r.snapshot().epoch,1n);status(r.reserve(request(1n)),'REJECTED')}
 status(r.mark_interrupted(),'UNKNOWN');
 const t=r.snapshot().active.ticket;status(r.report(t,'APPLIED',b),'REJECTED');
 status(r.recover(t,'NOT_APPLIED',a),'NOT_APPLIED');status(r.reserve(request(1n)),'RESERVED');
}
for(const fault of ['before','after']){
 const db=store(initial_record(s,a)),r=open_reconciler(s,db),t=r.reserve(request()).ticket;
 db.fault=fault;status(r.report(t,'APPLIED',b),'STORE_OUTCOME_UNKNOWN');db.fault=null;
 const reopened=open_reconciler(s,db);
 if(fault==='before'){
  status(reopened.mark_interrupted(),'UNKNOWN');status(reopened.recover(t,'APPLIED',b),'APPLIED');
 }else{eq(reopened.snapshot().active,null);status(reopened.recover(t,'APPLIED',b),'REJECTED')}
 eq(reopened.snapshot().observed,b);eq(reopened.snapshot().epoch,1n);
}
{
 const db=store(initial_record(s,a)),left=open_reconciler(s,db),right=open_reconciler(s,db);
 let winner;db.hook=()=>{winner=right.reserve(request())};
 status(left.reserve(request()),'CONFLICT');status(winner,'RESERVED');
 eq(left.snapshot().active.ticket,winner.ticket);
 status(left.report(winner.ticket,'NOT_APPLIED',a),'NOT_APPLIED');
 status(right.reserve(request(1n)),'RESERVED');
 status(left.report(winner.ticket,'APPLIED',b),'REJECTED');
}
{
 const db=store(initial_record(s,a,max-1n)),r=open_reconciler(s,db),t=r.reserve(request(max-1n)).ticket;
 eq(t.epoch,max);status(r.mark_interrupted(),'UNKNOWN');status(r.recover(t,'NOT_APPLIED',a),'NOT_APPLIED');status(r.reserve(request(max)),'REJECTED');
}
const raw=initial_record(s,a);
for(const bad of [null,'',raw+' ',raw.replace('"epoch":"0"','"epoch":"00"'),raw.replace('"epoch":"0"','"epoch":"18446744073709551616"'),raw.replace('"version":1','"version":2'),raw.replace('"version":1','"version":1,"extra":1'),raw.replace('"version":1','"version":1,"version":1'),raw.replace(s,b),'x'.repeat(4097)]){
 const db=store(bad),r=open_reconciler(s,db);
 status(r.reserve(request()),'STORE_UNAVAILABLE');eq(db.read(),bad);
}
{
 const db=store(raw),r=open_reconciler(s,db);const t=r.reserve(request()).ticket;
 const bad=db.read().replace('"phase":"PENDING"','"phase":"IDLE"');
 const broken=open_reconciler(s,store(bad));status(broken.reserve(request(1n)),'STORE_UNAVAILABLE');
 const saved=r.snapshot();saved.active.ticket.desired=b;eq(r.snapshot().active.ticket.desired,d);
 status(r.mark_interrupted(),'UNKNOWN');status(r.mark_interrupted(),'UNCHANGED');
 status(r.recover({...t,scope:b},'NOT_APPLIED',a),'REJECTED');
}
console.log(JSON.stringify({checks,scope:'CAS_STORE_MODEL_ONLY'}));
