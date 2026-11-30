const test = require('node:test');
const assert = require('node:assert');
const keu = require('../lib/keuangan');

function dataContoh() {
  const d = keu.emptyData();
  d.mulai = '2026-11-01';
  d.akun.push({ id: 'kas', nama: 'Kas Tunai', saldoAwal: 1000000 }, { id: 'bank', nama: 'Bank', saldoAwal: 0 });
  return d;
}
const sumber = {
  kasbonList: [
    { id: 'k1', employee: 'Budi', jenis: 'cicil', jumlah: 300000, tanggal: '2026-11-05', status: 'disetujui' },
    { id: 'k0', employee: 'Sari', jenis: 'potlang', jumlah: 100000, tanggal: '2026-10-20', status: 'disetujui' },
    { id: 'k2', employee: 'Ani', jenis: 'potlang', jumlah: 50000, tanggal: '2026-11-06', status: 'pending' },
  ],
  locks: [{ from: '2026-10-26', to: '2026-11-25', payroll: [
    { employee: 'Budi', gajiBersih: 2200000, potonganKasbon: 300000 },
    { employee: 'Ani', gajiBersih: 1800000, potonganKasbon: 0 },
  ] }],
};

test('saldo akun mengikuti masuk, keluar, transfer, dan mengabaikan yang dibatalkan', () => {
  const d = dataContoh();
  d.trx.push(keu.buatTransaksi(d, { jenis: 'masuk', jumlah: 500000, tgl: '2026-11-10', akun: 'kas', kategori: 'Penjualan toko', metode: 'Tunai' }, sumber));
  d.trx.push(keu.buatTransaksi(d, { jenis: 'keluar', jumlah: 200000, tgl: '2026-11-10', akun: 'kas', kategori: 'Bahan baku' }, sumber));
  d.trx.push(keu.buatTransaksi(d, { jenis: 'transfer', jumlah: 300000, tgl: '2026-11-10', akun: 'kas', akunTujuan: 'bank' }, sumber));
  const batal = keu.buatTransaksi(d, { jenis: 'keluar', jumlah: 999, tgl: '2026-11-10', akun: 'kas', kategori: 'Lain-lain' }, sumber);
  batal.batal = true; d.trx.push(batal);
  assert.strictEqual(keu.saldoAkun(d, 'kas'), 1000000);
  assert.strictEqual(keu.saldoAkun(d, 'bank'), 300000);
});

test('perlu dicatat: hanya kasbon disetujui sejak tanggal mulai dan gaji terkunci yang belum dicatat', () => {
  const d = dataContoh();
  const p = keu.itemPerluDicatat(d, sumber.kasbonList, sumber.locks);
  assert.deepStrictEqual(p.kasbon.map((k) => k.id), ['k1']);
  assert.strictEqual(p.gaji.length, 1);
  assert.strictEqual(p.gaji[0].bersih, 4000000);
  assert.strictEqual(p.gaji[0].beban, 4300000);
  d.trx.push(keu.buatTransaksi(d, { ref: { tipe: 'kasbon', id: 'k1' }, akun: 'kas', tgl: '2026-11-05' }, sumber));
  d.trx.push(keu.buatTransaksi(d, { ref: { tipe: 'gaji', id: '2026-10-26_2026-11-25' }, akun: 'kas', tgl: '2026-11-26' }, sumber));
  const p2 = keu.itemPerluDicatat(d, sumber.kasbonList, sumber.locks);
  assert.strictEqual(p2.kasbon.length + p2.gaji.length, 0);
  assert.throws(() => keu.buatTransaksi(d, { ref: { tipe: 'kasbon', id: 'k1' }, akun: 'kas', tgl: '2026-11-05' }, sumber), /sudah dicatat/);
  assert.throws(() => keu.buatTransaksi(d, { ref: { tipe: 'kasbon', id: 'k2' }, akun: 'kas', tgl: '2026-11-06' }, sumber), /belum disetujui/);
});

