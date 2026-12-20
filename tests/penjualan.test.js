const { test } = require('node:test');
const assert = require('node:assert/strict');
const pj = require('../lib/penjualan');
const keu = require('../lib/keuangan');

// Waktu dalam WIB -> epoch ms
const wib = (s) => Date.parse(s + '+07:00');
const report = {
  from: '2026-12-01', to: '2026-12-02',
  outlets: [{ id: 't1', n: 'Toko Pusat' }, { id: 't2', n: 'Cabang 2' }],
  struk: [
    { no: '#1', out: 't1', at: wib('2026-12-01T00:30:00'), total: 36000, qty: 2, pays: [{ m: 'cash', a: 36000 }] },
    { no: '#2', out: 't2', at: wib('2026-12-01T19:00:00'), total: 25000, qty: 1, pays: [{ m: 'qris', a: 25000 }] },
    { no: '#3', out: 't1', at: wib('2026-12-01T20:00:00'), total: 50000, qty: 3, pays: [{ m: 'cash', a: 20000 }, { m: 'ewallet', a: 30000 }] },
    { no: '#4', out: 't1', at: wib('2026-12-02T08:00:00'), total: 10000, qty: 1, pays: [] },
  ],
  poPays: [{ code: 'PO-1', out: 't1', m: 'transfer', a: 200000, at: wib('2026-12-01T09:00:00') }],
  refunds: [{ code: 'RT-1', out: 't1', at: wib('2026-12-01T12:00:00'), refund: 18000 }],
};

test('tglWib: jam 00:30 WIB masih tanggal yang sama (bukan tanggal UTC kemarin)', () => {
  assert.equal(pj.tglWib(wib('2026-12-01T00:30:00')), '2026-12-01');
  assert.equal(pj.tglWib(wib('2026-11-30T23:59:00')), '2026-11-30');
});

test('rekap: per hari, per toko, per metode, total bersih', () => {
  const kd = keu.emptyData();
  const r = pj.rekap(report, kd);
  assert.equal(r.total.struk, 4);
  assert.equal(r.total.penjualan, 121000);
  assert.equal(r.total.po, 200000);
  assert.equal(r.total.refund, 18000);
  assert.equal(r.total.bersih, 121000 + 200000 - 18000);
  assert.equal(r.total.rataStruk, Math.round(121000 / 4));
  const d1 = r.perHari.find((d) => d.tgl === '2026-12-01');
  assert.deepEqual(d1.perMetode, { Tunai: 56000, QRIS: 25000, 'E-wallet': 30000 });
  assert.deepEqual(d1.poPerMetode, { Transfer: 200000 });
  const d2 = r.perHari.find((d) => d.tgl === '2026-12-02');
  assert.deepEqual(d2.perMetode, { Tunai: 10000 }); // struk tanpa data bayar dianggap tunai
  const t1 = r.perToko.find((t) => t.out === 't1');
  assert.equal(t1.nama, 'Toko Pusat');
  assert.equal(t1.penjualan, 96000);
  assert.equal(t1.refund, 18000);
  const tunai = r.perMetode.find((m) => m.metode === 'Tunai');
  assert.equal(tunai.jumlah, 66000);
});

test('rekap: filter toko hanya menghitung toko itu dan tidak ikut invoice', () => {
  const kd = keu.emptyData();
  kd.trx.push({ id: 'x', tgl: '2026-12-01', jenis: 'masuk', jumlah: 500000, kategori: 'Pre-order', ref: { tipe: 'invoice', id: 'p1' } });
  const semua = pj.rekap(report, kd);
  assert.equal(semua.total.invoice, 500000);
  const t2 = pj.rekap(report, kd, { toko: 't2' });
  assert.equal(t2.total.penjualan, 25000);
  assert.equal(t2.total.invoice, 0);
  assert.equal(t2.perHari[0].catat, '');
});

