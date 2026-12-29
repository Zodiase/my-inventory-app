/** Disposable fake Docker + actual bridge code with synthetic fetch responses. */
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../inventory-agent.mjs', import.meta.url));
export function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'inventory-batch-fixture-'));
    const trace = join(dir, 'trace.jsonl'),
        state = join(dir, 'state.json');
    writeFileSync(join(dir, 'docker-compose.yml'), 'services: {}\n');
    writeFileSync(
        join(dir, 'fetch.cjs'),
        `
const fs=require('node:fs');
global.fetch=async (_url,init)=>{
 if(_url!=='http://127.0.0.1:3000/api/agent/v1'||init.method!=='POST'||init.headers.Authorization!=='Bearer '+process.env.INVENTORY_AGENT_TOKEN||init.headers['Content-Type']!=='application/json')throw Error('SECRET_CANARY');
 const body=JSON.parse(init.body);fs.appendFileSync(process.env.FAKE_TRACE,JSON.stringify({kind:'request',body})+'\\n');
 if(body.itemId==='throw-network')throw Error('SECRET_CANARY');
 if(body.itemId==='timeout')await new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Error('SECRET_CANARY')),{once:true}));
 if(body.itemId==='auth-failure')return new Response(JSON.stringify({ok:false,error:{code:'unauthorized',message:'Synthetic denial'}}),{status:401});
 if(body.itemId==='indeterminate')return new Response(JSON.stringify({ok:false,error:{code:'indeterminate',message:'Synthetic pending'}}),{status:409});
 if(body.itemId==='known-failure')return new Response(JSON.stringify({ok:false,error:{code:'invalid_input',message:'Synthetic failure'}}),{status:400});
 const weird={
  'unknown-error':[400,{ok:false,error:{code:'future_error',message:'Unknown outcome'}}],
  'missing-result':[200,{ok:true}],
  'inconsistent-success':[500,{ok:true,result:{}}],
  'inconsistent-error':[200,{ok:false,error:{code:'invalid_input',message:'Wrong status'}}],
  'malformed-error':[400,{ok:false,error:'invalid_input'}],
  'unexpected-status':[418,{ok:false,error:{code:'invalid_input',message:'Wrong status'}}]
 }[body.itemId];
 if(weird)return new Response(JSON.stringify(weird[1]),{status:weird[0]});
 const state=fs.existsSync(process.env.FAKE_STATE)?JSON.parse(fs.readFileSync(process.env.FAKE_STATE,'utf8')):{};
 const writes=['create','update','move','lock','unlock','bindIdentity','createTag'];
 let replayed=false;
 if(writes.includes(body.op)){
  const value=JSON.stringify(body);if(state[body.requestId]){
   if(state[body.requestId]!==value)return new Response(JSON.stringify({ok:false,error:{code:'conflict',message:'Changed request'}}),{status:409});
   replayed=true;
  }else{state[body.requestId]=value;fs.writeFileSync(process.env.FAKE_STATE,JSON.stringify(state))}
 }
 if(body.requestId==='after-complete-500'&&!replayed)return new Response(JSON.stringify({ok:false,error:{code:'internal_error',message:'Inspect server outcome'}}),{status:500});
 return new Response(JSON.stringify({ok:true,result:{echo:body},...(writes.includes(body.op)?{replayed}:{}),...(body.itemId==='large'?{padding:'x'.repeat(200000)}:{})}),{status:200});
};
`
    );
    writeFileSync(
        join(dir, 'docker'),
        `#!${process.execPath}
const fs=require('node:fs'),cp=require('node:child_process');const a=process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_TRACE,JSON.stringify({kind:a[0],args:a[0]==='exec'?a.slice(0,5):a})+'\\n');
if(a[0]==='compose'&&a.includes('ps')){if(process.env.FAKE_STARTUP==='bad-id'){console.error('SECRET_CANARY');console.log('wrong');process.exit(0)}console.log('a'.repeat(64));process.exit(0)}
if(process.env.FAKE_STARTUP==='exec-fail'){console.error('SECRET_CANARY');process.exit(7)}
let program=a[a.length-1];
if(process.env.FAKE_STARTUP==='wrong-line')program=program.replaceAll('line:packet.line','line:packet.line+1');
const result=cp.spawnSync(process.execPath,['--require',${JSON.stringify(join(dir, 'fetch.cjs'))},'-e',program],{stdio:'inherit',env:{...process.env,INVENTORY_AGENT_TOKEN:process.env.FAKE_STARTUP==='missing-token'?'':'synthetic-container-token-at-least-32-characters'}});process.exit(result.status??75);
`
    );
    chmodSync(join(dir, 'docker'), 0o700);
    const invoke = (input, args = [], extra = {}) =>
        spawnSync(process.execPath, [cli, '--project-dir', dir, ...args], {
            input,
            cwd: tmpdir(),
            encoding: 'utf8',
            timeout: 40000,
            maxBuffer: 16 * 1024 * 1024,
            env: { ...process.env, PATH: dir, FAKE_TRACE: trace, FAKE_STATE: state, ...extra },
        });
    const events = () => {
        try {
            return readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
        } catch {
            return [];
        }
    };
    return { dir, invoke, events, close: () => rmSync(dir, { recursive: true, force: true }) };
}
