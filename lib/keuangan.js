// Modul Keuangan: kas & akun, transaksi pemasukan/pengeluaran, laporan laba rugi.
// Data disimpan di satu file (data/keuangan.json): { mulai, akun: [], trx: [] }.
// Kasbon dan gaji TIDAK dikelola di sini - sumbernya tetap menu Kasbon dan Gaji.
// Modul ini hanya mencatat uangnya: kasbon yang disetujui = uang keluar (piutang karyawan,
// bukan beban), periode gaji yang dikunci = beban gaji.

const MANUAL_MASUK = ['Penjualan langsung','Pesanan','Uang muka (DP)','Pelunasan piutang','Penjualan konsinyasi','Pemasukan lainnya','Modal masuk'];
const LOKASI = ['Outlet Indramayu','Counter Yomart Karangampel','Counter Yogya Jatibarang','Central Kitchen Kue Basah','Bersama/Umum'];
const DIVISI = ['Kue tradisional','Bakery','Bersama/Umum'];
const KATEGORI_MASUK = [...MANUAL_MASUK, 'Penjualan toko', 'Pre-order', 'Pesanan korporat/acara', 'Penjualan mitra', 'Modal masuk', 'Pendapatan lain'];
const KATEGORI_KELUAR = ['Bahan baku', 'Kemasan', 'Gas & listrik', 'Air & internet', 'Sewa', 'Transport', 'Perawatan alat', 'Refund pelanggan', 'Komisi & biaya konsinyasi', 'Prive (ambil pribadi)', 'Lain-lain'];
const METODE_BAYAR = ['Tunai', 'QRIS', 'Transfer', 'E-wallet', 'Kartu'];
// Kategori yang bukan pendapatan/beban usaha (tidak masuk laba rugi).
const NON_LABA_RUGI = ['Modal masuk', 'Prive (ambil pribadi)', 'Kasbon karyawan', 'Transfer antar akun'];
const KATEGORI_PENJUALAN = ['Penjualan langsung','Pesanan','Uang muka (DP)','Pelunasan piutang','Penjualan konsinyasi','Penjualan toko', 'Pre-order', 'Pesanan korporat/acara', 'Penjualan mitra'];

const LINKED = ['Uang muka (DP)','Pelunasan piutang'];
function categories(data,jenis,manual=true) {
  const defaults=jenis==='masuk'?(manual?MANUAL_MASUK:KATEGORI_MASUK):KATEGORI_KELUAR;
  return [...new Set([...defaults,...(data.customCategories?.[jenis]||[])])];
}
function saveCategory(data,body) {
  const {jenis,old}=body,nama=String(body.nama||'').trim();
  const fail=m=>{throw Object.assign(Error(m),{status:400})};
  if(!['masuk','keluar'].includes(jenis)||!nama||nama.length>60||/[<>]/.test(nama))fail('Nama kategori tidak valid.');
  const reserved=[...KATEGORI_MASUK,...KATEGORI_KELUAR,...NON_LABA_RUGI,'Gaji','__proto__','constructor','prototype'];
  const custom=data.customCategories||{masuk:[],keluar:[]};
  if(old&&!custom[jenis].includes(old))fail('Kategori bawaan tidak dapat diubah.');
  if(reserved.concat(custom.masuk,custom.keluar).some(x=>x.toLowerCase()===nama.toLowerCase()&&x!==old))fail('Nama kategori sudah digunakan.');
  if(!old&&custom[jenis].length>=60)fail('Maksimal 60 kategori tambahan.');
  data.customCategories=custom;
  if(old){custom[jenis]=custom[jenis].map(x=>x===old?nama:x);for(const t of data.trx)if(t.jenis===jenis&&t.kategori===old)t.kategori=nama;}
  else custom[jenis].push(nama);
}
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

  for (const [key, allowed] of [['lokasi', LOKASI], ['divisi', DIVISI]]) {
    if (body[key]) { if (!allowed.includes(body[key])) err('Pilihan '+key+' tidak valid.'); base[key] = body[key]; }
  }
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
  if (!Number.isSafeInteger(jumlah) || !(jumlah > 0)) err('Jumlah harus lebih dari 0.');
  if (body.jenis === 'transfer') {
    if (!data.akun.find((a) => a.id === body.akunTujuan)) err('Pilih akun tujuan.');
    if (body.akunTujuan === akun) err('Akun asal dan tujuan sama.');
    return Object.assign(base, { jenis: 'transfer', jumlah, akunTujuan: body.akunTujuan, kategori: 'Transfer antar akun' });
  }
  if (body.jenis === 'masuk') {
    if (LINKED.includes(body.kategori)) err('Pilih nota atau invoice untuk pembayaran terkait.');
    if (!categories(data,'masuk',false).includes(body.kategori)) err('Kategori pemasukan tidak valid.');
    const metode = METODE_BAYAR.includes(body.metode) ? body.metode : 'Tunai';
    return Object.assign(base, { jenis: 'masuk', jumlah, kategori: body.kategori, metode });
  }
  if (body.jenis === 'keluar') {
    if (!categories(data,'keluar').includes(body.kategori)) err('Kategori pengeluaran tidak valid.');
    return Object.assign(base, { jenis: 'keluar', jumlah, kategori: body.kategori });
  }
  err('Jenis transaksi tidak valid.');
}

