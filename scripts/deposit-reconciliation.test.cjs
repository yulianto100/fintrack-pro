const {test}=require('node:test');const assert=require('node:assert/strict');
const {Database,load,userId,request}=require('./route-fixture.cjs');
const p=s=>`users/${userId}/${s}`;
const deposit={id:'old',userId,bankName:'Fixture',nominal:100,finalValue:110,totalInterest:10,status:'matured',maturityDate:'2020-06-28'};
const legacy={id:'legacy',userId,type:'income',amount:110,date:'2020-06-28',wallet:'bank',description:'Deposito jatuh tempo: Fixture',createdAt:'2020-06-28T04:00:00Z'};
function fixture(){return new Database({profile:{id:userId},portfolio:{deposits:{old:deposit,active:{...deposit,id:'active',status:'active',maturityDate:'2099-01-01'}}},transactions:{legacy,keep:{id:'keep',type:'income',amount:50,wallet:'cash'}},walletAccounts:{bank:{id:'bank',type:'bank',balance:200,openingBalance:200}}});}
const input=()=>({...request({transactionId:'legacy',confirmation:'HAPUS PENCAIRAN LAMA'}),headers:new Headers({origin:'https://fixture.invalid'})});
function api(db,extra={}){return load('app/api/portfolio/deposits/[id]/reconcile/route.ts',db,extra,{process:{env:{NEXTAUTH_URL:'https://fixture.invalid'}}});}
const params={params:Promise.resolve({id:'old'})};
test('explicit reconciliation removes exactly one legacy payout, archives recovery data and blocks cron replay',async()=>{
 const db=fixture(),before=JSON.parse(JSON.stringify(db.data));const r=await api(db).POST(input(),params);assert.equal(r.status,200);
 assert.equal(db.get(p('transactions/legacy')),undefined);assert.deepEqual(db.get(p('transactions/keep')),before.users[userId].transactions.keep);
 assert.deepEqual(db.get(p('walletAccounts')),before.users[userId].walletAccounts);assert.deepEqual(db.get(p('portfolio/deposits/active')),before.users[userId].portfolio.deposits.active);
 assert.equal(db.get(p('portfolio/deposits/old/payoutTransactionId')),'legacy');assert.ok(db.get(p('portfolio/deposits/old/maturedAt')));
 assert.deepEqual(db.get(p('financialRequests/payout-reviews/deposits/old/removedTransaction')),legacy);
 const helper=load('lib/notifications.ts',db);await helper.payoutMaturedDeposit(db,userId,'old',db.get(p('portfolio/deposits/old')));
 assert.equal(db.get(p('transactions/deposit_payout_old')),undefined);
 assert.equal((await api(db).POST(input(),params)).status,200);
});
for(const mutate of [db=>db.put(p('transactions/legacy/amount'),111),db=>db.put(p('portfolio/deposits/old/status'),'active'),db=>db.put(p('transactions/legacy/walletAccountId'),'bank'),db=>db.put(p('transactions/legacy/description'),'Other'),db=>db.put(p('portfolio/deposits/same'),{...deposit,id:'same'})])test('reconciliation rejects changed, assigned or ambiguous data without mutation',async()=>{
 const db=fixture();mutate(db);const before=JSON.stringify(db.data);const r=await api(db).POST(input(),params);assert.equal(r.status,409);assert.equal(JSON.stringify(db.data),before);
});
test('reconciliation requires owner session, same origin and explicit confirmation',async()=>{
 const db=fixture();let reads=0;const ref=db.ref.bind(db);db.ref=(...a)=>{reads++;return ref(...a)};
 const anonymous=api(db,{'next-auth':{getServerSession:async()=>null}});assert.equal((await anonymous.POST(input(),params)).status,401);assert.equal(reads,0);
 const bad=input();bad.headers=new Headers({origin:'https://other.invalid'});assert.equal((await api(db).POST(bad,params)).status,403);
 assert.equal((await api(db).POST(request({transactionId:'../bad'}),params)).status,403);assert.equal(reads,0);
});
test('reconciliation transaction failure cannot leave a marker or delete the row',async()=>{
 const db=fixture();const ref=db.ref.bind(db);db.ref=(path='')=>{const r=ref(path);if(path===`users/${userId}`)r.transaction=async()=>{throw Error('fixture commit failure')};return r};const before=JSON.stringify(db.data);
 assert.equal((await api(db).POST(input(),params)).status,500);assert.equal(JSON.stringify(db.data),before);
});
