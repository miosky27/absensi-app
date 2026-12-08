// Kwitansi per pembayaran invoice: PDF (siap kirim/cetak), Excel (bisa diedit), dan CSV.
// Tata letak mengikuti kwitansi umum ukuran A5 mendatar: logo + kop di kiri atas, judul KWITANSI
// di kanan, garis, baris isian (Nomor, Telah diterima dari, Sejumlah uang, Untuk pembayaran),
// lalu kota + tanggal + tanda tangan di kiri bawah dan kotak nominal di kanan bawah.
// Logo dipakai juga sebagai watermark tipis di tengah. Data berasal dari invoice.kwitansiData().
const { Pdf, A5_MENDATAR, bungkus } = require('./pdf-mini');
const { lembarBergaya } = require('./xlsx-gaya');

const UNGU = '#6E2A63', EMAS = '#E39B2D', ABU = '#555555', TINT = '#F3ECF2';
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const angka = new Intl.NumberFormat('id-ID');
const rp = (v) => 'Rp ' + angka.format(Math.round(Number(v) || 0));
const tglPanjang = (s) => { if (!s) return ''; const [y, m, d] = s.split('-'); return `${+d} ${BULAN[+m - 1]} ${y}`; };
const kotaTanggal = (k) => `${k.profil.kota ? k.profil.kota + ', ' : ''}${tglPanjang(k.tanggal)}`;
const catatanKaki = (k) => `Kwitansi ini adalah bukti pembayaran yang sah atas Invoice ${k.invoiceNomor}. Mohon disimpan sebagai arsip.`;

