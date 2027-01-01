// Trusted stage journal. No provider calls or external authority.
import {initial_record,open_reconciler} from './durable.mjs';
import {bind_stage_admission,canonical,cohorts,observed_fingerprint,stage_payload_digest} from './stage-admission.mjs';
const fail=status=>({status,deployment_authorized:false});
const max=5_000_000;
const encode=(record,payload)=>JSON.stringify({version:1,record,payload});
const same=(a,b)=>canonical(a)===canonical(b);
const keys=['scope','epoch','baseline','desired','plan'];
const ticket_equal=(a,b)=>b&&typeof b==='object'&&Object.keys(b).length===keys.length&&keys.every(k=>Object.hasOwn(b,k)&&a[k]===b[k]);
export function initial_stage_record(scope,observed,epoch=0n){if(observed.scope!==scope)throw Error("scope mismatch");return encode(initial_record(scope,observed_fingerprint(observed),epoch),null);}
function load(scope,store){
 const raw=store.read();if(typeof raw!=='string'||Buffer.byteLength(raw)>max)throw Error('invalid envelope');
 const x=JSON.parse(raw);if(x.version!==1||typeof x.record!=='string'||encode(x.record,x.payload)!==raw)throw Error('invalid envelope');
 const snapshot=open_reconciler(scope,{read:()=>x.record,compare_and_swap:()=>{throw Error('read only')}}).snapshot();
 let plan=null;
 if(snapshot.active){
  const t=snapshot.active.ticket;
  if(typeof x.payload!=='string'||stage_payload_digest(x.payload)!==t.plan)throw Error('missing or inconsistent plan');
  plan=JSON.parse(x.payload);
  if(canonical(plan)!==x.payload||plan.scope!==scope||plan.epoch!==String(t.epoch-1n)||plan.baseline!==t.baseline||plan.preview?.desired_fingerprint!==t.desired||!Array.isArray(plan.stages)||plan.stages.length<2)throw Error('invalid plan binding');
  cohorts(plan.stages[1]);
 }else if(x.payload!==null)throw Error('orphan plan');
 return {raw,record:x.record,payload:x.payload,snapshot,plan};
}
export function open_stage_journal(scope,store,preview,verify_observation){
 if(typeof preview!=='function'||typeof verify_observation!=='function')throw Error('trusted dependencies required');
 const snapshot=()=>load(scope,store).snapshot;
 const pending_plan=()=>load(scope,store).plan;
 function transact(fn){
  let state;try{state=load(scope,store)}catch{return fail('STORE_UNAVAILABLE')}
  let payload=state.payload;
  const adapter={read:()=>state.record,compare_and_swap:(old,next)=>{
   if(old!==state.record)throw Error('unexpected snapshot');
   const nextActive=open_reconciler(scope,{read:()=>next,compare_and_swap:()=>false}).snapshot().active;
   const nextPayload=nextActive?payload:null;
   if(nextActive&&typeof nextPayload!=='string')throw Error('plan required');
   const envelope=encode(next,nextPayload);if(Buffer.byteLength(envelope)>max)throw Error('envelope budget');
   return store.compare_and_swap(state.raw,envelope);
  }};
  try{return fn(state,adapter,p=>{payload=p})}catch{return fail('INVALID_OR_UNAVAILABLE')}
 }
 function reserve_next(epoch,observed,intent){return transact((_s,adapter,set_payload)=>bind_stage_admission(preview,(r,q,p)=>{set_payload(p);return r.reserve(q)})(scope,adapter,epoch,observed,intent))}
 function settle(ticket,outcome,evidence,recovery){return transact((state,adapter)=>{
  const a=state.snapshot.active;
  if(!a||!ticket_equal(a.ticket,ticket)||a.phase!==(recovery?'UNKNOWN':'PENDING')||!['APPLIED','NOT_APPLIED'].includes(outcome))return fail('REJECTED');
  // Verification/authentication is supplied at the trusted composition root.
  // No claim that a caller's arbitrary observation is authoritative.
  const observed=verify_observation({...a.ticket},outcome,evidence);
  if(!observed||observed.scope!==scope)return fail('UNVERIFIED_OUTCOME');
  const fingerprint=observed_fingerprint(observed);
  if(outcome==='APPLIED'&&(!same(cohorts(observed.cohorts),cohorts(state.plan.stages[1]))||fingerprint===a.ticket.baseline))return fail('POSTCONDITION_MISMATCH');
  if(outcome==='NOT_APPLIED'&&fingerprint!==a.ticket.baseline)return fail('POSTCONDITION_MISMATCH');
  const r=open_reconciler(scope,adapter);
  return recovery?r.recover(a.ticket,outcome,fingerprint):r.report(a.ticket,outcome,fingerprint);
 })}
 return {snapshot,pending_plan,reserve_next,report:(t,o,e)=>settle(t,o,e,false),recover:(t,o,e)=>settle(t,o,e,true),mark_interrupted:()=>transact((_s,a)=>open_reconciler(scope,a).mark_interrupted())};
}
