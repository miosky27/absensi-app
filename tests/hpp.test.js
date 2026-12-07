const { test } = require('node:test');
const assert = require('node:assert/strict');
const hpp = require('../lib/hpp');

function withBahan(data, list) {
  list.forEach((b) => hpp.buatBahan(data, b));
  return data;
}

test('buatBahan: validasi nama, satuan, harga', () => {
  const data = hpp.emptyData();
  assert.throws(() => hpp.buatBahan(data, { nama: '', satuan: 'gram', harga: 10 }), /Nama bahan/);
  assert.throws(() => hpp.buatBahan(data, { nama: 'Tepung', satuan: '', harga: 10 }), /Satuan/);
  assert.throws(() => hpp.buatBahan(data, { nama: 'Tepung', satuan: 'gram', harga: -1 }), /Harga/);
  const b = hpp.buatBahan(data, { nama: 'Tepung Terigu', satuan: 'gram', harga: 12 });
  assert.equal(data.bahan.length, 1);
  assert.equal(b.aktif, true);
});

test('buatBahan: edit bahan yang sudah ada (pakai id) tidak menambah entri baru', () => {
  const data = hpp.emptyData();
  const b = hpp.buatBahan(data, { nama: 'Gula', satuan: 'gram', harga: 15 });
  hpp.buatBahan(data, { id: b.id, nama: 'Gula Pasir', satuan: 'gram', harga: 16 });
  assert.equal(data.bahan.length, 1);
  assert.equal(data.bahan[0].nama, 'Gula Pasir');
  assert.equal(data.bahan[0].harga, 16);
});

test('setAktifBahan: nonaktifkan bahan tidak menghapus datanya (tetap dipakai resep lama)', () => {
  const data = hpp.emptyData();
  const b = hpp.buatBahan(data, { nama: 'Mentega', satuan: 'gram', harga: 30 });
  hpp.setAktifBahan(data, b.id, false);
  assert.equal(data.bahan[0].aktif, false);
  assert.equal(hpp.bahanAktif(data).length, 0);
  assert.equal(data.bahan.length, 1); // datanya tetap ada
});

test('buatProduk: validasi resep minimal 1 bahan dan porsi hasil > 0', () => {
  const data = hpp.emptyData();
  const tepung = hpp.buatBahan(data, { nama: 'Tepung', satuan: 'gram', harga: 10 });
  assert.throws(() => hpp.buatProduk(data, { nama: 'Roti', porsiHasil: 0, resep: [{ bahanId: tepung.id, jumlah: 100 }] }), /lebih dari 0/);
  assert.throws(() => hpp.buatProduk(data, { nama: 'Roti', porsiHasil: 10, resep: [] }), /minimal harus ada/);
  assert.throws(() => hpp.buatProduk(data, { nama: 'Roti', porsiHasil: 10, resep: [{ bahanId: 'xxx', jumlah: 100 }] }), /tidak ditemukan/);
  assert.throws(() => hpp.buatProduk(data, { nama: 'Roti', porsiHasil: 10, resep: [{ bahanId: tepung.id, jumlah: 0 }] }), /Takaran/);
});

test('hitungHpp: biaya bahan tanpa buffer dan tanpa biaya lain', () => {
  const data = hpp.emptyData();
  withBahan(data, [
    { nama: 'Tepung', satuan: 'gram', harga: 10 }, // Rp10/gram
    { nama: 'Gula', satuan: 'gram', harga: 15 },   // Rp15/gram
  ]);
  const [tepung, gula] = data.bahan;
  const produk = hpp.buatProduk(data, {
    nama: 'Roti Tawar', porsiHasil: 10, bufferPersen: 0,
    resep: [{ bahanId: tepung.id, jumlah: 500 }, { bahanId: gula.id, jumlah: 100 }],
    biayaLain: [],
  });
  const r = hpp.hitungHpp(data, produk);
  // 500*10 + 100*15 = 5000 + 1500 = 6500
  assert.equal(r.totalBahanMentah, 6500);
  assert.equal(r.totalBahanSetelahBuffer, 6500); // buffer 0% -> sama
  assert.equal(r.biayaBufferRupiah, 0);
  assert.equal(r.hppPerUnit, 650); // 6500 / 10 porsi
  assert.equal(r.hppPerBatch, 6500);
});

