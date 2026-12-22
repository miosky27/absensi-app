// Rekap penjualan: data mentah diambil dari aplikasi kasir (kasirku-bakery, endpoint baca-saja
// /api/report/sales), lalu dihitung di sini per hari, per toko, dan per metode bayar.
// Ditambah pemasukan dari invoice (dibaca dari transaksi Keuangan ber-ref 'invoice').
//
// Catat ke Keuangan: per hari, satu transaksi per metode untuk struk (kategori 'Penjualan toko'),
// satu per metode untuk pembayaran pre-order kasir (kategori 'Pre-order'), dan satu transaksi
// keluar untuk refund retur pelanggan. Ref-nya 'kasir:<tgl>:<bagian>:<metode>' supaya tidak dobel.
const keu = require('./keuangan');

const METODE = { cash: 'Tunai', qris: 'QRIS', transfer: 'Transfer', ewallet: 'E-wallet', card: 'Kartu' };
const metodeLabel = (m) => METODE[m] || 'Tunai';
const OFFSET_WIB = 7 * 3600 * 1000;
const tglWib = (ms) => new Date(Number(ms) + OFFSET_WIB).toISOString().slice(0, 10);

function tambah(o, k, v) { o[k] = (o[k] || 0) + v; }

// HTTP 200 saja tidak cukup: respons kosong/HTML/kontrak berbeda tidak boleh dianggap
// sebagai nol penjualan. Validasi sebelum cache atau pencatatan kas.
function validasiReport(report, from, to) {
  const gagal = () => { const e = new Error('Data dari kasir tidak valid atau format laporan berubah. Tidak ada data yang dicatat.'); e.status = 502; throw e; };
  if (!report || report.from !== from || report.to !== to ||
      !['outlets', 'struk', 'poPays', 'refunds'].every((k) => Array.isArray(report[k]))) gagal();
  const uang = (n) => Number.isSafeInteger(n) && n >= 0;
  const waktu = (x) => x && Number.isSafeInteger(x.at) && Math.abs(x.at) <= 8640000000000000 - OFFSET_WIB &&
    tglWib(x.at) >= from && tglWib(x.at) <= to;
  if (!report.outlets.every((o) => o && typeof o.id === 'string' && typeof o.n === 'string')) gagal();
  if (!report.struk.every((x) => waktu(x) && uang(x.total) &&
      (x.pays == null || (Array.isArray(x.pays) && x.pays.every((p) => p && uang(p.a)))))) gagal();
  if (report.retailPays!=null&&(!Array.isArray(report.retailPays)||!report.retailPays.every(x=>waktu(x)&&uang(x.a)))) gagal();
  if (!report.poPays.every((x) => waktu(x) && uang(x.a))) gagal();
  if (!report.refunds.every((x) => waktu(x) && uang(x.refund))) gagal();
  return report;
}

function periksaCatatan(data, tgl, rencana) {
  const lama = (data.trx || []).filter((t) => !t.batal && t.ref && t.ref.tipe === 'kasir' && t.ref.id.startsWith(tgl + ':'));
  const konflik = lama.filter((t) => {
    const match = rencana.find((x) => x.ref.id === t.ref.id);
    return !match || match.jumlah !== t.jumlah || match.jenis !== t.jenis ||
      lama.filter((x) => x.ref.id === t.ref.id).length !== 1;
  });
  return { lama, konflik, baru: rencana.filter((x) => !lama.some((t) => t.ref.id === x.ref.id)) };
}

