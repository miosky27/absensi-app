// Tes otomatis perhitungan gaji & absensi. Tanpa dependency: pakai node:test bawaan Node.
// Jalankan: npm test
//
// Setiap tes menjalankan server asli di folder data sementara, mengisi data contoh langsung
// ke file JSON, lalu memeriksa hasil API. Periode yang dipakai sudah lewat (Sep-Okt 2026),
// jadi hasilnya tidak tergantung tanggal hari ini.
const test = require('node:test');
const portKosong = require('./helpers/port');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FROM = '2026-09-26';
const TO = '2026-10-25'; // 30 hari
const ADMIN_EMAIL = 'test@example.invalid';
const ADMIN_PASSWORD = 'test-only-hub-pass';

function daysBetween(from, to) {
  const out = [];
  const d = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  while (d <= end) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}

let seq = 0;
function rec(employee, type, dateKey, timeHHMM, extra = {}) {
  seq += 1;
  return {
    id: `t${seq}`, phone: '', employee, type, dateKey, timeHHMM,
    nearestLocation: 'Kantor Tes', withinRadius: true, distanceMeters: 0,
    shift: type === 'masuk' ? 'Shift 1' : null,
    shiftStart: type === 'masuk' ? '08:00' : null,
    shiftEnd: type === 'masuk' ? '16:00' : null,
    ...extra,
  };
}

async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'absensi-test-'));
  const port = await portKosong();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, HUB_STORAGE: '', ADMIN_EMAIL: 'test@example.invalid', ADMIN_PASSWORD: 'test-only-hub-pass', DATA_DIR: dataDir, PORT: String(port) },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { await fetch(base + '/'); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  const login = await (await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  })).json();
  const auth = { Authorization: 'Bearer ' + login.token };
  const file = (name) => path.join(dataDir, name);
  const read = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  const write = (name, data) => fs.writeFileSync(file(name), JSON.stringify(data, null, 2));

  // Konfigurasi dasar: 1 lokasi, Shift 1 08:00-16:00, gaji 3jt (100rb/hari), jatah off 5.
  const config = read('config.json');
  config.locations = [{
    name: 'Kantor Tes', lat: 0, lng: 0, radiusMeters: 100, maxDistanceMeters: 1000,
    shifts: [{ name: 'Shift 1', startTime: '08:00', endTime: '16:00' }, { name: 'Shift 2', startTime: '13:00', endTime: '21:00' }],
  }];
  config.employees = [];
  config.jatahOffPerPeriode = 5;
  config.pengaliPotonganOff = 2;
  config.uangMakanPerHari = 10000;
  config.uangTransportPerHari = 5000;
  config.toleransiTerlambatMenit = 15;
  write('config.json', config);

  const addEmployee = (name, phone, tanggalMasuk) => {
    const c = read('config.json');
    c.employees.push({
      phone, name, namaDepan: name, namaBelakang: '', idNumber: '', position: 'Staff', email: '',
      tanggalMasuk, status: 'aktif', photoFilename: null, gajiPokok: 3000000, upahLemburPerJam: 0,
      tunjanganFungsional: 0, tunjanganNatura: 0, dapatUangMakan: true,
    });
    write('config.json', c);
  };
  const get = async (p) => (await fetch(base + p, { headers: auth })).json();
  const send = async (method, p, body) => {
    const res = await fetch(base + p, {
      method, headers: { ...auth, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const payrollOf = async (name, from = FROM, to = TO) => {
    const d = await get(`/api/payroll?from=${from}&to=${to}`);
    return { ...d, p: d.payroll.find((x) => x.employee === name) };
  };
  const stop = () => { proc.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); };
  return { base, auth, read, write, addEmployee, get, send, payrollOf, stop };
}

test('aturan alpa, lupa absen, dan sakit untuk karyawan yang sudah lama bekerja', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Andi', '0811', '2025-01-01');
  const days = daysBetween(FROM, TO);
  const records = [];
  // 30 hari: hari 0 lupa pulang, hari 1 lupa masuk, hari 2 sakit, hari 24-29 alpa (6 hari),
  // sisanya hadir lengkap tepat waktu.
  days.forEach((dk, i) => {
    if (i === 2 || i >= 24) return;
    if (i !== 1) records.push(rec('Andi', 'masuk', dk, '08:00'));
    if (i !== 0) records.push(rec('Andi', 'keluar', dk, '16:00'));
  });
  s.write('records.json', records);
  s.write('leaves.json', [{ id: 'l1', employee: 'Andi', type: 'sakit', startDate: days[2], endDate: days[2], status: 'approved', createdAt: '2026-09-01' }]);

  const { p } = await s.payrollOf('Andi');
  assert.equal(p.hariHadir, 23, 'lupa absen tetap dihitung hadir');
  assert.equal(p.lupaAbsenHari, 2);
  assert.equal(p.hariSakit, 1);
  assert.equal(p.hariTidakHadir, 6, 'sakit bukan alpa');
  assert.equal(p.offBerlebih, 1, '6 alpa - jatah 5 = 1');
  assert.equal(p.potonganOff, 200000, '1 hari x 2x upah harian 100rb');
  assert.equal(p.uangMakan, 23 * 10000, 'sakit tidak dapat uang makan, lupa absen dapat');
  assert.equal(p.uangTransport, 23 * 5000);
  assert.equal(p.lemburAwalJam + p.lemburAkhirJam, 0, 'lupa absen tidak menimbulkan lembur');
  assert.equal(p.potonganPulangCepat, 0, 'lupa absen tidak dianggap pulang cepat');

  // Tampilan harian: jam yang kosong diisi sesuai shift.
  const lupaPulang = await s.get(`/api/records?date=${days[0]}`);
  assert.deepEqual(lupaPulang.lupaAbsen.Andi, { type: 'keluar', jam: '16:00', shift: 'Shift 1' });
  const lupaMasuk = await s.get(`/api/records?date=${days[1]}`);
  assert.deepEqual(lupaMasuk.lupaAbsen.Andi, { type: 'masuk', jam: '08:00', shift: 'Shift 1' });
});

test('karyawan baru masuk di tengah periode: potongan 1x sebelum masuk, jatah off prorata', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Budi', '0812', '2026-10-11'); // 15 hari terakhir periode
  s.write('records.json', []);
  const { p } = await s.payrollOf('Budi');
  assert.equal(p.hariTidakHadir, 30);
  assert.equal(p.offBerlebih, 15 + 13, '15 hari sebelum masuk + (15 - jatah 2)');
  assert.equal(p.potonganOff, 15 * 100000 + 13 * 200000);
});

