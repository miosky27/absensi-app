const { test } = require('node:test');
const assert = require('node:assert/strict');
const inv = require('../lib/invoice');
const keu = require('../lib/keuangan');

function siap() {
  const data = inv.emptyData();
  const kd = keu.emptyData();
  kd.akun.push({ id: 'kas', nama: 'Kas Tunai', saldoAwal: 0 }, { id: 'bank', nama: 'Bank', saldoAwal: 0 });
  const pel = inv.simpanPelanggan(data, { nama: 'PT Maju Jaya', jenis: 'korporat', telp: '0811' });
  return { data, kd, pel };
}
const dasar = (pelId, extra) => Object.assign({
  pelangganId: pelId, jenis: 'korporat', tanggal: '2026-12-08', jatuhTempo: '2026-12-15', tanggalAcara: '2026-12-20',
  items: [{ nama: 'Snack box A', qty: 100, harga: 15000 }, { nama: 'Tumpeng mini', qty: 2, harga: 250000 }],
  diskon: 100000, ongkir: 50000,
}, extra);

test('pelanggan: nama wajib, jenis default perorangan, edit tidak menambah data', () => {
  const data = inv.emptyData();
  assert.throws(() => inv.simpanPelanggan(data, { nama: ' ' }), /Nama pelanggan/);
  const p = inv.simpanPelanggan(data, { nama: 'Bu Ratna' });
  assert.equal(p.jenis, 'perorangan');
  inv.simpanPelanggan(data, { id: p.id, nama: 'Ibu Ratna', jenis: 'perorangan' });
  assert.equal(data.pelanggan.length, 1);
  assert.equal(data.pelanggan[0].nama, 'Ibu Ratna');
});

test('invoice: total = subtotal - diskon + ongkir, nomor urut per bulan', () => {
  const { data, kd, pel } = siap();
  const a = inv.simpanInvoice(data, kd, dasar(pel.id));
  assert.equal(a.subtotal, 2000000);
  assert.equal(a.total, 1950000);
  assert.equal(a.nomor, '0001/XII/2026');
  const b = inv.simpanInvoice(data, kd, dasar(pel.id));
  assert.equal(b.nomor, '0002/XII/2026');
  const c = inv.simpanInvoice(data, kd, dasar(pel.id, { tanggal: '2027-01-02', jatuhTempo: '' }));
  assert.equal(c.nomor, '0001/I/2027');
});

test('invoice: validasi item, diskon, tanggal', () => {
  const { data, kd, pel } = siap();
  assert.throws(() => inv.simpanInvoice(data, kd, dasar(pel.id, { items: [] })), /minimal berisi 1 item/);
  assert.throws(() => inv.simpanInvoice(data, kd, dasar(pel.id, { items: [{ nama: 'X', qty: 0, harga: 1 }] })), /harus lebih dari 0/);
  assert.throws(() => inv.simpanInvoice(data, kd, dasar(pel.id, { items: [{ nama: 'X', qty: 1, harga: 1, tanggal: '30/11' }] })), /Tanggal/);
  assert.throws(() => inv.simpanInvoice(data, kd, dasar(pel.id, { diskon: 9999999 })), /melebihi subtotal/);
  assert.throws(() => inv.simpanInvoice(data, kd, dasar(pel.id, { jatuhTempo: '2026-12-01' })), /Jatuh tempo/);
  assert.throws(() => inv.simpanInvoice(data, kd, dasar('tidak-ada')), /Pilih pelanggan/);
});

