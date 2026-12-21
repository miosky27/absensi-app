const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../pos/public/index.html'),'utf8');
const between=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
test('POS receipt, PO note, print and WhatsApp use the original signed rounding value before total',()=>{
 let screen='';
 const h={id:'h',no:'#1',out:'o',at:Date.now(),sub:10049,disc:0,tax:0,total:10000,rounding:-49,promos:[],items:[{id:'p',name:'Roti',price:10049,qty:1}],pays:[{m:'cash',a:10000}]};
 const o={id:'po',code:'PO-001',out:'o',type:'ambil',cust:{name:'Uji',tel:''},pick:{d:'2026-12-21',t:'09:00'},t:{sub:10051,disc:0,tax:0,total:10100,rounding:49},items:[{id:'p',name:'Roti',price:10051,qty:1}],pays:[{m:'cash',a:10100}]};
 const ctx=vm.createContext({S:{cfg:{biz:'Erly',footer:'Terima kasih',tax:0,mode:'excl',round:false,outlets:[{id:'o',n:'Outlet'}]},history:[h],orders:[o],out:'o'},ON:{strict:false},PRN:{cfg:{width:58,auto:false}},rcpCfg:()=>({}),METHODS:{cash:'Tunai'},esc:String,modal:x=>{screen=x},waUpd:()=>{},oname:()=> 'Outlet',fT:()=> '09:00',dLabel:x=>x,pickLabel:()=> 'Ambil',noteName:i=>i.name,notePrice:i=>i.price,paidOf:o=>o.pays.reduce((n,p)=>n+p.a,0),remOf:o=>Math.max(0,o.t.total-o.pays.reduce((n,p)=>n+p.a,0)),payState:()=> 'lunas'});
 vm.runInContext(between('const rp=','const roundingText=')+between('const roundingText=','\n')+ '\n'+between('function slipText(','function waLink(')+between('function receiptText(','function waUpd(')+between('const asc=','function prnBytes('),ctx);
 for(const [doc,kind,sign,value] of [[h,'rcp','-','49'],[o,'slip','+','49']]){
  const re=new RegExp('Pembulatan[^\n]*'+(sign==='+'?'\\+':'-')+'Rp'+value);
  const wa=kind==='rcp'?ctx.receiptText(doc):ctx.slipText(doc);
  assert.match(wa,re);assert.ok(wa.indexOf('Pembulatan')<wa.indexOf('Total:'));
  const printed=ctx.prnLines(kind,doc.id).map(x=>x.t).join('\n');assert.match(printed,re);assert.ok(printed.indexOf('Pembulatan')<printed.search(/TOTAL|Total/));
  if(kind==='rcp')ctx.showReceipt(doc,true);else ctx.showSlip(doc.id,false,true);assert.match(screen,re);
 }
 h.rounding=0;assert.match(ctx.receiptText(h),/Pembulatan: Rp0/);assert.match(ctx.prnLines('rcp','h').map(x=>x.t).join('\n'),/Pembulatan\s+Rp0/);
 delete h.rounding;assert.doesNotMatch(ctx.receiptText(h),/Pembulatan/);
});
