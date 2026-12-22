// Edit transaksi manual: alasan wajib, riwayat nilai lama, dan penolakan untuk transaksi otomatis/batal.
const test = require('node:test');
const assert = require('node:assert/strict');
const keu = require('../lib/keuangan');

function dataContoh() {
  const data = keu.emptyData();
  data.akun = [{ id: 'kas', nama: 'Kas Tunai' }, { id: 'bca', nama: 'BCA' }];
  data.trx = [
    { id: 't1', tgl: '2026-12-21', akun: 'kas', jenis: 'keluar', jumlah: 104500, kategori: 'Bahan baku', ket: 'gula bintang' },
    { id: 't2', tgl: '2026-12-21', akun: 'kas', jenis: 'masuk', jumlah: 50000, kategori: 'Penjualan toko', metode: 'Tunai', ket: '' },
    { id: 't3', tgl: '2026-12-21', akun: 'kas', akunTujuan: 'bca', jenis: 'transfer', jumlah: 100000, kategori: 'Transfer antar akun' },
    { id: 't4', tgl: '2026-12-21', akun: 'kas', jenis: 'masuk', jumlah: 300000, kategori: 'Pre-order', ref: { tipe: 'invoice', id: 'x' } },
  ];
  return data;
}

test('edit transaksi keluar: nilai berubah, nilai lama masuk riwayat', () => {
  const data = dataContoh();
  keu.editTransaksi(data, 't1', { tgl: '2026-12-22', akun: 'bca', jumlah: 105000, kategori: 'Bahan baku', ket: 'gula bintang 1 kg', alasan: 'salah input jumlah' });
  const t = data.trx[0];
  assert.equal(t.jumlah, 105000);
  assert.equal(t.tgl, '2026-12-22');
  assert.equal(t.akun, 'bca');
  assert.equal(t.riwayat.length, 1);
  assert.equal(t.riwayat[0].alasan, 'salah input jumlah');
  assert.equal(t.riwayat[0].dari.jumlah, 104500);
  assert.equal(t.riwayat[0].dari.akun, 'kas');
  assert.ok(t.riwayat[0].diedit);
});

test('edit transaksi masuk dan transfer', () => {
  const data = dataContoh();
  keu.editTransaksi(data, 't2', { tgl: '2026-12-21', akun: 'kas', jumlah: 60000, kategori: 'Pre-order', metode: 'QRIS', alasan: 'koreksi' });
  assert.equal(data.trx[1].metode, 'QRIS');
  assert.equal(data.trx[1].kategori, 'Pre-order');
  keu.editTransaksi(data, 't3', { tgl: '2026-12-21', akun: 'kas', akunTujuan: 'bca', jumlah: 90000, alasan: 'koreksi' });
  assert.equal(data.trx[2].jumlah, 90000);
  assert.throws(() => keu.editTransaksi(data, 't3', { tgl: '2026-12-21', akun: 'kas', akunTujuan: 'kas', jumlah: 90000, alasan: 'x' }), /sama/);
});

test('edit ditolak: tanpa alasan, transaksi otomatis, transaksi batal, dan input tidak valid', () => {
  const data = dataContoh();
  const ok = { tgl: '2026-12-21', akun: 'kas', jumlah: 1000, kategori: 'Bahan baku' };
  assert.throws(() => keu.editTransaksi(data, 't1', { ...ok, alasan: '' }), /alasan/i);
  assert.throws(() => keu.editTransaksi(data, 't4', { ...ok, kategori: 'Pre-order', alasan: 'x' }), /otomatis/);
  data.trx[0].batal = true;
  assert.throws(() => keu.editTransaksi(data, 't1', { ...ok, alasan: 'x' }), /dibatalkan/);
  assert.throws(() => keu.editTransaksi(data, 'nope', { ...ok, alasan: 'x' }), /tidak ditemukan/);
  assert.throws(() => keu.editTransaksi(data, 't2', { ...ok, jumlah: 0, kategori: 'Penjualan toko', alasan: 'x' }), /lebih dari 0/);
  assert.throws(() => keu.editTransaksi(data, 't2', { ...ok, kategori: 'Bahan baku', alasan: 'x' }), /Kategori pemasukan/);
});
