import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {open_stage_journal} from '../src/stage-journal.mjs';
import {open_stage_sqlite,provision_stage_sqlite} from '../src/stage-sqlite.mjs';
import {canonical,stage_payload_digest,observed_fingerprint} from '../src/stage-admission.mjs';
if(process.argv.length!==3)throw Error('provide reviewed atto-deploy/src/global-preview.mjs path with adjacent pinned dependencies');
const {preview_application_rollout:preview}=await import(pathToFileURL(resolve(process.argv[2])).href);
const hex=n=>n.toString(16).padStart(64,'0'),scope=hex(1),a=hex(2),b=hex(3),c=hex(4),d=hex(5),bridge=hex(6);
const component=(id,implementation,contract)=>({id,implementation,contract,state:hex(100),placement:hex(101)});
const arch=(client,server)=>({version:1,architecture_id:'Commerce',graph:{version:1,complete:true,components:[component('Client',client,client),component('Server',server,server)],edges:[{from:'Client',to:'Server',kind:'communication'}]}});
const field=(name,required)=>({name,type:'i64',required});
const schema=fields=>({version:1,fields});
const old=schema([field('x',true)]),next=schema([field('x',true),field('tag',true)]),mid=schema([field('x',true),field('tag',false)]);
const version=(artifact,request,reader_policy='ignore')=>({artifact,request,reply:schema([]),reader_policy});
const start=[{id:'Client',artifacts:[a]},{id:'Server',artifacts:[c]}],goal=[{id:'Client',artifacts:[b]},{id:'Server',artifacts:[d]}];
const inventory={components:[{id:'Client',artifacts:[a,b]},{id:'Server',artifacts:[c,d,bridge]}],seams:[{from:'Client',to:'Server',clients:[version(a,old),version(b,next)],servers:[version(c,old,'reject'),version(d,next),version(bridge,mid)]}],start,goal};
const intent={previous:arch(a,c),desired:arch(b,d),workspace:{rebuild:[],retirement_candidates:[],graph_evidence:'DECLARED_ONLY'},inventory};
const root=mkdtempSync(join(tmpdir(),'atto-stage-integration-'));let checks=0,steps=0;const plans=new Set();
const eq=(a,b)=>{assert.deepEqual(a,b);checks++};
let verified=null;
const verify=(ticket,outcome,evidence)=>verified&&ticket.plan===verified.plan&&outcome===verified.outcome&&evidence===verified.evidence?verified.observed:null;
function use(path,fn,planner=preview){const store=open_stage_sqlite(path,scope);try{return fn(store,open_stage_journal(scope,store,planner,verify))}finally{store.close()}}
function blocked(path,fn,status,planner=preview){use(path,(store,journal)=>{const before=store.read(),result=fn(journal);eq(result.status,status);eq(Object.hasOwn(result,'ticket'),false);eq(result.deployment_authorized,false);eq(store.read(),before)},planner)}
try{
 let observed={scope,revision:hex(200),cohorts:start};const path=join(root,'bridge.db');provision_stage_sqlite(path,scope,observed);
 const noBridge={...intent,inventory:{...inventory,components:[inventory.components[0],{id:'Server',artifacts:[c,d]}],seams:[{...inventory.seams[0],servers:inventory.seams[0].servers.slice(0,2)}]}};
 eq(preview(noBridge.previous,noBridge.desired,noBridge.workspace,noBridge.inventory).rollout.status,'NO_ROUTE');
 blocked(path,j=>j.reserve_next(0n,observed,noBridge),'NO_VERIFIED_ROUTE');
 blocked(path,j=>j.reserve_next(0n,observed,intent),'NO_VERIFIED_ROUTE',(...x)=>preview(...x,1));
 blocked(path,j=>j.reserve_next(0n,observed,{...intent,inventory:{...inventory,seams:[]}}),'INVALID_OR_UNAVAILABLE');
 const route=preview(intent.previous,intent.desired,intent.workspace,inventory).rollout;eq(route.status,'FOUND');eq(route.stages.length,7);
 for(let i=0;i<6;i++){
  const current={...intent,inventory:{...inventory,start:observed.cohorts}};
  const previous=observed,epoch=BigInt(i);
  const r=use(path,(_s,j)=>j.reserve_next(epoch,observed,current));eq(r.status,'RESERVED');eq(r.deployment_authorized,false);eq(r.next,route.stages[i+1]);eq(r.ticket.epoch,epoch+1n);eq(r.ticket.baseline,observed_fingerprint(previous));plans.add(r.ticket.plan);
  blocked(path,j=>j.reserve_next(epoch+1n,previous,current),'ACTIVE_OPERATION');
  observed={scope,revision:hex(201+i),cohorts:r.next};
  // Synthetic provider evidence for integration only: no provider dispatch or authority.
  const evidence={};verified={plan:r.ticket.plan,outcome:'APPLIED',evidence,observed:{...observed,cohorts:previous.cohorts}};
  use(path,(s,j)=>{eq(stage_payload_digest(canonical(j.pending_plan())),r.ticket.plan);eq(s.completed(epoch+1n),null);});
  blocked(path,j=>j.report(r.ticket,'APPLIED',evidence),'POSTCONDITION_MISMATCH');
  verified.observed=observed;
  if(i===2){use(path,(_s,j)=>eq(j.mark_interrupted().status,'UNKNOWN'));blocked(path,j=>j.report(r.ticket,'APPLIED',evidence),'REJECTED');}
  use(path,(_s,j)=>eq((i===2?j.recover(r.ticket,'APPLIED',evidence):j.report(r.ticket,'APPLIED',evidence)).status,'APPLIED'));
  use(path,(s,j)=>{const done=s.completed(epoch+1n);eq(done.plan,r.ticket.plan);eq(JSON.parse(done.pending.payload).stages[1],observed.cohorts);eq(JSON.parse(done.settled.record).observed,observed_fingerprint(observed));eq(j.pending_plan(),null);});
  use(path,(_s,controller)=>{eq(controller.snapshot().observed,observed_fingerprint(observed));eq(controller.snapshot().epoch,epoch+1n);eq(controller.report(r.ticket,'APPLIED',evidence).status,'REJECTED')});
  blocked(path,j=>j.reserve_next(epoch+1n,previous,current),'STALE_INVENTORY');steps++;
 }
 eq(observed.cohorts,goal);eq(plans.size,6);use(path,s=>{for(let i=1n;i<=6n;i++)eq(plans.has(s.completed(i).plan),true);eq(s.completed(7n),null);});
 blocked(path,j=>j.reserve_next(6n,observed,{...intent,inventory:{...inventory,start:goal}}),'NO_CHANGE');
 console.log(JSON.stringify({checks,steps,unique_plan_digests:plans.size,scope:'REAL_DONOR_PLAN_JOURNAL_WITH_COMPLETION_HISTORY'}));
}finally{rmSync(root,{recursive:true,force:true})}
