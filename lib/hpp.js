// Modul HPP (Harga Pokok Produksi): bahan baku, resep per produk, dan kalkulasi HPP.
// Data disimpan di satu file (data/hpp.json): { bahan: [], produk: [] }.
//
// Rumus HPP per produk (standar food costing, lihat referensi di bawah):
//   1. Biaya bahan baku mentah = jumlah takaran tiap bahan di resep x harga per satuan bahan.
//   2. Buffer/susut (%) menutupi bahan yang kebuang/gagal/menyusut saat diolah (adonan gagal,
//      sisa potongan, dll). Dihitung pakai konsep "yield %" standar F&B, BUKAN sekadar dikali
//      (1 + buffer%): biaya bahan setelah buffer = biaya bahan mentah / (1 - buffer% / 100).
//      Ini karena buffer% merepresentasikan bahan yang hilang dari total yang dibeli/dipakai,
//      jadi pembaginya adalah bagian yang benar-benar jadi produk (yield), bukan pengali dari
//      biaya awal.
//   3. Biaya lain per unit (kemasan, label, dll) ditambahkan langsung per unit (tidak kena buffer).
//   4. HPP per unit = (biaya bahan setelah buffer / jumlah unit hasil resep) + biaya lain per unit.
//   5. Saran harga jual = HPP per unit dengan markup %, dan food cost % = HPP / harga jual x 100
//      (acuan umum industri F&B: food cost ideal berkisar 25-35%, tapi beda tiap jenis produk).

function emptyData() { return { bahan: [], produk: [] }; }
function newId() { return Date.now() + '_' + Math.random().toString(36).slice(2, 8); }
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }

const bahanAktif = (data) => data.bahan.filter((b) => b.aktif !== false);
const produkAktif = (data) => data.produk.filter((p) => p.aktif !== false);

function buatBahan(data, body) {
  const err = (m) => { const e = new Error(m); e.status = 400; throw e; };
  const nama = String(body.nama || '').trim().slice(0, 80);
  if (!nama) err('Nama bahan wajib diisi.');
  const satuan = String(body.satuan || '').trim().slice(0, 20);
  if (!satuan) err('Satuan wajib diisi (misal: gram, ml, pcs).');
  const harga = Number(body.harga);
  if (!(harga >= 0)) err('Harga per satuan tidak valid.');

  let b = body.id ? data.bahan.find((x) => x.id === body.id) : null;
  if (body.id && !b) err('Bahan tidak ditemukan.');
  if (b) {
    Object.assign(b, { nama, satuan, harga: round2(harga), diubah: new Date().toISOString() });
  } else {
    b = { id: newId(), nama, satuan, harga: round2(harga), aktif: true, dibuat: new Date().toISOString() };
    data.bahan.push(b);
  }
  return b;
}

function setAktifBahan(data, id, aktif) {
  const b = data.bahan.find((x) => x.id === id);
  if (!b) { const e = new Error('Bahan tidak ditemukan.'); e.status = 404; throw e; }
  b.aktif = !!aktif;
  return b;
}

function buatProduk(data, body) {
  const err = (m) => { const e = new Error(m); e.status = 400; throw e; };
  const nama = String(body.nama || '').trim().slice(0, 80);
  if (!nama) err('Nama produk wajib diisi.');
  const porsiHasil = Number(body.porsiHasil);
  if (!(porsiHasil > 0)) err('Jumlah unit/porsi hasil resep harus lebih dari 0.');
  const bufferPersen = Math.min(95, Math.max(0, Number(body.bufferPersen) || 0));

  const resepInput = Array.isArray(body.resep) ? body.resep : [];
  if (resepInput.length === 0) err('Resep minimal harus ada 1 bahan.');
  const resep = resepInput.map((r) => {
    const bahan = data.bahan.find((x) => x.id === r.bahanId);
    if (!bahan) err('Ada bahan di resep yang tidak ditemukan.');
    const jumlah = Number(r.jumlah);
    if (!(jumlah > 0)) err(`Takaran "${bahan.nama}" harus lebih dari 0.`);
    return { bahanId: r.bahanId, jumlah };
  });

  const biayaLainInput = Array.isArray(body.biayaLain) ? body.biayaLain : [];
  const biayaLain = biayaLainInput
    .map((x) => ({ nama: String(x.nama || '').trim().slice(0, 60), jumlah: round2(Number(x.jumlah) || 0) }))
    .filter((x) => x.nama);

  let p = body.id ? data.produk.find((x) => x.id === body.id) : null;
  if (body.id && !p) err('Produk tidak ditemukan.');
  if (p) {
    Object.assign(p, { nama, porsiHasil, bufferPersen, resep, biayaLain, diubah: new Date().toISOString() });
  } else {
    p = { id: newId(), nama, porsiHasil, bufferPersen, resep, biayaLain, aktif: true, dibuat: new Date().toISOString() };
    data.produk.push(p);
  }
  return p;
}

function setAktifProduk(data, id, aktif) {
  const p = data.produk.find((x) => x.id === id);
  if (!p) { const e = new Error('Produk tidak ditemukan.'); e.status = 404; throw e; }
  p.aktif = !!aktif;
  return p;
}