// Nama file: "Kwitansi KW-0001-ECB-XII-26 Bu Sinta" (garis miring jadi tanda hubung).
function namaFile(k) {
  const bersih = (s) => String(s || '').replace(/\//g, '-').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return `Kwitansi ${bersih(k.nomor)} ${bersih(k.diterimaDari)}`.trim().slice(0, 120);
}

// ==================== PDF ====================
function kwitansiPdf(k, logo, ttd) {
  const P = k.profil, namaTtd = P.penandatanganKw || P.penandatangan, UK = A5_MENDATAR;
  const pdf = new Pdf({ judul: `Kwitansi ${k.nomor}`, ukuran: UK });
  const L = 34, R = UK.w - 34;
  pdf.tambahHalaman();
  pdf.kotak(16, 16, UK.w - 32, UK.h - 32, { garis: '#BBBBBB', tebal: 0.75 });

  // Watermark logo di tengah, sangat tipis (digambar lebih dulu supaya berada di belakang teks).
  if (logo) pdf.gambarPng(logo, UK.w / 2 - 150, 120, 300, 0, { opasitas: 0.07 });

  // Kop: logo, lalu nama usaha + alamat + telepon di sebelahnya.
  let xKop = L;
  if (logo && pdf.gambarPng(logo, L, 30, 84)) xKop = L + 96;
  let y = 44;
  pdf.teks(xKop, y, P.nama, { font: 'bold', size: 12, color: UNGU });
  for (const b of bungkus(P.alamat, 'reg', 8, 240)) { y += 11; pdf.teks(xKop, y, b, { size: 8, color: '#444444' }); }
  const kontak = [P.telp && 'Telp. ' + P.telp, P.email].filter(Boolean).join(' · ');
  if (kontak) { y += 11; pdf.teks(xKop, y, kontak, { size: 8, color: '#444444' }); }
  pdf.teks(R, 62, 'KWITANSI', { font: 'bold', size: 24, color: EMAS, align: 'right' });
  const yGaris = Math.max(y + 12, 96);
  pdf.kotak(L, yGaris, R - L, 2, { isi: UNGU });

  // Baris isian
  const XL = L, XT = L + 128, XI = L + 138, LEBAR_ISI = R - XI;
  let yb = yGaris + 28;
  const baris = (label, isi, o = {}) => {
    pdf.teks(XL, yb, label, { size: 10, color: ABU });
    pdf.teks(XT, yb, ':', { size: 10, color: ABU });
    const potong = bungkus(isi || '-', o.font || 'reg', 10.5, LEBAR_ISI);
    potong.forEach((b, i) => pdf.teks(XI, yb + i * 14, b, { font: o.font || 'reg', size: 10.5, color: o.color || '#222222' }));
    yb += Math.max(1, potong.length) * 14 + 9;
  };
  baris('Nomor', k.nomor, { font: 'bold', color: UNGU });
  baris('Telah diterima dari', k.diterimaDari, { font: 'bold' });
  baris('Sejumlah uang', k.terbilang, { font: 'boldItalic' });
  baris('Untuk pembayaran', k.untuk);

  // Bagian bawah: kota + tanggal + tanda tangan (kiri), nominal (kanan), catatan kaki.
  const yBawah = Math.max(yb + 6, UK.h - 128);
  pdf.teks(L, yBawah, kotaTanggal(k), { size: 10 });
  pdf.teks(L, yBawah + 14, P.nama, { font: 'bold', size: 10, color: UNGU });
  pdf.garis(L, yBawah + 62, L + 160, yBawah + 62, { warna: '#888888', tebal: 0.6 });
  if (ttd) pdf.gambarMuat(ttd, L, yBawah + 18, 150, 42);
  if (namaTtd) pdf.teks(L, yBawah + 75, namaTtd, { font: 'bold', size: 10 });

  const KW = 210, KH = 46, kx = R - KW, ky = yBawah + 6;
  pdf.kotak(kx, ky, KW, KH, { isi: TINT, garis: UNGU, tebal: 0.75 });
  pdf.teks(kx + KW / 2, ky + 30, rp(k.jumlah), { font: 'bold', size: 18, color: UNGU, align: 'center' });
  if (k.metode) pdf.teks(R, ky + KH + 13, 'Dibayar via ' + k.metode, { size: 8, color: ABU, align: 'right' });

  pdf.teks(L, UK.h - 26, catatanKaki(k), { font: 'italic', size: 7, color: '#777777' });

  // Cap BATAL kalau pembayarannya sudah dibatalkan di Keuangan.
  if (k.batal) {
    pdf.teksPutar(UK.w / 2, UK.h / 2 + 10, 'BATAL', -16, { font: 'bold', size: 64, color: '#C0392B', opasitas: 0.3 });
    if (k.alasanBatal) pdf.teks(UK.w / 2, UK.h / 2 + 52, 'Alasan: ' + k.alasanBatal, { size: 9, color: '#C0392B', align: 'center' });
  }
  return pdf.buat();
}

// ==================== Excel (bergaya, bisa diedit) ====================
function kwitansiXlsx(k, logo, ttd) {
  const P = k.profil, namaTtd = P.penandatanganKw || P.penandatangan;
  const { sel, gabung, tinggi, buat } = lembarBergaya();
  const kol = ['A', 'B', 'C', 'D', 'E', 'F'];
  const abu = '#444444';

  // Kop: logo di A1:B4, teks kop di C1:D4, KWITANSI di E1:F3.
  const xKop = logo ? 'C' : 'A', akhirKop = 'D';
  sel(xKop + '1', P.nama, { b: 1, sz: 12, c: UNGU }); gabung(xKop + '1', akhirKop + '1');
  sel(xKop + '2', P.alamat, { sz: 8, c: abu, wrap: 1, v: 'top' }); gabung(xKop + '2', akhirKop + '2');
  sel(xKop + '3', [P.telp && 'Telp. ' + P.telp, P.email].filter(Boolean).join(' · '), { sz: 8, c: abu, v: 'top' }); gabung(xKop + '3', akhirKop + '3');
  sel('E1', 'KWITANSI', { b: 1, sz: 22, c: EMAS, al: 'right', v: 'center' }); gabung('E1', 'F3');
  tinggi[1] = 20; tinggi[2] = 24; tinggi[3] = 16; tinggi[4] = 14;
  kol.forEach((c) => sel(c + '5', '', { bd: { btm: ['thick', UNGU] } })); tinggi[5] = 6;

  // Baris isian: label A:B, isi C:F.
  let r = 7;
  const baris = (label, isi, o = {}) => {
    sel('A' + r, label, { sz: 10, c: ABU, v: 'top' }); gabung('A' + r, 'B' + r);
    sel('C' + r, isi || '-', Object.assign({ sz: 10.5, wrap: 1, v: 'top' }, o)); gabung('C' + r, 'F' + r);
    tinggi[r] = String(isi || '').length > 70 ? 32 : 20;
    r++;
  };
  baris('Nomor', k.nomor, { b: 1, c: UNGU });
  baris('Telah diterima dari', k.diterimaDari, { b: 1 });
  baris('Sejumlah uang', k.terbilang, { b: 1, i: 1 });
  baris('Untuk pembayaran', k.untuk);
  r++;

  // Kota + tanggal, nama usaha, ruang tanda tangan (kiri); nominal (kanan).
  const rB = r;
  sel('A' + rB, kotaTanggal(k), { sz: 10 }); gabung('A' + rB, 'C' + rB);
  sel('A' + (rB + 1), P.nama, { b: 1, sz: 10, c: UNGU }); gabung('A' + (rB + 1), 'C' + (rB + 1));
  sel('E' + rB, Math.round(k.jumlah), { b: 1, sz: 16, c: UNGU, fill: TINT, fmt: 'rp', al: 'left', v: 'center' }); sel('F' + rB, '', { fill: TINT });
  sel('E' + (rB + 1), '', { fill: TINT }); sel('F' + (rB + 1), '', { fill: TINT }); gabung('E' + rB, 'F' + (rB + 1));
  sel('D' + rB, 'Rp', { b: 1, sz: 16, c: UNGU, fill: TINT, al: 'right', v: 'center' }); sel('D' + (rB + 1), '', { fill: TINT }); gabung('D' + rB, 'D' + (rB + 1));
  tinggi[rB] = 20; tinggi[rB + 1] = 20; tinggi[rB + 2] = 22; tinggi[rB + 3] = 22; tinggi[rB + 4] = 22;
  if (k.metode) { sel('E' + (rB + 2), 'Dibayar via ' + k.metode, { sz: 8, c: ABU, al: 'right' }); gabung('E' + (rB + 2), 'F' + (rB + 2)); }
  const rTtd = rB + 5;
  ['A', 'B'].forEach((c) => sel(c + rTtd, c === 'A' ? (namaTtd || '') : '', { b: 1, sz: 10, bd: { t: ['thin', '#888888'] } }));
  gabung('A' + rTtd, 'B' + rTtd);
  if (k.batal) { sel('D' + (rB + 3), 'DIBATALKAN' + (k.alasanBatal ? ' — ' + k.alasanBatal : ''), { b: 1, sz: 11, c: '#C0392B', al: 'right' }); gabung('D' + (rB + 3), 'F' + (rB + 3)); }
  r = rTtd + 2;
  sel('A' + r, catatanKaki(k), { i: 1, sz: 7, c: '#777777' }); gabung('A' + r, 'F' + r);

  // Tanda tangan di baris rB+2 .. rB+4 (kolom A:B ≈ 180 px), di atas garis nama.
  const gTtd = ttd ? [{ png: ttd, kol: 0, baris: rB + 1, offX: 4, offY: 2, tinggiPx: Math.min(56, 170 * ttd.readUInt32BE(20) / ttd.readUInt32BE(16)) }] : [];
  return buat({ nama: 'Kwitansi', lebarKol: [13, 13, 24, 12, 16, 16], kolAkhir: 'F', barisAkhir: r, logo, logoTinggiPx: 60, orientasi: 'landscape', gambar: gTtd });
}

// ==================== CSV ====================
function kwitansiCsv(k) {
  const esc = (v) => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const rows = [
    ['Kwitansi', k.nomor], ['Tanggal', k.tanggal], ['Telah diterima dari', k.diterimaDari],
    ['Sejumlah uang', k.terbilang], ['Jumlah (Rp)', Math.round(k.jumlah)], ['Untuk pembayaran', k.untuk],
    ['Metode', k.metode], ['Invoice', k.invoiceNomor], ['Status', k.batal ? 'Dibatalkan' + (k.alasanBatal ? ': ' + k.alasanBatal : '') : 'Sah'],
  ];
  return '﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

module.exports = { kwitansiPdf, kwitansiXlsx, kwitansiCsv, namaFile };
