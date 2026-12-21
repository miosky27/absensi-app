const test=require('node:test'), assert=require('node:assert/strict');
const {buildXlsx}=require('../lib/xlsx-write');
const {preview,commit}=require('../lib/finance-import');
const fixture=()=>({year:2026,file:buildXlsx([{name:'1 Des',rows:[['No','Keterangan','Pemasukan','Pengeluaran'],[1,'Modal',1000],[2,'Penjualan Yomart',500],[3,'Pembelian Daun',null,50],[4,'Penjualan Yomart',500],['','Total',2000,50]]},{name:'2 Des',rows:[['Keterangan','Pemasukan','Pengeluaran'],['Pesanan Indramayu',300],['Pembelian Daun',20]]}]).toString('base64')});
test('multi-sheet Excel preview, classification, opening balance, duplicate occurrence and atomic commit',()=>{
 const data={akun:[{id:'a'}],trx:[]}, body=fixture(), p=preview(body,data);
 assert.equal(p.rows.length,6);assert.equal(data.trx.length,0);
 assert.equal(p.rows[0].excluded,true);assert.equal(p.rows[1].lokasi,'Counter Yomart Karangampel');
 assert.equal(p.rows[3].duplicate,true);assert.notEqual(p.rows[1].id,p.rows[3].id);
 assert.equal(p.rows[4].kategori,'Pesanan');assert.match(p.rows[5].warning,/pengeluaran/);
 const choice=r=>({id:r.id,jenis:r.jenis,kategori:r.kategori,akun:'a',lokasi:'Outlet Indramayu',divisi:'Bakery',metode:'Tunai'});
 assert.throws(()=>commit({...body,choices:[choice(p.rows[1]),choice(p.rows[0])],confirmReviewed:true},data));assert.equal(data.trx.length,0);
 assert.equal(commit({...body,choices:[choice(p.rows[1])],confirmReviewed:true},data),1);
 assert.equal(preview(body,data).rows[1].prior,true);
 assert.throws(()=>commit({...body,choices:[choice(p.rows[1])],confirmReviewed:true},data));assert.equal(data.trx.length,1);
});
