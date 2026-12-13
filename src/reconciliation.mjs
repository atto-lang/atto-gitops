// Advisory single-resource reconciliation reference, not a provider or authority.
// Call only from a trusted controller; observation and plan authentication are external.
const MAX=(1n<<64n)-1n;
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$(?![\s\S])/.test(x);
const epoch=x=>typeof x==='bigint'&&x>=0n&&x<=MAX;
const record=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const ticket_keys=['scope','epoch','baseline','desired','plan'];
const matches=(a,b)=>record(b,ticket_keys)&&ticket_keys.every(k=>a[k]===b[k]);
export function create_reconciler(scope,observed,initial_epoch=0n) {
 if(!digest(scope)||!digest(observed)||!epoch(initial_epoch))throw Error('invalid initial inventory');
 let generation=initial_epoch, active=null;
 const snapshot=()=>({epoch:generation,observed,active:active?{phase:active.phase,ticket:{...active.ticket}}:null});
 const reject=()=>({status:'REJECTED',deployment_authorized:false});
 function reserve(request) {
  if(!record(request,['expected_epoch','baseline','desired','plan'])||!epoch(request.expected_epoch)||!digest(request.baseline)||!digest(request.desired)||!digest(request.plan))return reject();
  if(active||generation===MAX||request.expected_epoch!==generation||request.baseline!==observed)return reject();
  generation++;
  const ticket=Object.freeze({scope,epoch:generation,baseline:observed,desired:request.desired,plan:request.plan});
  active={phase:'PENDING',ticket};
  return {status:'RESERVED',ticket:{...ticket},deployment_authorized:false};
 }
 function finish(ticket,outcome,observation,recovery) {
  if(!active||!matches(active.ticket,ticket)||active.phase!==(recovery?'UNKNOWN':'PENDING'))return reject();
  if(outcome==='UNKNOWN'&&!recovery&&observation===null) {
   active={phase:'UNKNOWN',ticket:active.ticket};
   return {status:'UNKNOWN',deployment_authorized:false};
  }
  if(!digest(observation))return reject();
  if(outcome==='NOT_APPLIED'&&observation===active.ticket.baseline) {
   active=null;
   return {status:'NOT_APPLIED',deployment_authorized:false};
  }
  if(outcome==='APPLIED'&&observation!==active.ticket.baseline) {
   observed=observation;active=null;
   return {status:'APPLIED',deployment_authorized:false};
  }
  return reject();
 }
 return {snapshot,reserve,report:(t,o,v)=>finish(t,o,v,false),recover:(t,o,v)=>finish(t,o,v,true)};
}