test('lembur di Rekap Absensi sama dengan slip gaji', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Citra', '0813', '2025-01-01');
  const dk = '2026-10-01';
  s.write('records.json', [
    rec('Citra', 'masuk', dk, '07:40'), // 20 menit lembur awal -> 0,5 jam
    rec('Citra', 'keluar', dk, '16:50'), // 50 menit lembur akhir -> 1 jam
  ]);
  const { p } = await s.payrollOf('Citra');
  assert.equal(p.lemburAwalJam, 0.5);
  assert.equal(p.lemburAkhirJam, 1);
  const rekap = await s.get(`/api/summary?from=${FROM}&to=${TO}`);
  assert.equal(rekap.summary.find((x) => x.employee === 'Citra').lemburJam, 1.5);
});

test('kunci periode menyimpan angka gaji dan memblokir edit absen', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Dewi', '0814', '2025-01-01');
  s.write('records.json', [rec('Dewi', 'masuk', '2026-10-01', '08:00'), rec('Dewi', 'keluar', '2026-10-01', '16:00')]);
  const before = (await s.payrollOf('Dewi')).p;

  const lock = await s.send('POST', '/api/payroll/lock', { from: FROM, to: TO });
  assert.equal(lock.status, 200);

  // Data berubah di belakang layar -> slip periode terkunci tetap sama.
  const recs = s.read('records.json');
  recs.push(rec('Dewi', 'masuk', '2026-10-02', '08:00'));
  s.write('records.json', recs);
  const locked = await s.payrollOf('Dewi');
  assert.equal(locked.locked, true);
  assert.equal(locked.p.hariHadir, before.hariHadir);

  const manual = await s.send('POST', '/api/records/manual', {
    phone: '0814', type: 'keluar', dateKey: '2026-10-03', timeHHMM: '16:00',
  });
  assert.equal(manual.status, 400, 'absen di periode terkunci ditolak');

  const overlap = await s.send('POST', '/api/payroll/lock', { from: '2026-10-20', to: '2026-11-25' });
  assert.equal(overlap.status, 400, 'periode tumpang tindih ditolak');
});

