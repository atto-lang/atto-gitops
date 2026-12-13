import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {open_stage_journal} from '../src/stage-journal.mjs';
import {provision_stage_sqlite,open_stage_sqlite} from '../src/stage-sqlite.mjs';
import {observed_fingerprint,stage_payload_digest} from '../src/stage-admission.mjs';
const h=n=>n.toString(16).padStart(64,'0'),scope=h(1),a=h(2),b=h(3);
const start=[{id:'A',artifacts:[a]}],next=[{id:'A',artifacts:[a,b]}],goal=[{id:'A',artifacts:[b]}];
const observed={scope,revision:h(10),cohorts:start},applied={scope,revision:h(11),cohorts:next};
const intent={previous:{},desired:{},workspace:{},inventory:{start,goal}};
const preview=()=>({plan:{deployment_authorized:false},previous_fingerprint:a,desired_fingerprint:b,rollout:{status:'FOUND',stages:[start,next,goal],deployment_authorized:false},global_model_route_found:true,deployment_authorized:false,requires_authenticated_live_inventory:true,evidence:'FIXED_TOPOLOGY_HOST_REFERENCE_ONLY'});
// Synthetic trusted observation verifier, not a provider.
const verify=(_t,o,e)=>e===proof?(o==='APPLIED'?applied:observed):null,proof={};
const root=mkdtempSync(join(tmpdir(),'atto-completion-'));let checks=0;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++};
const status=(r,s)=>{eq(r.status,s);eq(r.deployment_authorized,false)};
function use(path,fn,wrap=x=>x){const s=open_stage_sqlite(path,scope);try{return fn(open_stage_journal(scope,wrap(s),preview,verify),s)}finally{s.close()}}
function sql(path,fn){const db=new DatabaseSync(path);try{return fn(db)}finally{db.close()}}
try{
 for(const outcome of ['APPLIED','NOT_APPLIED']){
  const path=join(root,outcome+'.db');provision_stage_sqlite(path,scope,observed);
  const t=use(path,j=>j.reserve_next(0n,observed,intent).ticket);
  use(path,(j,s)=>{eq(s.completed(1n),null);status(j.mark_interrupted(),'UNKNOWN');});
  // Force failure *after* the conditional journal UPDATE, before COMMIT.
  sql(path,db=>db.exec("CREATE TRIGGER fail_archive BEFORE INSERT ON stage_completion_v1 BEGIN SELECT RAISE(ABORT,'injected archive failure'); END"));
  use(path,(j,s)=>{const old=s.read();status(j.recover(t,outcome,proof),'STORE_OUTCOME_UNKNOWN');eq(s.read(),old);eq(s.completed(1n),null);eq(j.snapshot().active.phase,'UNKNOWN')});
  sql(path,db=>db.exec('DROP TRIGGER fail_archive'));
  // Lose the acknowledgement after the real two-record transaction commits.
  const r=use(path,j=>j.recover(t,outcome,proof),s=>({read:s.read,compare_and_swap:(old,next)=>{eq(s.compare_and_swap(old,next),true);throw Error('lost ack')}}));
  status(r,'STORE_OUTCOME_UNKNOWN');eq(Object.hasOwn(r,'ticket'),false);
  use(path,(j,s)=>{eq(j.snapshot().active,null);eq(j.pending_plan(),null);const done=s.completed(1n);eq(done.plan,t.plan);eq(stage_payload_digest(done.pending.payload),t.plan);eq(JSON.parse(done.pending.record).active.phase,'UNKNOWN');eq(JSON.parse(done.settled.record).observed,observed_fingerprint(outcome==='APPLIED'?applied:observed));status(j.recover(t,outcome,proof),'REJECTED');eq(s.completed(1n),done);eq(s.completed(2n),null)});
  eq(sql(path,db=>db.prepare('SELECT count(*) AS n FROM stage_completion_v1').get().n),1);
 }
 const path=join(root,'duplicate.db');provision_stage_sqlite(path,scope,observed);
 const t=use(path,j=>j.reserve_next(0n,observed,intent).ticket);
 let winner;const loser=use(path,j=>j.report(t,'APPLIED',proof),s=>({read:s.read,compare_and_swap:(old,next)=>{winner=use(path,j=>j.report(t,'APPLIED',proof));return s.compare_and_swap(old,next)}}));
 status(winner,'APPLIED');status(loser,'CONFLICT');eq(sql(path,db=>db.prepare('SELECT count(*) AS n FROM stage_completion_v1').get().n),1);
 use(path,(j,s)=>{eq(j.snapshot().active,null);eq(s.completed(1n).plan,t.plan)});
 console.log(JSON.stringify({checks,scope:'LOCAL_SQLITE_ATOMIC_COMPLETION_REFERENCE'}));
}finally{rmSync(root,{recursive:true,force:true})}