test('pembayaran: DP lalu pelunasan otomatis jadi transaksi masuk Keuangan dengan kategori sesuai jenis', () => {
  const { data, kd, pel } = siap();
  const a = inv.simpanInvoice(data, kd, dasar(pel.id));
  const p1 = inv.bayar(data, kd, a.id, { tgl: '2026-12-08', jumlah: 500000, metode: 'Transfer', akun: 'bank' });
  assert.equal(p1.label, 'DP');
  assert.throws(() => inv.bayar(data, kd, a.id, { tgl: '2026-12-09', jumlah: 2000000, metode: 'Tunai', akun: 'kas' }), /melebihi sisa/);
  const p2 = inv.bayar(data, kd, a.id, { tgl: '2026-12-20', jumlah: 1450000, metode: 'Tunai', akun: 'kas' });
  assert.equal(p2.label, 'Pelunasan');
  const r = inv.ringkas(a, kd, '2026-12-21');
  assert.equal(r.status, 'lunas');
  assert.equal(r.sisa, 0);
  assert.equal(kd.trx.length, 2);
  assert.deepEqual(kd.trx.map(t=>t.kategori),['Uang muka (DP)','Pelunasan piutang']);
  assert.ok(kd.trx.every(t=>t.jenis==='masuk'&&t.ref.tipe==='invoice'));
  assert.equal(keu.saldoAkun(kd, 'bank'), 500000);
  assert.equal(keu.saldoAkun(kd, 'kas'), 1450000);
  // Masuk laporan laba rugi sebagai penjualan.
  const lap = keu.laporan(kd, '2026-12-01', '2026-12-31');
  assert.equal(lap.totalPendapatan, 1950000);
  assert.equal(lap.penjualan.total, 1950000);
});

test('batal pembayaran (dari menu Invoice maupun dari Keuangan) mengembalikan sisa tagihan', () => {
  const { data, kd, pel } = siap();
  const a = inv.simpanInvoice(data, kd, dasar(pel.id, { jenis: 'pre-order' }));
  const p1 = inv.bayar(data, kd, a.id, { tgl: '2026-12-08', jumlah: 500000, metode: 'QRIS', akun: 'bank' });
  assert.equal(kd.trx[0].kategori, 'Uang muka (DP)');
  assert.throws(() => inv.batalBayar(data, kd, a.id, p1.id, ''), /alasan/);
  inv.batalBayar(data, kd, a.id, p1.id, 'salah nominal');
  let r = inv.ringkas(a, kd);
  assert.equal(r.dibayar, 0);
  assert.equal(r.status, 'belum');
  assert.equal(r.pembayaran[0].batal, true);
  assert.equal(keu.saldoAkun(kd, 'bank'), 0);
  // Dibatalkan langsung dari Keuangan (format yang sama dengan endpoint batal Keuangan).
  inv.bayar(data, kd, a.id, { tgl: '2026-12-09', jumlah: 300000, metode: 'Tunai', akun: 'kas' });
  Object.assign(kd.trx[1], { batal: true, alasanBatal: 'dobel' });
  r = inv.ringkas(a, kd);
  assert.equal(r.dibayar, 0);
});

test('edit & batal invoice dijaga terhadap pembayaran yang sudah masuk', () => {
  const { data, kd, pel } = siap();
  const a = inv.simpanInvoice(data, kd, dasar(pel.id));
  inv.bayar(data, kd, a.id, { tgl: '2026-12-08', jumlah: 1000000, metode: 'Tunai', akun: 'kas' });
  assert.throws(() => inv.simpanInvoice(data, kd, dasar(pel.id, { id: a.id, items: [{ nama: 'Kecil', qty: 1, harga: 1000 }], diskon: 0, ongkir: 0 })), /lebih kecil dari yang sudah dibayar/);
  assert.throws(() => inv.batalInvoice(data, kd, a.id, 'acara batal'), /pembayaran aktif/);
  const b = inv.simpanInvoice(data, kd, dasar(pel.id));
  inv.batalInvoice(data, kd, b.id, 'acara batal');
  assert.equal(inv.ringkas(b, kd).status, 'batal');
  assert.throws(() => inv.bayar(data, kd, b.id, { tgl: '2026-12-08', jumlah: 1, metode: 'Tunai', akun: 'kas' }), /dibatalkan/);
});