test('sesi login admin: token acak, logout mencabut token', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  const ok = await fetch(s.base + '/api/config', { headers: s.auth });
  assert.equal(ok.status, 200);
  const cfg = await ok.json();
  assert.equal(cfg.adminPassword, undefined, 'password admin tidak dikirim ke browser');
  assert.equal(cfg.ownerPasswordHash, undefined, 'hash password owner tidak dikirim ke browser');
  assert.notEqual(s.auth.Authorization.slice(7).length, 0);
  const sessionsFile = JSON.stringify(s.read('sessions.json'));
  assert.ok(!sessionsFile.includes(s.auth.Authorization.slice(7)), 'token asli tidak disimpan di server');

  await fetch(s.base + '/api/logout', { method: 'POST', headers: s.auth });
  const after = await fetch(s.base + '/api/config', { headers: s.auth });
  assert.equal(after.status, 401, 'token tidak berlaku setelah logout');
});

test('buka kunci periode hanya dengan password owner', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Eka', '0815', '2025-01-01');
  s.write('records.json', []);
  await s.send('POST', '/api/payroll/lock', { from: FROM, to: TO });
  const unlock = (pw) => fetch(`${s.base}/api/payroll/lock?from=${FROM}&to=${TO}`, {
    method: 'DELETE', headers: { ...s.auth, ...(pw ? { 'X-Owner-Password': pw } : {}) },
  });

  assert.equal((await unlock('apa-saja')).status, 403, 'belum ada password owner -> ditolak');
  assert.equal((await s.send('POST', '/api/owner-password', { newPassword: 'test-only-hub-pass' })).status, 400, 'tidak boleh sama dengan password admin');
  assert.equal((await s.send('POST', '/api/owner-password', { newPassword: 'rahasia-owner' })).status, 200);
  assert.equal((await s.send('POST', '/api/owner-password', { newPassword: 'ganti-tanpa-lama' })).status, 403, 'ganti butuh password lama');
  assert.equal((await s.send('POST', '/api/config', { ownerPasswordHash: 'x' })).status, 200);
  assert.equal((await unlock('salah')).status, 403);
  assert.equal((await unlock('rahasia-owner')).status, 200, 'password owner benar -> kunci terbuka');
  assert.equal((await s.payrollOf('Eka')).locked, false);
});

test('pengingat lupa absen muncul sekali di notifikasi karyawan', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Fajar', '0816', '2025-01-01');
  const dk = (offset) => {
    const d = new Date(Date.now() + 7 * 3600 * 1000); // tanggal Jakarta
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  s.write('records.json', [
    rec('Fajar', 'masuk', dk(-2), '08:00', { phone: '0816' }), // lupa pulang
    rec('Fajar', 'keluar', dk(-3), '16:05', { phone: '0816' }), // lupa masuk
    rec('Fajar', 'masuk', dk(-4), '08:00', { phone: '0816' }), rec('Fajar', 'keluar', dk(-4), '16:00', { phone: '0816' }),
  ]);
  const first = (await s.get('/api/my-notifications?phone=0816')).notifications.filter((n) => n.type === 'lupa_absen');
  const second = (await s.get('/api/my-notifications?phone=0816')).notifications.filter((n) => n.type === 'lupa_absen');
  assert.equal(first.length, 2);
  assert.equal(second.length, 2, 'tidak dobel saat aplikasi dibuka lagi');
  assert.ok(first.some((n) => n.message.includes('lupa absen pulang') && n.message.includes('16:00')));
  assert.ok(first.some((n) => n.message.includes('lupa absen masuk') && n.message.includes('08:00')));
});

test('tunjangan natura otomatis 10% dari gaji pokok', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Gita', '0817', '2025-01-01'); // gaji pokok 3.000.000, natura di data = 0
  s.write('records.json', []);
  const { p } = await s.payrollOf('Gita');
  assert.equal(p.tunjanganNatura, 300000);
});