// Edit transaksi manual yang belum dibatalkan. Transaksi dari modul lain (ref: invoice, gaji, kasbon,
// rekap kasir) tidak bisa diedit di sini karena sumbernya ada di modul itu. Nilai lama disimpan di
// t.riwayat (tanggal, akun, jumlah, kategori, metode, catatan, akun tujuan) dengan alasan dan waktunya.
function editTransaksi(data, id, body) {
  const err = (m) => { const e = new Error(m); e.status = 400; throw e; };
  const t = data.trx.find((x) => x.id === id);
  if (!t) { const e = new Error('Transaksi tidak ditemukan.'); e.status = 404; throw e; }
  if (t.batal) err('Transaksi yang sudah dibatalkan tidak bisa diedit.');
  if (t.ref) err('Transaksi ini dibuat otomatis dari modul lain, jadi tidak bisa diedit di sini.');
  const alasan = String(body.alasan || '').trim().slice(0, 200);
  if (!alasan) err('Tulis alasan edit.');
  const dari = { tgl: t.tgl, akun: t.akun, jumlah: t.jumlah, kategori: t.kategori, metode: t.metode || null, ket: t.ket || '', akunTujuan: t.akunTujuan || null };
  const tgl = isDate(body.tgl) ? body.tgl : err('Tanggal tidak valid.');
  const akun = data.akun.find((a) => a.id === body.akun) ? body.akun : err('Pilih akun kas.');
  const ket = String(body.ket || '').trim().slice(0, 300);
  const jumlah = Math.round(Number(body.jumlah));
  if (!(jumlah > 0)) err('Jumlah harus lebih dari 0.');
  Object.assign(t, { tgl, akun, jumlah, ket });
  if (t.jenis === 'transfer') {
    if (!data.akun.find((a) => a.id === body.akunTujuan)) err('Pilih akun tujuan.');
    if (body.akunTujuan === akun) err('Akun asal dan tujuan sama.');
    t.akunTujuan = body.akunTujuan;
  } else if (t.jenis === 'masuk') {
    if (!KATEGORI_MASUK.includes(body.kategori)) err('Kategori pemasukan tidak valid.');
    t.kategori = body.kategori;
    t.metode = METODE_BAYAR.includes(body.metode) ? body.metode : 'Tunai';
  } else {
    if (!KATEGORI_KELUAR.includes(body.kategori)) err('Kategori pengeluaran tidak valid.');
    t.kategori = body.kategori;
  }
  t.riwayat = [...(t.riwayat || []), { diedit: new Date().toISOString(), alasan, dari }];
  return t;
}