test('catat ke Keuangan: per metode, refund keluar, tidak dobel saat diulang, status sudah/selisih', () => {
  const kd = keu.emptyData();
  kd.akun.push({ id: 'kas', nama: 'Kas', saldoAwal: 0 }, { id: 'bank', nama: 'Bank', saldoAwal: 0 });
  const akun = { Tunai: 'kas', QRIS: 'bank', 'E-wallet': 'bank', Transfer: 'bank', refund: 'kas' };
  const hasil = pj.catat(kd, report, '2026-12-01', akun);
  assert.equal(hasil.dibuat.length, 5); // Tunai, QRIS, E-wallet (struk) + Transfer (PO) + refund
  assert.equal(keu.saldoAkun(kd, 'kas'), 56000 - 18000);
  assert.equal(keu.saldoAkun(kd, 'bank'), 25000 + 30000 + 200000);
  const lagi = pj.catat(kd, report, '2026-12-01', akun);
  assert.equal(lagi.dibuat.length, 0);
  assert.equal(lagi.dilewati.length, 5);
  let r = pj.rekap(report, kd);
  assert.equal(r.perHari.find((d) => d.tgl === '2026-12-01').catat, 'sudah');
  assert.equal(r.perHari.find((d) => d.tgl === '2026-12-02').catat, 'belum');
  // Struk susulan masuk setelah dicatat -> status selisih, dan metode baru bisa dicatat tanpa dobel.
  const susulan = Object.assign({}, report, { struk: report.struk.concat([{ no: '#5', out: 't1', at: wib('2026-12-01T21:00:00'), total: 15000, pays: [{ m: 'card', a: 15000 }] }]) });
  r = pj.rekap(susulan, kd);
  assert.equal(r.perHari.find((d) => d.tgl === '2026-12-01').catat, 'selisih');
  const tambahan = pj.catat(kd, susulan, '2026-12-01', Object.assign({ Kartu: 'bank' }, akun));
  assert.equal(tambahan.dibuat.length, 1);
  assert.equal(tambahan.dibuat[0].metode, 'Kartu');
  assert.equal(pj.rekap(susulan, kd).perHari.find((d) => d.tgl === '2026-12-01').catat, 'sudah');
  // Laba rugi: penjualan toko & pre-order masuk pendapatan, refund jadi beban.
  const lap = keu.laporan(kd, '2026-12-01', '2026-12-01');
  assert.equal(lap.totalPendapatan, 56000 + 25000 + 30000 + 15000 + 200000);
  assert.equal(lap.totalBeban, 18000);
});

test('catat: wajib pilih akun & tanggal tanpa penjualan ditolak', () => {
  const kd = keu.emptyData();
  kd.akun.push({ id: 'kas', nama: 'Kas', saldoAwal: 0 });
  assert.throws(() => pj.catat(kd, report, '2026-12-01', { Tunai: 'kas' }), /Pilih akun untuk/);
  assert.equal(kd.trx.length, 0); // tidak ada yang tercatat setengah jalan
  assert.throws(() => pj.catat(kd, report, '2026-12-05', { Tunai: 'kas' }), /Tidak ada penjualan/);
});

test('export rekap', () => {
  const r = pj.rekap(report, keu.emptyData());
  const csv = keu.keCsv(pj.tabelExport(r, { bold: 1, header: 2, total: 3 }));
  assert.ok(csv.includes('Rekap Penjualan 2026-12-01 s.d. 2026-12-02'));
  assert.ok(csv.includes('Toko Pusat'));
});

test('validasiReport: nol transaksi valid, tetapi respons kosong atau periode keliru ditolak', () => {
  const kosong = { from: report.from, to: report.to, outlets: [], struk: [], poPays: [], refunds: [] };
  assert.equal(pj.validasiReport(kosong, report.from, report.to), kosong);
  assert.throws(() => pj.validasiReport({}, report.from, report.to), /tidak valid/);
  assert.throws(() => pj.validasiReport({ ...report, to: '2026-12-03' }, report.from, report.to), /tidak valid/);
  assert.throws(() => pj.validasiReport({ ...report, refunds: [{ at: 0, refund: 5 }] }, report.from, report.to), /tidak valid/);
  assert.throws(() => pj.validasiReport({ ...report, struk: [{ ...report.struk[0], total: '36000' }] }, report.from, report.to), /tidak valid/);
});
test('perubahan metode yang sudah dicatat tetap konflik meskipun total hari sama', () => {
  const kd = keu.emptyData();
  kd.akun.push({ id: 'kas', nama: 'Kas', saldoAwal: 0 }, { id: 'bank', nama: 'Bank', saldoAwal: 0 });
  const akun = { Tunai: 'kas', QRIS: 'bank', 'E-wallet': 'bank', Transfer: 'bank', refund: 'kas' };
  const tgl = '2026-12-01';
  pj.catat(kd, report, tgl, akun);
  const berubah = { ...report, struk: report.struk.map((x) => x.no === '#1' ? { ...x, pays: [{m:'cash',a:26000},{m:'qris',a:10000}] } : x) };
  assert.equal(pj.rekap(berubah, kd).perHari[0].catat, 'selisih');
  const snapshot = JSON.stringify(kd);
  assert.throws(() => pj.catat(kd, berubah, tgl, akun), /berbeda/);
  assert.equal(JSON.stringify(kd), snapshot);
  const cek = pj.periksaCatatan(kd, tgl, pj.rencanaCatat(berubah, tgl));
  assert.equal(cek.konflik.length, 2);
  for (const x of cek.konflik) x.batal = true;
  assert.equal(pj.catat(kd, berubah, tgl, akun).dibuat.length, 2);
  assert.equal(pj.rekap(berubah, kd).perHari[0].catat, 'sudah');
});
test('hari yang hilang dari laporan masih tampil sebagai selisih', () => {
  const kd = keu.emptyData();
  kd.akun.push({ id:'kas', nama:'Kas', saldoAwal:0 });
  pj.catat(kd, report, '2026-12-02', { Tunai:'kas' });
  const kosong = { ...report, struk: [], poPays: [], refunds: [] };
  const day = pj.rekap(kosong, kd).perHari.find((d) => d.tgl === '2026-12-02');
  assert.equal(day.catat, 'selisih');
  assert.equal(day.tercatat, 10000);
});
