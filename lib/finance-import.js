const {readWorkbookSheets} = require('./xlsx-read');
const crypto = require('crypto');
const keu = require('./keuangan');
const fail = msg => {throw Object.assign(new Error(msg),{status:400});};
const norm = s => String(s||'').trim().toLowerCase().replace(/\s+/g,' ');
const MONTH = ['jan','feb','mar','apr','mei','jun','jul','agu','sep','okt','nov','des'];
function classify(desc, jenis) {
  const s=norm(desc);
  const lokasi = /yomart/.test(s)?keu.LOKASI[1]:/yogya/.test(s)?keu.LOKASI[2]:/indramayu/.test(s)?keu.LOKASI[0]:'';
  const divisi = /bakery|roti/.test(s)?'Bakery':'';
  let kategori='', warning='', skip=false, excluded=false;
  if (/^modal\b|^saldo\s*awal/.test(s)) {warning='Saldo awal, bukan transaksi baru.'; excluded=true;}
  else if (/tambahan kas|transfer antar/.test(s)) {warning='Tambahan kas: mungkin transfer internal atau setoran modal. Catat manual setelah rekonsiliasi.'; excluded=true;}
  else if (jenis==='masuk') {
    if (/konsinyasi|titip jual/.test(s)) kategori='Penjualan konsinyasi';
    else if (/^penjualan\b/.test(s)) kategori='Penjualan langsung';
    else if (/^pesanan\b/.test(s)) kategori='Pesanan';
    else if (/^dp\b/.test(s)) {kategori='Pesanan';warning='DP: pastikan belum dicatat melalui invoice.';}
    else if (/^pembelian\b|^bayar\b/.test(s)) warning='Keterangan tampak seperti pengeluaran, tetapi nominal ada di pemasukan.';
    else warning='Pemasukan belum terklasifikasi; periksa sumbernya.';
  } else {
    if (/konsinyasi|titip jual|komisi mitra/.test(s)) kategori='Komisi & biaya konsinyasi';
    else if (/tepung|telur|gula|bahan baku|daun|minyak|santan|mentega|kelapa/.test(s)) kategori='Bahan baku';
    else if (/plastik|kemasan|dus|box/.test(s)) kategori='Kemasan';
    else if (/bensin|solar|parkir|transport/.test(s)) kategori='Transport';
    else if (/gas|listrik/.test(s)) kategori='Gas & listrik';
    else if (/sewa/.test(s)) kategori='Sewa';
    else kategori='Lain-lain';
  }
  return {lokasi,divisi,kategori,warning,excluded,skip};
}
function preview(body, data) {
  const year=Number(body.year);
  if(!Number.isInteger(year)||year<2000||year>2100) fail('Isi tahun laporan (2000–2100).');
  if(typeof body.file!=='string'||body.file.length>4*1024*1024) fail('Maksimal file Excel 3 MB.');
  let sheets;
  try {sheets=readWorkbookSheets(Buffer.from(body.file,'base64'));} catch(e){fail('Excel tidak dapat dibaca: '+e.message);}
  let rows=[], ignored=[], occurrences=new Map();
  for(const sheet of sheets){
    const mt=norm(sheet.name).match(/^(\d{1,2})\s+([a-z]+)$/);
    const month=mt?MONTH.indexOf(mt[2].slice(0,3)):-1;
    if(month<0){ignored.push(sheet.name);continue;}
    const date=new Date(Date.UTC(year,month,+mt[1]));
    if(date.getUTCMonth()!==month||date.getUTCDate()!==+mt[1]) fail('Tanggal lembar tidak valid: '+sheet.name);
    const tgl=date.toISOString().slice(0,10);
    const table=new Map();
    for(const c of sheet.cells){if(!table.has(c.row))table.set(c.row,{});table.get(c.row)[c.col]=c.v;}
    const header=[...table].find(([n,r])=>Object.values(r).some(v=>norm(v)==='keterangan')&&Object.values(r).some(v=>norm(v)==='pemasukan')&&Object.values(r).some(v=>norm(v)==='pengeluaran'));
    if(!header){ignored.push(sheet.name);continue;}
    const col = name=>Object.keys(header[1]).find(k=>norm(header[1][k])===name);
    for(const [n,r] of table){
      if(n<=header[0])continue;
      const desc=String(r[col('keterangan')]||'').trim();
      if(/^(total|jumlah|saldo akhir|sisa saldo)\b/i.test(desc))continue;
      for(const jenis of ['masuk','keluar']){
        const value=r[col(jenis==='masuk'?'pemasukan':'pengeluaran')];
        if(value==null||value===''||value===0)continue;
        if(!desc) {continue;} // baris total tanpa keterangan tidak menjadi transaksi
        if(!Number.isSafeInteger(value)||value<0) fail('Nominal tidak valid di '+sheet.name+' baris '+n);
        const key=JSON.stringify([tgl,norm(desc),jenis,value]);
        const ix=(occurrences.get(key)||0)+1;occurrences.set(key,ix);
        const id=crypto.createHash('sha256').update(key+'|'+ix).digest('hex');
        const prior=data.trx.some(t=>t.ref?.tipe==='import-keuangan'&&t.ref.id===id);
        const overlap=data.trx.some(t=>!t.batal&&t.tgl===tgl&&t.jumlah===value);
        const c=classify(desc,jenis);
        if(jenis==='masuk'&&data.trx.some(t=>!t.batal&&t.tgl===tgl&&['kasir','invoice'].includes(t.ref?.tipe))) c.warning=[c.warning,'Ada rekap kasir/invoice pada tanggal yang sama; pastikan tidak tumpang tindih.'].filter(Boolean).join(' ');
        rows.push({id,tgl,desc,jenis,jumlah:value,sheet:sheet.name,row:n,...c,prior,overlap,duplicate:ix>1});
        if(rows.length>1500)fail('Maksimal 1.500 baris; bagi laporan menjadi beberapa file.');
      }
    }
  }
  if(!rows.length)fail('Tidak ada transaksi. Gunakan lembar seperti "1 Des" dengan kolom Keterangan, Pemasukan, Pengeluaran.');
  return {rows,ignored};
}
function commit(body,data){
  if(body.confirmReviewed!==true||!Array.isArray(body.choices)||!body.choices.length)fail('Pilih dan tinjau transaksi terlebih dahulu.');
  const p=preview(body,data);const byId=new Map(p.rows.map(r=>[r.id,r]));const ids=new Set();const added=[];
  for(const x of body.choices){
    const r=byId.get(x.id);
    if(!r||ids.has(x.id)||r.prior||r.excluded||r.overlap)fail('Baris tidak valid, saldo awal, atau berpotensi sudah tercatat. Perbarui pratinjau.');
    ids.add(x.id);
    if(!keu.LOKASI.includes(x.lokasi)||!keu.DIVISI.includes(x.divisi))fail('Pilih lokasi dan divisi pada semua baris terpilih.');
    if(!['masuk','keluar'].includes(x.jenis))fail('Pilih jenis transaksi.');
    if(x.jenis==='masuk'&&!keu.METODE_BAYAR.includes(x.metode))fail('Pilih metode pembayaran.');
    if(x.jenis==='masuk'&&!keu.categories(data,'masuk').includes(x.kategori))fail('Kategori pemasukan tidak valid.');
    const t=keu.buatTransaksi(data,{tgl:r.tgl,jumlah:r.jumlah,ket:r.desc,jenis:x.jenis,kategori:x.kategori,akun:x.akun,lokasi:x.lokasi,divisi:x.divisi,metode:x.metode},{});
    t.ref={tipe:'import-keuangan',id:r.id}; added.push(t);
  }
  data.trx.push(...added);return added.length;
}
module.exports={preview,commit,classify};
