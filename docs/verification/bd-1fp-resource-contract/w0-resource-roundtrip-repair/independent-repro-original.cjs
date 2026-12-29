const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root='/private/tmp/inventory-bd-1fp-wire-integration',bundle='/private/tmp/inventory-wire-w0-bundle-8d098874-14ec-4f09-b9de-de1f0edbdc05';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const evidence=root+'/docs/verification/bd-1fp-resource-contract/w0-integration-preparation';
const manifest=JSON.parse(fs.readFileSync(evidence+'/MANIFEST.json'));
const receipt={head:'838d2a986c0a4c9866f30bd03f35e8a4278de719',nativeExecuted:false,driverLoaded:false};
for(const group of ['source','unchangedExisting','artifactMappings']){
 for(const [name,want]of Object.entries(manifest[group]))assert.equal(hash(fs.readFileSync(root+'/'+name)),want,'public source hash mismatch');
 receipt[group]=Object.keys(manifest[group]).length;
}
for(const [name,want]of Object.entries(manifest.evidence))assert.equal(hash(fs.readFileSync(evidence+'/'+name)),want,'public evidence hash mismatch');
const raw=fs.readFileSync(bundle+'/manifest.json','utf8');
assert.equal(hash(raw),'d55f5b46b8628ff88b93ae3ad533571986e7f25c31f58be1223a7ce443962343');
const m=JSON.parse(raw);
receipt.bundle={...require(root+'/tools/wire-integration/payload.cjs').verifyPayload(raw,{
 read:(n)=>fs.readFileSync(bundle+'/'+n),stat:(n)=>{const s=fs.lstatSync(bundle+'/'+n);return{file:s.isFile(),symlink:s.isSymbolicLink(),writable:!!(s.mode&0o222)}}
},{owner:m.owner,bundleManifest:hash(raw)})};
delete receipt.bundle.sources;
let files=0,dirs=0;
function walk(p){for(const e of fs.readdirSync(p,{withFileTypes:true})){const f=path.join(p,e.name),s=fs.lstatSync(f);assert(!s.isSymbolicLink());assert.equal(s.mode&0o222,0);if(s.isDirectory()){dirs++;walk(f)}else{files++;assert(e.name==='manifest.json'||Object.hasOwn(m.files,path.relative(bundle,f)))}}}
walk(bundle);receipt.bundle.filesIncludingManifest=files;receipt.bundle.readonlyDirectories=dirs;
for(const name of Object.keys(manifest.artifactMappings))assert.equal(hash(fs.readFileSync(bundle+'/'+name)),manifest.artifactMappings[name]);
const ts=require('/Volumes/Expansion/workspace/my-inventory-app/meteor-app/node_modules/typescript');
for(const name of ['service','resourceScope','preparedMutationPrototype','preparedMutationBackend','deviceDetails']){
const relative='meteor-app/'+(name==='deviceDetails'?'imports/utility':'server/agent')+'/'+name+'.ts';
const text=fs.readFileSync(root+'/'+relative,'utf8');assert.equal(hash(Buffer.from(text)),m.source[relative]);
const js=ts.transpileModule(text.replaceAll('/imports/utility/deviceDetails','./deviceDetails'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
assert.equal(hash(Buffer.from(js)),hash(fs.readFileSync(bundle+'/compiled/'+name+'.js')));
}receipt.compiledComparisons=5;
const source=fs.readFileSync(root+'/tools/wire-integration/integration.test.cjs','utf8');
const probeIO=vm.runInNewContext(source.slice(source.indexOf('function probeIO('),source.indexOf("test('probe measures"))+';probeIO',{CANARY:'synthetic'});
const {observeProbe,positiveResources}=require(root+'/tools/wire-integration/resources.cjs');
const h='1'.repeat(64),ctx={owner:'11111111-2222-4333-8444-555555555555',recordHash:h,bundleManifest:h,anchorId:h,ownershipHash:h,kind:'guarded-mock'};
const host={kind:ctx.kind,socket:'unix:///Users/xh/.docker/run/docker.sock',socketLinkHash:h,daemonPidHash:h,provenance:'settings.DataFolder+active-backend-file+socket-lsof',backingPathHash:h,settingsHash:h,openByBackend:true,availableBytes:'20000000000',measuredAt:100};
(async()=>{
 for(const empty of [true,false]){
  const p=await observeProbe(probeIO().io,ctx,{empty});
  assert.throws(()=>positiveResources(p,host,ctx,100,{requireEmpty:empty}),e=>e.code==='resource_unavailable');
  for(const v of p.volumes)Object.assign(v,{uid:0,gid:0,mode:'755'});
  assert.equal(positiveResources(p,host,ctx,100,{requireEmpty:empty}).positive,true);
  for(const field of ['uid','gid','mode']){const copy=structuredClone(p);delete copy.volumes[0][field];assert.throws(()=>positiveResources(copy,host,ctx,100,{requireEmpty:empty}),e=>e.code==='resource_unavailable')}
 }
 receipt.finding='Both initial and later unchanged producer outputs rejected; adding observed uid/gid/mode alone passes; omission controls reject.';
 fs.writeFileSync('/private/tmp/838d2a9-independent-receipt.json',JSON.stringify(receipt,null,2)+'\n');
 console.log(JSON.stringify(receipt));
})().catch(()=>{console.error('Independent local check failed; no operands printed');process.exitCode=1});
