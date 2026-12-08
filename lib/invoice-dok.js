// Dokumen invoice untuk diunduh: PDF (siap kirim), Excel (bergaya template Erly's, bisa diedit),
// dan CSV. Layout mengikuti cetakan di admin (template Excel invoice Erly's):
// logo + kop kanan, INVOICE emas, Ditagihkan/No. Invoice/Perihal/Tanggal, tabel ungu,
// terbilang + total, informasi pembayaran, Hormat kami, kalimat penutup.
const { Pdf, A4, lebar, bungkus } = require('./pdf-mini');
const { buildZipStore } = require('./xlsx-write');
const { terbilang } = require('./terbilang');
const { JENIS } = require('./invoice');

const UNGU = '#6E2A63', EMAS = '#E39B2D', ABU = '#666666';
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const angka = new Intl.NumberFormat('id-ID');
const angka2 = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rp = (v) => angka.format(Math.round(Number(v) || 0));
const hargaTampil = (v) => { const r = Math.round((Number(v) || 0) * 100) / 100; return Number.isInteger(r) ? angka.format(r) : angka2.format(r); };
const tglPanjang = (s) => { if (!s) return ''; const [y, m, d] = s.split('-'); return `${+d} ${BULAN[+m - 1]} ${y}`; };
const tglPendek = (s) => { if (!s) return ''; const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; };
const jumlahBaris = (x) => (x.jumlah ?? Math.round(x.qty * x.harga));
const pajakLabel = (pj) => (pj ? `${pj.nama} ${String(pj.persen).replace('.', ',')}%` : '');

