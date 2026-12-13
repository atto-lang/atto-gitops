import {connect} from './sqlite.mjs';
import {initial_stage_record} from './stage-journal.mjs';
import {stage_payload_digest} from './stage-admission.mjs';
const max=5_000_000;
const valid=x=>typeof x==='string'&&Buffer.byteLength(x)<=max&&x.length>0;
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$(?![\s\S])/.test(x);
// Separate schema: no silent migration from or reset of the digest-only journal.
export function provision_stage_sqlite(path,scope,observed,epoch=0n){
 if(!digest(scope)||observed.scope!==scope)throw Error('scope mismatch');
 const raw=initial_stage_record(scope,observed,epoch),db=connect(path,true);
 try{
  db.exec('BEGIN IMMEDIATE');
  try{db.exec('CREATE TABLE IF NOT EXISTS stage_journal_v1 (scope TEXT PRIMARY KEY COLLATE BINARY, envelope TEXT NOT NULL COLLATE BINARY CHECK(length(CAST(envelope AS BLOB)) BETWEEN 1 AND 5000000)) STRICT');
   db.exec('CREATE TABLE IF NOT EXISTS stage_completion_v1 (scope TEXT NOT NULL COLLATE BINARY, epoch TEXT NOT NULL COLLATE BINARY, plan TEXT NOT NULL COLLATE BINARY, pending TEXT NOT NULL, settled TEXT NOT NULL, PRIMARY KEY(scope,epoch)) STRICT');
   db.prepare('INSERT INTO stage_journal_v1(scope,envelope) VALUES (?,?)').run(scope,raw);db.exec('COMMIT');
  }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
 }finally{db.close()}
}
export function open_stage_sqlite(path,scope){
 if(!digest(scope))throw Error('invalid scope');
 const db=connect(path,false);
 try{
  const read=db.prepare('SELECT envelope FROM stage_journal_v1 WHERE scope=?');
  const cas=db.prepare('UPDATE stage_journal_v1 SET envelope=? WHERE scope=? AND envelope=? COLLATE BINARY');
  if(!read.get(scope))throw Error('unprovisioned stage scope');
  // Prepare eagerly: an old schema without completion history fails closed.
  const archive=db.prepare('INSERT INTO stage_completion_v1(scope,epoch,plan,pending,settled) VALUES (?,?,?,?,?)');
  const completed=db.prepare('SELECT plan,pending,settled FROM stage_completion_v1 WHERE scope=? AND epoch=?');
  function completion(old,next){
   const before=JSON.parse(old),after=JSON.parse(next),b=JSON.parse(before.record),a=JSON.parse(after.record);
   if(b.scope!==scope||a.scope!==scope)throw Error('scope mismatch');
   if(!b.active||a.active!==null)return null;
   const t=b.active.ticket;
   if(t.scope!==scope||b.epoch!==a.epoch||t.epoch!==b.epoch||a.active!==null||after.payload!==null||typeof before.payload!=='string'||stage_payload_digest(before.payload)!==t.plan)throw Error('invalid completion');
   return {epoch:t.epoch,plan:t.plan};
  }

  return {read:()=>read.get(scope)?.envelope??null,compare_and_swap:(old,next)=>{
   if(!valid(old)||!valid(next))throw Error('invalid envelope');
   const done=completion(old,next);
   if(!done)return cas.run(next,scope,old).changes===1;
   // Terminal transition and history append share one database transaction.
   db.exec('BEGIN IMMEDIATE');
   try{
    if(cas.run(next,scope,old).changes!==1){db.exec('ROLLBACK');return false;}
    archive.run(scope,done.epoch,done.plan,old,next);
    db.exec('COMMIT');return true;
   }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}

  },completed:epoch=>{
   if(typeof epoch!=='bigint'||epoch<1n||epoch>(1n<<64n)-1n)throw Error('invalid epoch');
   const r=completed.get(scope,String(epoch));
   if(!r)return null;
   const done=completion(r.pending,r.settled);
   if(!done||done.epoch!==String(epoch)||done.plan!==r.plan)throw Error('inconsistent completion');
   return {plan:r.plan,pending:JSON.parse(r.pending),settled:JSON.parse(r.settled)};
  },close:()=>db.close()};
 }catch(e){db.close();throw e;}
}
