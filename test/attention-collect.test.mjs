import { test, expect } from 'bun:test'; import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'; import { spawnSync } from 'node:child_process'; import { tmpdir } from 'node:os'; import { join, resolve } from 'node:path'; import { pathToFileURL } from 'node:url'; import { acquireAttentionLock, appendAttentionRows, attentionLedgerPath, collectAttention, readAttentionLedger } from '../x-build/lib/x-build/attention-collect.mjs';
test('reading an absent ledger has no filesystem side effect',()=>{const root=mkdtempSync(join(tmpdir(),'attention-read-'));expect(readAttentionLedger(root)).toMatchObject({rows:[],exists:false});expect(existsSync(join(root,'.xm'))).toBe(false);});
test('append is idempotent',()=>{const root=mkdtempSync(join(tmpdir(),'attention-'));mkdirSync(join(root,'.xm','review'),{recursive:true});const row={type:'escape',id:'x',ts:'2026-01-01T00:00:00Z'};expect(appendAttentionRows(root,[row])).toBe(1);expect(appendAttentionRows(root,[row])).toBe(0);expect(readAttentionLedger(root).rows).toHaveLength(1);});
test('many sequential writers preserve every unique row',()=>{const root=mkdtempSync(join(tmpdir(),'attention-'));mkdirSync(join(root,'.xm','review'),{recursive:true});for(let i=0;i<20;i++)expect(appendAttentionRows(root,[{type:'contested',id:'writer-'+i,ts:'2026-01-01T00:00:00Z'}])).toBe(1);const ledger=readAttentionLedger(root);expect(ledger.rows).toHaveLength(20);expect(new Set(ledger.rows.map(row=>row.id)).size).toBe(20);});
// node starts the writers: on a loaded machine bun 1.3.12 can miss the exit of one of
// 20 children and wait forever, although every writer has finished.
const START_WRITERS = `
  import { spawn } from 'node:child_process';
  const [mod, root] = process.argv.slice(1);
  const writer = "const [mod, root, id] = process.argv.slice(1); const { appendAttentionRows } = await import(mod); appendAttentionRows(root, [{ type: 'escape', id, ts: '2026-01-01T00:00:00Z' }]);";
  const codes = await Promise.all(Array.from({ length: 20 }, (_, i) => new Promise((done) => {
    spawn(process.execPath, ['--input-type=module', '-e', writer, mod, root, 'process-' + i], { stdio: ['ignore', 'ignore', 'inherit'] }).on('close', done);
  })));
  console.log(JSON.stringify(codes));
`;
test('twenty concurrent processes append without lost rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'attention-process-'));
  mkdirSync(join(root, '.xm', 'review'), { recursive: true });
  const mod = pathToFileURL(resolve('x-build/lib/x-build/attention-collect.mjs')).href;
  const started = spawnSync('node', ['--input-type=module', '-e', START_WRITERS, mod, root], { encoding: 'utf8' });
  expect(started.stderr).toBe('');
  expect(JSON.parse(started.stdout)).toEqual(Array(20).fill(0));
  const rows = readAttentionLedger(root).rows;
  expect(rows).toHaveLength(20);
  expect(new Set(rows.map((row) => row.id)).size).toBe(20);
});
test('live owner is never stolen even when created_at looks stale',()=>{const root=mkdtempSync(join(tmpdir(),'attention-lock-'));mkdirSync(join(root,'.xm','review'),{recursive:true});const ledger=attentionLedgerPath(root),release=acquireAttentionLock(ledger);try{expect(()=>acquireAttentionLock(ledger,{waitMs:40,staleMs:0})).toThrow(/lock timeout/);}finally{release();}});
test('demonstrably dead stale owner is quarantined and recovered',()=>{const root=mkdtempSync(join(tmpdir(),'attention-lock-'));mkdirSync(join(root,'.xm','review'),{recursive:true});const ledger=attentionLedgerPath(root),lock=ledger+'.lock';writeFileSync(lock,JSON.stringify({pid:99999999,token:'dead',created_at:0}));const release=acquireAttentionLock(ledger,{waitMs:100,staleMs:0});release();expect(existsSync(lock)).toBe(false);});
test('dead stale recovery mutex does not wedge future writers',()=>{const root=mkdtempSync(join(tmpdir(),'attention-lock-'));mkdirSync(join(root,'.xm','review'),{recursive:true});const ledger=attentionLedgerPath(root),reap=ledger+'.lock.reap';writeFileSync(reap,JSON.stringify({pid:99999999,token:'dead-reaper',created_at:0}));const release=acquireAttentionLock(ledger,{waitMs:100,staleMs:0});release();expect(existsSync(reap)).toBe(false);});
test('live replacement recovery mutex is not removed by a stale observer',()=>{const root=mkdtempSync(join(tmpdir(),'attention-lock-'));mkdirSync(join(root,'.xm','review'),{recursive:true});const ledger=attentionLedgerPath(root),reap=ledger+'.lock.reap';writeFileSync(reap,JSON.stringify({pid:process.pid,token:'live-reaper',created_at:0}));expect(()=>acquireAttentionLock(ledger,{waitMs:40,staleMs:0})).toThrow(/lock timeout/);expect(JSON.parse(readFileSync(reap,'utf8')).token).toBe('live-reaper');});
test('legacy phase inference is recognized and malformed triage is counted',()=>{const root=mkdtempSync(join(tmpdir(),'attention-input-'));const task=join(root,'.xm/build/projects/p/worktrees/T1');mkdirSync(task,{recursive:true});writeFileSync(join(task,'panel-after.json'),JSON.stringify({task_id:'T1',blocking_findings:[{kind:'contested',finding_id:'f',file:'a.js'}]}));writeFileSync(join(task,'panel-weird.json'),JSON.stringify({phase:'weird',blocking_findings:[]}));mkdirSync(join(root,'.xm/review'),{recursive:true});writeFileSync(join(root,'.xm/review/triage-ledger.jsonl'),'{bad}\n');const result=collectAttention(root);expect(result.rows[0].phase).toBe('after');expect(result.parse_errors).toBe(2);expect(result.errors.some(value=>value.includes('triage-ledger.jsonl:1'))).toBe(true);});
