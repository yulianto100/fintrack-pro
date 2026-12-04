const {test}=require('node:test');const assert=require('node:assert/strict');
const {Database,load,userId,request,params}=require('./route-fixture.cjs');
const fs=require('node:fs');const vm=require('node:vm');const ts=require('typescript');
function saveHandler(context){const file='components/transactions/TransactionModal.tsx';const ast=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found;function visit(n){if(ts.isVariableDeclaration(n)&&n.name.getText(ast)==='handleSave')found=n.initializer;ts.forEachChild(n,visit)}visit(ast);return vm.runInNewContext(ts.transpileModule(found.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context)}
const p=s=>`users/${userId}/${s}`;
const intent='cccccccc-cccc-cccc-cccc-cccccccccccc';
const body={type:'expense',amount:100,categoryId:'food',wallet:'cash',description:'Belanja',date:'2026-12-04',requestId:intent,splits:[{categoryId:'food',amount:60},{categoryId:'home',amount:40}]};
function fixture(){return new Database({categories:{food:{id:'food',name:'Makan',type:'expense',icon:'x'},home:{id:'home',name:'Rumah',type:'expense',icon:'y'}},transactions:{fund:{id:'fund',type:'income',amount:500,wallet:'cash',date:'2026-12-04'}},creditCards:{card:{id:'card',limit:500,used:10}}});}
const route=db=>load('app/api/transactions/route.ts',db);
test('split writes category rows atomically, totals100, debits wallet once, retries even after one part deleted',async()=>{
 const db=fixture(),api=route(db);const r=await api.POST(request(body));assert.equal(r.status,201);
 const rows=Object.values(db.get(p('transactions'))).filter(t=>t.type==='expense');assert.equal(rows.length,2);assert.equal(rows.reduce((s,t)=>s+t.amount,0),100);assert.equal(rows.find(t=>t.categoryId==='home').amount,40);
 const calc=load('lib/wallet-balance.ts',db).calculateWalletBalance;assert.equal(calc(Object.values(db.get(p('transactions'))),'cash'),400);
 assert.equal((await api.POST(request(body))).status,201);assert.equal(Object.keys(db.get(p('transactions'))).length,3);
 const first=r.data.data.id;await load('app/api/transactions/[id]/route.ts',db).DELETE(request({}),params(first));
 assert.equal((await api.POST(request(body))).status,201);assert.equal(db.get(p(`transactions/${first}`)),undefined);
 assert.equal(Object.keys(db.get(p('transactions'))).length,2);
});
test('card split charges100 once and deleting40 part refunds only40',async()=>{
 const db=fixture(),api=route(db);const b={...body,paymentMethod:'credit_card',creditCardId:'card'};
 assert.equal((await api.POST(request(b))).status,201);assert.equal(db.get(p('creditCards/card/used')),110);
 const parts=Object.values(db.get(p('transactions'))).filter(t=>t.type==='credit_expense');assert.equal(parts.length,2);
 assert.equal((await api.POST(request(b))).status,201);assert.equal(db.get(p('creditCards/card/used')),110);
 await load('app/api/transactions/[id]/route.ts',db).DELETE(request({}),params(parts.find(t=>t.amount===40).id));assert.equal(db.get(p('creditCards/card/used')),70);
});
for(const change of [{splits:[]},{splits:[{categoryId:'food',amount:100}]},{splits:[{categoryId:'food',amount:50},{categoryId:'home',amount:40}]},{splits:[{categoryId:'food',amount:-1},{categoryId:'home',amount:101}]},{splits:[{categoryId:'missing',amount:60},{categoryId:'home',amount:40}]},{splits:[{categoryId:'../bad',amount:60},{categoryId:'home',amount:40}]},{type:'income'},{requestId:undefined},{amount:100.1},{splits:[{categoryId:'food',amount:60.1},{categoryId:'home',amount:39.9}]}])test(`split rejects invalid input before financial writes ${JSON.stringify(change)}`,async()=>{
 const db=fixture();const before=JSON.stringify(db.data);const r=await route(db).POST(request({...body,...change}));assert.ok(r.status>=400);assert.equal(JSON.stringify(db.data),before);
});
test('split receipts survive signed backup while old schema1 backups remain valid',async()=>{
 const db=fixture();await route(db).POST(request(body));const backup=load('lib/financial-backup.ts',db);
 const archive=backup.createFinancialBackup(db.get(`users/${userId}`),userId,'fixture-secret');
 const verified=backup.verifyFinancialBackup(archive,userId,'fixture-secret');assert.ok(verified.data.financialRequests['transaction-splits']);
 const old=backup.createFinancialBackup({transactions:{}},userId,'fixture-secret');assert.equal(old.data.financialRequests['transaction-splits'],undefined);
 assert.equal(backup.verifyFinancialBackup(old,userId,'fixture-secret').schemaVersion,1);
});

test('split budgets/category filter/report use part amounts, not duplicated total',async()=>{
 const db=fixture();db.put(p('budgets'),{food:{id:'foodBudget',categoryId:'food',month:'2026-12',limitAmount:100},home:{id:'homeBudget',categoryId:'home',month:'2026-12',limitAmount:100}});
 await route(db).POST(request(body));const r=await load('app/api/budget/route.ts',db).GET({url:'https://fixture.invalid/api/budget?month=2026-12'});
 assert.equal(r.data.data.find(b=>b.categoryId==='food').spent,60);assert.equal(r.data.data.find(b=>b.categoryId==='home').spent,40);
 const listed=await route(db).GET({url:'https://fixture.invalid/api/transactions?categoryId=home'});assert.equal(listed.data.data.length,1);assert.equal(listed.data.data[0].amount,40);
 const report=load('lib/monthly-report.ts',db).getMonthlyReport(Object.values(db.get(p('transactions'))),'2026-12');assert.equal(report.expense,100);
});
for(const paymentMethod of ['wallet','credit_card'])test(`modal sends split payload and uploads only first part for ${paymentMethod}`,async()=>{
 let sent,uploaded,closed=false;const errors=[];
 const fn=saveHandler({type:'expense',transferMode:'internal',getRawAmount:()=>100,categoryId:'',isSplit:true,isRecurring:false,splitPayload:body.splits,splitTotal:100,isEdit:false,
 duplicate:undefined,duplicateAcknowledged:false,isCCPaymentEdit:false,paymentMethod,creditCards:[{id:'card',name:'Card',limit:500,used:0}],creditCardId:'card',
 wallet:'cash',walletAccountId:'',toWallet:'bank',toWalletAccountId:'',tags:[],description:'Belanja',date:'2026-12-04',capitalizeWords:s=>s,setSaving(){},
 addTransaction:async value=>{sent=value;return{id:'first'}},addRequestIdRef:{current:intent},createdTransactionIdRef:{current:''},attachment:{localFile:{name:'receipt'}},uploadAttachment:async(_file,id)=>{uploaded=id},
 onClose(){closed=true},toast:{error:m=>errors.push(m)}});
 await fn();assert.equal(sent.splits.length,2);assert.equal(sent.amount,100);assert.equal(sent.categoryId,'food');assert.equal(sent.paymentMethod,paymentMethod);assert.equal(uploaded,'first');assert.equal(closed,true);assert.equal(errors.length,0);
});
test('split root commit failure leaves wallet/card/rows and receipt unchanged',async()=>{
 const db=fixture();db.failAt=1;const before=JSON.stringify(db.data);const r=await route(db).POST(request({...body,paymentMethod:'credit_card',creditCardId:'card'}));assert.equal(r.status,500);assert.equal(JSON.stringify(db.data),before);
});
