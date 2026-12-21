'use strict';
const invoice=require('./invoice');
const POINT_VALUE=10000;
const REDEEM_VALUE=10,MIN_REDEEM=1000;
const money=x=>Math.max(0,Number(x)||0);
const paidOf=x=>(x.pays||[]).reduce((n,p)=>n+money(p.a),0);
const dateOf=x=>Number.isFinite(Number(x))&&Number(x)>0?new Date(Number(x)).toISOString():null;
// Always join by the existing immutable master ID, never guess from names or telephone.
function customerReport(data,finance,pos,today){
 const master=data.pelanggan||[], known=new Set(master.map(p=>p.id));
 const receipts=(pos?.history||[]).filter(x=>!x.demo&&!x.test);
 const orders=(pos?.orders||[]).filter(x=>!x.demo&&!x.test);
 const outlets=new Map((pos?.outlets||[]).map(o=>[o.id,o.n]));
 const docs=[];
 for(const h of receipts){const total=money(h.total),paid=Math.min(total,paidOf(h));docs.push({id:h.id,customerId:h.cust?.id,kind:'retail',number:h.no,at:dateOf(h.at),out:h.out,location:outlets.get(h.out)||h.out,total,paid,due:Math.max(0,total-paid),status:paid>=total?'Lunas':paid?'DP':'Piutang',eligible:paid>=total,pointsUsed:money(h.pointUsed),pointDiscount:money(h.pointDiscount),items:(h.items||[]).map(i=>({name:i.name||i.id,qty:i.qty,price:i.price}))})}
 for(const o of orders){const total=money(o.t?.total),paid=Math.min(total,paidOf(o)),cancel=o.status==='cancel',done=o.status==='done';docs.push({id:o.id,customerId:o.cust?.id,kind:'order',number:o.code,at:dateOf(o.at),out:o.out,location:outlets.get(o.out)||o.out,total,paid,due:cancel?0:Math.max(0,total-paid),status:cancel?'Batal':done?(paid>=total?'Selesai · lunas':'Selesai · belum lunas'):(paid>=total?'Lunas · belum diserahkan':paid?'DP · belum diserahkan':'Belum bayar'),cancel,eligible:done&&paid>=total&&!cancel,pointsUsed:money(o.t?.pointUsed),pointDiscount:money(o.t?.pointDiscount),items:(o.items||[]).map(i=>({name:i.name||i.id,qty:i.qty,price:i.price}))})}
 // Refund is attributed only when the registered outlet and exact receipt/order reference identify one document.
 const byNote=new Map();for(const d of docs){const k=d.out+'|'+String(d.number||'').trim().toUpperCase();if(!d.number)continue;const a=byNote.get(k)||[];a.push(d);byNote.set(k,a)}
 let unmatchedRefunds=0;
 for(const r of pos?.returns||[]){if(r.demo||r.test||r.kind!=='pelanggan'||r.status!=='approved'||r.res!=='refund'||!money(r.refund))continue;const hits=byNote.get(r.out+'|'+String(r.struk||'').trim().toUpperCase())||[];if(hits.length===1)hits[0].refund=money(hits[0].refund)+money(r.refund);else unmatchedRefunds++;}
 for(const i of data.invoice||[]){const v=invoice.ringkas(i,finance,today);docs.push({id:i.id,customerId:i.pelangganId,kind:'invoice',number:i.nomor,at:i.tanggal||i.dibuat,total:money(v.total),paid:Math.min(money(v.total),money(v.dibayar)),due:money(v.batal?0:v.sisa),status:({lunas:'Lunas',dp:'DP',belum:'Belum bayar',batal:'Batal'})[v.status],cancel:!!v.batal,eligible:v.status==='lunas'&&!v.batal,items:(i.items||[]).map(x=>({name:x.nama,qty:x.qty,price:x.harga}))});}
 const grouped=new Map(master.map(p=>[p.id,[]]));
 for(const d of docs){if(!known.has(d.customerId))continue;d.refund=money(d.refund);d.netPaid=Math.max(0,d.paid-d.refund);d.points=d.eligible&&!d.cancel?Math.floor(d.netPaid/POINT_VALUE):0;delete d.eligible;grouped.get(d.customerId).push(d)}
 return {pointValue:POINT_VALUE,redeemValue:REDEEM_VALUE,minRedeem:MIN_REDEEM,unmatchedRefunds,posAvailable:!!pos,customers:master.map(p=>{
   const history=grouped.get(p.id).sort((a,b)=>String(b.at||'').localeCompare(String(a.at||''))),active=history.filter(d=>!d.cancel);
   const pointsEarned=active.reduce((n,d)=>n+d.points,0),pointsUsed=active.reduce((n,d)=>n+money(d.pointsUsed),0);
   return {customer:p,history,summary:{count:active.length,paid:active.reduce((n,d)=>n+d.netPaid,0),due:active.reduce((n,d)=>n+d.due,0),points:pointsEarned-pointsUsed,pointsEarned,pointsUsed,last:active[0]?.at||null}};
 })};
}
// Validate redemption against the actual ticket and current catalog; no other discount can coexist.
function validateRedemption(t,items,products,cfg){
 const bad=m=>{throw Object.assign(new Error(m),{status:409})};
 const n=t?.pointUsed,v=t?.pointDiscount;
 if(n==null&&v==null)return 0;
 if(!Number.isSafeInteger(n)||n<MIN_REDEEM||!Number.isSafeInteger(v)||v!==n*REDEEM_VALUE)bad('Penukaran poin tidak valid');
 if(t.disc!==v||Number(t.pdisc||0)!==0||!Array.isArray(t.promos)||t.promos.length)bad('Poin tidak boleh digabung dengan diskon atau promo');
 if(!Array.isArray(items)||!items.length)bad('Produk penukaran tidak valid');
 const sub=items.reduce((sum,i)=>{const p=products.find(p=>p.id===i.id&&p.active!==false);if(!p||!Number.isSafeInteger(i.qty)||i.qty<=0||i.price!==p.price||!Number.isSafeInteger(i.price)||i.price<0)bad('Produk atau harga telah berubah');return sum+i.price*i.qty},0);
 if(!Number.isSafeInteger(sub)||sub!==t.sub||v>sub)bad('Potongan poin melebihi nilai belanja');
 const base=sub-v,tx=Number(cfg.tax||0)/100;
 let tax=cfg.mode==='incl'?base-base/(1+tx):base*tx,total=cfg.mode==='incl'?base:base+tax;
 tax=Math.round(tax);total=Math.round(total);let rounding=0;if(cfg.round){const z=Math.round(total/100)*100;rounding=z-total;total=z}
 if(t.tax!==tax||t.total!==total||Number(t.rounding||0)!==rounding)bad('Total penukaran poin tidak sesuai');
 return n;
}
module.exports={customerReport,POINT_VALUE,REDEEM_VALUE,MIN_REDEEM,validateRedemption};
