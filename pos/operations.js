'use strict';
// Server-authoritative inventory ledger. Internal collections are never accepted
// by the general client sync API. All inventory and receipt mutations are serialized.
const crypto=require('node:crypto');
const KITCHENS=['KB','RT'];
const INTERNAL='hubInventory';
const CK_LOCATION='Central Kitchen Kue Basah';
const sharedKitchen=(o,p)=>o?.stockKitchen==='KB'&&p?.k==='KB'&&(!p.src||p.src==='sendiri')&&!p.po;

const err=(message,status=400)=>Object.assign(new Error(message),{status});
const number=(v)=>{const n=Number(v);if(!Number.isFinite(n)||n<=0||n>1e9)throw err('Jumlah harus lebih dari 0 dan valid.');return Math.round(n*1e6)/1e6};
const qtyInt=v=>{const n=number(v);if(!Number.isSafeInteger(n))throw err('Jumlah produk harus bilangan bulat.');return n};
const rounded=n=>Math.round(n*1e6)/1e6;
const obj=()=>({raw:{},finished:{},shipments:[],events:[],orderProduced:{}});
const key=(k,id)=>k+':'+id;
const day=at=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at));
function recipeAmounts(r,qty){const counts={};for(const l of r.resep)counts[l.bahanId]=rounded((counts[l.bahanId]||0)+Number(l.jumlah)*qty/Number(r.porsiHasil)/(1-Number(r.bufferPersen||0)/100));return counts;}
const nonnegative=v=>{const n=Number(v);if(v===''||v==null||!Number.isFinite(n)||n<0||n>1e9)throw err('Jumlah tidak valid');return rounded(n)};
function createOperations({store,options,serialize,recipeMaster}){
 const validKitchen=(me,k)=>{if(!KITCHENS.includes(k))throw err('Dapur tidak valid');if(me.role!=='Owner'&&(!['Produksi','Gudang'].includes(me.role)||me.kk!==k))throw err('Akses dapur ditolak',403)};
 const validOutlet=(me,o)=>{if(me.role!=='Owner'&&(!['SPV','Kasir','Gudang'].includes(me.role)||me.out!==o))throw err('Akses outlet ditolak',403)};
 async function data(me){
  const state=await store.get(INTERNAL,'main')||obj(),h=options.getHubHpp(),m=await recipeMaster(),cfg=await store.get('cfg','main')||{};
  const owner=me.role==='Owner',kitchens=owner?KITCHENS:me.kk?[me.kk]:[],outlets=owner?k=>true:k=>k===me.out;
  const allowedEvent=e=>owner||kitchens.includes(e.kitchen)||(e.outlet&&outlets(e.outlet));
  const shipments=state.shipments.filter(x=>owner||kitchens.includes(x.kitchen)||outlets(x.outlet));
  const materials=h.bahan.filter(x=>x.aktif!==false).map(x=>({id:x.id,name:x.nama,unit:x.satuan}));
  const products=(await store.list('products')).filter(p=>p.active!==false&&p.src!=='beli'&&p.src!=='titip').map(p=>({id:p.id,name:p.name,kitchen:p.k,po:!!p.po,recipeId:m.links.find(l=>l.productId===p.id)?.recipeId||null}));
  const outletProducts=(await store.list('products')).filter(p=>p.active!==false&&!p.po).map(p=>({id:p.id,name:p.name}));
  const outletStock=Object.fromEntries((await store.stockEntries()).filter(x=>owner||x.id.startsWith(me.out+':')&&me.out).map(x=>[x.id,Number(x.data.q)||0]));
  for(const o of (cfg.outlets||[]).filter(o=>o.stockKitchen&&(owner||o.id===me.out)))for(const p of products.filter(p=>sharedKitchen(o,{...p,k:p.kitchen})))outletStock[key(o.id,p.id)]=state.finished[key(o.stockKitchen,p.id)]||0;
  const orders=(await store.list('orders')).filter(o=>o.status==='open'&&kitchens.some(k=>o.kst?.[k])).map(o=>({id:o.id,code:o.code,items:(o.items||[]).reduce((a,i)=>{const p=products.find(x=>x.id===i.id&&kitchens.includes(x.kitchen));if(p&&p.recipeId){let x=a.find(x=>x.productId===p.id);if(!x){x={productId:p.id,name:p.name,kitchen:p.kitchen,qty:0,produced:state.orderProduced?.[o.id+':'+p.id]||0};a.push(x)}x.qty+=i.qty}return a},[])}));
  const today=day(Date.now()),plans=Object.values(state.plans||{}).filter(p=>p.date===today&&kitchens.includes(p.kitchen)).map(p=>({...p,actual:state.events.filter(e=>e.action==='produce'&&e.kitchen===p.kitchen&&e.productId===p.productId&&day(e.at)===today).reduce((n,e)=>n+e.qty,0)}));
  const minimum=Object.fromEntries(Object.entries(state.minimum||{}).filter(([k])=>kitchens.includes(k.split(':')[0])));
  const recipes=Object.fromEntries(products.filter(p=>kitchens.includes(p.kitchen)&&p.recipeId).flatMap(p=>{const r=h.produk.find(r=>r.id===p.recipeId&&r.aktif!==false);return r?[[p.id,recipeAmounts(r,1)]]:[]}));
  const deficitEvents=owner?(await store.list('hubStockAudit')).filter(x=>x.deficit).slice(-50).reverse().map(x=>({...x,productName:outletProducts.find(p=>p.id===x.position.split(':')[1])?.name||x.position.split(':')[1],outletName:(cfg.outlets||[]).find(o=>o.id===x.position.split(':')[0])?.n||''})):[]; 
  return {deficitEvents,kitchens,orders,plans,minimum,recipes,today,outletProducts:owner?outletProducts:[],outletStock:owner?outletStock:{},materials:kitchens.length?materials:[],products,raw:Object.fromEntries(Object.entries(state.raw).filter(([k])=>kitchens.includes(k.split(':')[0]))),finished:Object.fromEntries(Object.entries(state.finished).filter(([k])=>kitchens.includes(k.split(':')[0]))),outlets:(cfg.outlets||[]).filter(x=>!x.stockKitchen&&(owner||kitchens.length||outlets(x.id))).map(x=>({id:x.id,name:x.n})),shipments,events:state.events.filter(allowedEvent).slice(-80).reverse()};
 }
 function apply(me,b){
  return serialize(async()=>{
   if(!b||typeof b.id!=='string'||!/^[a-zA-Z0-9_-]{12,80}$/.test(b.id))throw err('ID transaksi diperlukan');
   const prev=await store.get(INTERNAL,'main')||obj(),state=structuredClone(prev);
   const fingerprint=crypto.createHash('sha256').update(JSON.stringify([me.id,b])).digest('hex');
   const duplicate=state.events.find(x=>x.id===b.id);
   if(duplicate){if(duplicate.fingerprint!==fingerprint)throw err('ID transaksi telah digunakan',409);return {ok:true,replayed:true,id:b.id}}
   const h=options.getHubHpp(),cfg=await store.get('cfg','main')||{},products=await store.list('products'),m=await recipeMaster();
   const e={id:b.id,action:b.action,at:Date.now(),by:me.name,actor:me.id,note:String(b.note||'').trim().slice(0,300),fingerprint};
   const ops=[];
   function change(map,k,delta){const v=rounded((map[k]||0)+delta);if(v<0&&!(map===state.finished&&delta>0))throw err('Stok tidak cukup: '+k,409);if(!Number.isFinite(v)||v>1e12)throw err('Jumlah stok tidak valid');map[k]=v}
   function product(id,k){const p=products.find(x=>x.id===id&&x.active!==false&&x.k===k&&(!x.src||x.src==='sendiri'));if(!p)throw err('Produk produksi sendiri tidak ditemukan di dapur ini');return p}
   function material(id){const p=h.bahan.find(x=>x.id===id&&x.aktif!==false);if(!p)throw err('Bahan aktif tidak ditemukan');return p}
   if(b.action==='plan'){
    validKitchen(me,b.kitchen);if(me.role==='Gudang')throw err('Target hanya untuk Produksi atau Owner',403);
    const p=product(b.productId,b.kitchen),q=qtyInt(b.qty),date=day(Date.now());
    if(p.po)throw err('Target retail tidak berlaku untuk produk PO');
    state.plans=state.plans||{};const k=date+':'+key(b.kitchen,p.id),old=state.plans[k];
    state.plans[k]={date,kitchen:b.kitchen,productId:p.id,name:p.name,target:q};
    Object.assign(e,{kitchen:b.kitchen,productId:p.id,name:p.name,qty:q,previous:old?.target||0});
   }else if(b.action==='minimum'||b.action==='raw-count'||b.action==='finished-count'){
    validKitchen(me,b.kitchen);if(!['Owner','Gudang'].includes(me.role))throw err('Koreksi stok khusus Owner/Gudang',403);
    if(!e.note)throw err('Alasan atau referensi wajib diisi');
    const raw=b.action!=='finished-count',p=raw?material(b.materialId):product(b.productId,b.kitchen),k=key(b.kitchen,p.id),q=nonnegative(b.qty);
    if(!raw&&p.po)throw err('Produk PO tidak termasuk stok retail');
    if(!raw&&!Number.isSafeInteger(q))throw err('Jumlah produk harus bilangan bulat');
    const map=b.action==='minimum'?(state.minimum=state.minimum||{}):raw?state.raw:state.finished,previous=map[k]||0;
    if(b.expected!==undefined&&(!Number.isFinite(Number(b.expected))||Number(b.expected)!==previous))throw err('Stok telah berubah. Muat ulang dan hitung kembali.',409);
    map[k]=q;Object.assign(e,{kitchen:b.kitchen,materialId:raw?p.id:undefined,productId:raw?undefined:p.id,name:raw?p.nama:p.name,qty:q,previous,delta:rounded(q-previous),unit:raw?p.satuan:'pcs'});
   }else if(b.action==='outlet-count'){
    if(me.role!=='Owner')throw err('Koreksi stok outlet khusus Owner',403);
    if(!e.note)throw err('Alasan koreksi wajib diisi');
    const outlet=(cfg.outlets||[]).find(x=>x.id===b.outlet&&x.hubLocation);
    if(!outlet)throw err('Outlet tidak ditemukan atau belum terhubung');
    const p=products.find(x=>x.id===b.productId&&x.active!==false&&!x.po);
    if(!p)throw err('Produk retail aktif tidak ditemukan');
    const q=nonnegative(b.qty),k=key(outlet.id,p.id),shared=sharedKitchen(outlet,p),fk=key(outlet.stockKitchen,p.id),previous=shared?Number(state.finished[fk]||0):Number((await store.get('stock',k))?.q)||0;
    if(outlet.stockKitchen&&(!p.src||p.src==='sendiri')&&!shared)throw err('Produk dapur lain tidak memiliki stok jual di Central Kitchen Kue Basah.');

    if(!Number.isSafeInteger(q))throw err('Jumlah produk harus bilangan bulat');
    if(b.expected==null||b.expected===''||!Number.isSafeInteger(Number(b.expected))||Number(b.expected)!==previous)throw err('Stok telah berubah. Muat ulang dan hitung kembali.',409);
    const delta=q-previous;
    if(shared)state.finished[fk]=q;else if(delta)ops.push({col:'stock',id:k,delta});
    Object.assign(e,{outlet:outlet.id,productId:p.id,name:p.name,qty:q,previous,delta,unit:'pcs'});
   }else if(b.action==='raw-in'||b.action==='raw-waste'){
    validKitchen(me,b.kitchen);const p=material(b.materialId),q=number(b.qty);
    if(!e.note)throw err('Catat sumber penerimaan atau alasan waste.');
    change(state.raw,key(b.kitchen,p.id),(b.action==='raw-in'?1:-1)*q);Object.assign(e,{kitchen:b.kitchen,materialId:p.id,name:p.nama,qty:q,unit:p.satuan});
   }else if(b.action==='produce'||b.action==='produce-order'){
    validKitchen(me,b.kitchen);if(me.role==='Gudang')throw err('Produksi harus dicatat petugas produksi atau Owner',403);
    const p=product(b.productId,b.kitchen),q=qtyInt(b.qty),link=m.links.find(x=>x.productId===p.id),r=h.produk.find(x=>x.id===link?.recipeId&&x.aktif!==false);
    if(!r||!r.resep.length||!m.costs[p.id]?.cost)throw err('Hubungkan produk dengan resep aktif dan HPP valid terlebih dahulu');
    const isOrder=b.action==='produce-order';let order=null,orderKey=null;
    state.orderProduced=state.orderProduced||{};
    if(isOrder){
      order=await store.get('orders',b.orderId);
      if(!order||order.status!=='open'||!['new','proc','ready'].includes(order.kst?.[b.kitchen]))throw err('Pesanan tidak ditemukan atau sudah dikirim.');
      orderKey=order.id+':'+p.id;
      const needed=(order.items||[]).filter(i=>i.id===p.id).reduce((n,i)=>n+i.qty,0);
      if(q+(state.orderProduced[orderKey]||0)>needed)throw err('Hasil produksi melebihi jumlah pesanan.',409);
    }else if(p.po)throw err('Produk khusus pesanan harus diproduksi untuk pesanan tertentu.');
    const counts=recipeAmounts(r,q);for(const id of Object.keys(counts))material(id);
    const used=b.used&&typeof b.used==='object'&&!Array.isArray(b.used)?b.used:null;
    if(used&&(Object.keys(used).length!==Object.keys(counts).length||Object.keys(used).some(id=>!Object.hasOwn(counts,id))))throw err('Takaran aktual harus memuat seluruh bahan resep');
    const lines=Object.entries(counts).map(([id,planned])=>{const item=material(id),actual=used?number(used[id]):planned;if(!actual||!Number.isFinite(actual))throw err('Resep tidak valid');change(state.raw,key(b.kitchen,id),-actual);return {id,name:item.nama,unit:item.satuan,planned,qty:actual}});
    if(isOrder){
      state.orderProduced[orderKey]=(state.orderProduced[orderKey]||0)+q;
      const need={};for(const i of order.items||[]){const pp=products.find(p=>p.id===i.id&&p.k===b.kitchen);if(pp&&(!pp.src||pp.src==='sendiri'))need[i.id]=(need[i.id]||0)+i.qty;}
      const all=Object.entries(need).every(([id,count])=>(state.orderProduced[order.id+':'+id]||0)>=count);
      const kst={...order.kst,[b.kitchen]:all?'ready':'proc'};
      ops.push({col:'orders',id:order.id,data:{...order,kst}});e.orderId=order.id;e.orderCode=order.code;
    }else change(state.finished,key(b.kitchen,p.id),q);Object.assign(e,{kitchen:b.kitchen,productId:p.id,name:p.name,qty:q,recipeId:r.id,ingredients:lines,costPerUnit:m.costs[p.id].cost,estimated:!used});
   }else if(b.action==='finished-waste'){
    validKitchen(me,b.kitchen);const p=product(b.productId,b.kitchen),q=qtyInt(b.qty);
    if(!e.note)throw err('Alasan waste wajib diisi');change(state.finished,key(b.kitchen,p.id),-q);Object.assign(e,{kitchen:b.kitchen,productId:p.id,name:p.name,qty:q});
    const cost=m.costs[p.id]?.cost||0;ops.push({col:'waste',id:'hub-'+b.id,data:{id:'hub-'+b.id,where:'ck',out:b.kitchen,pid:p.id,name:p.name,qty:q,hpp:cost,val:q*cost,reason:e.note,by:me.name,at:e.at}});
   }else if(b.action==='dispatch'){
    validKitchen(me,b.kitchen);const p=product(b.productId,b.kitchen),q=qtyInt(b.qty);
    const outlet=(cfg.outlets||[]).find(x=>x.id===b.outlet&&x.hubLocation);
    if(p.po)throw err('Produk pesanan saja tidak termasuk pengiriman stok retail.');
    if(!outlet)throw err('Hubungkan outlet ke lokasi Hub terlebih dahulu.');
    if(outlet.stockKitchen)throw err('Central Kitchen menjual dari persediaan dapur; tidak perlu pengiriman internal.');
    change(state.finished,key(b.kitchen,p.id),-q);
    state.shipments.push({id:b.id,kitchen:b.kitchen,outlet:outlet.id,outletName:outlet.n,productId:p.id,name:p.name,qty:q,status:'sent',at:e.at,by:me.name});
    Object.assign(e,{kitchen:b.kitchen,outlet:outlet.id,productId:p.id,name:p.name,qty:q});
   }else if(b.action==='receive'||b.action==='cancel-dispatch'){
    const sh=state.shipments.find(x=>x.id===b.shipmentId);
    if(!sh||sh.status!=='sent')throw err('Pengiriman tidak ditemukan atau sudah diselesaikan.',409);
    if(b.action==='receive'){validOutlet(me,sh.outlet);ops.push({col:'stock',id:key(sh.outlet,sh.productId),delta:sh.qty});sh.status='received';}
    else{validKitchen(me,sh.kitchen);if(!e.note)throw err('Catat alasan pembatalan pengiriman.');change(state.finished,key(sh.kitchen,sh.productId),sh.qty);sh.status='cancelled';}
    sh.closedAt=e.at;sh.closedBy=me.name;Object.assign(e,{shipmentId:sh.id,kitchen:sh.kitchen,outlet:sh.outlet,productId:sh.productId,name:sh.name,qty:sh.qty});
   }else throw err('Jenis operasi tidak valid');
   state.events.push(e);
   await store.apply([...ops,{col:INTERNAL,id:'main',data:state}]);return {ok:true,id:b.id};
  })
 }
 return {data,apply};
}
module.exports={createOperations,INTERNAL,CK_LOCATION,sharedKitchen,obj};
