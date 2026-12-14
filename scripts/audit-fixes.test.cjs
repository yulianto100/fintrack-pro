const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Database,load,userId,request,params}=require('./route-fixture.cjs');
const p=rel=>`users/${userId}/${rel}`;
for(const [kind,h,sale,proceeds] of [
  ['stocks',{id:'asset',symbol:'FIXTURE',lots:1,avgPrice:10},{sellLots:1,sellPrice:12},1200],
  ['gold',{id:'asset',source:'antam',grams:1,buyPrice:10},{sellGrams:1,sellPrice:12},12],
])test(`${kind} sale is atomic, retries once, survives deleted income row`,async()=>{
  const db=new Database({portfolio:{[kind]:{asset:h}},transactions:{}});
  const failed=new Database({portfolio:{[kind]:{asset:h}},transactions:{}}); failed.failAt=2;
  const failedResult=await load(`app/api/portfolio/${kind}/route.ts`,failed).PATCH(request({id:'asset',action:'sell',...sale,targetWallet:'cash',requestId:'dddddddd-dddd-dddd-dddd-dddddddddddd'}));
  if(failedResult.status===500)assert.ok(failed.get(p(`portfolio/${kind}/asset`)),'a failed sale must retain the holding');
  else assert.equal(Object.values(failed.get(p('transactions'))).length,1);
  db.failAt=1;
  const route=load(`app/api/portfolio/${kind}/route.ts`,db);
  const input={id:'asset',action:'sell',...sale,targetWallet:'cash',requestId:'cccccccc-cccc-cccc-cccc-cccccccccccc'};
  assert.equal((await route.PATCH(request(input))).status,500);
  assert.ok(db.get(p(`portfolio/${kind}/asset`)));
  assert.deepEqual(db.get(p('transactions')),{});
  const result=await route.PATCH(request(input)); assert.equal(result.status,200);
  assert.equal(db.get(p(`portfolio/${kind}/asset`)),undefined);
  const txs=Object.values(db.get(p('transactions')));assert.equal(txs.length,1);assert.equal(txs[0].amount,proceeds);
  db.put(p('transactions/'+txs[0].id),null);
  assert.equal((await route.PATCH(request(input))).status,200);
  assert.deepEqual(db.get(p('transactions')),{});
});
for(const [kind,body] of [
 ['stocks',{symbol:'FIXTURE',lots:1,avgPrice:1}],['gold',{grams:1,buyPrice:100,source:'antam'}],
 ['reksadana',{productName:'Fund',unit:1,buyNAV:100,currentNAV:100}],
 ['deposits',{bankName:'Bank',nominal:100,interestRate:0,tenorMonths:1,startDate:'2026-12-02'}],
 ['sbn',{seri:'ORI',type:'ORI',nominal:100,annualRate:6,taxRate:10,tenorMonths:12,startDate:'2026-12-02'}],
])test(`${kind} funded purchase is atomic and replay safe`,async()=>{
 const db=new Database({transactions:{fund:{id:'fund',type:'income',amount:150,wallet:'cash'}}});
 const route=load(`app/api/portfolio/${kind}/route.ts`,db);
 const input={...body,requestId:'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',funding:{wallet:'cash'}};
 db.failAt=1; const failed=await route.POST(request(input));
 assert.equal(failed.status,500); assert.equal(db.get(p(`portfolio/${kind}`)),undefined);
 const first=await route.POST(request(input));assert.equal(first.status,201);
 const expense=Object.values(db.get(p('transactions'))).filter(t=>t.type==='expense');
 assert.equal(expense.length,1);assert.equal(expense[0].amount,100);
 assert.equal((await route.POST(request(input))).status,201);
 assert.equal(Object.values(db.get(p('transactions'))).filter(t=>t.type==='expense').length,1);
});
test('active buy modal submits funding with one stable intent and no separate expense',async()=>{
 const fs=require('node:fs'),ts=require('typescript'),vm=require('node:vm');
 const file='components/investment/InvestasiModal.tsx',text=fs.readFileSync(file,'utf8');
 const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const c=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='InvestasiModal');
 const code=c.body.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='addToPortfolio'||ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)==='handleSubmit')).map(n=>n.getFullText(ast)).join('\n');
 const calls=[];const intent={current:'ffffffff-ffff-ffff-ffff-ffffffffffff'};
 const submit=vm.runInNewContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+'\nhandleSubmit',{
 investType:'saham',submitReady:true,insufficient:false,total:100,wallet:'cash',walletAccountId:'',kodeSaham:'FIXTURE',jumlahLot:'1',hargaLot:'1',sahamBuyDate:'2026-12-02',sekuritas:'fixture',
 requestIdRef:intent,crypto:{randomUUID:()=> 'new-intent'},setSaving(){},todayStr:()=> '2026-12-02',getDescription:()=> 'Stock',getOrCreateTabunganCategory:async()=>({id:'expense'}),
 toast:{success(){},error(){}},window:{dispatchEvent(){}},CustomEvent:class{},onClose(){},onSuccess(){},
 fetch:async(url,options)=>{calls.push({url,body:JSON.parse(options.body||'{}')});return {json:async()=>({success:false,error:'fixture failure'})};},
 });
 await submit();await submit();
 assert.equal(calls.length,2);assert.ok(calls.every(c=>c.url==='/api/portfolio/stocks'));
 assert.ok(calls.every(c=>c.body.funding.wallet==='cash'&&c.body.requestId===intent.current));
});
test('CSV parses Indonesian/English thousands without accepting malformed numbers',()=>{
 const {parseAmount}=load('lib/csv-parser.ts',new Database({}));
 for(const [raw,want] of [['50.000',50000],['1.000.000',1000000],['1,000,000',1000000],['1.000,50',1000.5],['1,000.50',1000.5],['-50.000',-50000],['Rp 50000',50000],['123abc',0],['1.00.000',0]])assert.equal(parseAmount(raw),want,raw);
});
test('quick input parses Rp50000 and future lusa correctly',()=>{
 const {parseNaturalLanguage}=load('lib/nlp-parser.ts',new Database({}));
 assert.equal(parseNaturalLanguage('makan Rp50000').data.amount,50000);
 const date=load('lib/date-key.ts',new Database({}));
 assert.equal(parseNaturalLanguage('bayar listrik 50rb lusa').data.date,date.shiftDateKey(2));
});
test('transfer rejects spreadsheet cell objects before database writes',async()=>{
 const db=new Database({transactions:{fund:{id:'fund',type:'income',amount:10,wallet:'cash'}}});
 db.data.users.other={profile:{name:'Other'},auth:{username:'other'},walletAccounts:{bank:{id:'bank',type:'bank',openingBalance:0}}};
 const baseRef=db.ref.bind(db);db.ref=(path='')=>{const ref=baseRef(path);if(path.includes('/financialRequests/'))ref.transaction=async fn=>{const value=fn(db.get(path)||null);db.put(path,value);return {committed:true,snapshot:{val:()=>value}};};return ref;};
 const route=load('app/api/transfers/external/route.ts',db);
 const result=await route.POST(request({amount:1,fromWallet:'cash',toUserId:'other',toUserName:'other',toWalletAccountId:'bank',requestId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',description:{t:'n',v:0,f:'1+1'}}));
 assert.equal(result.status,400);assert.equal(db.writes,0);
});
test('XLSX exporter never accepts a user object as a spreadsheet cell',async()=>{
 const XLSX=require('xlsx');const db=new Database({transactions:{tx:{id:'tx',type:'income',description:{t:'n',v:0,f:'1+1'},amount:1,date:'2026-12-02'}}});
 class Response{constructor(buffer){this.status=200;this.buffer=buffer;}static json(data,options={}){return {status:options.status||200,data};}}
 const result=await load('app/api/export/route.ts',db,{'next/server':{NextResponse:Response}}).GET({url:'https://fixture.invalid/api/export'});
 assert.equal(result.status,200);const wb=XLSX.read(result.buffer,{type:'buffer'});
 assert.equal(wb.Sheets.Transaksi.D2?.f,undefined);
});
test('stock batch rejects oversized input before outbound work and limits concurrency',async()=>{
 let calls=0,active=0,max=0;const fetch=async()=>{calls++;active++;max=Math.max(max,active);await Promise.resolve();active--;return {ok:false};};
 const route=load('app/api/prices/stock/batch/route.ts',new Database({}),{}, {fetch});
 assert.equal((await route.POST(request({symbols:Array.from({length:3000},(_,i)=>'AAA'+i)}))).status,400);assert.equal(calls,0);
 assert.equal((await route.POST(request({symbols:Array.from({length:20},(_,i)=>'AAA'+i)}))).status,200);assert.ok(max<=5,max);
});
test('password changes reject bytes above bcrypt limit',async()=>{
 const bcrypt=require('bcryptjs');const db=new Database({auth:{passwordHash:await bcrypt.hash('valid-password',4)}});
 const route=load('app/api/profile/change-password/route.ts',db);
 assert.equal((await route.POST(request({currentPassword:'valid-password',newPassword:'a'.repeat(73)}))).status,400);
 assert.equal((await route.POST(request({currentPassword:'valid-password',newPassword:'界'.repeat(25)}))).status,400);
});
test('password change revokes old session but allows a fresh authenticated token',async()=>{
 const bcrypt=require('bcryptjs');const db=new Database({auth:{passwordHash:await bcrypt.hash('valid-password',4)}});
 assert.equal((await load('app/api/profile/change-password/route.ts',db).POST(request({currentPassword:'valid-password',newPassword:'next-password'}))).status,200);
 const {authOptions}=load('lib/auth.ts',db);
 await assert.rejects(()=>authOptions.callbacks.jwt({token:{uid:userId},user:undefined}),/sesi|session/i);
 const token=await authOptions.callbacks.jwt({token:{uid:userId},user:{id:userId}});
 assert.equal((await authOptions.callbacks.session({session:{user:{}},token})).user.id,userId);
});
test('set password rejects another account email ownership',async()=>{
 const email='fixture@example.invalid';const db=new Database({profile:{email},auth:{}});
 const {emailHashKey}=load('lib/email-index.ts',db);db.data.emailIndex={[emailHashKey(email)]:'other'};
 const res=await load('app/api/profile/set-password/route.ts',db).POST(request({newPassword:'valid-password',confirmPassword:'valid-password'}));
 assert.equal(res.status,409);assert.equal(db.get('emailIndex/'+emailHashKey(email)),'other');
 assert.equal(db.get(p('auth/passwordHash')),undefined);
});
test('credential attempt limit blocks repeated guesses before bcrypt',async()=>{
 const db=new Database({auth:{passwordHash:'fixture-hash'}});db.data.usernameIndex={fixture:userId};let calls=0;
 const {authOptions}=load('lib/auth.ts',db,{bcryptjs:{compare:async()=>{calls++;return false;}}});
 const c=authOptions.providers.find(p=>p.id==='credentials');const authorize=c.options?.authorize||c.authorize;
 for(let i=0;i<20;i++)await assert.rejects(()=>authorize({identifier:'fixture',password:'wrong'},{headers:{'x-forwarded-for':'192.0.2.1'}}));
 assert.ok(calls<=10,calls);
});
test('linked loan payments cannot be edited or deleted by generic transaction handlers',async()=>{
 const db=new Database({transactions:{payment:{id:'payment',type:'loan_repayment',amount:100,loanId:'loan',wallet:'cash'}}});
 const route=load('app/api/transactions/[id]/route.ts',db);
 assert.equal((await route.DELETE(request({}),params('payment'))).status,409);
 assert.equal((await route.PATCH(request({amount:50}),params('payment'))).status,409);
 assert.equal(db.get(p('transactions/payment/amount')),100);
});
test('credit card edit rejects amount over limit and updates partial payment debt',async()=>{
 const db=new Database({creditCards:{card:{id:'card',limit:100,used:80}},transactions:{purchase:{id:'purchase',type:'credit_expense',amount:80,creditCardId:'card',paymentMethod:'credit_card'}}});
 const route=load('app/api/transactions/[id]/route.ts',db);
 assert.equal((await route.PATCH(request({amount:150}),params('purchase'))).status,400);
 const payments=new Database({creditCards:{card:{id:'card',limit:100,used:20}},transactions:{fund:{id:'fund',type:'income',amount:100,wallet:'cash'},pay:{id:'pay',type:'transfer',amount:80,wallet:'cash',creditCardId:'card',categoryId:'credit_card_payment',tags:['credit_card_payment']}}});
 assert.equal((await load('app/api/transactions/[id]/route.ts',payments).PATCH(request({amount:50}),params('pay'))).status,200);
 assert.equal(payments.get(p('creditCards/card/used')),50);
});
test('expense retry checks receipt before depleted balance',async()=>{
 const db=new Database({transactions:{fund:{id:'fund',type:'income',amount:100,wallet:'cash'}}});const route=load('app/api/transactions/route.ts',db);
 const body={requestId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',type:'expense',amount:80,wallet:'cash',date:'2026-12-02',categoryId:'food'};
 assert.equal((await route.POST(request(body))).status,201);assert.equal((await route.POST(request(body))).status,201);
 assert.equal(Object.keys(db.get(p('transactions'))).length,2);
});
test('category rename commits transaction labels without undefined values',async()=>{
 const db=new Database({categories:{food:{id:'food',name:'Old',icon:'x'}},transactions:{tx:{id:'tx',categoryId:'food',categoryName:'Old',categoryIcon:'x'}}});
 assert.equal((await load('app/api/categories/[id]/route.ts',db).PATCH(request({name:'New',icon:'y'}),params('food'))).status,200);
 assert.equal(db.get(p('transactions/tx/categoryName')),'New');assert.equal(db.get(p('transactions/tx/categoryIcon')),'y');
 assert.equal(db.writes,1);
});
test('monthly creation clamps January31 and month dropdown never repeats',async()=>{
 const fixed=new Date('2026-01-31T08:00:00Z').getTime();class Clock extends Date{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}}
 const db=new Database({});const result=await load('app/api/recurring-transactions/route.ts',db,{}, {Date:Clock}).POST(request({type:'expense',amount:1,categoryId:'food',categoryName:'Food',categoryIcon:'x',wallet:'cash',description:'Monthly',frequency:'monthly'}));
 assert.equal(result.status,201);assert.equal(result.data.data.nextRunDate,'2026-02-28');
 const options=load('lib/utils.ts',db,{}, {Date:Clock}).getMonthOptions(3);
 assert.deepEqual(Array.from(options,x=>x.value),['2026-01','2025-12','2025-11']);
});
test('reksadana delete only removes record, never fabricates cashout income',async()=>{
 const db=new Database({portfolio:{reksadana:{fund:{id:'fund',unit:100,currentNAV:1000,productName:'Fixture'}}},transactions:{}});
 assert.equal((await load('app/api/portfolio/reksadana/route.ts',db).DELETE({url:'https://fixture.invalid/api?id=fund'})).status,200);
 assert.deepEqual(db.get(p('transactions')),{});
});
test('expensive gold diagnostics refuse anonymous requests before scraping',async()=>{
 let calls=0;const route=load('app/api/prices/gold/health/route.ts',new Database({}),{
 'next-auth':{getServerSession:async()=>null},'@/lib/gold-scrapers':{GOLD_VENDOR_SOURCES:['antam'],scrapeGoldVendor:async()=>{calls++;return {isLive:true};}},
 });assert.equal((await route.GET()).status,401);assert.equal(calls,0);
});
test('reksadana add uses buy NAV until actual NAV is entered, no demo growth',async()=>{
 const fs=require('node:fs'),ts=require('typescript'),vm=require('node:vm');const file='app/(dashboard)/portfolio/reksadana/page.tsx';const text=fs.readFileSync(file,'utf8');const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const component=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='ReksadanaPage');
 const nodes=component.body.statements.filter(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)==='handleAdd'));
 const globals=ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='simulateCurrentNAV'||ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)==='NAB_SIM'));
 const js=ts.transpileModule([...globals,...nodes].map(n=>n.getFullText(ast)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let body;const save=vm.runInNewContext(js+'\nhandleAdd',{Date,Math,form:{productName:'Fund',manager:'Fixture',unit:'1',buyNAV:'1000',buyDate:'2020-01-01',type:'pasar_uang'},validate:()=>({}),setErrors(){},setSaving(){},fetch:async(_,opts)=>{body=JSON.parse(opts.body);return {json:async()=>({success:true})};},toast:{success(){},error(){}},addRequestIdRef:{current:'id'},crypto:{randomUUID:()=> 'next'},setShowAdd(){},refetch(){},setForm(){},EMPTY_FORM:{}});
 await save();assert.equal(body.currentNAV,1000);
});
test('wallet totals include generic bank balances and cash transfer receipts',()=>{
 const {calculateWalletTotals}=load('lib/wallet-balance.ts',new Database({}));
 assert.deepEqual(JSON.parse(JSON.stringify(calculateWalletTotals([
 {id:'income',type:'income',amount:100,wallet:'bank'},
 {id:'transfer',type:'transfer',amount:20,wallet:'bank',toWallet:'cash'},
 {id:'loan',type:'loan_repayment',amount:5,wallet:'cash'},
 ],[{id:'named',type:'bank',balance:40}]))),{cash:25,bank:120,ewallet:0});
});
test('dashboard values active deposits at principal and includes receivables',()=>{
 const fs=require('node:fs'),ts=require('typescript'),vm=require('node:vm');const file='app/(dashboard)/page.tsx';const text=fs.readFileSync(file,'utf8');const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const c=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='DashboardPage');
 const names=['depositValue','receivableValue','totalWealth'];
 const selected=c.body.statements.filter(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>names.includes(d.name.getText(ast))));
 const code=ts.transpileModule(selected.map(n=>n.getFullText(ast)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const value=vm.runInNewContext(code+'\ntotalWealth',{useMemo:fn=>fn(),deposits:[{status:'active',nominal:100,finalValue:110}],loans:[{status:'active',remainingAmount:50}],walletTotal:0,goldValue:0,stockValue:0,sbnValue:0,reksadanaValue:0,currencyValue:0,cardDebt:0});
 assert.equal(value,150);
});
test('goal savings includes card purchases like dashboard summaries',()=>{
 const now=new Date();const date=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-01`;
 assert.equal(load('lib/goals-finance.ts',new Database({})).getMonthlyNetSavings([{type:'income',amount:100,date},{type:'credit_expense',amount:80,date}]),20);
});
test('hidden balances conceal nominal values in dashboard supplemental cards',()=>{
 const hooks={useMemo:fn=>fn(),useEffect(){},useState:v=>[typeof v==='function'?v():v,()=>{}],useCallback:fn=>fn};
 const jsx={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
 const mock={react:hooks,'react/jsx-runtime':jsx,'@/hooks/useBalanceVisibility':{useBalanceVisibility:()=>({hidden:true})},'@/hooks/useApiData':{useApiList:()=>({data:[{id:'goal',targetAmount:987654,currentAmount:123456}]})},'@/components/dashboard/DashboardSectionHeader':{DashboardSectionHeader:'header'}};
 const {SavingsGoalProgress}=load('components/dashboard/SavingsGoalProgress.tsx',new Database({}),mock);
 const texts=[];function walk(node){if(typeof node==='string'||typeof node==='number')texts.push(String(node));else if(Array.isArray(node))node.forEach(walk);else if(node&&typeof node==='object')walk(node.props?.children);}walk(SavingsGoalProgress({transactions:[]}));
 assert.ok(!texts.join(' ').includes('123.456'));
});
test('CSV keeps repeated real rows within a batch and skips only reimported occurrences',async()=>{
 const db=new Database({transactions:{},categories:{}});const route=load('app/api/import/route.ts',db);
 const row={date:'2026-12-02',description:'Same shop',amount:100,type:'expense',wallet:'bank'};
 const first=await route.POST(request({rows:[row,row],fileName:'fixture.csv'}));assert.equal(first.data.data.imported,2);
 const second=await route.POST(request({rows:[row,row],fileName:'fixture.csv'}));assert.equal(second.data.data.imported,0);
 assert.equal(Object.keys(db.get(p('transactions'))).length,2);
});
test('unavailable push sender never offers a successful subscribe action',async()=>{
 const hooks={useState:v=>[v,()=>{}],useEffect(){}};let attempted=0;
 const hook=load('hooks/usePushNotifications.ts',new Database({}),{react:hooks},{window:{atob:()=>''},navigator:{serviceWorker:{ready:Promise.resolve({pushManager:{subscribe:async()=>{attempted++;}}})}}});
 const state=hook.usePushNotifications();assert.equal(state.supported,false);await state.subscribe();assert.equal(attempted,0);
});
test('limited JSON import rejects linked rows instead of silently losing relationships',async()=>{
 const db=new Database({transactions:{}});const route=load('app/api/transactions/route.ts',db);
 const result=await route.PUT(request({transactions:[{type:'income',amount:1,date:'2026-12-02',wallet:'bank',walletAccountId:'bank'}]}));
 assert.equal(result.status,400);assert.deepEqual(db.get(p('transactions')),{});
});
test('loan and fully paid repayment retries return the original success',async()=>{
 const db=new Database({transactions:{fund:{id:'fund',type:'income',amount:100,wallet:'cash'}}});const route=load('app/api/loans/route.ts',db);
 const body={personName:'Fixture',principalAmount:80,wallet:'cash',requestId:'11111111-1111-1111-1111-111111111111'};
 const first=await route.POST(request(body));assert.equal(first.status,201);assert.equal((await route.POST(request(body))).status,201);
 const pay=load('app/api/loans/[id]/payments/route.ts',db);const payment={amount:80,wallet:'cash',requestId:'22222222-2222-2222-2222-222222222222'};
 assert.equal((await pay.POST(request(payment),params(first.data.data.id))).status,200);
 assert.equal((await pay.POST(request(payment),params(first.data.data.id))).status,200);
});
test('generic bank/cash totals are not truncated by the full history endpoint',async()=>{
 const transactions={};for(let i=0;i<10001;i++)transactions['t'+i]={id:'t'+i,type:'income',wallet:'cash',amount:1,date:'2026-12-02'};
 const route=load('app/api/transactions/route.ts',new Database({transactions}));let cursor=null,total=0;
 do { const result=await route.GET({url:'https://fixture.invalid/api/transactions?limit=-1'+(cursor?'&cursor='+encodeURIComponent(cursor):'')});
 assert.equal(result.status,200);total+=result.data.data.reduce((sum,t)=>sum+t.amount,0);cursor=result.data.nextCursor; } while(cursor);
 assert.equal(total,10001);
});
test('sale rejects invalid destination before reducing the holding',async()=>{
 const db=new Database({portfolio:{stocks:{asset:{id:'asset',symbol:'FIXTURE',lots:1,avgPrice:1}}},transactions:{},walletAccounts:{bank:{id:'bank',type:'bank',openingBalance:0}}});
 const route=load('app/api/portfolio/stocks/route.ts',db);
 const res=await route.PATCH(request({id:'asset',action:'sell',sellLots:1,sellPrice:2,targetWallet:'cash',targetWalletAccountId:'bank',requestId:'33333333-3333-3333-3333-333333333333'}));
 assert.ok(res.status>=400);assert.equal(db.get(p('portfolio/stocks/asset/lots')),1);assert.equal(db.writes,0);
});
test('stock quotes require a session before network work',async()=>{
 let calls=0;const db=new Database({});const mock={'next-auth':{getServerSession:async()=>null}};
 const route=load('app/api/prices/stock/batch/route.ts',db,mock,{fetch:async()=>{calls++;return {ok:false};}});
 assert.equal((await route.POST(request({symbols:['BBCA']}))).status,401);assert.equal(calls,0);
 const single=load('app/api/prices/stock/[symbol]/route.ts',db,mock,{fetch:async()=>{calls++;return {ok:false};}});
 assert.equal((await single.GET(request({}),{params:Promise.resolve({symbol:'BBCA'})})).status,401);assert.equal(calls,0);
});
test('card-to-wallet edits still enforce wallet balance and valid transaction type',async()=>{
 const db=new Database({creditCards:{card:{id:'card',limit:100,used:80}},transactions:{purchase:{id:'purchase',type:'credit_expense',amount:80,creditCardId:'card',paymentMethod:'credit_card'}}});
 const route=load('app/api/transactions/[id]/route.ts',db);
 assert.equal((await route.PATCH(request({paymentMethod:'wallet',wallet:'cash'}),params('purchase'))).status,400);
 assert.equal((await route.PATCH(request({type:'unexpected'}),params('purchase'))).status,400);
 assert.equal(db.get(p('creditCards/card/used')),80);
});
test('existing legacy CSV fingerprints prevent duplicate reimport after upgrade',async()=>{
 const {createHash}=require('node:crypto');const row={date:'2026-12-02',description:'Shop',amount:100,type:'expense',wallet:'bank'};
 const legacy=createHash('sha256').update('2026-12-02|Shop|100|bank').digest('hex').slice(0,24);
 const db=new Database({transactions:{old:{id:'old',...row}},categories:{},importFingerprints:{[legacy]:'old'}});
 const result=await load('app/api/import/route.ts',db).POST(request({rows:[row,row],fileName:'old.csv'}));
 assert.equal(result.data.data.imported,1);assert.equal(Object.keys(db.get(p('transactions'))).length,2);
});
test('password success signs the caller out instead of using its revoked session',async()=>{
 const fs=require('node:fs'),ts=require('typescript'),vm=require('node:vm');const file='app/(dashboard)/profile/page.tsx';const text=fs.readFileSync(file,'utf8');const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const c=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='EditProfilePage');
 for(const name of ['handleChangePassword','handleSetPassword']){
 const node=c.body.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)===name));let signedOut=false;
 const run=vm.runInNewContext(ts.transpileModule(node.getFullText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+'\n'+name,{
 currentPass:'old-password',newPass:'new-password',confirmPass:'new-password',setSavingPass(){},setCurrentPass(){},setNewPass(){},setConfirmPass(){},setProfile(){},toast:{success(){},error(){}},signOut:async()=>{signedOut=true;},fetch:async()=>({json:async()=>({success:true})}),
 });await run({preventDefault(){}});assert.equal(signedOut,true,name);
 }
});
test('stock price UI deduplicates holdings and respects the 50 symbol API limit',async()=>{
 const calls=[];const hooks={useState:v=>[v,()=>{}],useRef:()=>({}),useCallback:fn=>fn,useEffect(){}};
 let saved;const {useStockPrices}=load('hooks/usePrices.ts',new Database({}),{react:hooks,'@/store/useStore':{useStore:()=>({stockPrices:{},setStockPrices:v=>{saved=v;}})}},{fetch:async(_,opts)=>{const symbols=JSON.parse(opts.body).symbols;calls.push(symbols);return {ok:true,json:async()=>({success:true,data:Object.fromEntries(symbols.map(s=>[s,{currentPrice:1}]))})};}});
 await useStockPrices([...Array.from({length:51},(_,i)=>'AAA'+i),'AAA0']).refetch();
 assert.equal(calls.length,2);assert.ok(calls.every(c=>c.length<=50));assert.equal(Object.keys(saved).length,51);
});
test('CSV parser upgrade conflicts with old misparsed amount without adding records',async()=>{
 const {createHash}=require('node:crypto');
 for(const [rawAmount,oldAmount,amount] of [['50.000',50,50000],['1.000.000',1,1000000],['1,000,000',1,1000000]]){
  const key=createHash('sha256').update(`2026-12-02|Shop|${oldAmount}|bank`).digest('hex').slice(0,24);
  const db=new Database({transactions:{old:{id:'old',date:'2026-12-02',description:'Shop',amount:oldAmount,type:'expense',wallet:'bank'}},categories:{},importFingerprints:{[key]:'old'}});
  const result=await load('app/api/import/route.ts',db).POST(request({rows:[{date:'2026-12-02',description:'Shop',amount,rawAmount,type:'expense',wallet:'bank'}],fileName:'old.csv'}));
  assert.equal(result.status,409,rawAmount);assert.equal(result.data.code,'LEGACY_AMOUNT_CONFLICT');assert.equal(db.writes,0);
  assert.equal(Object.keys(db.get(p('transactions'))).length,1);assert.equal(db.get(p('transactions/old/amount')),oldAmount);
 }
});
test('CSV preview carries original amount text in combined and debit/credit modes',()=>{
 const fs=require('node:fs'),ts=require('typescript'),vm=require('node:vm');const file='components/import/CsvImporter.tsx';const text=fs.readFileSync(file,'utf8');const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const component=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='CsvImporter');
 const node=component.body.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)==='buildPreview'));
 const parser=load('lib/csv-parser.ts',new Database({}));
 for(const fixture of [{row:{date:'02/12/2026',desc:'Shop',amount:'50.000'},mapping:{date:'date',description:'desc',amount:'amount'}},{row:{date:'02/12/2026',desc:'Shop',debit:'50.000',credit:''},mapping:{date:'date',description:'desc',debitAmount:'debit',creditAmount:'credit'}}]){
  let preview;const fn=vm.runInNewContext(ts.transpileModule(node.getFullText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+'\nbuildPreview',{useCallback:fn=>fn,mapping:fixture.mapping,rawRows:[fixture.row],wallet:'bank',...parser,setPreview:v=>{preview=v;},setStep(){},toast:{error(){}}});fn();assert.equal(preview[0].rawAmount,'50.000');assert.equal(preview[0].amount,50000);
 }
});
test('credentials validated before rotation cannot acquire the newer session version',async()=>{
 const db=new Database({auth:{passwordHash:'old-hash',username:'fixture',sessionVersion:1},profile:{name:'Fixture'}});db.data.usernameIndex={fixture:userId};
 const {authOptions}=load('lib/auth.ts',db,{bcryptjs:{compare:async()=>true}});
 const provider=authOptions.providers.find(p=>p.id==='credentials');const authorize=provider.options?.authorize||provider.authorize;
 const user=await authorize({identifier:'fixture',password:'old-password'},{headers:{'x-forwarded-for':'192.0.2.2'}});
 db.put(p('auth/sessionVersion'),2);
 await assert.rejects(()=>authOptions.callbacks.jwt({token:{},user,account:{provider:'credentials'}}),/sesi|session/i);
 const fresh=await authorize({identifier:'fixture',password:'new-password'},{headers:{'x-forwarded-for':'192.0.2.2'}});
 const token=await authOptions.callbacks.jwt({token:{},user:fresh,account:{provider:'credentials'}});assert.equal(token.sessionVersion,2);
});
test('partial card purchase edit omits missing optional card name in valid RTDB payload',async()=>{
 const db=new Database({creditCards:{card:{id:'card',limit:100,used:80}},transactions:{purchase:{id:'purchase',type:'credit_expense',amount:80,creditCardId:'card',paymentMethod:'credit_card'}}});
 const result=await load('app/api/transactions/[id]/route.ts',db).PATCH(request({amount:90}),params('purchase'));
 assert.equal(result.status,200,result.data.error);assert.equal(db.get(p('creditCards/card/used')),90);assert.equal(db.get(p('transactions/purchase/amount')),90);
 assert.equal(db.get(p('transactions/purchase/creditCardName')),undefined);
});
const holding={id:'sbn',seri:'ORI-FIXTURE',nominal:100,totalFinal:110,status:'matured',maturityDate:'2020-01-01'};
test('paid SBN remains paid after its payout row is removed',async()=>{
  for(const marker of [{payoutTransactionId:'sbn_payout_sbn'},{maturedAt:'2020-01-01T00:00:00Z'}]){
    const db=new Database({portfolio:{sbn:{sbn:{...holding,...marker}}},transactions:{}});
    await load('lib/notifications.ts',db).payoutMaturedSBN(db,userId,'sbn',holding);
    assert.equal(db.get(p('transactions/sbn_payout_sbn')),undefined);
    assert.equal(db.writes,0);
  }
});
test('removed SBN is not recreated by stale payout caller',async()=>{
  const db=new Database({portfolio:{sbn:{}},transactions:{}});
  await load('lib/notifications.ts',db).payoutMaturedSBN(db,userId,'sbn',holding);
  assert.equal(db.writes,0);
});
for(const kind of ['deposits','sbn'])test(`${kind} does not reuse another holding's payout`,async()=>{
  const h=kind==='deposits'?{id:'new',bankName:'Fixture',nominal:100,finalValue:110,status:'matured',maturityDate:'2026-12-01'}:{...holding,id:'new'};
  const prefix=kind==='deposits'?'deposit':'sbn';
  const old={id:`${prefix}_payout_old`,type:'income',amount:110,description:kind==='deposits'?'Deposito jatuh tempo: Fixture':'SBN jatuh tempo: ORI-FIXTURE',createdAt:'2020-01-01T00:00:00Z'};
  const db=new Database({portfolio:{[kind]:{new:h}},transactions:{[old.id]:old}});
  const helper=load('lib/notifications.ts',db)[kind==='deposits'?'payoutMaturedDeposit':'payoutMaturedSBN'];
  await helper(db,userId,'new',h);
  assert.equal(db.get(p(`transactions/${prefix}_payout_new/amount`)),110);
  assert.equal(db.get(p(`portfolio/${kind}/new/payoutTransactionId`)),`${prefix}_payout_new`);
});
test('SBN first payment and existing deterministic receipt remain supported',async()=>{
  const db=new Database({portfolio:{sbn:{sbn:holding}},transactions:{}});
  const {payoutMaturedSBN}=load('lib/notifications.ts',db);
  await payoutMaturedSBN(db,userId,'sbn',{...holding,totalFinal:999});
  assert.equal(db.get(p('transactions/sbn_payout_sbn/amount')),110);
  await payoutMaturedSBN(db,userId,'sbn',holding);
  assert.equal(db.writes,1);
  const existing=new Database({portfolio:{sbn:{sbn:holding}},transactions:{sbn_payout_sbn:{id:'sbn_payout_sbn',createdAt:'2020-01-01T00:00:00Z'}}});
  await load('lib/notifications.ts',existing).payoutMaturedSBN(existing,userId,'sbn',holding);
  assert.equal(existing.get(p('portfolio/sbn/sbn/payoutTransactionId')),'sbn_payout_sbn');
});