function rekap(report, keuData, opts = {}) {
  const toko = opts.toko || '';
  const central=new Set((report.outlets||[]).filter(o=>o.stockKitchen==='KB').map(o=>o.id));
  const C=(d,out)=>central.has(out)?(d.central=d.central||{retail:{},po:{},refund:0}):null;
  const namaToko = Object.fromEntries((report.outlets || []).map((o) => [o.id, o.n]));
  const pilih = (x) => !toko || x.out === toko;
  const struk = (report.struk || []).filter(pilih);
  const retailPays = (report.retailPays || []).filter(pilih);
  const poPays = (report.poPays || []).filter(pilih);
  const refunds = (report.refunds || []).filter(pilih);

  const hari = {};
  const H = (tgl) => (hari[tgl] = hari[tgl] || { tgl, struk: 0, penjualan: 0, kasRetail:0, item: 0, po: 0, refund: 0, invoice: 0, perMetode: {}, poPerMetode: {}, postedRetail:{}, postedPo:{} });
  const tokoAgg = {};
  const T = (out) => (tokoAgg[out] = tokoAgg[out] || { out, nama: namaToko[out] || out, struk: 0, penjualan: 0, po: 0, refund: 0 });
  const perMetode = {};

  for (const s of struk) {
    const d = H(tglWib(s.at)); d.struk++; d.penjualan += s.total; d.item += s.qty || 0;
    const t = T(s.out); t.struk++; t.penjualan += s.total;
    if(s.credit===true)continue;
    const bayar = (s.pays || []).filter((p) => p.a > 0);
    const totalBayar = bayar.reduce((x, p) => x + p.a, 0);
    // Pembayaran di struk sudah dinormalkan ke total (kembalian tidak ikut). Kalau tidak ada data
    // bayar sama sekali, anggap tunai supaya total per metode tetap sama dengan total penjualan.
    if (!totalBayar) { d.kasRetail+=s.total; tambah(d.perMetode, 'Tunai', s.total); tambah(perMetode, 'Tunai', s.total); const c=C(d,s.out);if(c)tambah(c.retail,'Tunai',s.total);continue; }
    d.kasRetail+=totalBayar;
    for (const p of bayar) { const m = metodeLabel(p.m); tambah(d.perMetode, m, p.a); tambah(perMetode, m, p.a);const c=C(d,s.out);if(c)tambah(c.retail,m,p.a); }
  }
  for(const p of retailPays){ const d=H(tglWib(p.at)),m=metodeLabel(p.m); d.kasRetail+=p.a; tambah(d.perMetode,m,p.a); if(p.financeRef)tambah(d.postedRetail,m,p.a);else{const c=C(d,p.out);if(c)tambah(c.retail,m,p.a);}tambah(perMetode,m,p.a); }
  for (const p of poPays) {
    const d = H(tglWib(p.at)), m = metodeLabel(p.m);
    d.po += p.a; tambah(d.poPerMetode, m, p.a); if(p.financeRef)tambah(d.postedPo,m,p.a);else{const c=C(d,p.out);if(c)tambah(c.po,m,p.a);} tambah(perMetode, m, p.a);
    T(p.out).po += p.a;
  }
  for (const r of refunds) { const d=H(tglWib(r.at));d.refund+=r.refund;const c=C(d,r.out);if(c)c.refund+=r.refund; T(r.out).refund += r.refund; }

  // Pemasukan invoice (tidak per toko, jadi hanya ikut saat filter toko kosong).
  const dari = report.from, sampai = report.to;
  const invTrx = toko ? [] : (keuData.trx || []).filter((t) => !t.batal && t.ref && t.ref.tipe === 'invoice' && t.tgl >= dari && t.tgl <= sampai);
  for (const t of invTrx) { H(t.tgl).invoice += t.jumlah; }

  // Status catat ke Keuangan per hari.
  const kasirTrx = (keuData.trx || []).filter((t) => !t.batal && t.ref && t.ref.tipe === 'kasir');
  // Hari yang sudah tercatat namun hilang dari sumber juga harus terlihat untuk rekonsiliasi.
  if (!toko) for (const t of kasirTrx) if (t.tgl >= dari && t.tgl <= sampai) H(t.tgl);
  const perHari = Object.values(hari).sort((a, b) => a.tgl.localeCompare(b.tgl)).map((d) => {
    const tercatat = kasirTrx.filter((t) => t.ref.id.startsWith(d.tgl + ':'));
    const masukTercatat = tercatat.filter((t) => t.jenis === 'masuk').reduce((s, t) => s + t.jumlah, 0) - tercatat.filter((t) => t.jenis === 'keluar').reduce((s, t) => s + t.jumlah, 0);
    const kasirBersih = d.kasRetail + d.po - d.refund;
    const rencana = rencanaDariHari(d);
    const cek = periksaCatatan(keuData, d.tgl, rencana);
    return Object.assign(d, {
      bersih: kasirBersih + d.invoice,
      // Status catat hanya bermakna untuk semua toko (pencatatan ke Keuangan per hari, gabungan toko).
      catat: toko || (!rencana.length && !tercatat.length) ? '' : (tercatat.length ? (!cek.konflik.length && !cek.baru.length ? 'sudah' : 'selisih') : 'belum'),
      tercatat: masukTercatat,
    });
  });

  const sum = (k) => perHari.reduce((s, d) => s + d[k], 0);
  const total = { struk: sum('struk'), penjualan: sum('penjualan'), kasRetail:sum('kasRetail'), item: sum('item'), po: sum('po'), refund: sum('refund'), invoice: sum('invoice') };
  total.bersih = total.kasRetail + total.po - total.refund + total.invoice;
  total.rataStruk = total.struk ? Math.round(total.penjualan / total.struk) : 0;
  return {
    from: dari, to: sampai, toko, outlets: report.outlets || [],
    total, perHari,
    perToko: Object.values(tokoAgg).sort((a, b) => b.penjualan - a.penjualan),
    perMetode: Object.entries(perMetode).map(([metode, jumlah]) => ({ metode, jumlah })).sort((a, b) => b.jumlah - a.jumlah),
  };
}

