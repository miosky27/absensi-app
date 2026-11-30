const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// Kenapa test ini ada:
// Tanggal "hari ini"/"bulan ini" di seluruh aplikasi HARUS dihitung di zona Asia/Jakarta,
// bukan UTC. Kalau ada kode yang balik pakai `new Date().toISOString().slice(0, 10)` atau
// `.slice(0, 7)` buat nentuin tanggal/bulan berjalan, maka antara jam 00:00-06:59 WIB
// (saat UTC masih tanggal "kemarin") nilainya akan beda dari tanggal yang dihitung server
// (dateKeyJakarta di server.js). Itu persis bug yang bikin status "Absensi hari ini" dan
// tombol MASUK di dashboard karyawan macet di "Memuat..." pada 2026-12-01 pagi.

// Replikasi dateKeyJakarta() di server.js, supaya test ini tidak perlu meng-import server.js
// (yang langsung membuka port saat di-require).
function dateKeyJakarta(isoTimestamp) {
  const d = new Date(isoTimestamp);
  const jakarta = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  return jakarta.toISOString().slice(0, 10);
}

// Replikasi jakartaDateKey()/jakartaMonthKey() di public/index.html dan
// hariIniJakarta()/jadwalBulanIni() di public/admin.html.
function clientDateKeyJakarta(isoTimestamp) {
  return new Date(isoTimestamp).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

test('dateKeyJakarta (server) dan toLocaleDateString Asia/Jakarta (client) selalu cocok, termasuk di sekitar pergantian hari UTC/WIB', () => {
  const momen = [
    '2026-11-30T16:59:00Z', // 23:59 WIB 30 Nov -> masih hari sama
    '2026-11-30T17:00:00Z', // 00:00 WIB 1 Des -> ganti hari di WIB, UTC masih 30 Nov
    '2026-11-30T22:44:00Z', // 05:44 WIB 1 Des -> waktu persis laporan bug user
    '2026-11-30T22:47:00Z', // 05:47 WIB 1 Des
    '2026-11-30T23:59:00Z', // 06:59 WIB 1 Des -> ujung window berbahaya
    '2026-12-01T00:00:00Z', // 07:00 WIB 1 Des -> UTC akhirnya nyusul WIB
    '2026-12-01T12:00:00Z', // siang, tidak ambigu
  ];
  for (const iso of momen) {
    const server = dateKeyJakarta(iso);
    const client = clientDateKeyJakarta(iso);
    assert.equal(client, server, `mismatch untuk ${iso}: client=${client} server=${server}`);
  }
});

test('reproduksi bug asli: new Date().toISOString() SALAH pada jam 00:00-06:59 WIB (dokumentasi, bukan kode yang dipakai lagi)', () => {
  const iso = '2026-11-30T22:47:00Z'; // 05:47 WIB
  const utcSalah = new Date(iso).toISOString().slice(0, 7);
  const jakartaBenar = clientDateKeyJakarta(iso).slice(0, 7);
  assert.equal(utcSalah, '2026-11');
  assert.equal(jakartaBenar, '2026-12');
  assert.notEqual(utcSalah, jakartaBenar, 'kalau ini sama, berarti kasusnya sudah tidak representatif lagi');
});

test('public/index.html tidak lagi memakai new Date().toISOString() untuk menghitung tanggal/bulan berjalan', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf-8');
  assert.ok(src.includes('function jakartaDateKey()'), 'helper jakartaDateKey() harus ada');
  assert.ok(src.includes('function jakartaMonthKey()'), 'helper jakartaMonthKey() harus ada');
  assert.ok(!src.includes('new Date().toISOString().slice(0, 7)'), 'jangan pakai UTC buat bulan berjalan lagi');
  assert.ok(!/historyMonthInput\.value\s*=\s*new Date\(\)\.toISOString/.test(src), 'default bulan di dashboard karyawan harus pakai jakartaMonthKey()');
});

test('public/admin.html tidak lagi memakai new Date().toISOString() untuk menghitung tanggal/bulan berjalan', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf-8');
  assert.ok(src.includes('function hariIniJakarta()'), 'helper hariIniJakarta() harus ada');
  assert.ok(!/new Date\(\)\.toISOString\(\)\.slice\(0,\s*1[07]\)/.test(src), 'jangan pakai UTC buat tanggal/bulan berjalan lagi di admin.html');
});