test('status telat jatuh tempo dan export', () => {
  const { data, kd, pel } = siap();
  const a = inv.simpanInvoice(data, kd, dasar(pel.id));
  assert.equal(inv.ringkas(a, kd, '2026-12-16').telat, true);
  assert.equal(inv.ringkas(a, kd, '2026-12-15').telat, false);
  const sheets = inv.tabelExport(data, kd, '2026-12-01', '2026-12-31', { bold: 1, header: 2, total: 3 }, '2026-12-16');
  assert.equal(sheets.length, 3);
  const csv = keu.keCsv(sheets);
  assert.ok(csv.includes('0001/XII/2026'));
  assert.ok(csv.includes('lewat jatuh tempo'));
});

test('format invoice Erly\'s: lanjut dari nomor terakhir, gross-up PPh 21 pas Rp612.000, terbilang', () => {
  const { data, kd, pel } = siap();
  inv.simpanProfil(data, { nama: "Erly's Cake & Bakery", nomorTerakhir: 26 }, '2026');
  const a = inv.simpanInvoice(data, kd, {
    pelangganId: pel.id, jenis: 'korporat', perihal: 'Site Visit HMTM UP', tanggal: '2026-12-05',
    items: [{ tanggal: '2026-11-30', nama: 'Snack Box - Pagi', qty: 30, satuan: 'Kotak', harga: 10200 },
      { tanggal: '2026-11-30', nama: 'Snack Box - Siang', qty: 30, satuan: 'Kotak', harga: 10200 }],
    pajak: { jenis: 'pph21', grossUp: true },
  });
  // Sama persis dengan invoice Excel 0026/XII/2026: harga 10.461, total 313.846, subtotal 627.692, PPh 21 -15.692.
  assert.equal(a.nomor, '0027/XII/2026');
  assert.ok(Math.abs(a.items[0].harga - 10461.54) < 0.01);
  assert.equal(a.items[0].jumlah, 313846);
  assert.equal(a.subtotal, 627692);
  assert.equal(a.pajakRp, 15692);
  assert.equal(a.total, 612000);
  assert.equal(a.perihal, 'Site Visit HMTM UP');
  assert.equal(require('../lib/terbilang').terbilang(a.total), 'Enam Ratus Dua Belas Ribu Rupiah');
  // Nomor terakhir tidak boleh mundur di bawah nomor yang sudah dipakai.
  assert.throws(() => inv.simpanProfil(data, { nomorTerakhir: 10 }, '2026'), /lebih besar/);
});

test('pajak: PPh tanpa gross-up dipotong dari harga, PPN ditambahkan', () => {
  const { data, kd, pel } = siap();
  const base = { pelangganId: pel.id, jenis: 'korporat', tanggal: '2026-12-05', items: [{ nama: 'Nasi box', qty: 10, harga: 20000 }] };
  const a = inv.simpanInvoice(data, kd, Object.assign({}, base, { pajak: { jenis: 'pph23' } }));
  assert.equal(a.pajakRp, 4000);
  assert.equal(a.total, 196000);
  const b = inv.simpanInvoice(data, kd, Object.assign({}, base, { pajak: { jenis: 'ppn' }, ongkir: 10000 }));
  assert.equal(b.pajakRp, 22000);
  assert.equal(b.total, 232000);
  assert.throws(() => inv.simpanInvoice(data, kd, Object.assign({}, base, { pajak: { jenis: 'lain', nama: 'X', persen: 80 } })), /Persen pajak/);
});

test('fungsi terbilang di admin.html sama dengan lib/terbilang.js', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'admin.html'), 'utf8');
  const m = html.match(/function terbilang\(n\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'function terbilang harus ada di admin.html');
  const fn = new Function(m[0] + '; return terbilang;')();
  const lib = require('../lib/terbilang').terbilang;
  for (const n of [0, 7, 11, 19, 100, 115, 1000, 1999, 612000, 1950000, 12345678, 1000000000]) assert.equal(fn(n), lib(n));
});
