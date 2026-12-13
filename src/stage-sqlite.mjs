import {connect} from './sqlite.mjs';
import {initial_stage_record} from './stage-journal.mjs';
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
  return {read:()=>read.get(scope)?.envelope??null,compare_and_swap:(old,next)=>{
   if(!valid(old)||!valid(next))throw Error('invalid envelope');return cas.run(next,scope,old).changes===1;
  },close:()=>db.close()};
 }catch(e){db.close();throw e;}
}
