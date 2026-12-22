// Modul Invoice: pelanggan (pre-order & korporat/acara), invoice, dan pembayarannya.
// Data disimpan di data/invoice.json: { profil, pelanggan: [], invoice: [], seq: { 'YYYYMM': n } }.
//
// Pembayaran (DP / cicilan / pelunasan) TIDAK disimpan sebagai angka lepas: setiap pembayaran
// langsung dibuat jadi transaksi masuk di Keuangan (ref { tipe: 'invoice', id: <id pembayaran> }).
// Jumlah yang sudah dibayar dihitung dari transaksi Keuangan yang masih aktif, jadi kalau
// transaksinya dibatalkan (dari menu Invoice atau dari menu Keuangan), sisa tagihan ikut naik lagi
// dan kedua menu tidak pernah selisih.
const keu = require('./keuangan');
const { terbilang } = require('./terbilang');

const JENIS = { 'pre-order': 'Pre-order', korporat: 'Pesanan korporat/acara' };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const isJam = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const rupiah = (v) => Math.round(Number(v) || 0);

function emptyData() {
  return {
    profil: {
      nama: "Erly's Cake & Bakery", alamat: '', kota: 'Indramayu', telp: '', email: '',
      bank: '', noRek: '', atasNama: '', catatanBayar: 'Mohon cantumkan nomor invoice pada berita transfer.',
      penandatangan: '', penandatanganKw: '', catatan: "Terima kasih atas kepercayaan Anda — Erly's Cake & Bakery",
    },
    pelanggan: [], invoice: [], seq: {},
  };
}
const ROMAWI = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
// Pilihan pajak yang umum di invoice pesanan korporat. PPh dipotong oleh pemesan (instansi),
// PPN ditambahkan ke tagihan.
const PAJAK = {
  pph21: { nama: 'PPh 21', persen: 2.5, mode: 'potong' },
  pph23: { nama: 'PPh 23', persen: 2, mode: 'potong' },
  ppn: { nama: 'PPN', persen: 11, mode: 'tambah' },
};
function bad(m, status) { const e = new Error(m); e.status = status || 400; return e; }

// tahun = tahun berjalan (WIB); nomorTerakhir mengatur lanjutan nomor invoice tahun ini,
// misalnya 26 kalau invoice terakhir di buku/Excel bernomor 0026/XII/2026.
function simpanProfil(data, body, tahun) {
  data.profil = {
    nama: str(body.nama, 80) || "Erly's Cake & Bakery",
    alamat: str(body.alamat, 200), kota: str(body.kota, 40) || 'Indramayu', telp: str(body.telp, 30), email: str(body.email, 80),
    bank: str(body.bank, 40), noRek: str(body.noRek, 40), atasNama: str(body.atasNama, 80),
    catatanBayar: str(body.catatanBayar, 200), penandatangan: str(body.penandatangan, 80), penandatanganKw: str(body.penandatanganKw, 80), catatan: str(body.catatan, 300),
  };
  if (tahun && body.nomorTerakhir !== undefined && body.nomorTerakhir !== '') {
    const n = Math.floor(Number(body.nomorTerakhir));
    if (!(n >= 0 && n < 100000)) throw bad('Nomor invoice terakhir tidak valid.');
    const dipakai = data.invoice.filter((i) => i.tanggal.slice(0, 4) === String(tahun)).map((i) => parseInt(i.nomor, 10) || 0);
    if (dipakai.some((x) => x > n)) throw bad(`Sudah ada invoice tahun ${tahun} dengan nomor lebih besar dari ${n}.`);
    data.seq['t' + tahun] = n;
  }
  return data.profil;
}
const nomorTerakhir = (data, tahun) => data.seq['t' + tahun] || 0;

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