// Transaksi yang dibuat sistem dari modul lain (pembayaran invoice, rekap kasir). Jumlahnya
// sudah dihitung server oleh modul pemanggil; di sini hanya validasi akun/kategori dan cegah
// pencatatan ganda lewat ref { tipe, id }.
function trxSistem(data, t) {
  const err = (m) => { const e = new Error(m); e.status = 400; throw e; };
  if (!isDate(t.tgl)) err('Tanggal tidak valid.');
  if (!data.akun.find((a) => a.id === t.akun)) err('Pilih akun kas.');
  if (!t.ref || !t.ref.tipe || !t.ref.id) err('Referensi transaksi wajib ada.');
  if (sudahDicatat(data, t.ref.tipe, t.ref.id)) err('Item ini sudah dicatat.');
  const jumlah = Math.round(Number(t.jumlah));
  if (!Number.isSafeInteger(jumlah) || !(jumlah > 0)) err('Jumlah harus lebih dari 0.');
  const daftar = t.jenis === 'masuk' ? KATEGORI_MASUK : KATEGORI_KELUAR;
  if (!['masuk', 'keluar'].includes(t.jenis) || !daftar.includes(t.kategori)) err('Kategori tidak valid.');
  const trx = { id: newId(), tgl: t.tgl, akun: t.akun, jenis: t.jenis, jumlah, kategori: t.kategori, ket: String(t.ket || '').slice(0, 300), ref: { tipe: t.ref.tipe, id: t.ref.id }, dibuat: new Date().toISOString() };
  for(const k of ['lokasi','divisi'])if(t[k]&&({lokasi:LOKASI,divisi:DIVISI})[k].includes(t[k]))trx[k]=t[k];
  if (t.jenis === 'masuk') trx.metode = METODE_BAYAR.includes(t.metode) ? t.metode : 'Tunai';
  data.trx.push(trx);
  return trx;
}

