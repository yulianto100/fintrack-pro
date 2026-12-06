const {test}=require('node:test');const assert=require('node:assert/strict');const {createHash}=require('node:crypto');
const {Database,load,userId}=require('./route-fixture.cjs');
const globals={process:{env:{NEXTAUTH_SECRET:'fixture-backup-key'}}};
const api=db=>load('app/api/backup/download/route.ts',db,{'@/lib/rate-limit':{consumeRateLimit:async()=>true}},globals);
const req=query=>({url:'https://fixture.invalid/api/backup/download?'+query});
test('large backup downloads losslessly in bounded revision-bound chunks without secrets',async()=>{
 const inline='A'.repeat(4*1024*1024);const db=new Database({auth:{passwordHash:'never-export'},transactions:{receipt:{id:'receipt',userId,attachmentData:inline}},walletAccounts:{}});
 const before=JSON.stringify(db.data);const route=api(db);const manifest=await route.GET(req(''));assert.equal(manifest.status,200);const m=manifest.data;
 assert.ok(m.bytes>3*1024*1024);assert.ok(m.chunks>1);const buffers=[];
 for(let i=0;i<m.chunks;i++){const r=await route.GET(req(new URLSearchParams({revision:m.revision,createdAt:m.createdAt,chunk:String(i)})));assert.equal(r.status,200);const b=Buffer.from(r.data.data,'base64');assert.ok(b.length<=1024*1024);buffers.push(b);}
 const bytes=Buffer.concat(buffers);assert.equal(bytes.length,m.bytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),m.sha256);
 const archive=JSON.parse(bytes);assert.equal(archive.data.transactions.receipt.attachmentData,inline);assert.equal(archive.data.auth,undefined);assert.ok(!bytes.includes('never-export'));assert.equal(JSON.stringify(db.data),before);
 const existing=load('lib/financial-backup.ts',db);assert.throws(()=>existing.verifyFinancialBackup(archive,userId,'fixture-backup-key'),/3 MB|besar/);
 db.put(`users/${userId}/transactions/new`,{amount:1});assert.equal((await route.GET(req(new URLSearchParams({revision:m.revision,createdAt:m.createdAt,chunk:'1'})))).status,409);
});
test('browser download assembles and hashes all chunks, rejects tampering and stale snapshots',async()=>{
 const bytes=Buffer.from(JSON.stringify({data:'fixture',unicode:'Rupiah'}));const sha256=createHash('sha256').update(bytes).digest('hex');
 const manifest={bytes:bytes.length,chunks:2,revision:sha256,sha256,createdAt:new Date().toISOString()};
 for(const failure of [null,'tamper','stale']){
  const download=load('lib/download-backup.ts',new Database({}),{}, {Blob,Uint8Array,atob:s=>Buffer.from(s,'base64').toString('binary'),crypto:require('node:crypto').webcrypto,fetch:async url=>{
   if(url==='/api/backup/download')return{ok:true,json:async()=>manifest};
   const index=Number(new URL(url,'https://fixture.invalid').searchParams.get('chunk'));
   if(failure==='stale'&&index===1)return{ok:false,json:async()=>({error:'Data berubah'})};
   const data=index===0?bytes.subarray(0,10):bytes.subarray(10);return{ok:true,json:async()=>({data:(failure==='tamper'&&index===1?Buffer.alloc(data.length,65):data).toString('base64')})};
  }}).downloadFinancialBackup;
  if(failure)await assert.rejects(()=>download(),failure==='stale'?/Data berubah/:/integritas/);
  else assert.equal(await (await download()).text(),bytes.toString());
 }
});
test('download requires authentication and rejects malformed/out-of-range chunk inputs',async()=>{
 const db=new Database({});const anon=load('app/api/backup/download/route.ts',db,{'next-auth':{getServerSession:async()=>null}},globals);assert.equal((await anon.GET(req(''))).status,401);
 const route=api(db);for(const query of ['chunk=-1','chunk=0','chunk=abc'])assert.equal((await route.GET(req(query))).status,400);
 const m=(await route.GET(req(''))).data;assert.equal((await route.GET(req(new URLSearchParams({revision:m.revision,createdAt:m.createdAt,chunk:'999'})))).status,400);
});
