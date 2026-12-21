const test=require('node:test'),assert=require('node:assert/strict');
const {customerReport}=require('../lib/customers');
test('Customer history joins stable IDs and awards full-payment points once per document, net of matched refunds',()=>{
 const cust={id:'c1',name:'Customer'},other={id:'c2',name:'Customer'};
 const h=(id,who,total,pays,extra={})=>({id,no:'#'+id,out:'o1',cust:who,total,pays:pays.map(a=>({a})),at:1730000000000,items:[],...extra});
 const order=(id,total,status,pays)=>({id,code:'PO-'+id,out:'o1',cust,t:{total},status,pays:pays.map(a=>({a})),at:1730000000000});
 const data={pelanggan:[{id:'c1',nama:'Customer',dibuat:'2026-01-01'},{id:'c2',nama:'Customer'}],invoice:[{id:'i1',nomor:'INV-1',pelangganId:'c1',tanggal:'2026-12-01',total:35000,pembayaran:[{trxId:'t1',jumlah:35000}]},{id:'i2',nomor:'INV-2',pelangganId:'c1',total:20000,pembayaran:[{trxId:'t2',jumlah:20000}]}]};
 const finance={trx:[{id:'t1'},{id:'t2',batal:true}]};
 const pos={outlets:[{id:'o1',n:'Outlet'}],history:[h('1',cust,29000,[29000]),h('2',cust,20000,[10000]),h('3',other,100000,[100000]),h('4',{name:'Customer'},100000,[100000]),h('5',cust,100000,[100000],{demo:true})],orders:[order('1',30000,'done',[10000,20000]),order('2',40000,'open',[40000]),order('3',50000,'cancel',[50000])],returns:[{out:'o1',struk:'#1',kind:'pelanggan',status:'approved',res:'refund',refund:10000},{out:'o2',struk:'#1',kind:'pelanggan',status:'approved',res:'refund',refund:10000}]};
 const r=customerReport(data,finance,pos,'2026-12-21'),a=r.customers[0],b=r.customers[1];
 assert.equal(a.summary.points,1+3+3);assert.equal(a.summary.count,6);assert.equal(a.summary.due,30000);
 assert.equal(a.summary.paid,19000+10000+30000+40000+35000);assert.equal(r.unmatchedRefunds,1);
 assert.equal(a.history.find(x=>x.number==='#1').refund,10000);
 assert.equal(a.history.find(x=>x.number==='PO-2').points,0);
 assert.equal(a.history.find(x=>x.number==='PO-3').points,0);
 assert.equal(b.summary.points,10);assert.equal(b.history.length,1);
 assert.deepEqual(r,customerReport(data,finance,pos,'2026-12-21')); // no writes or repeat awards
});
test('Customer report works without POS and preserves dates and inactive customers',()=>{
 const r=customerReport({pelanggan:[{id:'x',nama:'Old',aktif:false,dibuat:'2020-01-01'}],invoice:[]},{trx:[]},null,'2026-12-21');
 assert.equal(r.posAvailable,false);assert.equal(r.customers[0].customer.dibuat,'2020-01-01');assert.equal(r.customers[0].summary.points,0);
});
test('Redemption is minimum 1000 points, worth Rp10 each, no promo or manual discount, and total is verified',()=>{
 const {validateRedemption}=require('../lib/customers');
 const products=[{id:'p',price:25000,active:true}],items=[{id:'p',price:25000,qty:1}],cfg={tax:0,mode:'excl',round:false};
 const t={pointUsed:1000,pointDiscount:10000,sub:25000,disc:10000,pdisc:0,promos:[],tax:0,total:15000,rounding:0};
 assert.equal(validateRedemption(t,items,products,cfg),1000);
 for(const bad of [{pointUsed:999,pointDiscount:9990},{pointDiscount:100000},{disc:11000},{pdisc:1000},{promos:[{amt:1}]},{total:14000},{pointUsed:3000,pointDiscount:30000,disc:30000}])assert.throws(()=>validateRedemption({...t,...bad},items,products,cfg));
 assert.throws(()=>validateRedemption(t,[{...items[0],price:20000}],products,cfg));
 assert.equal(validateRedemption({total:25000},items,products,cfg),0);
 const cust={id:'c'},data={pelanggan:[{id:'c'}],invoice:[]},h={id:'1',no:'1',cust,out:'a',total:10000000,pays:[{a:10000000}],at:1730000000000};
 const o={id:'o',code:'PO-1',cust,out:'a',t:{total:15000,pointUsed:1000,pointDiscount:10000},pays:[],status:'open',at:1730000000000};
 const report=status=>customerReport(data,{trx:[]},{history:[h],orders:[{...o,status}],returns:[]},'2026-12-21').customers[0].summary;
 assert.equal(report('open').points,0);assert.equal(report('open').pointsUsed,1000);assert.equal(report('cancel').points,1000);assert.equal(report('cancel').pointsUsed,0);
});
