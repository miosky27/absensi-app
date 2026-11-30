// Modul Keuangan: kas & akun, transaksi pemasukan/pengeluaran, laporan laba rugi.
// Data disimpan di satu file (data/keuangan.json): { mulai, akun: [], trx: [] }.
// Kasbon dan gaji TIDAK dikelola di sini - sumbernya tetap menu Kasbon dan Gaji.
// Modul ini hanya mencatat uangnya: kasbon yang disetujui = uang keluar (piutang karyawan,
// bukan beban), periode gaji yang dikunci = beban gaji.

const KATEGORI_MASUK = ['Penjualan toko', 'Pre-order', 'Penjualan mitra', 'Modal masuk', 'Pendapatan lain'];
const KATEGORI_KELUAR = ['Bahan baku', 'Kemasan', 'Gas & listrik', 'Air & internet', 'Sewa', 'Transport', 'Perawatan alat', 'Prive (ambil pribadi)', 'Lain-lain'];
const METODE_BAYAR = ['Tunai', 'QRIS', 'Transfer', 'E-wallet'];
// Kategori yang bukan pendapatan/beban usaha (tidak masuk laba rugi).
const NON_LABA_RUGI = ['Modal masuk', 'Prive (ambil pribadi)', 'Kasbon karyawan', 'Transfer antar akun'];
const KATEGORI_PENJUALAN = ['Penjualan toko', 'Pre-order', 'Penjualan mitra'];

function emptyData() { return { mulai: null, akun: [], trx: [] }; }
function newId() { return Date.now() + '_' + Math.random().toString(36).slice(2, 8); }
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const aktif = (data) => data.trx.filter((t) => !t.batal);

function saldoAkun(data, akunId) {
  const a = data.akun.find((x) => x.id === akunId);
  let s = a ? (a.saldoAwal || 0) : 0;
  for (const t of aktif(data)) {
    if (t.jenis === 'masuk' && t.akun === akunId) s += t.jumlah;
    if (t.jenis === 'keluar' && t.akun === akunId) s -= t.jumlah;
    if (t.jenis === 'transfer') {
      if (t.akun === akunId) s -= t.jumlah;
      if (t.akunTujuan === akunId) s += t.jumlah;
    }
  }
  return s;
}

// Nilai yang dipakai di laba rugi. Gaji: beban = gaji bersih + potongan kasbon (kasbon sudah
// keluar dari kas saat dicairkan, jadi saat gajian kas yang keluar cuma gaji bersih).
const nilaiBeban = (t) => (typeof t.beban === 'number' ? t.beban : t.jumlah);
const masukLabaRugi = (t) => t.jenis !== 'transfer' && !NON_LABA_RUGI.includes(t.kategori);

function sudahDicatat(data, tipe, id) {
  return data.trx.some((t) => !t.batal && t.ref && t.ref.tipe === tipe && t.ref.id === id);
}

function kunciGajiId(lock) { return lock.from + '_' + lock.to; }
function ringkasGaji(lock) {
  const rows = lock.payroll || [];
  const bersih = rows.reduce((s, p) => s + (p.gajiBersih || 0), 0);
  const kasbon = rows.reduce((s, p) => s + (p.potonganKasbon || 0), 0);
  return { bersih, kasbon, beban: bersih + kasbon, karyawan: rows.length };
}

// Kasbon yang sudah disetujui & periode gaji yang sudah dikunci, yang belum dicatat di kas.
// Hanya sejak tanggal mulai pembukuan, supaya data lama sebelum pakai modul ini tidak muncul.
function itemPerluDicatat(data, kasbonList, locks) {
  if (!data.mulai) return { kasbon: [], gaji: [] };
  const kasbon = kasbonList
    .filter((k) => (k.status === 'disetujui' || k.status === 'lunas') && k.tanggal >= data.mulai && !sudahDicatat(data, 'kasbon', k.id))
    .map((k) => ({ id: k.id, employee: k.employee, jenis: k.jenis, jumlah: k.jumlah, tanggal: k.tanggal, catatan: k.catatan || '' }))
    .sort((a, b) => a.tanggal.localeCompare(b.tanggal));
  const gaji = locks
    .filter((l) => l.to >= data.mulai && !sudahDicatat(data, 'gaji', kunciGajiId(l)))
    .map((l) => Object.assign({ id: kunciGajiId(l), from: l.from, to: l.to }, ringkasGaji(l)))
    .sort((a, b) => a.to.localeCompare(b.to));
  return { kasbon, gaji };
}

function piutangKaryawan(kasbonList, payments) {
  let total = 0;
  for (const k of kasbonList) {
    if (k.status !== 'disetujui') continue;
    const dibayar = payments.filter((p) => p.kasbonId === k.id).reduce((s, p) => s + p.jumlah, 0);
    total += Math.max(0, k.jumlah - dibayar);
  }
  return total;
}

