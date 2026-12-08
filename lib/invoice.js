// Modul Invoice: pelanggan (pre-order & korporat/acara), invoice, dan pembayarannya.
// Data disimpan di data/invoice.json: { profil, pelanggan: [], invoice: [], seq: { 'YYYYMM': n } }.
//
// Pembayaran (DP / cicilan / pelunasan) TIDAK disimpan sebagai angka lepas: setiap pembayaran
// langsung dibuat jadi transaksi masuk di Keuangan (ref { tipe: 'invoice', id: <id pembayaran> }).
// Jumlah yang sudah dibayar dihitung dari transaksi Keuangan yang masih aktif, jadi kalau
// transaksinya dibatalkan (dari menu Invoice atau dari menu Keuangan), sisa tagihan ikut naik lagi
// dan kedua menu tidak pernah selisih.
const keu = require('./keuangan');

const JENIS = { 'pre-order': 'Pre-order', korporat: 'Pesanan korporat/acara' };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const isJam = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const rupiah = (v) => Math.round(Number(v) || 0);

function emptyData() {
  return {
    profil: { nama: "Erly's Cake & Bakery", alamat: '', telp: '', email: '', rekening: '', catatan: 'Terima kasih atas pesanannya.' },
    pelanggan: [], invoice: [], seq: {},
  };
}
function bad(m, status) { const e = new Error(m); e.status = status || 400; return e; }

function simpanProfil(data, body) {
  data.profil = {
    nama: str(body.nama, 80) || "Erly's Cake & Bakery",
    alamat: str(body.alamat, 200), telp: str(body.telp, 30), email: str(body.email, 80),
    rekening: str(body.rekening, 300), catatan: str(body.catatan, 300),
  };
  return data.profil;
}

function simpanPelanggan(data, body) {
  const nama = str(body.nama, 80);
  if (!nama) throw bad('Nama pelanggan wajib diisi.');
  const jenis = body.jenis === 'korporat' ? 'korporat' : 'perorangan';
  const isi = { nama, jenis, kontak: str(body.kontak, 80), telp: str(body.telp, 30), email: str(body.email, 80), alamat: str(body.alamat, 300), catatan: str(body.catatan, 300) };
  let p = body.id ? data.pelanggan.find((x) => x.id === body.id) : null;
  if (body.id && !p) throw bad('Pelanggan tidak ditemukan.', 404);
  if (p) Object.assign(p, isi, { diubah: new Date().toISOString() });
  else { p = Object.assign({ id: keu.newId(), aktif: true, dibuat: new Date().toISOString() }, isi); data.pelanggan.push(p); }
  return p;
}

function setAktifPelanggan(data, id, aktif) {
  const p = data.pelanggan.find((x) => x.id === id);
  if (!p) throw bad('Pelanggan tidak ditemukan.', 404);
  p.aktif = !!aktif;
  return p;
}

function hitungTotal(items, diskon, ongkir) {
  const subtotal = items.reduce((s, i) => s + i.qty * i.harga, 0);
  return { subtotal: rupiah(subtotal), diskon: rupiah(diskon), ongkir: rupiah(ongkir), total: rupiah(subtotal - diskon + ongkir) };
}

// Ringkasan status satu invoice, dengan pembayaran dibaca dari transaksi Keuangan yang aktif.
function ringkas(inv, keuData, hariIni) {
  const trx = new Map((keuData.trx || []).map((t) => [t.id, t]));
  const bayar = (inv.pembayaran || []).map((p) => {
    const t = trx.get(p.trxId);
    return Object.assign({}, p, { batal: !t || !!t.batal, alasanBatal: t && t.batal ? (t.alasanBatal || '') : '' });
  });
  const dibayar = bayar.filter((p) => !p.batal).reduce((s, p) => s + p.jumlah, 0);
  const sisa = Math.max(0, inv.total - dibayar);
  let status = 'belum';
  if (inv.batal) status = 'batal';
  else if (inv.total > 0 && sisa === 0) status = 'lunas';
  else if (dibayar > 0) status = 'dp';
  const telat = status !== 'batal' && status !== 'lunas' && !!inv.jatuhTempo && !!hariIni && inv.jatuhTempo < hariIni;
  return Object.assign({}, inv, { pembayaran: bayar, dibayar, sisa, status, telat });
}

function nomorBaru(data, tanggal) {
  const key = tanggal.slice(0, 4) + tanggal.slice(5, 7);
  data.seq[key] = (data.seq[key] || 0) + 1;
  return `INV/${key}/${String(data.seq[key]).padStart(4, '0')}`;
}