// Rencana transaksi Keuangan untuk satu hari (semua toko). Tidak mengubah data.
function rencanaCatat(report, tgl) {
  const r = rekap(Object.assign({}, report, { from: tgl, to: tgl }), { trx: [] });
  const d = r.perHari.find((x) => x.tgl === tgl);
  return d ? rencanaDariHari(d) : [];
}
function rencanaDariHari(d) {
  const tgl = d.tgl;
  const out = [];
  for (const [m, total] of Object.entries(d.perMetode)) {const v=total-(d.postedRetail?.[m]||0)-(d.central?.retail?.[m]||0);if (v > 0) out.push({ bagian: 'struk', metode: m, jenis: 'masuk', kategori: 'Penjualan toko', jumlah: v, ket: `Penjualan kasir ${tgl} (${d.struk} struk) · ${m}` });}
  for (const [m, total] of Object.entries(d.poPerMetode)) {const v=total-(d.postedPo?.[m]||0)-(d.central?.po?.[m]||0);if (v > 0) out.push({ bagian: 'po', metode: m, jenis: 'masuk', kategori: 'Pre-order', jumlah: v, ket: `DP/pelunasan pre-order kasir ${tgl} · ${m}` });}
  if (d.refund-(d.central?.refund||0)>0) out.push({ bagian: 'refund', metode: 'Tunai', jenis: 'keluar', kategori: 'Refund pelanggan', jumlah: d.refund-(d.central?.refund||0), ket: `Refund retur pelanggan kasir ${tgl}` });
  const lokasi='Central Kitchen Kue Basah';
  for(const [key,kategori,bagian] of [['retail','Penjualan langsung','struk'],['po','Pesanan','po']])for(const [metode,jumlah] of Object.entries(d.central?.[key]||{}))if(jumlah>0)out.push({bagian,jenis:'masuk',kategori,metode,jumlah,lokasi,ket:lokasi+' · '+kategori+' '+tgl+' · '+metode});
  if(d.central?.refund>0)out.push({bagian:'refund',jenis:'keluar',kategori:'Refund pelanggan',metode:'Tunai',jumlah:d.central.refund,lokasi,ket:lokasi+' · Refund '+tgl});
  return out.map((x) => Object.assign(x, { ref: { tipe: 'kasir', id: `${tgl}:${x.bagian}:${x.metode}${x.lokasi?':central-kitchen':''}` } }));
}

