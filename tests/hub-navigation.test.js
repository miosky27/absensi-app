const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
test('Operational navigation stays in the Hub shell and has no external redirect',()=>{
 const html=read('public/admin.html'),business=read('public/business.js'),pos=read('pos/public/index.html');
 for(const page of ['produksi','persediaan','distribusi','penjualan','invoice']){
  assert.match(html,new RegExp('data-page="'+page+'"'));assert.match(html,new RegExp('id="page-'+page+'"'));
 }
 assert.doesNotMatch(business,/location\.assign\('\/pos/);
 assert.match(pos,/if\(HUB_EMBED\)document\.body\.classList\.add\('hub-embedded'\)/);
 assert.match(pos,/body\.hub-embedded #nav\{display:none!important\}/);
 assert.match(pos,/Belum ada produk siap jual/);
 assert.match(pos,/sc==='production'\?\['plan','produce','produce-order'\]/);
 assert.match(pos,/sc==='distribution'\?\['dispatch'\]/);
 assert.match(pos,/sc==='raw'\?\['raw-in','raw-waste','minimum','raw-count'\]/);
 assert.match(pos,/sc==='finished'\?\['finished-waste','finished-count'\]/);
 assert.match(pos,/sc==='inventory'\?\['raw-in','raw-waste','finished-waste','minimum','raw-count','finished-count'\]/);
});
test('One workspace routes all module buttons, ignores forged messages, restores native panels',()=>{
 const post=[],handlers={},els={};const frameWindow={postMessage:(d,o)=>post.push([d,o])};
 function element(id){return els[id]||=( {hidden:false,src:'',textContent:'',setAttribute(){},hasAttribute(k){return k==='src'&&!!this.src},removeAttribute(k){if(k==='src')this.src=''},contentWindow:frameWindow});}
 const ctx=vm.createContext({document:{getElementById:element,querySelectorAll:()=>[],querySelector:()=>null,addEventListener:(k,f)=>handlers[k]=f},window:{addEventListener:(k,f)=>handlers[k]=f},location:{origin:'https://example.invalid'},console});
 vm.runInContext(read('public/hub-operations.js'),ctx);
 ctx.goPage=p=>vm.runInContext('hubPosPageChanged('+JSON.stringify(p)+')',ctx);
 const click=route=>handlers.click({target:{closest:s=>s==='[data-pos-open]'?{dataset:{posOpen:route}}:null}});
 ctx.goPage('persediaan');assert.match(element('hubPosFrame').src,/view=operasi&scope=raw/);
 handlers.message({origin:'https://bad.invalid',source:frameWindow,data:{type:'erlys-hub:ready'}});assert.equal(post.length,0);
 handlers.message({origin:'https://example.invalid',source:{},data:{type:'erlys-hub:ready'}});assert.equal(post.length,0);
 handlers.message({origin:'https://example.invalid',source:frameWindow,data:{type:'erlys-hub:ready'}});assert.equal(post.at(-1)[0].scope,'raw');
 const src=element('hubPosFrame').src;
 for(const route of ['operasi:finished','stok','operasi:production','dapur','operasi:distribution','kasir','produk','promo','laporan','retur','pesanan','wa','setelan']){
   click(route);assert.equal(post.at(-1)[0].view,route.split(':')[0]);assert.equal(element('hubPosFrame').src,src);
 }
 click('produk');assert.equal(element('pjBody').hidden,true);
 ctx.goPage('invoice');assert.equal(element('hubPosWorkspace').hidden,true);assert.equal(element('pjBody').hidden,false);assert.equal(element('invBody').hidden,false);
 vm.runInContext('resetHubPos()',ctx);assert.equal(element('hubPosFrame').src,'');
});
