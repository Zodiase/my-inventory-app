'use strict';
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const phase=process.argv[2];if(!['red','green'].includes(phase))throw Error('Invalid bounded phase');
const original='/private/tmp/verify-838d2a9.cjs',root='/private/tmp/inventory-bd-1fp-wire-integration',repair='/private/tmp/inventory-bd-1fp-wire-resource-repair';const text=fs.readFileSync(original,'utf8');
const redirected='/private/tmp/wire-resource-'+phase+'-independent-receipt.json';let missingExpectedException=false,redirectedWrites=0;const output=[];
const protectedFS={...fs,writeFileSync(p,...args){assert.equal(p,'/private/tmp/838d2a9-independent-receipt.json');redirectedWrites++;return fs.writeFileSync(redirected,...args);}};
function trackedAssert(...args){return assert(...args);}Object.assign(trackedAssert,assert);trackedAssert.throws=(...args)=>{try{return assert.throws(...args);}catch(e){if(e.code==='ERR_ASSERTION'&&e.message.startsWith('Missing expected exception'))missingExpectedException=true;throw e;}};
const sandboxProcess={exitCode:0};
const reader=name=>{
 if(name==='node:fs')return protectedFS;if(name==='node:assert/strict')return trackedAssert;
 if(['node:path','node:vm','node:crypto'].includes(name))return require(name);
 if(name==='/Volumes/Expansion/workspace/my-inventory-app/meteor-app/node_modules/typescript')return require(name);
 if(name===root+'/tools/wire-integration/payload.cjs')return require(name);
 if(name===root+'/tools/wire-integration/resources.cjs')return require((phase==='green'?repair:root)+'/tools/wire-integration/resources.cjs');
 throw Error('Unexpected module denied');
};
(async()=>{await vm.runInNewContext(text,{require:reader,process:sandboxProcess,console:{log:t=>output.push({kind:'log',text:t}),error:t=>output.push({kind:'error',text:t})},Buffer,structuredClone},{filename:original,timeout:10000});
 if(phase==='red'){assert.equal(sandboxProcess.exitCode,0);assert.equal(missingExpectedException,false);assert.equal(redirectedWrites,1);}else{assert.equal(sandboxProcess.exitCode,1);assert.equal(missingExpectedException,true);assert.equal(redirectedWrites,0);}
 const receipt={phase,originalSha256:crypto.createHash('sha256').update(text).digest('hex'),bodyUnchanged:true,reportWriteRedirectOnly:true,resourceRequireRemappedOnly:phase==='green',originalOracleExpectsBug:true,bugStillDetected:phase==='red',bugAssertionInverted:missingExpectedException,oracleExit:sandboxProcess.exitCode,actualRuntimeExecuted:false,driverLoaded:false,sourceChanged:false,interpretation:phase==='green'?'Original bug-expecting assertion now fails because repaired producer is accepted; separate actual roundtrip GREEN validates repaired behavior without field injection.':'Original unchanged oracle recognizes both initial and later malformed producer outputs.'};
 fs.writeFileSync('/private/tmp/wire-resource-'+phase+'-oracle.json',JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify(receipt));
})().catch(()=>{console.error('Bounded oracle check failed; no operands printed');process.exitCode=1;});
