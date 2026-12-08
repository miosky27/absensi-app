// Tanda tangan invoice/kwitansi: validasi PNG, fallback kwitansi ke invoice, dan tampil di dokumen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ttd = require('../lib/ttd');
const invoice = require('../lib/invoice');
const kw = require('../lib/kwitansi');
const dok = require('../lib/invoice-dok');

const { pngContoh } = require('./helpers/png');
const dataUrl = (b) => 'data:image/png;base64,' + b.toString('base64');

test('simpan, baca, dan hapus tanda tangan; kwitansi memakai milik invoice kalau belum punya', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttd-'));
  const a = pngContoh(60, 20), b = pngContoh(80, 30);
  assert.equal(ttd.ttdUntuk(dir, 'invoice'), null);
  ttd.simpanTtd(dir, 'invoice', dataUrl(a));
  assert.deepEqual(ttd.ttdUntuk(dir, 'invoice'), a);
  assert.deepEqual(ttd.ttdUntuk(dir, 'kwitansi'), a); // jatuh ke invoice
  assert.equal(ttd.ttdDataUrl(dir).kwitansi, '');    // tapi di halaman admin tetap kosong
  ttd.simpanTtd(dir, 'kwitansi', dataUrl(b));
  assert.deepEqual(ttd.ttdUntuk(dir, 'kwitansi'), b);
  ttd.hapusTtd(dir, 'kwitansi');
  assert.deepEqual(ttd.ttdUntuk(dir, 'kwitansi'), a);
  ttd.hapusTtd(dir, 'invoice');
  assert.equal(ttd.ttdUntuk(dir, 'kwitansi'), null);
});

test('tanda tangan ditolak kalau bukan PNG, rusak, terlalu besar, atau jenis tidak dikenal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttd-'));
  assert.throws(() => ttd.simpanTtd(dir, 'invoice', 'data:image/jpeg;base64,AAAA'), /PNG/);
  assert.throws(() => ttd.simpanTtd(dir, 'invoice', dataUrl(Buffer.from('bukan png'))), /tidak didukung/);
  assert.throws(() => ttd.simpanTtd(dir, 'invoice', dataUrl(Buffer.alloc(301 * 1024))), /terlalu besar/);
  assert.throws(() => ttd.simpanTtd(dir, 'nota', dataUrl(pngContoh())), /tidak dikenal/);
});

test('tanda tangan dan nama kwitansi masuk ke dokumen', () => {
  const t = pngContoh();
  const P = Object.assign(invoice.emptyData().profil, { penandatangan: 'Erly Purwaningsih', penandatanganKw: 'Admin Toko' });
  const k = invoice.kwitansiData({ nomor: '0001/XII/2026', perihal: 'Snack', items: [] }, { nama: 'PT Tes' }, { kwNomor: 'KW-0001/ECB/XII/26', tgl: '2026-12-08', jumlah: 1000, label: 'Lunas' }, P);
  const jumlahGambar = (pdf) => (pdf.toString('latin1').match(/\/Subtype \/Image/g) || []).length;
  assert.equal(jumlahGambar(kw.kwitansiPdf(k, null, t)), 2); // gambar + SMask (alpha)
  assert.equal(jumlahGambar(kw.kwitansiPdf(k, null, null)), 0);
  const xlsx = kw.kwitansiXlsx(k, null, t);
  assert.ok(xlsx.includes(Buffer.from('xl/media/gambar1.png')));
  assert.ok(xlsx.includes(Buffer.from('Admin Toko')));
  // Nama kwitansi kosong: pakai nama invoice.
  const k2 = Object.assign({}, k, { profil: Object.assign({}, P, { penandatanganKw: '' }) });
  assert.ok(kw.kwitansiXlsx(k2, null, null).includes(Buffer.from('Erly Purwaningsih')));

  const inv = { nomor: '0001/XII/2026', tanggal: '2026-12-08', items: [{ nama: 'Kue', qty: 1, harga: 1000 }], subtotal: 1000, diskon: 0, ongkir: 0, total: 1000, pembayaran: [], status: 'belum', jenis: 'pre-order' };
  assert.equal(jumlahGambar(dok.invoicePdf(inv, { nama: 'PT' }, P, null, t)), 2);
  assert.ok(dok.invoiceXlsx(inv, { nama: 'PT' }, P, null, t).includes(Buffer.from('xl/media/gambar1.png')));
});