test('hitungHpp: buffer/susut 10% dihitung pakai yield% (dibagi 0.9), bukan dikali 1.1', () => {
  const data = hpp.emptyData();
  withBahan(data, [{ nama: 'Tepung', satuan: 'gram', harga: 10 }]);
  const [tepung] = data.bahan;
  const produk = hpp.buatProduk(data, {
    nama: 'Donat', porsiHasil: 10, bufferPersen: 10,
    resep: [{ bahanId: tepung.id, jumlah: 1000 }], // biaya mentah = 10000
    biayaLain: [],
  });
  const r = hpp.hitungHpp(data, produk);
  assert.equal(r.totalBahanMentah, 10000);
  // 10000 / (1 - 0.10) = 10000 / 0.9 = 11111.11...
  assert.equal(r.totalBahanSetelahBuffer, 11111.11);
  assert.ok(r.totalBahanSetelahBuffer > 10000 * 1.1 - 1); // lebih besar dari sekadar x1.1 (bukti rumus yield%, bukan markup biasa)
  assert.equal(r.hppPerUnit, Math.round((11111.11 / 10) * 100) / 100);
});

test('hitungHpp: biaya lain per unit (kemasan dll) ditambahkan langsung tanpa kena buffer', () => {
  const data = hpp.emptyData();
  withBahan(data, [{ nama: 'Tepung', satuan: 'gram', harga: 10 }]);
  const [tepung] = data.bahan;
  const produk = hpp.buatProduk(data, {
    nama: 'Brownies', porsiHasil: 5, bufferPersen: 0,
    resep: [{ bahanId: tepung.id, jumlah: 500 }], // 5000, per unit 1000
    biayaLain: [{ nama: 'Kemasan', jumlah: 500 }, { nama: 'Label', jumlah: 100 }],
  });
  const r = hpp.hitungHpp(data, produk);
  assert.equal(r.bahanPerUnit, 1000);
  assert.equal(r.totalBiayaLainPerUnit, 600);
  assert.equal(r.hppPerUnit, 1600);
  assert.equal(r.hppPerBatch, 8000);
});

test('hitungHpp: bahan yang dinonaktifkan setelah dipakai di resep lama tetap terhitung dari harga tersimpan', () => {
  const data = hpp.emptyData();
  withBahan(data, [{ nama: 'Tepung', satuan: 'gram', harga: 10 }]);
  const [tepung] = data.bahan;
  const produk = hpp.buatProduk(data, {
    nama: 'Roti', porsiHasil: 2, bufferPersen: 0,
    resep: [{ bahanId: tepung.id, jumlah: 200 }], biayaLain: [],
  });
  hpp.setAktifBahan(data, tepung.id, false);
  const r = hpp.hitungHpp(data, produk);
  assert.equal(r.bahanRows[0].nama, 'Tepung'); // nama masih terbaca walau bahan nonaktif
  assert.equal(r.totalBahanMentah, 2000);
});

test('saranHarga: markup % dari HPP dan food cost % yang dihasilkan', () => {
  const s = hpp.saranHarga(1000, 40);
  assert.equal(s.hargaJual, 1400);
  assert.equal(s.foodCostPersen, 71.4); // 1000/1400*100
  assert.equal(s.untungRupiah, 400);
});

test('tabelExport & keCsv: menghasilkan sheet tanpa error walau data kosong maupun terisi', () => {
  const data = hpp.emptyData();
  const gaya = { bold: 1, header: 2, total: 3 };
  let sheets = hpp.tabelExport(data, gaya);
  assert.equal(sheets.length, 3);
  assert.ok(hpp.keCsv(sheets).includes('Belum ada bahan baku'));

  withBahan(data, [{ nama: 'Tepung', satuan: 'gram', harga: 10 }]);
  hpp.buatProduk(data, { nama: 'Roti', porsiHasil: 10, bufferPersen: 5, resep: [{ bahanId: data.bahan[0].id, jumlah: 100 }], biayaLain: [] });
  sheets = hpp.tabelExport(data, gaya);
  const csv = hpp.keCsv(sheets);
  assert.ok(csv.includes('Roti'));
  assert.ok(csv.includes('Tepung'));
});