// Validasi & bentuk transaksi dari input admin. Untuk transaksi yang berasal dari kasbon/gaji,
// jumlahnya dihitung server dari data sumbernya (bukan dari angka yang dikirim browser).
function buatTransaksi(data, body, sumber) {
  const err = (m) => { const e = new Error(m); e.status = 400; throw e; };
  const tgl = isDate(body.tgl) ? body.tgl : err('Tanggal tidak valid.');
  const akun = data.akun.find((a) => a.id === body.akun) ? body.akun : err('Pilih akun kas.');
  const base = { id: newId(), tgl, akun, ket: String(body.ket || '').trim().slice(0, 300), dibuat: new Date().toISOString() };

  if (body.ref) {
    const { tipe, id } = body.ref;
    if (sudahDicatat(data, tipe, id)) err('Item ini sudah dicatat.');
    if (tipe === 'kasbon') {
      const k = sumber.kasbonList.find((x) => x.id === id && (x.status === 'disetujui' || x.status === 'lunas'));
      if (!k) err('Kasbon tidak ditemukan atau belum disetujui.');
      return Object.assign(base, { jenis: 'keluar', jumlah: k.jumlah, kategori: 'Kasbon karyawan', ket: base.ket || `Kasbon ${k.employee}`, ref: { tipe, id } });
    }
    if (tipe === 'gaji') {
      const l = sumber.locks.find((x) => kunciGajiId(x) === id);
      if (!l) err('Periode gaji tidak ditemukan atau belum dikunci.');
      const g = ringkasGaji(l);
      return Object.assign(base, { jenis: 'keluar', jumlah: g.bersih, beban: g.beban, kategori: 'Gaji', ket: base.ket || `Gaji periode ${l.from} s.d. ${l.to} (${g.karyawan} karyawan)`, ref: { tipe, id } });
    }
    err('Jenis referensi tidak dikenal.');
  }

  const jumlah = Math.round(Number(body.jumlah));
  if (!(jumlah > 0)) err('Jumlah harus lebih dari 0.');
  if (body.jenis === 'transfer') {
    if (!data.akun.find((a) => a.id === body.akunTujuan)) err('Pilih akun tujuan.');
    if (body.akunTujuan === akun) err('Akun asal dan tujuan sama.');
    return Object.assign(base, { jenis: 'transfer', jumlah, akunTujuan: body.akunTujuan, kategori: 'Transfer antar akun' });
  }
  if (body.jenis === 'masuk') {
    if (!KATEGORI_MASUK.includes(body.kategori)) err('Kategori pemasukan tidak valid.');
    const metode = METODE_BAYAR.includes(body.metode) ? body.metode : 'Tunai';
    return Object.assign(base, { jenis: 'masuk', jumlah, kategori: body.kategori, metode });
  }
  if (body.jenis === 'keluar') {
    if (!KATEGORI_KELUAR.includes(body.kategori)) err('Kategori pengeluaran tidak valid.');
    return Object.assign(base, { jenis: 'keluar', jumlah, kategori: body.kategori });
  }
  err('Jenis transaksi tidak valid.');
}

function laporan(data, from, to) {
  const list = aktif(data).filter((t) => t.tgl >= from && t.tgl <= to);
  const kelompok = (jenis) => {
    const o = {};
    for (const t of list) if (t.jenis === jenis && masukLabaRugi(t)) o[t.kategori] = (o[t.kategori] || 0) + nilaiBeban(t);
    return Object.entries(o).map(([kategori, total]) => ({ kategori, total })).sort((a, b) => b.total - a.total);
  };
  const pendapatan = kelompok('masuk');
  const beban = kelompok('keluar');
  const totalPendapatan = pendapatan.reduce((s, x) => s + x.total, 0);
  const totalBeban = beban.reduce((s, x) => s + x.total, 0);
  const penjualan = list.filter((t) => t.jenis === 'masuk' && KATEGORI_PENJUALAN.includes(t.kategori));
  const perMetode = {};
  for (const t of penjualan) {
    const m = t.metode || 'Tunai';
    perMetode[m] = perMetode[m] || { metode: m, transaksi: 0, total: 0 };
    perMetode[m].transaksi++; perMetode[m].total += t.jumlah;
  }
  const kasMasuk = list.filter((t) => t.jenis === 'masuk').reduce((s, t) => s + t.jumlah, 0);
  const kasKeluar = list.filter((t) => t.jenis === 'keluar').reduce((s, t) => s + t.jumlah, 0);
  return {
    from, to, pendapatan, beban, totalPendapatan, totalBeban, labaBersih: totalPendapatan - totalBeban,
    penjualan: { transaksi: penjualan.length, total: penjualan.reduce((s, t) => s + t.jumlah, 0), perMetode: Object.values(perMetode).sort((a, b) => b.total - a.total) },
    kasMasuk, kasKeluar,
  };
}

module.exports = {
  KATEGORI_MASUK, KATEGORI_KELUAR, METODE_BAYAR, NON_LABA_RUGI,
  emptyData, newId, isDate, saldoAkun, itemPerluDicatat, piutangKaryawan, buatTransaksi, laporan, kunciGajiId,
};