// Nama file aman (huruf, angka, spasi, . _ -): "Invoice 0027-XII-2026 IDTC - PDSI Kaplongan".
function namaFile(inv, pel) {
  const bersih = (s) => String(s || '').replace(/\//g, '-').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return `Invoice ${bersih(inv.nomor)} ${bersih(pel && pel.nama)}`.trim().slice(0, 120);
}

// ==================== PDF ====================
function invoicePdf(inv, pel, P, logo) {
  const pdf = new Pdf({ judul: `Invoice ${inv.nomor}` });
  const L = 40, R = A4.w - 40;
  pdf.tambahHalaman();

  // Kop
  let adaLogo = false;
  if (logo) adaLogo = pdf.gambarPng(logo, L, 36, 100);
  if (!adaLogo) pdf.teks(L, 70, P.nama, { font: 'bold', size: 18, color: UNGU });
  let y = 48;
  pdf.teks(R, y, P.nama, { font: 'bold', size: 12, color: UNGU, align: 'right' });
  for (const b of bungkus(P.alamat, 'reg', 8.5, 260)) { y += 12; pdf.teks(R, y, b, { size: 8.5, color: '#444444', align: 'right' }); }
  if (P.telp) { y += 12; pdf.teks(R, y, 'Telp. ' + P.telp, { size: 8.5, color: '#444444', align: 'right' }); }
  if (P.email) { y += 12; pdf.teks(R, y, P.email, { size: 8.5, color: '#444444', align: 'right' }); }
  y = Math.max(y + 26, 118);
  pdf.teks(R, y, 'INVOICE', { font: 'bold', size: 20, color: EMAS, align: 'right' });
  y += 10;
  pdf.kotak(L, y, R - L, 2.5, { isi: UNGU });
  y += 22;

  // Blok info
  const C2 = 320;
  const label = (x, yy, t) => pdf.teks(x, yy, t.toUpperCase(), { font: 'bold', size: 7.5, color: EMAS });
  label(L, y, 'Ditagihkan kepada'); label(C2, y, 'No. Invoice');
  let yKiri = y + 14;
  for (const b of bungkus(pel.nama, 'bold', 10.5, C2 - L - 16)) { pdf.teks(L, yKiri, b, { font: 'bold', size: 10.5 }); yKiri += 13; }
  if (pel.kontak) { pdf.teks(L, yKiri, 'u.p. ' + pel.kontak, { size: 9 }); yKiri += 12; }
  pdf.teks(C2, y + 14, inv.nomor, { font: 'bold', size: 10.5, color: UNGU });
  y = Math.max(yKiri, y + 27) + 10;
  label(L, y, 'Perihal / Kegiatan'); label(C2, y, 'Tanggal');
  yKiri = y + 14;
  for (const b of bungkus(inv.perihal || '-', 'bold', 10.5, C2 - L - 16)) { pdf.teks(L, yKiri, b, { font: 'bold', size: 10.5 }); yKiri += 13; }
  pdf.teks(C2, y + 14, tglPanjang(inv.tanggal), { font: 'bold', size: 10.5 });
  if (inv.jatuhTempo) pdf.teks(C2, y + 27, 'Jatuh tempo: ' + tglPanjang(inv.jatuhTempo), { size: 8.5, color: '#444444' });
  y = Math.max(yKiri, y + (inv.jatuhTempo ? 40 : 27)) + 10;

  // Tabel item. Kolom: x kiri/kanan tiap kolom.
  const K = { no: [L, L + 22], tgl: [L + 28, 0], ur: [L + 86, L + 300], jml: [0, L + 338], sat: [L + 344, 0], hrg: [0, L + 440], tot: [0, R - 5] };
  const kepala = (yy) => {
    pdf.kotak(L, yy, R - L, 19, { isi: UNGU });
    const t = (x, s, a) => pdf.teks(x, yy + 13, s, { font: 'bold', size: 8, color: '#FFFFFF', align: a });
    t((K.no[0] + K.no[1]) / 2, 'NO', 'center'); t(K.tgl[0], 'TANGGAL'); t(K.ur[0], 'URAIAN'); t(K.jml[1], 'JUMLAH', 'right'); t(K.sat[0], 'SATUAN'); t(K.hrg[1], 'HARGA (Rp)', 'right'); t(K.tot[1], 'TOTAL (Rp)', 'right');
    return yy + 19;
  };
  const BAWAH = A4.h - 40, TINGGI_BLOK_AKHIR = 250;
  y = kepala(y);
  const barisKosong = (yy) => pdf.garis(L, yy, R, yy, { warna: '#BBBBBB', tebal: 0.5, putus: [1, 2] });
  inv.items.forEach((x, k) => {
    const ur = bungkus(x.nama, 'reg', 9, K.ur[1] - K.ur[0]);
    const h = Math.max(18, ur.length * 11 + 7);
    if (y + h > BAWAH - (k === inv.items.length - 1 ? 0 : 0)) { pdf.tambahHalaman(); y = kepala(40); }
    const yt = y + 12;
    pdf.teks((K.no[0] + K.no[1]) / 2, yt, String(k + 1), { size: 9, align: 'center' });
    pdf.teks(K.tgl[0], yt, tglPendek(x.tanggal), { size: 9 });
    ur.forEach((b, j) => pdf.teks(K.ur[0], yt + j * 11, b, { size: 9 }));
    pdf.teks(K.jml[1], yt, angka.format(x.qty), { size: 9, align: 'right' });
    pdf.teks(K.sat[0], yt, x.satuan || '', { size: 9 });
    pdf.teks(K.hrg[1], yt, hargaTampil(x.harga), { size: 9, align: 'right' });
    pdf.teks(K.tot[1], yt, rp(jumlahBaris(x)), { size: 9, align: 'right' });
    y += h; barisKosong(y);
  });
  // Baris kosong pengisi (seperti template) kalau masih ada ruang di halaman pertama.
  if (pdf.halaman.length === 1) {
    for (let k = inv.items.length; k < 8 && y + 18 + TINGGI_BLOK_AKHIR < BAWAH; k++) { y += 18; barisKosong(y); }
  }
  if (y + TINGGI_BLOK_AKHIR > BAWAH) { pdf.tambahHalaman(); y = 40; }

  // Terbilang + total
  y += 18;
  const TX = R - 230;
  pdf.teks(L, y, 'TERBILANG', { font: 'bold', size: 7.5, color: EMAS });
  let yt = y + 13;
  for (const b of bungkus(terbilang(inv.total), 'italic', 9.5, TX - L - 20)) { pdf.teks(L, yt, b, { font: 'italic', size: 9.5 }); yt += 12; }
  const catatan = [];
  if (inv.tanggalAcara) catatan.push(`${inv.pengiriman === 'antar' ? 'Diantar' : 'Diambil'}: ${tglPanjang(inv.tanggalAcara)}${inv.jamAcara ? ' · ' + inv.jamAcara : ''}${inv.pengiriman === 'antar' && inv.alamatKirim ? ' — ' + inv.alamatKirim : ''}`);
  if (inv.catatan) catatan.push('Catatan: ' + inv.catatan);
  yt += 6;
  for (const c of catatan) for (const b of bungkus(c, 'reg', 8.5, TX - L - 20)) { pdf.teks(L, yt, b, { size: 8.5, color: '#444444' }); yt += 11; }

  let yr = y;
  const tot = (lbl, val, o = {}) => { pdf.teks(R - 80, yr, lbl, { size: 9, color: o.warna || '#555555', align: 'right', font: o.font }); pdf.teks(R - 5, yr, val, { size: 9.5, align: 'right', color: o.warna || '#222222', font: o.font }); yr += 14; };
  tot('Subtotal', rp(inv.subtotal));
  tot('Diskon', inv.diskon ? '-' + rp(inv.diskon) : '-');
  if (inv.pajak && inv.pajakRp) tot(inv.pajak.nama, (inv.pajak.mode === 'potong' ? '-' : '') + rp(inv.pajakRp));
  if (inv.ongkir) tot('Ongkir', rp(inv.ongkir));
  yr += 2;
  pdf.kotak(TX, yr - 4, R - TX, 24, { isi: UNGU });
  pdf.teks(TX + 10, yr + 12, 'TOTAL TAGIHAN', { font: 'bold', size: 10, color: '#FFFFFF' });
  pdf.teks(R - 8, yr + 12, 'Rp ' + rp(inv.total), { font: 'bold', size: 11, color: '#FFFFFF', align: 'right' });
  yr += 34;
  const bayar = (inv.pembayaran || []).filter((x) => !x.batal);
  for (const x of bayar) tot(`${x.label} ${tglPendek(x.tgl)}`, '-' + rp(x.jumlah));
  if (bayar.length && inv.status !== 'batal') tot('Sisa tagihan', 'Rp ' + rp(inv.sisa), { warna: '#B3261E', font: 'bold' });

  // Informasi pembayaran + Hormat kami
  y = Math.max(yt, yr) + 14;
  const BX = L + 290;
  pdf.kotak(L, y, BX - L, 92, { isi: '#EFEDEF' });
  pdf.teks(L + 10, y + 15, 'INFORMASI PEMBAYARAN', { font: 'bold', size: 7.5, color: EMAS });
  [['Bank', P.bank], ['No. Rekening', P.noRek], ['Atas Nama', P.atasNama]].forEach(([k, v], i) => {
    pdf.teks(L + 10, y + 32 + i * 15, k, { size: 9, color: '#444444' });
    pdf.teks(L + 85, y + 32 + i * 15, v || '-', { font: 'bold', size: 10 });
  });
  if (P.catatanBayar) pdf.teks(L + 10, y + 84, P.catatanBayar, { font: 'italic', size: 7.5, color: '#555555' });
  pdf.teks((BX + R) / 2, y + 15, 'Hormat kami,', { size: 9.5, align: 'center' });
  if (P.penandatangan) pdf.teks((BX + R) / 2, y + 84, P.penandatangan, { font: 'bold', size: 9.5, align: 'center' });
  pdf.garis(L, y + 92, R, y + 92, { warna: '#999999', tebal: 0.6 });
  y += 104;
  if (P.catatan) { pdf.garis(L, y, R, y, { warna: EMAS, tebal: 1.5 }); pdf.teks((L + R) / 2, y + 13, P.catatan, { font: 'italic', size: 8, color: UNGU, align: 'center' }); }

  // Cap status di halaman pertama
  const cap = inv.status === 'lunas' ? ['LUNAS', '#1E8E3E'] : inv.status === 'batal' ? ['BATAL', '#B3261E'] : null;
  if (cap) {
    const simpan = pdf.cur; pdf.cur = pdf.halaman[0];
    const w = lebar(cap[0], 'bold', 26) + 24;
    pdf.teksPutar(R - 70, 175, cap[0], 12, { size: 26, color: cap[1] });
    // bingkai cap (diputar sama)
    const r = (12 * Math.PI) / 180, c = Math.cos(r).toFixed(4), s = Math.sin(r).toFixed(4);
    pdf.cur.push(`q ${c} ${s} ${-s} ${c} ${(R - 70).toFixed(2)} ${(A4.h - 175).toFixed(2)} cm ${cap[1] === '#1E8E3E' ? '0.118 0.557 0.243' : '0.702 0.149 0.118'} RG 2.5 w ${(-w / 2).toFixed(2)} -16 ${w.toFixed(2)} 32 re S Q`);
    pdf.cur = simpan;
  }
  // Nomor halaman kalau lebih dari satu
  if (pdf.halaman.length > 1) pdf.halaman.forEach((h, i) => { pdf.cur = h; pdf.teks(R, A4.h - 20, `${inv.nomor} · Halaman ${i + 1} dari ${pdf.halaman.length}`, { size: 7.5, color: ABU, align: 'right' }); });
  return pdf.buat();
}

// ==================== Excel (satu invoice, bergaya template) ====================
function xmlEsc(v) { return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function invoiceXlsx(inv, pel, P, logo) {
  // Registri gaya: setiap kombinasi font/isi/garis/format/perataan jadi satu xf.
  const fonts = ['<font><sz val="10"/><name val="Arial"/></font>'], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'], cacheXf = {};
  const idx = (arr, xml) => { let i = arr.indexOf(xml); if (i < 0) { arr.push(xml); i = arr.length - 1; } return i; };
  const font = (o) => idx(fonts, `<font>${o.b ? '<b/>' : ''}${o.i ? '<i/>' : ''}<sz val="${o.sz || 10}"/>${o.c ? `<color rgb="FF${o.c.replace('#', '')}"/>` : ''}<name val="Arial"/></font>`);
  const fill = (c) => (c ? idx(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${c.replace('#', '')}"/><bgColor indexed="64"/></patternFill></fill>`) : 0);
  const border = (o) => (o ? idx(borders, `<border><left/><right/><top${o.t ? ` style="${o.t[0]}"><color rgb="FF${o.t[1].replace('#', '')}"/></top>` : '/>'}<bottom${o.btm ? ` style="${o.btm[0]}"><color rgb="FF${o.btm[1].replace('#', '')}"/></bottom>` : '/>'}<diagonal/></border>`) : 0);
  const st = (o = {}) => {
    const key = JSON.stringify(o);
    if (cacheXf[key] !== undefined) return cacheXf[key];
    const numFmt = o.fmt === 'rp' ? 164 : o.fmt === 'rp2' ? 165 : 0;
    const al = o.al || o.v || o.wrap ? `<alignment${o.al ? ` horizontal="${o.al}"` : ''}${o.v ? ` vertical="${o.v}"` : ''}${o.wrap ? ' wrapText="1"' : ''}/>` : '';
    xfs.push(`<xf numFmtId="${numFmt}" fontId="${font(o)}" fillId="${fill(o.fill)}" borderId="${border(o.bd)}" xfId="0"${numFmt ? ' applyNumberFormat="1"' : ''} applyFont="1" applyFill="1" applyBorder="1"${al ? ' applyAlignment="1">' + al + '</xf>' : '/>'}`);
    return (cacheXf[key] = xfs.length - 1);
  };
  const rows = {}; const merges = []; const tinggi = {};
  const sel = (ref, v, o) => { const m = ref.match(/^([A-Z]+)(\d+)$/); (rows[m[2]] = rows[m[2]] || []).push({ col: m[1], v, s: st(o) }); };
  const gabung = (a, b) => merges.push(`${a}:${b}`);
  const kol = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

  // Kop (logo di kiri A1:C5, teks kanan)
  sel('E1', P.nama, { b: 1, sz: 13, c: UNGU, al: 'right' }); gabung('E1', 'G1');
  sel('E2', P.alamat, { sz: 9, c: '#444444', al: 'right' }); gabung('E2', 'G2');
  sel('E3', P.telp ? 'Telp. ' + P.telp : '', { sz: 9, c: '#444444', al: 'right' }); gabung('E3', 'G3');
  sel('E4', P.email, { sz: 9, c: '#444444', al: 'right' }); gabung('E4', 'G4');
  sel('E5', 'INVOICE', { b: 1, sz: 20, c: EMAS, al: 'right' }); gabung('E5', 'G5'); tinggi[5] = 30;
  kol.forEach((c) => sel(c + '6', '', { bd: { btm: ['thick', UNGU] } })); tinggi[6] = 6;
  if (!logo) { sel('A3', P.nama, { b: 1, sz: 16, c: UNGU }); }

  sel('A8', 'DITAGIHKAN KEPADA', { b: 1, sz: 8, c: EMAS }); sel('E8', 'NO. INVOICE', { b: 1, sz: 8, c: EMAS });
  sel('A9', pel.nama + (pel.kontak ? ` (u.p. ${pel.kontak})` : ''), { b: 1, sz: 11 }); gabung('A9', 'D9');
  sel('E9', inv.nomor, { b: 1, sz: 11, c: UNGU }); gabung('E9', 'G9');
  sel('A11', 'PERIHAL / KEGIATAN', { b: 1, sz: 8, c: EMAS }); sel('E11', 'TANGGAL', { b: 1, sz: 8, c: EMAS });
  sel('A12', inv.perihal || '-', { b: 1, sz: 11 }); gabung('A12', 'D12');
  sel('E12', tglPanjang(inv.tanggal), { b: 1, sz: 11 }); gabung('E12', 'G12');
  let r = 13;
  if (inv.jatuhTempo) { sel('E13', 'Jatuh tempo: ' + tglPanjang(inv.jatuhTempo), { sz: 9 }); gabung('E13', 'G13'); r = 14; }
  r += 1;

  const head = { b: 1, sz: 9, c: '#FFFFFF', fill: UNGU, v: 'center' };
  [['NO', 'center'], ['TANGGAL'], ['URAIAN'], ['JUMLAH', 'right'], ['SATUAN'], ['HARGA (Rp)', 'right'], ['TOTAL (Rp)', 'right']].forEach(([t, al], i) => sel(kol[i] + r, t, Object.assign({ al }, head)));
  tinggi[r] = 20; r++;
  const garisTitik = { btm: ['dotted', '#999999'] };
  inv.items.forEach((x, k) => {
    sel('A' + r, k + 1, { al: 'center', bd: garisTitik, v: 'top' });
    sel('B' + r, tglPendek(x.tanggal), { bd: garisTitik, v: 'top' });
    sel('C' + r, x.nama, { bd: garisTitik, wrap: 1, v: 'top' });
    sel('D' + r, x.qty, { fmt: 'rp', bd: garisTitik, v: 'top' });
    sel('E' + r, x.satuan || '', { bd: garisTitik, v: 'top' });
    const h = Math.round(x.harga * 100) / 100;
    sel('F' + r, h, { fmt: Number.isInteger(h) ? 'rp' : 'rp2', bd: garisTitik, v: 'top' });
    sel('G' + r, jumlahBaris(x), { fmt: 'rp', bd: garisTitik, v: 'top' });
    r++;
  });
  for (let k = inv.items.length; k < 8; k++) { kol.forEach((c) => sel(c + r, '', { bd: garisTitik })); r++; }
  r++;
  const awalBawah = r;
  sel('A' + r, 'TERBILANG', { b: 1, sz: 8, c: EMAS });
  sel('A' + (r + 1), terbilang(inv.total), { i: 1, wrap: 1, v: 'top' }); gabung('A' + (r + 1), 'D' + (r + 2));
  let rc = r + 3;
  if (inv.tanggalAcara) { sel('A' + rc, `${inv.pengiriman === 'antar' ? 'Diantar' : 'Diambil'}: ${tglPanjang(inv.tanggalAcara)}${inv.jamAcara ? ' · ' + inv.jamAcara : ''}${inv.pengiriman === 'antar' && inv.alamatKirim ? ' — ' + inv.alamatKirim : ''}`, { sz: 9, wrap: 1 }); gabung('A' + rc, 'D' + rc); rc++; }
  if (inv.catatan) { sel('A' + rc, 'Catatan: ' + inv.catatan, { sz: 9, wrap: 1, v: 'top' }); gabung('A' + rc, 'D' + (rc + 1)); rc += 2; }

  const tot = (lbl, val, o = {}) => { sel('F' + r, lbl, { sz: 9, c: o.c || '#555555', al: 'right', b: o.b }); sel('G' + r, val, { fmt: typeof val === 'number' ? 'rp' : undefined, al: 'right', c: o.c, b: o.b }); r++; };
  tot('Subtotal', inv.subtotal);
  tot('Diskon', inv.diskon ? -inv.diskon : '-');
  if (inv.pajak && inv.pajakRp) tot(inv.pajak.nama, inv.pajak.mode === 'potong' ? -inv.pajakRp : inv.pajakRp);
  if (inv.ongkir) tot('Ongkir', inv.ongkir);
  sel('E' + r, 'TOTAL TAGIHAN', { b: 1, sz: 11, c: '#FFFFFF', fill: UNGU, v: 'center' }); sel('F' + r, '', { fill: UNGU }); gabung('E' + r, 'F' + r);
  sel('G' + r, inv.total, { b: 1, sz: 11, c: '#FFFFFF', fill: UNGU, fmt: 'rp', v: 'center' }); tinggi[r] = 22; r++;
  for (const x of (inv.pembayaran || []).filter((p) => !p.batal)) tot(`${x.label} ${tglPendek(x.tgl)}`, -x.jumlah);
  if ((inv.pembayaran || []).some((p) => !p.batal) && inv.status !== 'batal') tot('Sisa tagihan', inv.sisa, { c: '#B3261E', b: 1 });
  r = Math.max(r, rc) + 1;

  const abu = { fill: '#EFEDEF' };
  sel('A' + r, 'INFORMASI PEMBAYARAN', Object.assign({ b: 1, sz: 8, c: EMAS }, abu)); ['B', 'C', 'D'].forEach((c) => sel(c + r, '', abu));
  sel('E' + r, 'Hormat kami,', { al: 'center' }); gabung('E' + r, 'G' + r);
  [['Bank', P.bank], ['No. Rekening', P.noRek], ['Atas Nama', P.atasNama]].forEach(([k, v], i) => {
    const rr = r + 1 + i;
    sel('A' + rr, k, Object.assign({ sz: 9, c: '#444444' }, abu)); gabung('A' + rr, 'B' + rr); sel('B' + rr, '', abu);
    sel('C' + rr, v || '-', Object.assign({ b: 1, sz: 11 }, abu)); gabung('C' + rr, 'D' + rr); sel('D' + rr, '', abu);
  });
  const rCat = r + 5;
  sel('A' + (r + 4), '', abu); ['B', 'C', 'D'].forEach((c) => sel(c + (r + 4), '', abu));
  sel('A' + rCat, P.catatanBayar || '', Object.assign({ i: 1, sz: 8, c: '#555555', bd: { btm: ['thin', '#999999'] } }, abu)); gabung('A' + rCat, 'D' + rCat);
  ['B', 'C', 'D'].forEach((c) => sel(c + rCat, '', Object.assign({ bd: { btm: ['thin', '#999999'] } }, abu)));
  sel('E' + rCat, P.penandatangan || '', { b: 1, al: 'center', bd: { btm: ['thin', '#999999'] } }); gabung('E' + rCat, 'G' + rCat);
  ['F', 'G'].forEach((c) => sel(c + rCat, '', { bd: { btm: ['thin', '#999999'] } }));
  r = rCat + 2;
  if (P.catatan) { kol.forEach((c) => sel(c + r, c === 'A' ? P.catatan : '', { i: 1, sz: 8, c: UNGU, al: 'center', bd: { t: ['medium', EMAS] } })); gabung('A' + r, 'G' + r); }

  const lebarKol = [6, 12, 34, 10, 11, 14, 16];
  const urutKol = (a, b) => a.col.localeCompare(b.col);
  const sheetRows = Object.keys(rows).map(Number).sort((a, b) => a - b).map((rn) => {
    const cells = rows[rn].sort(urutKol).map((c) => {
      const ref = c.col + rn;
      if (c.v === '' || c.v === null || c.v === undefined) return `<c r="${ref}" s="${c.s}"/>`;
      if (typeof c.v === 'number') return `<c r="${ref}" s="${c.s}"><v>${c.v}</v></c>`;
      return `<c r="${ref}" s="${c.s}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(c.v)}</t></is></c>`;
    }).join('');
    return `<row r="${rn}"${tinggi[rn] ? ` ht="${tinggi[rn]}" customHeight="1"` : ''}>${cells}</row>`;
  }).join('');
  const adaLogo = !!logo;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
<cols>${lebarKol.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${sheetRows}</sheetData>
${merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}
<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>
${adaLogo ? '<drawing r:id="rId1"/>' : ''}
</worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0;-#,##0"/><numFmt numFmtId="165" formatCode="#,##0.00"/></numFmts>
<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${adaLogo ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ''}</Types>` },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Invoice" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Invoice!$A$1:$G$${r}</definedName></definedNames></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/styles.xml', data: styles },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ];
  if (adaLogo) {
    const EMU = 9525, tinggiPx = 82, lebarPx = Math.round(tinggiPx * 473 / 305);
    files.push(
      { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>' },
      { name: 'xl/drawings/_rels/drawing1.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/logo.png"/></Relationships>' },
      { name: 'xl/drawings/drawing1.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>${4 * EMU}</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>${4 * EMU}</xdr:rowOff></xdr:from><xdr:ext cx="${lebarPx * EMU}" cy="${tinggiPx * EMU}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Logo"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${lebarPx * EMU}" cy="${tinggiPx * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>` },
      { name: 'xl/media/logo.png', data: logo },
    );
  }
  return buildZipStore(files.map((f) => ({ name: f.name, data: Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8') })));
}

// ==================== CSV (satu invoice) ====================
function invoiceCsv(inv, pel, P) {
  const rows = [
    ['Invoice', inv.nomor], ['Tanggal', inv.tanggal], ['Ditagihkan kepada', pel.nama], ['Perihal / kegiatan', inv.perihal || ''],
    ['Jenis', JENIS[inv.jenis] || inv.jenis], ['Jatuh tempo', inv.jatuhTempo || ''], ['Tanggal ambil/acara', inv.tanggalAcara ? inv.tanggalAcara + (inv.jamAcara ? ' ' + inv.jamAcara : '') : ''],
    [],
    ['No', 'Tanggal', 'Uraian', 'Jumlah', 'Satuan', 'Harga (Rp)', 'Total (Rp)'],
    ...inv.items.map((x, k) => [k + 1, x.tanggal || '', x.nama, x.qty, x.satuan || '', Math.round(x.harga * 100) / 100, jumlahBaris(x)]),
    [],
    ['', '', '', '', '', 'Subtotal', inv.subtotal],
    ['', '', '', '', '', 'Diskon', inv.diskon ? -inv.diskon : 0],
    ...(inv.pajak && inv.pajakRp ? [['', '', '', '', '', pajakLabel(inv.pajak), inv.pajak.mode === 'potong' ? -inv.pajakRp : inv.pajakRp]] : []),
    ...(inv.ongkir ? [['', '', '', '', '', 'Ongkir', inv.ongkir]] : []),
    ['', '', '', '', '', 'Total tagihan', inv.total],
    ['', '', '', '', '', 'Sudah dibayar', inv.dibayar || 0],
    ['', '', '', '', '', 'Sisa', inv.status === 'batal' ? 0 : inv.sisa],
    ['Terbilang', terbilang(inv.total)],
    [],
    ['Bank', P.bank || ''], ['No. rekening', P.noRek || ''], ['Atas nama', P.atasNama || ''],
  ];
  const sel = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  return '﻿' + rows.map((r) => r.map(sel).join(',')).join('\r\n');
}

// ==================== PDF daftar invoice ====================
function daftarPdf(list, namaPel, from, to, P, logo) {
  const pdf = new Pdf({ judul: `Daftar Invoice ${from} sd ${to}` });
  const L = 36, R = A4.w - 36, ST = { belum: 'Belum bayar', dp: 'DP / sebagian', lunas: 'Lunas', batal: 'Batal' };
  const K = [[L, 'Nomor', 'left'], [L + 74, 'Tanggal', 'left'], [L + 128, 'Pelanggan / perihal', 'left'], [L + 345, 'Total', 'right'], [L + 405, 'Dibayar', 'right'], [L + 465, 'Sisa', 'right'], [L + 470, 'Status', 'left']];
  const kepala = (y) => { pdf.kotak(L, y, R - L, 18, { isi: UNGU }); K.forEach(([x, t, a]) => pdf.teks(x + (a === 'left' ? 4 : 0), y + 12, t.toUpperCase(), { font: 'bold', size: 7.5, color: '#FFFFFF', align: a })); return y + 18; };
  pdf.tambahHalaman();
  let y = 36;
  if (logo && pdf.gambarPng(logo, L, y, 70)) { /* logo */ }
  pdf.teks(R, y + 16, P.nama, { font: 'bold', size: 12, color: UNGU, align: 'right' });
  pdf.teks(R, y + 36, 'DAFTAR INVOICE', { font: 'bold', size: 16, color: EMAS, align: 'right' });
  pdf.teks(R, y + 50, `${tglPanjang(from)} – ${tglPanjang(to)}`, { size: 9, color: '#444444', align: 'right' });
  y += 62; pdf.kotak(L, y, R - L, 2, { isi: UNGU }); y += 12;
  y = kepala(y);
  for (const i of list) {
    const kiri = bungkus(`${namaPel(i.pelangganId)}${i.perihal ? ' — ' + i.perihal : ''}`, 'reg', 8.5, 150);
    const h = Math.max(17, kiri.length * 10.5 + 6.5);
    if (y + h > A4.h - 70) { pdf.tambahHalaman(); y = kepala(36); }
    const yt = y + 11.5, warna = i.status === 'batal' ? '#999999' : '#222222';
    pdf.teks(L + 4, yt, i.nomor, { size: 8.5, font: 'bold', color: warna });
    pdf.teks(L + 78, yt, tglPendek(i.tanggal), { size: 8.5, color: warna });
    kiri.forEach((b, j) => pdf.teks(L + 132, yt + j * 10.5, b, { size: 8.5, color: warna }));
    pdf.teks(K[3][0], yt, rp(i.total), { size: 8.5, align: 'right', color: warna });
    pdf.teks(K[4][0], yt, rp(i.dibayar), { size: 8.5, align: 'right', color: warna });
    pdf.teks(K[5][0], yt, i.status === 'batal' ? '-' : rp(i.sisa), { size: 8.5, align: 'right', color: i.sisa && i.status !== 'batal' ? '#B3261E' : warna });
    pdf.teks(K[6][0] + 4, yt, ST[i.status] + (i.telat ? ' !' : ''), { size: 8, color: i.telat ? '#B3261E' : warna });
    y += h; pdf.garis(L, y, R, y, { warna: '#CCCCCC', tebal: 0.4, putus: [1, 2] });
  }
  if (!list.length) { pdf.teks(L + 4, y + 16, 'Tidak ada invoice pada periode ini.', { size: 9, color: ABU }); y += 24; }
  const aktif = list.filter((i) => i.status !== 'batal');
  if (y + 60 > A4.h - 40) { pdf.tambahHalaman(); y = 36; }
  y += 8; pdf.kotak(L, y, R - L, 20, { isi: '#F3EEF2' });
  pdf.teks(L + 6, y + 13.5, `Total ${aktif.length} invoice aktif`, { font: 'bold', size: 9 });
  pdf.teks(K[3][0], y + 13.5, rp(aktif.reduce((s, i) => s + i.total, 0)), { font: 'bold', size: 9, align: 'right' });
  pdf.teks(K[4][0], y + 13.5, rp(aktif.reduce((s, i) => s + i.dibayar, 0)), { font: 'bold', size: 9, align: 'right' });
  pdf.teks(K[5][0], y + 13.5, rp(aktif.reduce((s, i) => s + i.sisa, 0)), { font: 'bold', size: 9, align: 'right', color: '#B3261E' });
  pdf.halaman.forEach((h, i) => { pdf.cur = h; pdf.teks(R, A4.h - 20, `Halaman ${i + 1} dari ${pdf.halaman.length}`, { size: 7.5, color: ABU, align: 'right' }); });
  return pdf.buat();
}

module.exports = { invoicePdf, invoiceXlsx, invoiceCsv, daftarPdf, namaFile };
