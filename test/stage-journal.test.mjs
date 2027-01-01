import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {open_stage_journal} from '../src/stage-journal.mjs';
import {provision_stage_sqlite,open_stage_sqlite} from '../src/stage-sqlite.mjs';
import {stage_payload_digest,canonical,observed_fingerprint} from '../src/stage-admission.mjs';
const h=n=>n.toString(16).padStart(64,'0'),scope=h(1),a=h(2),b=h(3),c=h(4);
const start=[{id:'A',artifacts:[a]}],next=[{id:'A',artifacts:[a,b]}],goal=[{id:'A',artifacts:[b]}];
const observed={scope,revision:h(10),cohorts:start},applied={scope,revision:h(11),cohorts:next};
const intent={previous:{id:'old'},desired:{id:'new'},workspace:{},inventory:{start,goal}};
const preview=()=>({plan:{deployment_authorized:false},previous_fingerprint:a,desired_fingerprint:b,rollout:{status:'FOUND',stages:[start,next,goal],deployment_authorized:false},global_model_route_found:true,deployment_authorized:false,requires_authenticated_live_inventory:true,evidence:'FIXED_TOPOLOGY_HOST_REFERENCE_ONLY'});
// Test double for independent authenticated provider evidence; not an actual provider.
let accepted=null;const verify=(ticket,outcome,evidence)=>accepted&&evidence===accepted.evidence&&outcome===accepted.outcome&&ticket.plan===accepted.plan?accepted.observed:null;
const root=mkdtempSync(join(tmpdir(),'atto-plan-'));let checks=0;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++};
const status=(r,s)=>{eq(r.status,s);eq(r.deployment_authorized,false)};
const throws=f=>{assert.throws(f);checks++};
function use(path,fn,wrap=x=>x){const db=open_stage_sqlite(path,scope);try{return fn(open_stage_journal(scope,wrap(db),preview,verify),db)}finally{db.close()}}
try{
 const path=join(root,'journal.db');provision_stage_sqlite(path,scope,observed);throws(()=>provision_stage_sqlite(path,scope,observed));
 const r=use(path,j=>j.reserve_next(0n,observed,intent));status(r,'RESERVED');eq(r.next,next);
 use(path,(j,db)=>{
  const plan=j.pending_plan();eq(stage_payload_digest(canonical(plan)),r.ticket.plan);eq(plan.stages[1],next);eq(plan.input,intent);eq(j.snapshot().active.ticket,r.ticket);
  const before=db.read();status(j.report(r.ticket,'APPLIED',{}),'UNVERIFIED_OUTCOME');eq(db.read(),before);
  const evidence={};accepted={evidence,outcome:'APPLIED',plan:r.ticket.plan,observed:{...applied,cohorts:goal}};
  status(j.report(r.ticket,'APPLIED',evidence),'POSTCONDITION_MISMATCH');eq(db.read(),before);
  accepted.observed={...applied,scope:c};status(j.report(r.ticket,'APPLIED',evidence),'UNVERIFIED_OUTCOME');eq(db.read(),before);
  status(j.mark_interrupted(),'UNKNOWN');eq(j.pending_plan(),plan);status(j.report(r.ticket,'APPLIED',evidence),'REJECTED');
 });
 use(path,(j,db)=>{
  const evidence={};accepted={evidence,outcome:'APPLIED',plan:r.ticket.plan,observed:applied};
  const before=db.read();status(j.recover({...r.ticket,plan:c},'APPLIED',evidence),'REJECTED');eq(db.read(),before);
  status(j.recover(r.ticket,'APPLIED',evidence),'APPLIED');eq(j.pending_plan(),null);eq(j.snapshot().observed,observed_fingerprint(applied));status(j.recover(r.ticket,'APPLIED',evidence),'REJECTED');
 });
 for(const commit of [false,true]){
  const path=join(root,'ack-'+commit+'.db');provision_stage_sqlite(path,scope,observed);
  const x=use(path,j=>j.reserve_next(0n,observed,intent),db=>({read:db.read,compare_and_swap:(old,next)=>{if(commit)eq(db.compare_and_swap(old,next),true);throw Error('lost ack')}}));
  status(x,'STORE_OUTCOME_UNKNOWN');eq(Object.hasOwn(x,'ticket'),false);eq(Object.hasOwn(x,'next'),false);
  use(path,j=>{
   if(!commit){eq(j.pending_plan(),null);eq(j.snapshot().epoch,0n);return;}
   eq(j.pending_plan().stages[1],next);const t=j.snapshot().active.ticket;status(j.mark_interrupted(),'UNKNOWN');
   const evidence={};accepted={evidence,outcome:'NOT_APPLIED',plan:t.plan,observed:applied};status(j.recover(t,'NOT_APPLIED',evidence),'POSTCONDITION_MISMATCH');
   accepted.observed=observed;status(j.recover(t,'NOT_APPLIED',evidence),'NOT_APPLIED');eq(j.pending_plan(),null);
  });
 }
 const bad=join(root,'corrupt.db');provision_stage_sqlite(bad,scope,observed);use(bad,(j,db)=>{
  status(j.reserve_next(0n,observed,intent),'RESERVED');const old=db.read(),x=JSON.parse(old);x.payload=x.payload.replace('"old"','"evil"');eq(db.compare_and_swap(old,JSON.stringify(x)),true);
  status(j.reserve_next(1n,observed,intent),'STORE_UNAVAILABLE');throws(()=>j.pending_plan());
 });
 const race=join(root,'race.db');provision_stage_sqlite(race,scope,observed);
 let winner;const loser=use(race,j=>j.reserve_next(0n,observed,intent),db=>({read:db.read,compare_and_swap:(old,n)=>{winner=use(race,j=>j.reserve_next(0n,observed,intent));return db.compare_and_swap(old,n)}}));
 status(winner,'RESERVED');status(loser,'CONFLICT');eq(Object.hasOwn(loser,'ticket'),false);eq(Object.hasOwn(loser,'next'),false);
 use(race,j=>eq(stage_payload_digest(canonical(j.pending_plan())),winner.ticket.plan));
 console.log(JSON.stringify({checks,scope:'SQLITE_PLAN_JOURNAL_REFERENCE'}));
}finally{rmSync(root,{recursive:true,force:true})}
