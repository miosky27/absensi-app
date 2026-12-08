const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const inv = require('../lib/invoice');
const keu = require('../lib/keuangan');
const dok = require('../lib/invoice-dok');
const { encode, bacaPng } = require('../lib/pdf-mini');

const LOGO = fs.readFileSync(path.join(__dirname, '..', 'public', 'logo.png'));
function contoh(jumlahItem = 2) {
  const data = inv.emptyData(), kd = keu.emptyData();
  kd.akun.push({ id: 'b', nama: 'BCA', saldoAwal: 0 });
  Object.assign(data.profil, { bank: 'BCA', noRek: '3030870491', atasNama: 'ERLY PURWANINGSIH' });
  inv.simpanProfil(data, Object.assign({}, data.profil, { nomorTerakhir: 26 }), '2026');
  const pel = inv.simpanPelanggan(data, { nama: 'IDTC - PDSI Kaplongan', jenis: 'korporat' });
  const items = Array.from({ length: jumlahItem }, (_, k) => ({ tanggal: '2026-11-30', nama: k % 2 ? 'Snack Box - Siang' : 'Snack Box - Pagi', qty: 30, satuan: 'Kotak', harga: 10200 }));
  const a = inv.simpanInvoice(data, kd, { pelangganId: pel.id, jenis: 'korporat', perihal: 'Site Visit HMTM UP', tanggal: '2026-12-05', items, pajak: { jenis: 'pph21', grossUp: true } });
  return { data, kd, pel, r: inv.ringkas(a, kd, '2026-12-08') };
}
// Ambil semua isi content stream PDF (di-inflate) sebagai teks.
function isiPdf(buf) {
  const s = buf.toString('latin1'); const out = [];
  const re = /\/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/g; let m;
  while ((m = re.exec(s))) { try { out.push(zlib.inflateSync(buf.subarray(m.index + m[0].length, m.index + m[0].length + Number(m[1]))).toString('latin1')); } catch { /* gambar */ } }
  return out.join('\n');
}
const ada = (isi, teks) => isi.includes('<' + encode(teks).toString('hex') + '>');

test('PDF invoice: struktur valid, berisi nomor, angka, terbilang, dan info bank', () => {
  const { data, pel, r } = contoh();
  const pdf = dok.invoicePdf(r, pel, data.profil, LOGO);
  assert.equal(pdf.subarray(0, 8).toString(), '%PDF-1.4');
  assert.ok(pdf.toString('latin1').trimEnd().endsWith('%%EOF'));
  assert.match(pdf.toString('latin1'), /\/Count 1 >>/);
  assert.match(pdf.toString('latin1'), /\/SMask \d+ 0 R/); // logo PNG dengan transparansi
  const isi = isiPdf(pdf);
  for (const t of ['0027/XII/2026', 'IDTC - PDSI Kaplongan', 'Site Visit HMTM UP', '5 Desember 2026', '10.461,54', '313.846', '627.692', '-15.692', 'Rp 612.000', 'Enam Ratus Dua Belas Ribu Rupiah', '3030870491', 'ERLY PURWANINGSIH', 'Hormat kami,']) {
    assert.ok(ada(isi, t), 'PDF harus memuat: ' + t);
  }
});

test('PDF invoice panjang berlanjut ke halaman 2 dengan nomor halaman', () => {
  const { data, pel, r } = contoh(40);
  const pdf = dok.invoicePdf(r, pel, data.profil, null);
  assert.match(pdf.toString('latin1'), /\/Count 2 >>/);
  assert.ok(ada(isiPdf(pdf), '0027/XII/2026 · Halaman 2 dari 2'));
});

test('PNG logo terbaca (RGBA) untuk PDF', () => {
  const g = bacaPng(LOGO);
  assert.equal(g.w, 473); assert.equal(g.h, 305); assert.ok(g.alpha);
});

test('Excel invoice: zip berisi sheet, logo, angka sebagai angka', () => {
  const { data, pel, r } = contoh();
  const x = dok.invoiceXlsx(r, pel, data.profil, LOGO);
  assert.equal(x.readUInt32LE(0), 0x04034b50);
  const s = x.toString('latin1');
  for (const nama of ['xl/worksheets/sheet1.xml', 'xl/styles.xml', 'xl/media/logo.png', 'xl/drawings/drawing1.xml']) assert.ok(s.includes(nama), nama);
  assert.ok(s.includes('0027/XII/2026'));
  assert.ok(s.includes('<v>313846</v>') && s.includes('<v>612000</v>') && s.includes('<v>-15692</v>'));
  assert.ok(s.includes('Enam Ratus Dua Belas Ribu Rupiah'));
});

test('CSV invoice dan nama file aman', () => {
  const { data, pel, r } = contoh();
  const csv = dok.invoiceCsv(r, pel, data.profil);
  assert.ok(csv.startsWith('﻿'));
  assert.ok(csv.includes('"Snack Box - Pagi","30","Kotak","10461.54","313846"'));
  assert.ok(csv.includes('"Total tagihan","612000"'));
  assert.equal(dok.namaFile(r, pel), 'Invoice 0027-XII-2026 IDTC - PDSI Kaplongan');
  assert.equal(dok.namaFile({ nomor: '0001/I/2027' }, { nama: "Bu Erly's <Cake> & Co" }), 'Invoice 0001-I-2027 Bu Erly s Cake Co');
});

test('PDF daftar invoice', () => {
  const { data, kd, pel } = contoh();
  const list = data.invoice.map((i) => inv.ringkas(i, kd, '2026-12-08'));
  const pdf = dok.daftarPdf(list, () => pel.nama, '2026-12-01', '2026-12-31', data.profil, LOGO);
  const isi = isiPdf(pdf);
  assert.ok(ada(isi, 'DAFTAR INVOICE'));
  assert.ok(ada(isi, '0027/XII/2026'));
});