test('pilihan Dapat Tunjangan Natura dan Dapat Kerajinan per karyawan', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Hadi', '0818', '2025-01-01');
  s.addEmployee('Ira', '0819', '2025-01-01');
  const c = s.read('config.json');
  const ira = c.employees.find((e) => e.name === 'Ira');
  ira.dapatTunjanganNatura = false;
  ira.dapatKerajinan = false;
  s.write('config.json', c);
  // Hadir penuh tepat waktu supaya memenuhi syarat kerajinan.
  const recs = [];
  daysBetween(FROM, TO).forEach((dk) => ['Hadi', 'Ira'].forEach((n) => {
    recs.push(rec(n, 'masuk', dk, '08:00'), rec(n, 'keluar', dk, '16:00'));
  }));
  s.write('records.json', recs);
  const hadi = (await s.payrollOf('Hadi')).p;
  const irap = (await s.payrollOf('Ira')).p;
  assert.equal(hadi.tunjanganNatura, 300000);
  assert.equal(hadi.kerajinanEligible, true);
  assert.equal(hadi.kerajinan, Math.round(hadi.totalPendapatan * 0.1), 'kerajinan 10% dari total pendapatan');
  assert.equal(irap.tunjanganNatura, 0, 'tidak dicentang -> tanpa natura');
  assert.equal(irap.kerajinan, 0, 'tidak dicentang -> tanpa kerajinan');
});

test('export karyawan berupa Excel dan file itu bisa diimport lagi', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Joko', '0820', '2025-01-01');
  const res = await fetch(s.base + '/api/employees/export', { headers: s.auth });
  assert.match(res.headers.get('content-disposition'), /data-karyawan\.xlsx/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'file .xlsx (zip)');
  const imp = await s.send('POST', '/api/employees/import', { xlsxBase64: buf.toString('base64') });
  assert.equal(imp.status, 200);
  assert.equal(imp.body.updated, 1);
});

test('karyawan resign di tengah periode: alpa sejak tanggal resign cuma dipotong 1x upah harian', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Chintya', '0813', '2025-01-01');
  const c = s.read('config.json');
  c.employees[0].tanggalResign = '2026-10-16'; // 10 hari terakhir periode (16-25 Okt)
  s.write('config.json', c);
  s.write('records.json', []);
  const { p } = await s.payrollOf('Chintya');
  assert.equal(p.hariTidakHadir, 30);
  // 20 hari sebelum resign (26 Sep-15 Okt): jatah 5 -> 15 kena 2x. 10 hari setelah resign kena 1x, tidak pakai jatah
  assert.equal(p.offBerlebih, 15 + 10, '15 alpa sebelum resign di atas jatah + 10 alpa setelah resign');
  assert.equal(p.potonganOff, 15 * 200000 + 10 * 100000, 'sebelum resign 2x, setelah resign 1x');
});

test('jadwal kerja karyawan jadi patokan kalau absen tidak punya shift', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Eka', '0815', '2025-01-01');
  const c = s.read('config.json');
  c.employees[0].jadwalMulai = '09:00';
  c.employees[0].jadwalSelesai = '17:00';
  s.write('config.json', c);
  // Absen manual tanpa shift: masuk 09:30 (jadwal 09:00, toleransi 15 menit -> terlambat 15 menit = 0,5 jam)
  s.write('records.json', [rec('Eka', 'masuk', '2026-10-05', '09:30', { shiftStart: null, shiftEnd: null })]);
  const { p } = await s.payrollOf('Eka');
  assert.equal(p.terlambatJam, 0.5, 'patokan dari jadwal karyawan, bukan default 08:00');
});

test('sakit tumpang tindih: status surat dokter ikut data yang paling baru', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Dina', '0814', '2025-01-01');
  s.write('records.json', []);
  // Pengajuan lama bersurat dokter, pengajuan baru (diedit kemudian) tanpa surat dokter.
  s.write('leaves.json', [
    { id: 'a', phone: '0814', employee: 'Dina', type: 'sakit', startDate: '2026-10-01', endDate: '2026-10-10', status: 'approved', suratDokter: true, createdAt: '2026-09-01T00:00:00Z' },
    { id: 'b', phone: '0814', employee: 'Dina', type: 'sakit', startDate: '2026-10-05', endDate: '2026-10-12', status: 'approved', suratDokter: false, createdAt: '2026-09-02T00:00:00Z', updatedAt: '2026-10-20T00:00:00Z' },
  ]);
  const { p } = await s.payrollOf('Dina');
  // Episode 1-12 Okt tanpa surat dokter: 2 hari pertama gratis, 10 hari dipotong 1x gaji harian (100rb).
  assert.equal(p.potonganSakit, 10 * 100000);
});

