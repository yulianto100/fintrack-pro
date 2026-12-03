const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const realRequire = createRequire(path.join(root, 'package.json'));
const ts = realRequire('typescript');
function assertDefined(value, at = '') {
  if (value === undefined) throw new Error(`undefined at ${at}`);
  if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) assertDefined(child, `${at}/${key}`);
}
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const userId = 'fixture-user';
class Database {
  constructor(user) { this.data = { users: { [userId]: clone(user) } }; this.writes = 0; this.failAt = -1; }
  get(p) { return p.split('/').filter(Boolean).reduce((v,k) => v?.[k], this.data); }
  put(p,value) {
    assertDefined(value, p);
    const keys=p.split('/').filter(Boolean); if (!keys.length) { this.data=clone(value); return; }
    let obj=this.data; for (const key of keys.slice(0,-1)) obj=obj[key] ||= {};
    if (value===null) delete obj[keys.at(-1)]; else obj[keys.at(-1)]=clone(value);
  }
  ref(p='') {
    const db=this;
    const snapshot=(value,key)=>({ key, exists:()=>value!=null, val:()=>clone(value)??null,
      child:key=>snapshot(key.split('/').reduce((v,k)=>v?.[k],value)),
      forEach:fn=>Object.entries(value||{}).some(([k,v])=>fn(snapshot(v,k))===true) });
    return { key:p.split('/').at(-1), child:k=>db.ref([p,k].filter(Boolean).join('/')),
      push:()=>db.ref([p,`row-${++this.nextId || (this.nextId=1)}`].filter(Boolean).join('/')),
      get:async()=>snapshot(db.get(p)), set:async value=>db.put(p,value), remove:async()=>db.put(p,null),
      update:async updates=>{
        assertDefined(updates, p);
        if (++db.writes===db.failAt) throw new Error('fixture write failure');
        for (const [k,v] of Object.entries(updates)) db.put([p,k].filter(Boolean).join('/'),v);
      },
      transaction:async fn=>{
        const first=fn(null); if (first===undefined) return {committed:false,snapshot:snapshot(db.get(p))};
        const next=fn(clone(db.get(p))??null); if (next===undefined) return {committed:false,snapshot:snapshot(db.get(p))};
        db.put(p,next); return {committed:true,snapshot:snapshot(db.get(p))};
      },
    };
  }
}
function load(relative,db,extra={},globals={}) {
  const modules=new Map();
  const mocks={ 'next/server':{NextResponse:{json:(data,opts={})=>({status:opts.status||200,data})}},
    'next-auth':{getServerSession:async()=>({user:{id:userId}})}, '@/lib/auth':{authOptions:{}},
    '@/lib/firebase-admin':{getAdminDatabase:()=>db}, '@/lib/financial-lock':{acquireFinancialLocks:async()=>async()=>{}},
    '@/lib/notifications-store':{persistNotificationOnce:async()=> 'notification'}, ...extra };
  function compile(file) {
    if(modules.has(file))return modules.get(file).exports;
    const module={exports:{}}; modules.set(file,module);
    function requireFrom(name) {
      if(Object.hasOwn(mocks,name))return mocks[name];
      const target=name.startsWith('@/')?path.join(root,name.slice(2)):name.startsWith('.')?path.resolve(path.dirname(file),name):null;
      if(!target)return realRequire(name);
      const alias='@/'+path.relative(root,target).replaceAll('\\','/');
      if(Object.hasOwn(mocks,alias))return mocks[alias];
      for(const suffix of ['','.ts','.tsx','/index.ts'])if(fs.existsSync(target+suffix)&&fs.statSync(target+suffix).isFile())return compile(target+suffix);
      throw new Error(`Missing module ${name}`);
    }
    const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX}}).outputText;
    vm.runInNewContext(js,{module,exports:module.exports,require:requireFrom,Buffer,URL,URLSearchParams,Headers,Error,Date,Math,Number,Object,Promise,process:{env:{}},setTimeout,clearTimeout,console:{log(){},warn(){},error(){}},...globals},{filename:file});
    return module.exports;
  }
  return compile(path.join(root,relative));
}
const request=body=>({json:async()=>clone(body),url:'https://fixture.invalid/api',headers:new Headers({'x-forwarded-for':'192.0.2.1'})});
module.exports={Database,load,userId,request,params:id=>({params:Promise.resolve({id})})};
