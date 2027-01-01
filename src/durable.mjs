// Reference adapter over a trusted, linearizable, durable compare-and-swap store.
// No provider call, distributed lease, filesystem or real database is implemented.
import {create_reconciler,restore_reconciler} from './reconciliation.mjs';
const LIMIT=4096;
const fail=status=>({status,deployment_authorized:false});
function serialize(scope,s) {
 const active=s.active===null?null:{phase:s.active.phase,ticket:{scope:s.active.ticket.scope,epoch:String(s.active.ticket.epoch),baseline:s.active.ticket.baseline,desired:s.active.ticket.desired,plan:s.active.ticket.plan}};
 return JSON.stringify({version:1,scope,epoch:String(s.epoch),observed:s.observed,active});
}
const parse_epoch=s=>{
 if(typeof s!=='string'||! /^(0|[1-9][0-9]{0,19})$(?![\s\S])/.test(s))throw Error('invalid epoch');
 return BigInt(s);
};
function read_state(scope,raw) {
 if(typeof raw!=='string'||raw.length>LIMIT)throw Error('invalid journal record');
 const x=JSON.parse(raw);
 if(x.version!==1||x.scope!==scope)throw Error('wrong journal scope/version');
 const active=x.active===null?null:{phase:x.active.phase,ticket:{...x.active.ticket,epoch:parse_epoch(x.active.ticket.epoch)}};
 const r=restore_reconciler(scope,{epoch:parse_epoch(x.epoch),observed:x.observed,active});
 if(serialize(scope,r.snapshot())!==raw)throw Error('noncanonical journal record');
 return r;
}
// Only for first provisioning of a new scope with independent monotonicity
// guarantees; never reset an existing scope after an uncertain store read.
export function initial_record(scope,observed,epoch=0n) {
 return serialize(scope,create_reconciler(scope,observed,epoch).snapshot());
}
export function open_reconciler(scope,store) {
 if(!store||typeof store.read!=='function'||typeof store.compare_and_swap!=='function')throw Error('missing durable store');
 const load=()=>{const raw=store.read();return {raw,r:read_state(scope,raw)}};
 const snapshot=()=>load().r.snapshot();
 function transact(action) {
  let before;
  try{before=load()}catch{return fail('STORE_UNAVAILABLE')}
  const result=action(before.r);
  if(result.status==='REJECTED')return result;
  const after=serialize(scope,before.r.snapshot());
  if(after===before.raw)return result;
  try{
   const committed=store.compare_and_swap(before.raw,after);
   if(committed===true)return result;
   if(committed===false)return fail('CONFLICT');
   return fail('STORE_OUTCOME_UNKNOWN');
  }catch{return fail('STORE_OUTCOME_UNKNOWN')}
 }
 return {snapshot,
  reserve:q=>transact(r=>r.reserve(q)),
  report:(t,o,v)=>transact(r=>r.report(t,o,v)),
  recover:(t,o,v)=>transact(r=>r.recover(t,o,v)),
  // Invoke only on exclusive handoff after old dispatchers are fenced. Any
  // durable PENDING operation may already have reached the provider.
  mark_interrupted:()=>transact(r=>{
   const a=r.snapshot().active;
   if(a===null||a.phase==='UNKNOWN')return fail('UNCHANGED');
   return r.report(a.ticket,'UNKNOWN',null);
  })
 };
}
