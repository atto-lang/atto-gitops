// Trusted composition root only. A preview is advisory, never apply authority.
import {createHash} from 'node:crypto';
import {open_reconciler} from './durable.mjs';
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$(?![\s\S])/.test(x);
const name=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9_.-]{0,127}$(?![\s\S])/.test(x);
const record=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const dense=(xs,max)=>Array.isArray(xs)&&xs.length<=max&&Object.keys(xs).length===xs.length&&Array.from({length:xs.length},(_,i)=>Object.hasOwn(xs,i)).every(Boolean);
const cmp=(a,b)=>a<b?-1:a>b?1:0;
export function canonical(value){
 let nodes=0,units=0;
 function emit(v,depth){
  if(++nodes>200000||depth>32)throw Error('identity budget');
  if(v===null||typeof v==='boolean')return JSON.stringify(v);
  if(typeof v==='number'&&Number.isSafeInteger(v)&&!Object.is(v,-0))return String(v);
  if(typeof v==='string'){units+=v.length;if(units>1000000)throw Error('identity budget');return JSON.stringify(v)}
  if(Array.isArray(v)&&dense(v,4096))return '['+v.map(x=>emit(x,depth+1)).join(',')+']';
  if(v&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null)){
   const keys=Object.keys(v).sort(cmp);if(keys.length>4096)throw Error('identity budget');
   return '{'+keys.map(k=>emit(k,depth+1)+':'+emit(v[k],depth+1)).join(',')+'}';
  }
  throw Error('non-JSON identity input');
 }
 const result=emit(value,0);if(Buffer.byteLength(result)>4000000)throw Error('identity budget');return result;
}
const hash=(domain,x)=>createHash('sha256').update(domain+'\0').update(canonical(x)).digest('hex');
export function cohorts(xs){
 if(!dense(xs,12)||!xs.length)throw Error('invalid cohorts');
 const out=xs.map(c=>{
  if(!record(c,['id','artifacts'])||!name(c.id)||!dense(c.artifacts,6)||!c.artifacts.length||!c.artifacts.every(digest)||new Set(c.artifacts).size!==c.artifacts.length)throw Error('invalid cohort');
  return {id:c.id,artifacts:[...c.artifacts].sort(cmp)};
 }).sort((a,b)=>cmp(a.id,b.id));
 if(new Set(out.map(c=>c.id)).size!==out.length||out.reduce((n,c)=>n+c.artifacts.length,0)>12)throw Error('cohort budget or duplicate');return out;
}
const same=(a,b)=>canonical(a)===canonical(b);
function adjacent(a,b){
 if(a.length!==b.length||a.some((c,i)=>c.id!==b[i].id))return false;
 let count=0;for(let i=0;i<a.length;i++){const x=a[i].artifacts,y=b[i].artifacts;count+=x.filter(v=>!y.includes(v)).length+y.filter(v=>!x.includes(v)).length;}return count===1;
}
export function observed_fingerprint(observed){
 if(!record(observed,['scope','revision','cohorts'])||!digest(observed.scope)||!digest(observed.revision))throw Error('invalid observed inventory');
 return hash('atto-gitops-observed-v1',{scope:observed.scope,revision:observed.revision,cohorts:cohorts(observed.cohorts)});
}
export function stage_payload_digest(payload){
 if(typeof payload!=='string'||Buffer.byteLength(payload)>4000000)throw Error('invalid plan bytes');
 return createHash('sha256').update('atto-gitops-stage-v1\0').update(payload).digest('hex');
}
const fail=status=>({status,deployment_authorized:false});
export function bind_stage_admission(preview, reserve=(controller,request,_payload)=>controller.reserve(request)){
 if(typeof preview!=='function')throw Error('trusted preview required');
 return function reserve_next(scope,store,expected_epoch,observed,intent){
  try{
   const baseline=observed_fingerprint(observed);
   if(scope!==observed.scope||typeof expected_epoch!=='bigint'||expected_epoch<0n||expected_epoch>(1n<<64n)-1n||!record(intent,['previous','desired','workspace','inventory']))return fail('INVALID_INPUT');
   const controller=open_reconciler(scope,store),s=controller.snapshot();
   if(s.epoch!==expected_epoch||s.observed!==baseline)return fail('STALE_INVENTORY');
   if(s.active!==null)return fail('ACTIVE_OPERATION');
   const input=JSON.parse(canonical(intent));
   const current=cohorts(observed.cohorts),goal=cohorts(input.inventory.goal);
   if(!same(current,cohorts(input.inventory.start)))return fail('STALE_COHORT');
   const r=preview(input.previous,input.desired,input.workspace,input.inventory);
   if(!r||r.deployment_authorized!==false||r.plan?.deployment_authorized!==false||!digest(r.previous_fingerprint)||!digest(r.desired_fingerprint)||r.requires_authenticated_live_inventory!==true||r.evidence!=='FIXED_TOPOLOGY_HOST_REFERENCE_ONLY'||r.rollout?.deployment_authorized!==false)return fail('INVALID_PREVIEW');
   if(r.rollout.status!=='FOUND')return fail('NO_VERIFIED_ROUTE');
   if(r.global_model_route_found!==true||!dense(r.rollout.stages,4096)||!r.rollout.stages.length)return fail('INVALID_PREVIEW');
   const stages=r.rollout.stages.map(cohorts);
   if(!same(stages[0],current)||!same(stages.at(-1),goal)||stages.slice(1).some((v,i)=>!adjacent(stages[i],v)))return fail('INVALID_ROUTE');
   if(stages.length===1)return fail('NO_CHANGE');
   // Hash every input, exact route and impact result, not only a Boolean verdict.
   const payload=canonical({scope,epoch:String(expected_epoch),baseline,input,preview:r,stages});
   const plan=stage_payload_digest(payload);
   const result=reserve(controller,{expected_epoch,baseline,desired:r.desired_fingerprint,plan},payload);
   // CAS errors and rejections never expose a candidate or ticket.
   if(result.status!=='RESERVED')return result;
   return {...result,next:stages[1],evidence:'ADVISORY_STAGE_REFERENCE_ONLY'};
  }catch{return fail('INVALID_OR_UNAVAILABLE');}
 };
}
