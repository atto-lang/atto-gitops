import assert from 'node:assert/strict';
import {create_reconciler} from '../src/reconciliation.mjs';
const scope='c'.repeat(64),a='a'.repeat(64),b='b'.repeat(64),d='d'.repeat(64),p='e'.repeat(64),max=(1n<<64n)-1n;
const actions=['reserve','stale_reserve','unknown','apply','noapply','recover_apply','recover_noapply','stale_report','wrong_observation'];
let histories=0,transitions=0,rejections=0;
function run(seq){
 const r=create_reconciler(scope,a);
 // Independent small transition table: 0 idle, 1 pending, 2 uncertain.
 let phase=0,g=0n,obs=a,t=null;
 for(const action of seq){
  const before=r.snapshot();let result,expected='REJECTED';
  const req={expected_epoch:g,baseline:obs,desired:d,plan:p};
  if(action==='reserve'||action==='stale_reserve'){
   result=r.reserve({...req,expected_epoch:action==='reserve'?g:g+1n});
   if(action==='reserve'&&phase===0){g++;phase=1;t={scope,epoch:g,baseline:obs,desired:d,plan:p};expected='RESERVED';assert.deepEqual(result.ticket,t);}
  }else{
   const tk=t??{scope,epoch:0n,baseline:a,desired:d,plan:p},next=obs===a?b:a;
   if(action==='unknown'){result=r.report(tk,'UNKNOWN',null);if(phase===1){phase=2;expected='UNKNOWN';}}
   if(action==='apply'){result=r.report(tk,'APPLIED',next);if(phase===1){obs=next;phase=0;expected='APPLIED';}}
   if(action==='noapply'){result=r.report(tk,'NOT_APPLIED',obs);if(phase===1){phase=0;expected='NOT_APPLIED';}}
   if(action==='recover_apply'){result=r.recover(tk,'APPLIED',next);if(phase===2){obs=next;phase=0;expected='APPLIED';}}
   if(action==='recover_noapply'){result=r.recover(tk,'NOT_APPLIED',obs);if(phase===2){phase=0;expected='NOT_APPLIED';}}
   if(action==='stale_report')result=r.report({...tk,epoch:tk.epoch+1n},'APPLIED',next);
   if(action==='wrong_observation')result=r.report(tk,'NOT_APPLIED',next);
  }
  assert.equal(result.status,expected);assert.equal(result.deployment_authorized,false);
  const after=r.snapshot();
  assert.deepEqual(after,{epoch:g,observed:obs,active:phase?{phase:phase===1?'PENDING':'UNKNOWN',ticket:t}:null});
  if(expected==='REJECTED'){assert.deepEqual(after,before);rejections++;}
  transitions++;
 }
 histories++;
}
function enumerate(seq){if(seq.length===5){run(seq);return;}for(const x of actions)enumerate([...seq,x]);}
enumerate([]);
const r=create_reconciler(scope,a,max-1n);
const req={expected_epoch:max-1n,baseline:a,desired:d,plan:p};
const first=r.reserve(req);assert.equal(first.ticket.epoch,max);
first.ticket.desired=b;assert.equal(r.snapshot().active.ticket.desired,d);
const tk=r.snapshot().active.ticket;assert.equal(r.report(tk,'UNKNOWN',null).status,'UNKNOWN');
assert.equal(r.reserve({...req,expected_epoch:max}).status,'REJECTED');
assert.equal(r.report(tk,'APPLIED',b).status,'REJECTED');
assert.equal(r.recover({...tk,plan:b},'APPLIED',b).status,'REJECTED');
assert.equal(r.recover(tk,'NOT_APPLIED',a).status,'NOT_APPLIED');
assert.equal(r.reserve({...req,expected_epoch:max}).status,'REJECTED');
assert.equal(r.report(tk,'APPLIED',b).status,'REJECTED');
assert.throws(()=>create_reconciler(scope,a,max+1n));
const left=create_reconciler(scope,a),right=create_reconciler(b,a);
const q={expected_epoch:0n,baseline:a,desired:d,plan:p};
const lt=left.reserve(q).ticket,rt=right.reserve(q).ticket;
assert.equal(right.report(lt,'APPLIED',b).status,'REJECTED');
assert.equal(right.report(rt,'APPLIED',b).status,'APPLIED');
assert.equal(left.snapshot().observed,a);
console.log(JSON.stringify({histories,transitions,rejections,boundary_controls:13}));
