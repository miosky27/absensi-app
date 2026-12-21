const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../lib/penjualan');
test('nota piutang: sale value and actual receipts are separate; next-day credit repayments are posted as retail cash',()=>{
 const report={from:'2026-12-01',to:'2026-12-03',outlets:[{id:'a',n:'Outlet Uji'}],struk:[{no:'N1',out:'a',at:Date.parse('2026-12-01T10:00:00+07:00'),credit:true,total:100000,pays:[]}],retailPays:[{out:'a',at:Date.parse('2026-12-02T10:00:00+07:00'),m:'cash',a:30000},{out:'a',at:Date.parse('2026-12-03T10:00:00+07:00'),m:'transfer',a:70000}],poPays:[],refunds:[]};
 const r=p.rekap(report,{trx:[]});assert.equal(r.total.penjualan,100000);assert.equal(r.total.kasRetail,100000);
 assert.equal(r.perHari[0].bersih,0);assert.equal(r.perHari[0].catat,'');assert.equal(r.perHari[1].bersih,30000);assert.equal(r.perHari[2].bersih,70000);
 assert.equal(p.rencanaCatat({...report,struk:[],retailPays:[report.retailPays[0]]},'2026-12-02')[0].jumlah,30000);
});
test('invoice print reuses the original note reference without creating a new document',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 const source=fs.readFileSync(path.join(__dirname,'../pos/public/index.html'),'utf8');
 const line=source.split('\n').find(x=>x.startsWith('const _prnLines=prnLines;'));
 const ctx=vm.createContext({prnLines:(kind,id)=>[{t:'NOTA PESANAN'},{t:'No. Pesanan       PO-0042'},{t:'SISA Rp700.000'}]});
 vm.runInContext(line,ctx);
 const invoice=ctx.prnLines('invoice-note','same-note'),note=ctx.prnLines('slip','same-note');
 assert.equal(invoice[0].t,'INVOICE');assert.match(invoice[1].t,/^Ref\. Nota\s+PO-0042$/);assert.equal(invoice[2].t,note[2].t);assert.equal(note[0].t,'NOTA PESANAN');
});
