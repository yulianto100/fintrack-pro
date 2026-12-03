const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
function nodes() {
  const file='app/(dashboard)/layout.tsx';
  const ast=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const found={};
  function visit(n){
    if(ts.isJsxOpeningElement(n)&&['header','main','nav'].includes(n.tagName.getText(ast)))found[n.tagName.getText(ast)]=n;
    ts.forEachChild(n,visit);
  }
  visit(ast);
  const prop=(name,key)=>found[name].attributes.properties.find(p=>p.name?.getText(ast)===key)?.initializer;
  return { cls:name=>prop(name,'className').text,style:name=>vm.runInNewContext(`(${prop(name,'style').expression.getText(ast)})`,{bottomControlReserve:'112px',scrolled:false}) };
}
test('mobile shell keeps header and dock in flow, leaving only main scrollable',()=>{
  const n=nodes();
  assert.ok(!n.cls('header').includes('fixed'));
  assert.ok(!n.cls('nav').includes('fixed'));
  assert.ok(n.cls('header').includes('shrink-0'));
  assert.ok(n.cls('nav').includes('shrink-0'));
  assert.ok(n.cls('main').includes('min-h-0'));
  assert.ok(n.cls('main').includes('overflow-y-auto'));
  assert.equal(n.style('main').paddingTop,undefined);
});
test('mobile editable controls avoid Safari focus zoom',()=>{
  const css=fs.readFileSync('app/globals.css','utf8');
  const postcss=require('postcss');
  const root=postcss.parse(css);
  let mobileSize;
  root.walkAtRules('media',media=>{
    if(media.params!=='(max-width: 767px)')return;
    media.walkRules(rule=>{
      if(rule.selector==='input, select, textarea')rule.walkDecls('font-size',decl=>{mobileSize=decl.value+(decl.important?' !important':'');});
    });
  });
  assert.equal(mobileSize,'16px !important');
});

test('dark header override stays opaque instead of restoring ghosting',()=>{
  const postcss=require('postcss');
  const root=postcss.parse(fs.readFileSync('app/globals.css','utf8'));
  let background;
  root.walkRules('.dark header',rule=>rule.walkDecls('background',decl=>{background=decl.value;}));
  assert.equal(background,'var(--surface-chrome)');
});

test('mobile header and dock use opaque surfaces without backdrop blur or inset shine',()=>{
  const n=nodes();
  assert.equal(n.style('header').background,'var(--surface-chrome)');
  assert.equal(n.style('header').backdropFilter,undefined);
  assert.equal(n.style('header').WebkitBackdropFilter,undefined);
  assert.equal(n.style('nav').background,'var(--surface-chrome)');
});