// Rincian HPP satu produk: lihat catatan rumus di bagian atas file.
function hitungHpp(data, produk) {
  const bahanRows = produk.resep.map((r) => {
    const b = data.bahan.find((x) => x.id === r.bahanId);
    const hargaSatuan = b ? b.harga : 0;
    const subtotal = round2(r.jumlah * hargaSatuan);
    return {
      bahanId: r.bahanId, nama: b ? b.nama : '(bahan sudah dihapus)', satuan: b ? b.satuan : '',
      jumlah: r.jumlah, hargaSatuan, subtotal,
    };
  });
  const totalBahanMentah = round2(bahanRows.reduce((s, r) => s + r.subtotal, 0));
  const bufferPersen = Math.min(95, Math.max(0, Number(produk.bufferPersen) || 0));
  const yieldFactor = 1 - bufferPersen / 100;
  const totalBahanSetelahBuffer = round2(yieldFactor > 0 ? totalBahanMentah / yieldFactor : totalBahanMentah);
  const biayaBufferRupiah = round2(totalBahanSetelahBuffer - totalBahanMentah);

  const biayaLain = produk.biayaLain || [];
  const totalBiayaLainPerUnit = round2(biayaLain.reduce((s, x) => s + (x.jumlah || 0), 0));
  const porsiHasil = Math.max(1, Number(produk.porsiHasil) || 1);
  const bahanPerUnit = round2(totalBahanSetelahBuffer / porsiHasil);
  const hppPerUnit = round2(bahanPerUnit + totalBiayaLainPerUnit);
  const hppPerBatch = round2(hppPerUnit * porsiHasil);

  return {
    produkId: produk.id, nama: produk.nama, porsiHasil, bufferPersen,
    bahanRows, totalBahanMentah, totalBahanSetelahBuffer, biayaBufferRupiah,
    biayaLain, totalBiayaLainPerUnit,
    bahanPerUnit, hppPerUnit, hppPerBatch,
  };
}

// Saran harga jual dari markup % di atas HPP, plus food cost % hasilnya (acuan: idealnya
// 25-35% tergantung jenis produk - semakin kecil food cost %, semakin besar margin kotor).
function saranHarga(hppPerUnit, markupPersen) {
  const markup = Math.max(0, Number(markupPersen) || 0);
  const hargaJual = Math.round(hppPerUnit * (1 + markup / 100));
  const foodCostPersen = hargaJual > 0 ? round1((hppPerUnit / hargaJual) * 100) : 0;
  return { hargaJual, markupPersen: markup, foodCostPersen, untungRupiah: Math.round(hargaJual - hppPerUnit) };
}

// ---- Export (Excel & CSV) ----
function tabelExport(data, gaya) {
  const b = (v) => ({ v, s: gaya.bold });
  const h = (v) => ({ v, s: gaya.header });
  const tot = (v) => ({ v, s: gaya.total });

  const bh = [[b('Daftar Bahan Baku')], [], [h('Nama'), h('Satuan'), h('Harga per Satuan'), h('Status')]];
  data.bahan.forEach((x) => bh.push([x.nama, x.satuan, x.harga, x.aktif === false ? 'Nonaktif' : 'Aktif']));
  if (data.bahan.length === 0) bh.push(['Belum ada bahan baku.']);

  const hp = [[b('Ringkasan HPP per Produk')], [], [h('Produk'), h('Unit Hasil'), h('Buffer/Susut %'), h('HPP per Unit'), h('Saran Harga (markup 40%)'), h('Food Cost %')]];
  produkAktif(data).forEach((p) => {
    const r = hitungHpp(data, p);
    const s = saranHarga(r.hppPerUnit, 40);
    hp.push([p.nama, r.porsiHasil, r.bufferPersen, r.hppPerUnit, s.hargaJual, s.foodCostPersen]);
  });
  if (produkAktif(data).length === 0) hp.push(['Belum ada produk.']);

  const detail = [[b('Rincian Resep & HPP per Produk')], []];
  produkAktif(data).forEach((p) => {
    const r = hitungHpp(data, p);
    detail.push([b(p.nama)], [h('Bahan'), h('Takaran'), h('Satuan'), h('Harga Satuan'), h('Subtotal')]);
    r.bahanRows.forEach((x) => detail.push([x.nama, x.jumlah, x.satuan, x.hargaSatuan, x.subtotal]));
    detail.push(['Total biaya bahan (mentah)', '', '', '', r.totalBahanMentah]);
    detail.push([`Buffer/susut (${r.bufferPersen}%)`, '', '', '', r.biayaBufferRupiah]);
    detail.push(['Total biaya bahan (setelah buffer)', '', '', '', r.totalBahanSetelahBuffer]);
    r.biayaLain.forEach((x) => detail.push([x.nama + ' (per unit)', '', '', '', x.jumlah]));
    detail.push([tot('HPP per unit'), '', '', '', tot(r.hppPerUnit)]);
    detail.push([tot('HPP per batch (' + r.porsiHasil + ' unit)'), '', '', '', tot(r.hppPerBatch)]);
    detail.push([]);
  });

  return [
    { name: 'Bahan Baku', rows: bh },
    { name: 'Ringkasan HPP', rows: hp },
    { name: 'Rincian Resep', rows: detail },
  ];
}

function keCsv(sheets) {
  const sel = (c) => { const v = c !== null && typeof c === 'object' ? c.v : c; return '"' + String(v ?? '').replace(/"/g, '""') + '"'; };
  return '﻿' + sheets.map((s) => s.rows.map((row) => row.map(sel).join(',')).join('\r\n')).join('\r\n\r\n');
}

module.exports = {
  emptyData, newId, bahanAktif, produkAktif,
  buatBahan, setAktifBahan, buatProduk, setAktifProduk,
  hitungHpp, saranHarga, tabelExport, keCsv,
};