test('laba rugi: kasbon bukan beban, beban gaji = bersih + potongan kasbon', () => {
  const d = dataContoh();
  d.trx.push(keu.buatTransaksi(d, { jenis: 'masuk', jumlah: 6000000, tgl: '2026-11-10', akun: 'kas', kategori: 'Penjualan toko', metode: 'QRIS' }, sumber));
  d.trx.push(keu.buatTransaksi(d, { jenis: 'masuk', jumlah: 2000000, tgl: '2026-11-11', akun: 'kas', kategori: 'Modal masuk' }, sumber));
  d.trx.push(keu.buatTransaksi(d, { ref: { tipe: 'kasbon', id: 'k1' }, akun: 'kas', tgl: '2026-11-05' }, sumber));
  d.trx.push(keu.buatTransaksi(d, { ref: { tipe: 'gaji', id: '2026-10-26_2026-11-25' }, akun: 'kas', tgl: '2026-11-26' }, sumber));
  const r = keu.laporan(d, '2026-11-01', '2026-11-30');
  assert.strictEqual(r.totalPendapatan, 6000000);
  assert.strictEqual(r.totalBeban, 4300000);
  assert.strictEqual(r.labaBersih, 1700000);
  assert.strictEqual(r.kasKeluar, 4300000); // 300rb kasbon + 4jt gaji bersih
  assert.deepStrictEqual(r.penjualan.perMetode, [{ metode: 'QRIS', transaksi: 1, total: 6000000 }]);
});

test('validasi input', () => {
  const d = dataContoh();
  assert.throws(() => keu.buatTransaksi(d, { jenis: 'masuk', jumlah: 0, tgl: '2026-11-10', akun: 'kas', kategori: 'Penjualan toko' }, sumber), /lebih dari 0/);
  assert.throws(() => keu.buatTransaksi(d, { jenis: 'keluar', jumlah: 10, tgl: '2026-11-10', akun: 'x', kategori: 'Bahan baku' }, sumber), /akun/);
  assert.throws(() => keu.buatTransaksi(d, { jenis: 'keluar', jumlah: 10, tgl: '2026-11-10', akun: 'kas', kategori: 'Gaji' }, sumber), /Kategori/);
  assert.throws(() => keu.buatTransaksi(d, { jenis: 'transfer', jumlah: 10, tgl: '2026-11-10', akun: 'kas', akunTujuan: 'kas' }, sumber), /sama/);
});

test('export laporan: 4 sheet, angka tetap angka; CSV memuat semua tabel', () => {
  const d = dataContoh();
  d.trx.push(keu.buatTransaksi(d, { jenis: 'masuk', jumlah: 6000000, tgl: '2026-11-10', akun: 'kas', kategori: 'Penjualan toko', metode: 'QRIS' }, sumber));
  d.trx.push(keu.buatTransaksi(d, { ref: { tipe: 'gaji', id: '2026-10-26_2026-11-25' }, akun: 'kas', tgl: '2026-11-26' }, sumber));
  const gaya = { bold: 1, header: 2, total: 3 };
  const sheets = keu.tabelExport(d, 'laporan', '2026-11-01', '2026-11-30', {}, gaya);
  assert.deepStrictEqual(sheets.map((s) => s.name), ['Laba Rugi', 'Penjualan per Metode', 'Arus Kas', 'Transaksi']);
  const laba = sheets[0].rows.find((r) => r[0] && r[0].v === 'Laba bersih');
  assert.strictEqual(laba[1].v, 1700000);
  const csv = keu.keCsv(sheets);
  assert.match(csv, /"Laba bersih","1700000"/);
  assert.match(csv, /"QRIS","1","6000000"/);
  const tr = keu.tabelExport(d, 'transaksi', '2026-11-01', '2026-11-30', { jenis: 'masuk' }, gaya);
  assert.strictEqual(tr.length, 1);
  assert.strictEqual(tr[0].rows.filter((r) => r[1] === 'Pengeluaran').length, 0);
});
