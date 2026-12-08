const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const invoice = require('../lib/invoice');
const kw = require('../lib/kwitansi');

const LOGO = fs.readFileSync(path.join(__dirname, '..', 'public', 'logo.png'));
const profil = () => Object.assign(invoice.emptyData().profil, { alamat: 'Jl. Contoh 1', telp: '0812', penandatangan: 'Erly' });

test('nomor kwitansi berurutan per tahun dengan kode ECB, terpisah dari nomor invoice', () => {
  const data = invoice.emptyData();
  data.seq.t2026 = 26; // nomor invoice tidak ikut terpakai
  assert.equal(invoice.nomorKwitansi(data, '2026-12-08'), 'KW-0001/ECB/XII/26');
  assert.equal(invoice.nomorKwitansi(data, '2026-12-09'), 'KW-0002/ECB/XII/26');
  assert.equal(invoice.nomorKwitansi(data, '2027-01-02'), 'KW-0001/ECB/I/27');
  assert.equal(data.seq.t2026, 26);
});

test('pembayaran lama diberi nomor kwitansi sekali saja', () => {
  const data = invoice.emptyData();
  const p = { id: 'a', tgl: '2026-06-29', jumlah: 1000000, label: 'DP' };
  assert.equal(invoice.pastikanKwitansi(data, p), true);
  assert.equal(p.kwNomor, 'KW-0001/ECB/VI/26');
  assert.equal(invoice.pastikanKwitansi(data, p), false);
  assert.equal(p.kwNomor, 'KW-0001/ECB/VI/26');
});

test('data kwitansi: terbilang huruf besar, untuk pembayaran memuat perihal dan nomor invoice', () => {
  const k = invoice.kwitansiData(
    { nomor: '0027/XII/2026', perihal: 'Site Visit HMTM UP', items: [] },
    { nama: 'IDTC - PDSI Kaplongan' },
    { kwNomor: 'KW-0001/ECB/XII/26', tgl: '2026-12-08', jumlah: 612000, label: 'Pelunasan', metode: 'Transfer' },
    profil()
  );
  assert.equal(k.terbilang, 'ENAM RATUS DUA BELAS RIBU RUPIAH');
  assert.equal(k.untuk, 'Pelunasan Site Visit HMTM UP (Invoice 0027/XII/2026)');
  assert.equal(k.profil.kota, 'Indramayu');
  // Tanpa perihal: pakai nama item.
  const k2 = invoice.kwitansiData({ nomor: '0001/XII/2026', perihal: '', items: [{ nama: 'Kue ulang tahun' }] }, { nama: 'Bu Sinta' }, { tgl: '2026-12-08', jumlah: 1, label: 'DP' }, profil());
  assert.equal(k2.untuk, 'DP Kue ulang tahun (Invoice 0001/XII/2026)');
});

test('kota bisa diubah di profil dan kosong kembali ke Indramayu', () => {
  const data = invoice.emptyData();
  invoice.simpanProfil(data, { nama: "Erly's", kota: 'Cirebon' });
  assert.equal(data.profil.kota, 'Cirebon');
  invoice.simpanProfil(data, { nama: "Erly's", kota: '' });
  assert.equal(data.profil.kota, 'Indramayu');
});

test('nama file kwitansi aman dan tidak memuat garis miring', () => {
  const nama = kw.namaFile({ nomor: 'KW-0001/ECB/XII/26', diterimaDari: 'PT Tes & Co' });
  assert.ok(!/[\/&]/.test(nama));
  assert.equal(nama, 'Kwitansi KW-0001-ECB-XII-26 PT Tes Co');
});

test('PDF kwitansi berukuran A5 mendatar, dengan watermark transparan; Excel dan CSV terbentuk', () => {
  const k = invoice.kwitansiData(
    { nomor: '0001/XII/2026', perihal: 'Snack', items: [] }, { nama: 'PT Tes' },
    { kwNomor: 'KW-0001/ECB/XII/26', tgl: '2026-12-08', jumlah: 500000, label: 'Lunas', metode: 'QRIS', batal: true, alasanBatal: 'salah input' },
    profil()
  );
  const pdf = kw.kwitansiPdf(k, LOGO);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const teks = pdf.toString('latin1');
  assert.match(teks, /\/MediaBox \[0 0 595\.28 419\.53\]/);
  assert.match(teks, /\/ExtGState/);
  assert.equal(kw.kwitansiPdf(k, null).subarray(0, 5).toString(), '%PDF-'); // tanpa logo tetap jadi

  const xlsx = kw.kwitansiXlsx(k, LOGO);
  assert.equal(xlsx.subarray(0, 2).toString(), 'PK');
  assert.ok(xlsx.includes(Buffer.from('xl/media/logo.png')));

  const csv = kw.kwitansiCsv(k);
  assert.match(csv, /Kwitansi,KW-0001\/ECB\/XII\/26/);
  assert.match(csv, /Jumlah \(Rp\),500000/);
  assert.match(csv, /Status,Dibatalkan: salah input/);
});