function simpanInvoice(data, keuData, body) {
  const pel = data.pelanggan.find((x) => x.id === body.pelangganId);
  if (!pel) throw bad('Pilih pelanggan.');
  const jenis = JENIS[body.jenis] ? body.jenis : null;
  if (!jenis) throw bad('Jenis invoice tidak valid.');
  if (!isDate(body.tanggal)) throw bad('Tanggal invoice tidak valid.');
  for (const [k, label] of [['jatuhTempo', 'Jatuh tempo'], ['tanggalAcara', 'Tanggal ambil/acara']]) {
    if (body[k] && !isDate(body[k])) throw bad(label + ' tidak valid.');
  }
  if (body.jatuhTempo && body.jatuhTempo < body.tanggal) throw bad('Jatuh tempo tidak boleh sebelum tanggal invoice.');
  if (body.jamAcara && !isJam(body.jamAcara)) throw bad('Jam tidak valid (format JJ:MM).');

  const itemsIn = Array.isArray(body.items) ? body.items : [];
  const items = itemsIn.map((i) => ({ nama: str(i.nama, 120), qty: Number(i.qty), harga: rupiah(i.harga), catatan: str(i.catatan, 200), produkId: i.produkId ? str(i.produkId, 60) : undefined }))
    .filter((i) => i.nama || i.qty || i.harga);
  if (!items.length) throw bad('Invoice minimal berisi 1 item.');
  for (const i of items) {
    if (!i.nama) throw bad('Ada item tanpa nama.');
    if (!(i.qty > 0)) throw bad(`Jumlah "${i.nama}" harus lebih dari 0.`);
    if (!(i.harga >= 0)) throw bad(`Harga "${i.nama}" tidak valid.`);
  }
  const diskon = rupiah(body.diskon), ongkir = rupiah(body.ongkir);
  if (diskon < 0 || ongkir < 0) throw bad('Diskon/ongkir tidak boleh minus.');
  const t = hitungTotal(items, diskon, ongkir);
  if (diskon > t.subtotal) throw bad('Diskon melebihi subtotal.');

  const isi = {
    pelangganId: pel.id, jenis, tanggal: body.tanggal, jatuhTempo: body.jatuhTempo || '',
    tanggalAcara: body.tanggalAcara || '', jamAcara: body.jamAcara || '',
    pengiriman: body.pengiriman === 'antar' ? 'antar' : 'ambil', alamatKirim: str(body.alamatKirim, 300),
    items, catatan: str(body.catatan, 500),
    subtotal: t.subtotal, diskon: t.diskon, ongkir: t.ongkir, total: t.total,
  };

  let inv = body.id ? data.invoice.find((x) => x.id === body.id) : null;
  if (body.id && !inv) throw bad('Invoice tidak ditemukan.', 404);
  if (inv) {
    if (inv.batal) throw bad('Invoice yang sudah dibatalkan tidak bisa diubah.');
    const r = ringkas(inv, keuData);
    if (isi.total < r.dibayar) throw bad(`Total baru (${isi.total}) lebih kecil dari yang sudah dibayar (${r.dibayar}). Batalkan pembayaran dulu kalau memang perlu.`);
    if (r.dibayar > 0 && isi.jenis !== inv.jenis) throw bad('Jenis invoice tidak bisa diganti setelah ada pembayaran.');
    Object.assign(inv, isi, { diubah: new Date().toISOString() });
  } else {
    inv = Object.assign({ id: keu.newId(), nomor: nomorBaru(data, body.tanggal), pembayaran: [], dibuat: new Date().toISOString() }, isi);
    data.invoice.push(inv);
  }
  return inv;
}

// Catat pembayaran: membuat transaksi masuk di Keuangan sekaligus (keuData diubah di tempat).
function bayar(data, keuData, invId, body) {
  const inv = data.invoice.find((x) => x.id === invId);
  if (!inv) throw bad('Invoice tidak ditemukan.', 404);
  if (inv.batal) throw bad('Invoice sudah dibatalkan.');
  if (!keuData.akun.length) throw bad('Buat akun kas dulu di menu Keuangan.');
  const r = ringkas(inv, keuData);
  const jumlah = rupiah(body.jumlah);
  if (!(jumlah > 0)) throw bad('Jumlah pembayaran harus lebih dari 0.');
  if (jumlah > r.sisa) throw bad(`Jumlah melebihi sisa tagihan (${r.sisa}).`);
  const pel = data.pelanggan.find((x) => x.id === inv.pelangganId);
  const label = jumlah === r.sisa ? (r.dibayar > 0 ? 'Pelunasan' : 'Lunas') : (r.dibayar > 0 ? 'Cicilan' : 'DP');
  const payId = keu.newId();
  const trx = keu.trxSistem(keuData, {
    tgl: body.tgl, akun: body.akun, jenis: 'masuk', jumlah, kategori: JENIS[inv.jenis], metode: body.metode,
    ket: `${inv.nomor} · ${label}${pel ? ' · ' + pel.nama : ''}${body.ket ? ' · ' + str(body.ket, 120) : ''}`,
    ref: { tipe: 'invoice', id: payId },
  });
  const p = { id: payId, trxId: trx.id, tgl: trx.tgl, jumlah, metode: trx.metode, akun: trx.akun, label, dibuat: trx.dibuat };
  inv.pembayaran.push(p);
  return p;
}

