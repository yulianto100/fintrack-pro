const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const vm=require('node:vm');const ts=require('typescript');
const {Database,load,userId,request,params}=require('./route-fixture.cjs');
function callback(file,name,context){const ast=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found;function visit(n){if(ts.isVariableDeclaration(n)&&n.name.getText(ast)===name)found=n.initializer;ts.forEachChild(n,visit)}visit(ast);return vm.runInNewContext(ts.transpileModule(found.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context)}
test('mark read never recreates a deleted notification, including all-read contention',async()=>{
 for(const body of [{ids:['gone']},{all:true}]){const db=new Database({notifications:{gone:{id:'gone',title:'Fixture',read:false}}});
 const ref=db.ref.bind(db);db.ref=(p='')=>{const r=ref(p);if(p.endsWith('/notifications')){const get=r.get;r.get=async()=>{const s=await get();db.put(`users/${userId}/notifications/gone`,null);return s;};const transaction=r.transaction;r.transaction=async fn=>{db.put(`users/${userId}/notifications/gone`,null);return transaction(fn);};}return r;};
 if(body.ids)db.put(`users/${userId}/notifications/gone`,null);
 assert.equal((await load('app/api/notifications/route.ts',db).PATCH(request(body))).status,200);
 assert.equal(db.get(`users/${userId}/notifications/gone`),undefined);
 }
});
test('deleting a reminder preserves suppression for its existing event',async()=>{
 const db=new Database({});const store=load('lib/notifications-store.ts',db);const draft={type:'bill_due',title:'Fixture'};
 const id=await store.persistNotificationOnce(userId,'bill-fixture',draft);assert.ok(id);
 await load('app/api/notifications/[id]/route.ts',db).DELETE(request({}),params(id));
 assert.equal(await store.persistNotificationOnce(userId,'bill-fixture',draft),null);
 assert.equal(db.get(`users/${userId}/notifications/${id}`),undefined);
});
for(const fails of [false,true])test(`Undo is one-shot and ${fails?'reports rejected restoration':'completes once'}`,async()=>{
 let render,calls=0;const errors=[];const toast={custom:fn=>{render=fn;return'id'},dismiss(){},error:m=>errors.push(m)};
 load('lib/toast-undo.tsx',new Database({}),{'react-hot-toast':toast}).toastUndo('Fixture',async()=>{calls++;if(fails)throw Error('fixture rejected')});
 const tree=render({visible:true,id:'id'});const handler=tree.props.children[1].props.onClick;
 await Promise.all([handler(),handler()]);assert.equal(calls,1);assert.equal(errors.length,fails?1:0);
});
test('recurring Undo preserves card fields and surfaces failed schedule restoration',async()=>{
 const item={id:'r',type:'expense',amount:10,categoryId:'food',wallet:'cash',description:'Fixture',frequency:'monthly',isActive:false,nextRunDate:'2026-12-10',paymentMethod:'credit_card',creditCardId:'card',creditCardName:'Card'};
 let undo,body;const messages=[];const fn=callback('app/(dashboard)/settings/page.tsx','handleRecurringDelete',{recurringItems:[item],setRecurringItems(){},toastUndo:(_m,cb)=>{undo=cb},fetchRecurring(){},toast:{error:m=>messages.push(m)},fetch:async(url,opts)=>{if(opts.method==='POST'){body=JSON.parse(opts.body);return{ok:true,json:async()=>({success:true,data:{id:'restored'}})}}return{ok:opts.method==='DELETE',json:async()=>({success:opts.method==='DELETE',error:'Fixture patch failed'})}}});
 await fn('r');await assert.rejects(()=>undo(),/Fixture patch failed/);assert.equal(body.paymentMethod,'credit_card');assert.equal(body.creditCardId,'card');assert.equal(body.creditCardName,'Card');
});
test('notification click waits for successful mark before refetch and exposes failure',async()=>{
 let resolve,finished=false,early=false,refresh=0;const errors=[];const gate=new Promise(r=>{resolve=r});
 const fn=callback('components/notifications/NotificationCenter.tsx','handleClick',{useCallback:fn=>fn,onClose(){},router:{push(){}},refetch(){refresh++;early=!finished},notifyChanged(){refresh++;early=!finished},toast:{error:m=>errors.push(m)},fetch:()=>gate});
 const pending=fn({id:'n',read:false});await Promise.resolve();assert.equal(refresh,0);finished=true;resolve({ok:false,json:async()=>({success:false,error:'Read failed'})});await pending;assert.equal(early,false);assert.equal(refresh,0);assert.equal(errors.length,1);
});
test('toast viewport never pauses on hover and exposes accessible dismiss for ordinary and custom messages',()=>{
 const React=require('react');const {renderToStaticMarkup}=require('react-dom/server');let removed;
 const lib={useToaster:()=>({toasts:[{id:'a',type:'success',visible:true,message:'Fixture success',ariaProps:{role:'status'}},{id:'custom',type:'custom',visible:true,message:()=>React.createElement('button',null,'Batal')}]}),ToastBar:({toast})=>React.createElement('span',null,toast.message),resolveValue:(v,t)=>typeof v==='function'?v(t):v,toast:{dismiss:id=>{removed=id}}};
 const {AppToaster}=load('components/shared/AppToaster.tsx',new Database({}),{'react-hot-toast':lib});
 const html=renderToStaticMarkup(React.createElement(AppToaster));
 assert.ok(html.includes('Tutup notifikasi'));assert.ok(html.includes('Fixture success'));assert.ok(html.includes('Batal'));
});
for(const [file,name,list] of [
 ['app/(dashboard)/settings/page.tsx','handleRecurringDelete','recurringItems'],
 ['app/(dashboard)/settings/page.tsx','handleDeleteCat','categories'],
 ['app/(dashboard)/goals/page.tsx','handleDeleteGoal','goals'],
 ['app/(dashboard)/goals/page.tsx','handleDeleteBudget','budgets'],
])test(`${name} does not offer Undo or remove UI state after failed DELETE`,async()=>{
 let undos=0,changes=0;const errors=[];
 const fn=callback(file,name,{useCallback:fn=>fn,[list]:[{id:'fixture',name:'Fixture',title:'Fixture',description:'Fixture'}],
 setRecurringItems(){changes++},refetchCats(){changes++},refetchGoals(){changes++},refetchBudgets(){changes++},
 toastUndo(){undos++},toast:{error:m=>errors.push(m)},fetch:async()=>({ok:false,json:async()=>({success:false,error:'Delete failed'})})});
 await fn('fixture','Fixture');assert.equal(undos,0);assert.equal(changes,0);assert.equal(errors.length,1);
});
test('chat save emits only the shared transaction success',async()=>{
 const messages=[];const fn=callback('components/transactions/ChatInput.tsx','handleSubmit',{useCallback:fn=>fn,
 preview:{type:'expense',amount:10,description:'Fixture',date:'2026-12-03',categoryId:'food'},categories:[],setSaving(){},setInput(){},setPreview(){},setIsOpen(){},requestIdRef:{current:'intent'},crypto:{randomUUID:()=> 'new'},
 addTransaction:async()=>{messages.push('saved')},toast:{success:m=>messages.push(m),error:m=>messages.push(m)},formatCurrency:n=>String(n)});
 await fn();assert.equal(messages.length,1);assert.equal(messages[0],'saved');
});
test('ordinary toast bar is visible with the real installed renderer before height measurement',()=>{
 const React=require('react');const {renderToStaticMarkup}=require('react-dom/server');const real=require('react-hot-toast');
 const {AppToaster}=load('components/shared/AppToaster.tsx',new Database({}),{'react-hot-toast':{...real,useToaster:()=>({toasts:[{id:'new',type:'success',visible:true,message:'Visible fixture',ariaProps:{role:'status'},createdAt:Date.now(),pauseDuration:0}]})}});
 const html=renderToStaticMarkup(React.createElement(AppToaster));assert.ok(!html.includes('opacity:0'));assert.ok(html.includes('Visible fixture'));
});
for(const fails of [false,true])test(`confirmation is one-shot and ${fails?'handles rejection':'runs once'}`,async()=>{
 let render,calls=0;const errors=[];const toast={custom:fn=>{render=fn;return'id'},dismiss(){},error:m=>errors.push(m)};
 load('lib/toast-undo.tsx',new Database({}),{'react-hot-toast':toast}).toastConfirm('Confirm',async()=>{calls++;if(fails)throw Error('fixture')});
 const fn=render({visible:true,id:'id'}).props.children[1].props.onClick;
 await Promise.all([fn(),fn()]);assert.equal(calls,1);assert.equal(errors.length,fails?1:0);
});
module.exports={callback};
