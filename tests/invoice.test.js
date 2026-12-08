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
  assert.equal(a.nomor, 'INV/202612/0001');
  const b = inv.simpanInvoice(data, kd, dasar(pel.id));
  assert.equal(b.nomor, 'INV/202612/0002');
  const c = inv.simpanInvoice(data, kd, dasar(pel.id, { tanggal: '2027-01-02', jatuhTempo: '' }));
  assert.equal(c.nomor, 'INV/202701/0001');
});

test('invoice: validasi item, diskon, tanggal', () => {
  const { data, kd, pel } = siap();
  assert.throws(() => inv.simpanInvoice(data, kd, dasar(pel.id, { items: [] })), /minimal berisi 1 item/);
  assert.throws(() => inv.simpanInvoice(data, kd, dasar(pel.id, { items: [{ nama: 'X', qty: 0, harga: 1 }] })), /harus lebih dari 0/);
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
  assert.ok(kd.trx.every((t) => t.jenis === 'masuk' && t.kategori === 'Pesanan korporat/acara' && t.ref.tipe === 'invoice'));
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
  assert.equal(kd.trx[0].kategori, 'Pre-order');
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
  assert.ok(csv.includes('INV/202612/0001'));
  assert.ok(csv.includes('lewat jatuh tempo'));
});