function laporan(data, from, to) {
  const list = aktif(data).filter((t) => t.tgl >= from && t.tgl <= to);
  const kelompok = (jenis) => {
    const o = Object.create(null);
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
  const dimensi = (key) => {
    const groups = new Map();
    for (const t of list.filter(masukLabaRugi)) {
      const nama = t[key] || 'Belum ditentukan';
      const g = groups.get(nama) || {nama, masuk:0, keluar:0};
      g[t.jenis] += nilaiBeban(t); groups.set(nama,g);
    }
    return [...groups.values()];
  };
  const perJenisPemasukan = Object.create(null);
  for (const t of list.filter(t=>t.jenis==='masuk' && masukLabaRugi(t))) {
    const k = [...LINKED,'Penjualan konsinyasi'].includes(t.kategori) ? t.kategori : ['Pre-order','Pesanan korporat/acara','Pesanan'].includes(t.kategori) ? 'Pesanan' : KATEGORI_PENJUALAN.includes(t.kategori) ? 'Penjualan langsung' : 'Pemasukan lainnya';
    perJenisPemasukan[k] = (perJenisPemasukan[k] || 0)+t.jumlah;
  }
  return {
    perLokasi:dimensi('lokasi'), perDivisi:dimensi('divisi'), perJenisPemasukan,
    from, to, pendapatan, beban, totalPendapatan, totalBeban, labaBersih: totalPendapatan - totalBeban,
    penjualan: { transaksi: penjualan.length, total: penjualan.reduce((s, t) => s + t.jumlah, 0), perMetode: Object.values(perMetode).sort((a, b) => b.total - a.total) },
    kasMasuk, kasKeluar,
  };
}


// ---- Export (Excel & CSV) ----
// Menghasilkan tabel-tabel laporan dalam bentuk baris; server mengubahnya ke .xlsx (beberapa sheet)
// atau .csv (semua tabel ditumpuk dalam satu file). Angka disimpan sebagai angka supaya bisa
// langsung dijumlah di Excel. `gaya` = { bold, header, total } indeks gaya sel dari xlsx-write.
function barisTransaksi(data, list, gaya) {
  const nama = (id) => ((data.akun.find((a) => a.id === id)) || {}).nama || '';
  const h = (v) => ({ v, s: gaya.header });
  const rows = [[h('Tanggal'), h('Jenis'), h('Kategori'), h('Akun'), h('Akun tujuan'), h('Metode'), h('Masuk'), h('Keluar'), h('Beban di laba rugi'), h('Catatan'), h('Status'), h('Lokasi'), h('Divisi')]];
  list.slice().sort((a, b) => (a.tgl + a.dibuat).localeCompare(b.tgl + b.dibuat)).forEach((t) => rows.push([
    t.tgl, t.jenis === 'masuk' ? 'Pemasukan' : t.jenis === 'keluar' ? 'Pengeluaran' : 'Transfer', t.kategori, nama(t.akun), t.akunTujuan ? nama(t.akunTujuan) : '',
    t.metode || '', t.jenis === 'masuk' ? t.jumlah : '', t.jenis === 'keluar' ? t.jumlah : (t.jenis === 'transfer' ? t.jumlah : ''),
    t.jenis === 'keluar' && masukLabaRugi(t) ? nilaiBeban(t) : '', t.ket || '', t.batal ? 'Dibatalkan: ' + (t.alasanBatal || '') : '', t.lokasi || '', t.divisi || '',
  ]));
  if (rows.length === 1) rows.push(['Tidak ada transaksi pada periode ini.']);
  return rows;
}

function tabelExport(data, jenis, from, to, filter, gaya) {
  const b = (v) => ({ v, s: gaya.bold });
  const tot = (v) => ({ v, s: gaya.total });
  const h = (v) => ({ v, s: gaya.header });
  const periode = [b('Periode'), `${from} s.d. ${to}`];
  let list = data.trx.filter((t) => t.tgl >= from && t.tgl <= to);
  if (jenis === 'transaksi') {
    if (filter.jenis) list = list.filter((t) => t.jenis === filter.jenis);
    if (filter.akun) list = list.filter((t) => t.akun === filter.akun || t.akunTujuan === filter.akun);
    return [{ name: 'Transaksi', rows: [[b('Daftar Transaksi')], periode, [], ...barisTransaksi(data, list, gaya)] }];
  }
  const r = laporan(data, from, to);
  const lr = [[b('Laporan Laba Rugi')], periode, [], [h('Pendapatan'), h('Jumlah')]];
  r.pendapatan.forEach((x) => lr.push([x.kategori, x.total]));
  lr.push([tot('Total pendapatan'), tot(r.totalPendapatan)], [], [h('Beban'), h('Jumlah')]);
  r.beban.forEach((x) => lr.push([x.kategori, x.total]));
  lr.push([tot('Total beban'), tot(r.totalBeban)], [], [tot('Laba bersih'), tot(r.labaBersih)], [],
    ['Catatan: modal, prive, pencairan kasbon, dan transfer tidak dihitung. Beban gaji = gaji bersih + potongan kasbon.']);
  const pj = [[b('Rekap Penjualan per Metode Bayar')], periode, [], [h('Metode'), h('Transaksi'), h('Total')]];
  r.penjualan.perMetode.forEach((m) => pj.push([m.metode, m.transaksi, m.total]));
  pj.push([tot('Total'), tot(r.penjualan.transaksi), tot(r.penjualan.total)]);
  const ak = [[b('Arus Kas & Saldo Akun')], periode, [], [h('Uang masuk'), r.kasMasuk], [h('Uang keluar'), r.kasKeluar], [tot('Selisih'), tot(r.kasMasuk - r.kasKeluar)], [],
    [h('Akun'), h('Saldo awal'), h('Saldo sekarang')]];
  data.akun.forEach((a) => ak.push([a.nama, a.saldoAwal || 0, saldoAkun(data, a.id)]));
  return [
    { name: 'Laba Rugi', rows: lr },
    { name: 'Penjualan per Metode', rows: pj },
    { name: 'Arus Kas', rows: ak },
    { name: 'Transaksi', rows: [[b('Daftar Transaksi')], periode, [], ...barisTransaksi(data, list, gaya)] },
  ];
}

function keCsv(sheets) {
  const sel = (c) => { const v = c !== null && typeof c === 'object' ? c.v : c; return '"' + String(v ?? '').replace(/"/g, '""') + '"'; };
  return '﻿' + sheets.map((s) => s.rows.map((row) => row.map(sel).join(',')).join('\r\n')).join('\r\n\r\n');
}

module.exports = {
  tabelExport, keCsv, categories, saveCategory, LINKED, MANUAL_MASUK, LOKASI, DIVISI,
  KATEGORI_MASUK, KATEGORI_KELUAR, METODE_BAYAR, NON_LABA_RUGI,
  emptyData, newId, isDate, trxSistem, sudahDicatat, saldoAkun, itemPerluDicatat, piutangKaryawan, buatTransaksi, editTransaksi, laporan, kunciGajiId,
};