// Batalkan satu pembayaran = batalkan transaksi Keuangan-nya (jejak tetap ada, tidak dihapus).
function batalBayar(data, keuData, invId, payId, alasan) {
  const inv = data.invoice.find((x) => x.id === invId);
  if (!inv) throw bad('Invoice tidak ditemukan.', 404);
  const p = (inv.pembayaran || []).find((x) => x.id === payId);
  if (!p) throw bad('Pembayaran tidak ditemukan.', 404);
  const why = str(alasan, 200);
  if (!why) throw bad('Tulis alasan pembatalan.');
  const t = keuData.trx.find((x) => x.id === p.trxId);
  if (!t || t.batal) throw bad('Pembayaran ini sudah dibatalkan.');
  Object.assign(t, { batal: true, alasanBatal: why, dibatalkan: new Date().toISOString() });
  return p;
}

function batalInvoice(data, keuData, invId, alasan) {
  const inv = data.invoice.find((x) => x.id === invId);
  if (!inv) throw bad('Invoice tidak ditemukan.', 404);
  if (inv.batal) throw bad('Invoice sudah dibatalkan.');
  const why = str(alasan, 200);
  if (!why) throw bad('Tulis alasan pembatalan.');
  if (ringkas(inv, keuData).dibayar > 0) throw bad('Masih ada pembayaran aktif. Batalkan pembayarannya dulu (misalnya DP yang dikembalikan), atau biarkan sebagai uang masuk.');
  inv.batal = { alasan: why, at: new Date().toISOString() };
  return inv;
}

// ---- Export (Excel & CSV) ----
function tabelExport(data, keuData, from, to, gaya, hariIni) {
  const h = (v) => ({ v, s: gaya.header });
  const b = (v) => ({ v, s: gaya.bold });
  const tot = (v) => ({ v, s: gaya.total });
  const pel = (id) => (data.pelanggan.find((x) => x.id === id) || {}).nama || '';
  const ST = { belum: 'Belum bayar', dp: 'DP / sebagian', lunas: 'Lunas', batal: 'Batal' };
  const list = data.invoice.filter((i) => i.tanggal >= from && i.tanggal <= to).map((i) => ringkas(i, keuData, hariIni)).sort((a, c) => a.nomor.localeCompare(c.nomor));
  const rows = [[b(`Daftar Invoice ${from} s.d. ${to}`)], [], [h('Nomor'), h('Tanggal'), h('Pelanggan'), h('Jenis'), h('Tgl Ambil/Acara'), h('Jatuh Tempo'), h('Total'), h('Dibayar'), h('Sisa'), h('Status')]];
  for (const i of list) rows.push([i.nomor, i.tanggal, pel(i.pelangganId), JENIS[i.jenis], i.tanggalAcara, i.jatuhTempo, i.total, i.dibayar, i.batal ? 0 : i.sisa, ST[i.status] + (i.telat ? ' (lewat jatuh tempo)' : '')]);
  const aktif = list.filter((i) => !i.batal);
  rows.push([tot('Total'), '', '', '', '', '', tot(aktif.reduce((s, i) => s + i.total, 0)), tot(aktif.reduce((s, i) => s + i.dibayar, 0)), tot(aktif.reduce((s, i) => s + i.sisa, 0)), '']);

  const pay = [[b('Pembayaran Invoice')], [], [h('Tanggal'), h('Nomor'), h('Pelanggan'), h('Keterangan'), h('Metode'), h('Jumlah'), h('Status')]];
  for (const i of list) for (const p of i.pembayaran) pay.push([p.tgl, i.nomor, pel(i.pelangganId), p.label, p.metode, p.jumlah, p.batal ? 'Dibatalkan' : 'Masuk']);

  const item = [[b('Rincian Item')], [], [h('Nomor'), h('Item'), h('Qty'), h('Harga'), h('Subtotal'), h('Catatan')]];
  for (const i of list) for (const it of i.items) item.push([i.nomor, it.nama, it.qty, it.harga, it.qty * it.harga, it.catatan || '']);
  return [{ name: 'Invoice', rows }, { name: 'Pembayaran', rows: pay }, { name: 'Item', rows: item }];
}

module.exports = { JENIS, emptyData, simpanProfil, simpanPelanggan, setAktifPelanggan, hitungTotal, ringkas, simpanInvoice, bayar, batalBayar, batalInvoice, tabelExport };