test('tarif lembur pagi per karyawan, siang 2 jam pertama pakai upah per jam', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Fajar', '0816', '2025-01-01');
  const c = s.read('config.json');
  c.employees[0].tarifLemburPagiPerJam = 20000;
  s.write('config.json', c);
  // Shift 08:00-16:00: datang 06:00 (lembur pagi 2 jam), pulang 18:00 (lembur siang 2 jam)
  s.write('records.json', [
    rec('Fajar', 'masuk', '2026-10-05', '06:00'),
    rec('Fajar', 'keluar', '2026-10-05', '18:00'),
  ]);
  const { p } = await s.payrollOf('Fajar');
  assert.equal(p.lemburAwalJam, 2);
  assert.equal(p.lemburAkhirJam, 2);
  assert.equal(p.lemburAwalRp, 2 * 20000);
  // lembur siang 2 jam pertama = upah per jam karyawan (3jt / 240 = 12.500)
  assert.equal(p.lemburAkhirRp, 2 * 12500);
});

test('tarif lembur kosong: pakai gaji pokok / 240', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Gita', '0817', '2025-01-01');
  s.write('records.json', [
    rec('Gita', 'masuk', '2026-10-05', '06:00'),
    rec('Gita', 'keluar', '2026-10-05', '18:00'),
  ]);
  const { p } = await s.payrollOf('Gita');
  // gaji pokok 3jt / 240 = 12.500 per jam
  assert.equal(p.lemburAwalRp, 2 * 12500);
  assert.equal(p.lemburAkhirRp, 2 * 12500);
});

test('lembur siang: 2 jam pertama upah per jam, jam berikutnya tarif lanjutan', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Hana', '0818', '2025-01-01');
  const c = s.read('config.json');
  c.employees[0].tarifLemburSiangLanjutPerJam = 40000;
  s.write('config.json', c);
  // Shift 08:00-16:00, pulang 21:00 -> lembur siang 5 jam: 2 jam x 30rb + 3 jam x 40rb
  s.write('records.json', [
    rec('Hana', 'masuk', '2026-10-05', '08:00'),
    rec('Hana', 'keluar', '2026-10-05', '21:00'),
  ]);
  const { p } = await s.payrollOf('Hana');
  assert.equal(p.lemburAkhirJam, 5);
  // upah per jam = gaji pokok 3jt / 240 = 12.500
  assert.equal(p.lemburAkhirRp, 2 * 12500 + 3 * 40000);
});

test('lembur siang: tarif lanjutan kosong pakai upah per jam', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Irfan', '0819', '2025-01-01');
  const c = s.read('config.json');
  s.write('config.json', c);
  s.write('records.json', [
    rec('Irfan', 'masuk', '2026-10-05', '08:00'),
    rec('Irfan', 'keluar', '2026-10-05', '21:00'),
  ]);
  const { p } = await s.payrollOf('Irfan');
  assert.equal(p.lemburAkhirRp, 5 * 12500);
});

test('lembur tambahan memakai upah lembur siang', async (t) => {
  const s = await startServer();
  t.after(s.stop);
  s.addEmployee('Kiki', '0820', '2025-01-01');
  const c = s.read('config.json');
  c.employees[0].tarifLemburSiangLanjutPerJam = 40000;
  s.write('config.json', c);
  s.write('records.json', [
    rec('Kiki', 'lembur_masuk', '2026-10-05', '06:00', { shiftStart: null, shiftEnd: null }),
    rec('Kiki', 'lembur_keluar', '2026-10-05', '08:00', { shiftStart: null, shiftEnd: null }),
  ]);
  const { p } = await s.payrollOf('Kiki');
  assert.equal(p.lemburTambahanJam, 2);
  assert.equal(p.lemburTambahanRp, 2 * 40000);
});
