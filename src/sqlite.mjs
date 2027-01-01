// Local, trusted SQLite CAS adapter. No provider dispatch or distributed lease.
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {initial_record} from './durable.mjs';
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$(?![\s\S])/.test(x);
const valid_record=x=>typeof x==='string'&&x.length>0&&x.length<=4096;
export function connect(path,create){
 if(typeof path!=='string'||!path||path===':memory:'||(!create&&!existsSync(path)))throw Error('missing durable database');
 const db=new DatabaseSync(path);
 try{
  db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF');
  if(create)db.prepare('PRAGMA journal_mode=WAL').get();
  if(db.prepare('PRAGMA journal_mode').get().journal_mode!=='wal')throw Error('WAL required');
  db.exec('PRAGMA synchronous=FULL');
  if(db.prepare('PRAGMA synchronous').get().synchronous!==2)throw Error('FULL sync required');
  return db;
 }catch(e){db.close();throw e;}
}
// Explicit one-time provisioning; never use as recovery or overwrite a scope.
export function provision_sqlite(path,scope,observed,epoch=0n){
 const raw=initial_record(scope,observed,epoch),db=connect(path,true);
 try{
  db.exec('BEGIN IMMEDIATE');
  try{
   db.exec('CREATE TABLE IF NOT EXISTS journal_v1 (scope TEXT PRIMARY KEY COLLATE BINARY, record TEXT NOT NULL COLLATE BINARY CHECK(length(record) BETWEEN 1 AND 4096)) STRICT');
   db.prepare('INSERT INTO journal_v1(scope,record) VALUES (?,?)').run(scope,raw);
   db.exec('COMMIT');
  }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
 }finally{db.close();}
}
export function open_sqlite(path,scope){
 if(!digest(scope))throw Error('invalid scope');
 const db=connect(path,false);
 try{
  const read=db.prepare('SELECT record FROM journal_v1 WHERE scope=?');
  const cas=db.prepare('UPDATE journal_v1 SET record=? WHERE scope=? AND record=? COLLATE BINARY');
  if(!read.get(scope))throw Error('unprovisioned scope');
  return {read:()=>read.get(scope)?.record??null,
   compare_and_swap:(old,next)=>{
    if(!valid_record(old)||!valid_record(next))throw Error('invalid record');
    // Autocommit single statement: return success only after SQLite reports commit.
    return cas.run(next,scope,old).changes===1;
   },close:()=>db.close()};
 }catch(e){db.close();throw e;}
}