// Total invoice. Jumlah per baris dibulatkan ke rupiah (harga satuan boleh berkoma, misalnya
// hasil gross-up 10.461,54). Pajak 'potong' (PPh) mengurangi tagihan, 'tambah' (PPN) menambah.
// grossUp: harga yang diisi = harga bersih yang ingin diterima; harga di invoice dinaikkan
// = bersih / (1 - persen) supaya setelah dipotong PPh, tagihannya pas sama dengan harga bersih.
function hitungTotal(items, diskon, ongkir, pajak) {
  const subtotal = items.reduce((s, i) => s + rupiah(i.qty * i.harga), 0);
  const dasar = subtotal - rupiah(diskon);
  let pajakRp = 0;
  if (pajak && pajak.persen > 0) {
    const bersih = items.reduce((s, i) => s + i.qty * (i.hargaInput ?? i.harga), 0);
    pajakRp = pajak.grossUp && !diskon ? subtotal - rupiah(bersih) : rupiah(dasar * pajak.persen / 100);
  }
  const total = dasar + (pajak && pajak.mode === 'tambah' ? pajakRp : -pajakRp) + rupiah(ongkir);
  return { subtotal: rupiah(subtotal), diskon: rupiah(diskon), pajakRp, ongkir: rupiah(ongkir), total: rupiah(total) };
}
function bacaPajak(p) {
  if (!p || !p.jenis) return null;
  const dasar = PAJAK[p.jenis];
  const nama = dasar ? dasar.nama : str(p.nama, 30);
  const persen = dasar ? dasar.persen : Number(p.persen);
  const mode = dasar ? dasar.mode : (p.mode === 'tambah' ? 'tambah' : 'potong');
  if (!nama) throw bad('Isi nama pajak.');
  if (!(persen > 0 && persen <= 50)) throw bad('Persen pajak tidak valid.');
  return { jenis: dasar ? p.jenis : 'lain', nama, persen, mode, grossUp: mode === 'potong' && !!p.grossUp };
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

// Nomor gaya Erly's: 0027/XII/2026 (urut per tahun, bulan romawi dari tanggal invoice).
function nomorBaru(data, tanggal) {
  const key = 't' + tanggal.slice(0, 4);
  data.seq[key] = (data.seq[key] || 0) + 1;
  return `${String(data.seq[key]).padStart(4, '0')}/${ROMAWI[Number(tanggal.slice(5, 7)) - 1]}/${tanggal.slice(0, 4)}`;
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

  const pajak = bacaPajak(body.pajak);
  const itemsIn = Array.isArray(body.items) ? body.items : [];
  const items = itemsIn.map((i) => ({ tanggal: i.tanggal || '', nama: str(i.nama, 120), qty: Number(i.qty), satuan: str(i.satuan, 20), hargaInput: Math.round((Number(i.harga) || 0) * 100) / 100, catatan: str(i.catatan, 200) }))
    .filter((i) => i.nama || i.qty || i.hargaInput);
  if (!items.length) throw bad('Invoice minimal berisi 1 item.');
  for (const i of items) {
    if (!i.nama) throw bad('Ada item tanpa uraian.');
    if (i.tanggal && !isDate(i.tanggal)) throw bad(`Tanggal "${i.nama}" tidak valid.`);
    if (!(i.qty > 0)) throw bad(`Jumlah "${i.nama}" harus lebih dari 0.`);
    if (!(i.hargaInput >= 0)) throw bad(`Harga "${i.nama}" tidak valid.`);
    // Harga di invoice: sama dengan yang diisi, atau dinaikkan (gross-up) supaya setelah PPh pas.
    i.harga = pajak && pajak.grossUp ? i.hargaInput / (1 - pajak.persen / 100) : i.hargaInput;
    i.jumlah = rupiah(i.qty * i.harga);
  }
  const diskon = rupiah(body.diskon), ongkir = rupiah(body.ongkir);
  if (diskon < 0 || ongkir < 0) throw bad('Diskon/ongkir tidak boleh minus.');
  const t = hitungTotal(items, diskon, ongkir, pajak);
  if (diskon > t.subtotal) throw bad('Diskon melebihi subtotal.');

  const isi = {
    pelangganId: pel.id, jenis, perihal: str(body.perihal, 150), tanggal: body.tanggal, jatuhTempo: body.jatuhTempo || '',
    tanggalAcara: body.tanggalAcara || '', jamAcara: body.jamAcara || '',
    pengiriman: body.pengiriman === 'antar' ? 'antar' : 'ambil', alamatKirim: str(body.alamatKirim, 300),
    items, catatan: str(body.catatan, 500),
    pajak, subtotal: t.subtotal, diskon: t.diskon, pajakRp: t.pajakRp, ongkir: t.ongkir, total: t.total,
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
  const kategori=body.kategori || (label==='DP'?'Uang muka (DP)':label==='Lunas'?JENIS[inv.jenis]:'Pelunasan piutang');
  if(body.kategori==='Uang muka (DP)'&&(r.dibayar!==0||jumlah>=r.sisa))throw bad('DP harus pembayaran pertama dan kurang dari total tagihan.');
  if(body.kategori&&!keu.LINKED.includes(body.kategori))throw bad('Kategori pembayaran tidak valid.');
  const payId = keu.newId();
  const trx = keu.trxSistem(keuData, {
    tgl: body.tgl, akun: body.akun, jenis: 'masuk', jumlah, kategori, metode: body.metode, lokasi:body.lokasi, divisi:body.divisi,
    ket: `${inv.nomor} · ${label}${pel ? ' · ' + pel.nama : ''}${body.ket ? ' · ' + str(body.ket, 120) : ''}`,
    ref: { tipe: 'invoice', id: payId },
  });
  const p = { id: payId, trxId: trx.id, tgl: trx.tgl, jumlah, metode: trx.metode, akun: trx.akun, label, dibuat: trx.dibuat, kwNomor: nomorKwitansi(data, trx.tgl) };
  inv.pembayaran.push(p);
  return p;
}

// Kwitansi per pembayaran: nomor berurutan per tahun, format KW-0001/ECB/XII/26 (ECB = kode toko).
const KODE_KWITANSI = 'ECB';
function nomorKwitansi(data, tanggal) {
  const tahun = tanggal.slice(0, 4), key = 'k' + tahun;
  data.seq[key] = (data.seq[key] || 0) + 1;
  return `KW-${String(data.seq[key]).padStart(4, '0')}/${KODE_KWITANSI}/${ROMAWI[Number(tanggal.slice(5, 7)) - 1]}/${tahun.slice(2)}`;
}

// Pembayaran lama (sebelum kwitansi ada) diberi nomor saat pertama kali diunduh. Mengembalikan true kalau data berubah.
function pastikanKwitansi(data, rawPay) {
  if (rawPay.kwNomor) return false;
  rawPay.kwNomor = nomorKwitansi(data, rawPay.tgl);
  return true;
}

// Data kwitansi yang dipakai PDF, Excel, dan CSV.
// "Untuk pembayaran": contoh "DP Site Visit HMTM UP (Invoice 0027/XII/2026)".
function kwitansiData(inv, pel, p, profil) {
  const isi = inv.perihal || (inv.items && inv.items.length ? inv.items.map((x) => x.nama).slice(0, 3).join(', ') + (inv.items.length > 3 ? ', dll.' : '') : '');
  return {
    nomor: p.kwNomor || '', tanggal: p.tgl, batal: !!p.batal, alasanBatal: p.alasanBatal || '',
    diterimaDari: pel ? pel.nama : '', jumlah: p.jumlah, metode: p.metode || '',
    terbilang: terbilang(p.jumlah).replace(/ Rupiah$/, '').toUpperCase() + ' RUPIAH',
    untuk: `${p.label}${isi ? ' ' + isi : ''} (Invoice ${inv.nomor})`,
    invoiceNomor: inv.nomor, profil,
  };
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
  const rows = [[b(`Daftar Invoice ${from} s.d. ${to}`)], [], [h('Nomor'), h('Tanggal'), h('Pelanggan'), h('Perihal'), h('Jenis'), h('Tgl Ambil/Acara'), h('Jatuh Tempo'), h('Subtotal'), h('Pajak'), h('Total Tagihan'), h('Dibayar'), h('Sisa'), h('Status')]];
  for (const i of list) rows.push([i.nomor, i.tanggal, pel(i.pelangganId), i.perihal || '', JENIS[i.jenis], i.tanggalAcara, i.jatuhTempo, i.subtotal, i.pajak ? (i.pajak.mode === 'potong' ? -i.pajakRp : i.pajakRp) : 0, i.total, i.dibayar, i.batal ? 0 : i.sisa, ST[i.status] + (i.telat ? ' (lewat jatuh tempo)' : '')]);
  const aktif = list.filter((i) => !i.batal);
  rows.push([tot('Total'), '', '', '', '', '', '', '', '', tot(aktif.reduce((s, i) => s + i.total, 0)), tot(aktif.reduce((s, i) => s + i.dibayar, 0)), tot(aktif.reduce((s, i) => s + i.sisa, 0)), '']);

  const pay = [[b('Pembayaran Invoice')], [], [h('Tanggal'), h('Nomor'), h('Pelanggan'), h('Keterangan'), h('Metode'), h('Jumlah'), h('Status')]];
  for (const i of list) for (const p of i.pembayaran) pay.push([p.tgl, i.nomor, pel(i.pelangganId), p.label, p.metode, p.jumlah, p.batal ? 'Dibatalkan' : 'Masuk']);

  const item = [[b('Rincian Item')], [], [h('Nomor'), h('Tanggal'), h('Uraian'), h('Jumlah'), h('Satuan'), h('Harga'), h('Total')]];
  for (const i of list) for (const it of i.items) item.push([i.nomor, it.tanggal || '', it.nama, it.qty, it.satuan || '', Math.round(it.harga * 100) / 100, it.jumlah ?? rupiah(it.qty * it.harga)]);
  return [{ name: 'Invoice', rows }, { name: 'Pembayaran', rows: pay }, { name: 'Item', rows: item }];
}

module.exports = { JENIS, PAJAK, ROMAWI, KODE_KWITANSI, nomorKwitansi, pastikanKwitansi, kwitansiData, emptyData, nomorTerakhir, bacaPajak, simpanProfil, simpanPelanggan, setAktifPelanggan, hitungTotal, ringkas, simpanInvoice, bayar, batalBayar, batalInvoice, tabelExport };