// Catat ke Keuangan. akunPer = { Tunai: akunId, QRIS: akunId, ..., refund: akunId }.
// Bagian yang sudah dicatat dilewati, jadi aman diklik ulang (mis. setelah struk susulan masuk,
// hanya metode yang belum pernah dicatat yang ditambahkan).
function catat(keuData, report, tgl, akunPer) {
  const rencana = rencanaCatat(report, tgl);
  const cek = periksaCatatan(keuData, tgl, rencana);
  if (cek.konflik.length) { const e = new Error('Nominal atau metode yang sudah dicatat berbeda dari kasir. Tinjau dan batalkan transaksi yang keliru di Keuangan sebelum mencatat ulang.'); e.status = 409; throw e; }
  if (!rencana.length) { const e = new Error('Tidak ada penjualan di kasir pada tanggal ini.'); e.status = 400; throw e; }
  const baru = cek.baru;
  const dilewati = rencana.filter((x) => !baru.includes(x));
  // Cek semua akun dulu, supaya tidak ada yang tercatat setengah jalan.
  for (const x of baru) {
    const method=x.bagian==='refund'?'refund':x.metode;
    x.akun=(x.lokasi&&akunPer['central:'+method])||(x.bagian==='refund'?(akunPer.refund||akunPer.Tunai):akunPer[x.metode]);
    if (!x.akun || !keuData.akun.some((a) => a.id === x.akun)) { const e = new Error(`Pilih akun untuk ${x.bagian === 'refund' ? 'refund' : x.metode}.`); e.status = 400; throw e; }
  }
  const dibuat = baru.map((x) => keu.trxSistem(keuData, { tgl, akun: x.akun, jenis: x.jenis, jumlah: x.jumlah, kategori: x.kategori, metode: x.metode, ket: x.ket, ref: x.ref, lokasi:x.lokasi, divisi:x.divisi }));
  return { dibuat, dilewati };
}

// ---- Export (Excel & CSV) ----
function tabelExport(r, gaya) {
  const h = (v) => ({ v, s: gaya.header });
  const b = (v) => ({ v, s: gaya.bold });
  const tot = (v) => ({ v, s: gaya.total });
  const judul = `Rekap Penjualan ${r.from} s.d. ${r.to}` + (r.toko ? ' · ' + ((r.outlets.find((o) => o.id === r.toko) || {}).n || r.toko) : ' · Semua toko');
  const ring = [[b(judul)], [],
    [h('Keterangan'), h('Jumlah')],
    ['Penjualan kasir (struk)', r.total.penjualan], ['Jumlah struk', r.total.struk], ['Rata-rata per struk', r.total.rataStruk],
    ['DP / pelunasan pre-order kasir', r.total.po], ['Pembayaran invoice', r.total.invoice], ['Refund retur pelanggan', -r.total.refund],
    [tot('Total pemasukan penjualan'), tot(r.total.bersih)]];
  const harian = [[b('Per Hari')], [], [h('Tanggal'), h('Struk'), h('Penjualan Kasir'), h('Pre-order Kasir'), h('Invoice'), h('Refund'), h('Bersih'), h('Status Keuangan')]];
  const ST = { sudah: 'Sudah dicatat', selisih: 'Ada selisih', belum: 'Belum dicatat', '': '-' };
  for (const d of r.perHari) harian.push([d.tgl, d.struk, d.penjualan, d.po, d.invoice, -d.refund, d.bersih, ST[d.catat]]);
  harian.push([tot('Total'), tot(r.total.struk), tot(r.total.penjualan), tot(r.total.po), tot(r.total.invoice), tot(-r.total.refund), tot(r.total.bersih), '']);
  const toko = [[b('Per Toko')], [], [h('Toko'), h('Struk'), h('Penjualan Kasir'), h('Pre-order Kasir'), h('Refund')]];
  for (const t of r.perToko) toko.push([t.nama, t.struk, t.penjualan, t.po, -t.refund]);
  const metode = [[b('Per Metode Bayar (kasir: struk + pre-order)')], [], [h('Metode'), h('Jumlah')]];
  for (const m of r.perMetode) metode.push([m.metode, m.jumlah]);
  return [{ name: 'Ringkasan', rows: ring }, { name: 'Per Hari', rows: harian }, { name: 'Per Toko', rows: toko }, { name: 'Per Metode', rows: metode }];
}

module.exports = { METODE, tglWib, validasiReport, periksaCatatan, rekap, rencanaCatat, catat, tabelExport };
