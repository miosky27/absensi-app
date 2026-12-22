// Aplikasi Absensi Karyawan — server ringan tanpa dependensi eksternal
// Jalankan: node server.js
// Env opsional: PORT, ADMIN_PASSWORD, DATA_DIR (lokasi penyimpanan data persisten,
// contoh di Render: /var/data jika sudah pasang Persistent Disk dengan mount path tersebut)

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR
  ? process.env.DATA_DIR
  : path.join(ROOT, 'data');
const PHOTOS_DIR = path.join(DATA_DIR, 'photos');
const EMPLOYEE_PHOTOS_DIR = path.join(DATA_DIR, 'employee-photos');
const PUBLIC_DIR = path.join(ROOT, 'public');
const RECORDS_FILE = path.join(DATA_DIR, 'records.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const LEAVES_FILE = path.join(DATA_DIR, 'leaves.json'); // pengajuan izin/cuti
const KASBON_FILE = path.join(DATA_DIR, 'kasbon.json'); // pinjaman karyawan
const KASBON_PAYMENTS_FILE = path.join(DATA_DIR, 'kasbon_payments.json'); // cicilan/pelunasan kasbon
const NOTIFICATIONS_FILE = path.join(DATA_DIR, 'notifications.json'); // pemberitahuan untuk karyawan (status cuti/kasbon dll)
const ADMIN_NOTIFICATIONS_FILE = path.join(DATA_DIR, 'admin_notifications.json'); // pemberitahuan untuk admin (pengajuan cuti/kasbon baru)
const JADWAL_FILE = path.join(DATA_DIR, 'jadwal.json'); // jadwal kerja bulanan (hasil upload Excel + status bagikan)
const PAYROLL_LOCKS_FILE = path.join(DATA_DIR, 'payroll_locks.json'); // periode gaji yang sudah dikunci + hasil hitungannya
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const KEUANGAN_FILE = path.join(DATA_DIR, 'keuangan.json'); // modul Keuangan: akun kas + transaksi
const HPP_FILE = path.join(DATA_DIR, 'hpp.json'); // modul HPP: bahan baku + resep & kalkulasi HPP produk
const INVOICE_FILE = path.join(DATA_DIR, 'invoice.json'); // modul Invoice: pelanggan, invoice, pembayaran (uangnya di keuangan.json)
const FAILED_ATTEMPTS_FILE = path.join(DATA_DIR, 'failed_attempts.json'); // percobaan absen yang gagal (ditolak server atau GPS/kamera di HP) // sesi login admin (hash token + masa berlaku)

const PORT = process.env.PORT || 3000;

// ---------- Util: storage sederhana berbasis file JSON ----------
if(process.env.HUB_STORAGE==='sqlite'&&process.env.POS_DATABASE_URL)throw Error('Jangan gabungkan SQLite dengan POS_DATABASE_URL; migrasi PostgreSQL terpisah diperlukan.');
const {stagingCredentials}=require('./lib/login');
const security=require('./lib/security');
const delegates=require('./lib/delegates');
const stagingLogin=stagingCredentials(DATA_DIR,process.env);
const cutoverRoot=process.env.HUB_EXPECT_DISK_ROOT;
let cutoverReport=null;
if(cutoverRoot){
  try{
    cutoverReport=require('./lib/cutover').preflight(DATA_DIR,cutoverRoot);
    console.log('HUB_CUTOVER_PREFLIGHT '+JSON.stringify(cutoverReport));
  }catch(e){
    // Log only the safe error classification; malformed JSON can contain personal data.
    console.error('HUB_CUTOVER_PREFLIGHT_FAILED '+(e instanceof SyntaxError?'Invalid legacy JSON':e.code||e.message));
    if(process.env.HUB_STORAGE==='sqlite')throw Error('Production data preflight failed; SQLite startup stopped.');
  }
}
const hubStorage=require('./lib/storage').openStorage(DATA_DIR,process.env.HUB_STORAGE==='sqlite');
function ensureFile(file, defaultValue) {
  if(hubStorage)return hubStorage.ensure(file,defaultValue);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(defaultValue, null, 2),{mode:0o600});
}
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(PHOTOS_DIR)) fs.mkdirSync(PHOTOS_DIR, { recursive: true });
if (!fs.existsSync(EMPLOYEE_PHOTOS_DIR)) fs.mkdirSync(EMPLOYEE_PHOTOS_DIR, { recursive: true });
ensureFile(JADWAL_FILE, {});
ensureFile(RECORDS_FILE, []);
ensureFile(LEAVES_FILE, []);
ensureFile(KASBON_FILE, []);
ensureFile(KASBON_PAYMENTS_FILE, []);
ensureFile(NOTIFICATIONS_FILE, []);
ensureFile(ADMIN_NOTIFICATIONS_FILE, []);
ensureFile(FAILED_ATTEMPTS_FILE, []);
ensureFile(PAYROLL_LOCKS_FILE, []);
ensureFile(SESSIONS_FILE, []);
ensureFile(KEUANGAN_FILE, { mulai: null, akun: [], trx: [] });
ensureFile(HPP_FILE, { bahan: [], produk: [] });
ensureFile(INVOICE_FILE, require('./lib/invoice').emptyData());
ensureFile(CONFIG_FILE, {
  // Beberapa lokasi kantor/cabang, masing-masing punya daftar shift sendiri.
  // Karyawan memilih sendiri shift yang mereka jalani saat absen masuk.
  locations: [],
  employees: [],
  adminPassword: stagingLogin?.adminPassword || process.env.ADMIN_PASSWORD || crypto.randomBytes(32).toString('base64url'),
  adminEmail: process.env.ADMIN_EMAIL || "admin@example.invalid",
  workStartTime: "08:00", // fallback kalau record lama tidak punya data shift
  reportEmail: process.env.REPORT_EMAIL || "",
  // ---- Pengaturan perhitungan gaji ----
  uangMakanPerHari: 7000, // per hari masuk
  uangTransportPerHari: 5000, // per hari masuk
  jatahOffPerPeriode: 5, // hari tidak hadir yang masih ditoleransi per periode gajian
  pengaliPotonganOff: 2, // OFF melebihi jatah dipotong (gaji harian x pengali ini)
  toleransiTerlambatMenit: 15, // menit toleransi sebelum dianggap terlambat
  maksTerlambatUntukKerajinan: 2, // lebih dari ini dalam 1 periode, bonus kerajinan hangus
});

function writeMany(entries){if(hubStorage)return hubStorage.writeMany(entries);for(const [file,value] of entries)writeJSON(file,value)}
if(stagingLogin){
  const cfg=readJSON(CONFIG_FILE);
  if(cfg.adminEmail!==stagingLogin.adminEmail||!(cfg.adminPassword===stagingLogin.adminPassword||security.verifyPassword(cfg,stagingLogin.adminPassword))){
    writeMany([[CONFIG_FILE,{...cfg,...stagingLogin}],[SESSIONS_FILE,[]]]);
  }
}
// Convert the active credential only; archived JSON and old backups remain private and untouched.
{
 const cfg=readJSON(CONFIG_FILE);
 if(cfg.adminPassword){security.setPassword(cfg,cfg.adminPassword);writeJSON(CONFIG_FILE,cfg);}
 if(!cfg.adminPasswordHash||!cfg.adminPasswordSalt)throw Error('Admin credential missing');
}
const AUDIT_FILE=path.join(DATA_DIR,'audit.json');
const TARGETS_FILE=path.join(DATA_DIR,'business-targets.json');
const DELEGATES_FILE=path.join(DATA_DIR,'management.json');
ensureFile(AUDIT_FILE,[]);ensureFile(TARGETS_FILE,{});ensureFile(DELEGATES_FILE,{users:[],sessions:[]});
const PASSKEY_FILE=path.join(DATA_DIR,'passkeys.json');ensureFile(PASSKEY_FILE,[]);
const passkey=require('./lib/passkey');const passkeyTantangan=passkey.tantangan();
const loginAllowed=security.limiter();
const mfaPending=new Map();
function authAdminPassword(pw,otp){
 const cfg=readJSON(CONFIG_FILE);
 if(!security.verifyPassword(cfg,pw))return false;
 if(!security.consumeMfa(cfg,otp))return false;
 if(cfg.adminMfaSecret)writeJSON(CONFIG_FILE,cfg);
 return true;
}
function auditEvent(actor,module,method,status){
 try{const entries=readJSON(AUDIT_FILE);entries.push({id:crypto.randomUUID(),at:new Date().toISOString(),actor:String(actor).slice(0,80),module:String(module).slice(0,64),method,status});writeJSON(AUDIT_FILE,entries.slice(-10000));}catch(e){console.error('Audit write failed');}
}
if(cutoverRoot&&hubStorage){
  const counts=require('./lib/cutover').counts(name=>readJSON(path.join(DATA_DIR,name)));
  if(cutoverReport&&!cutoverReport.alreadyMigrated&&JSON.stringify(counts)!==JSON.stringify(cutoverReport.counts))throw Error('Imported counts do not match preflight');
  console.log('HUB_CUTOVER_ACTIVE '+JSON.stringify({storage:'sqlite',posRequested:process.env.HUB_POS_ENABLED==='1'&&process.env.HUB_POS_DATA_DIR===DATA_DIR,counts}));
}
function readJSON(file) {
  return hubStorage?hubStorage.read(file):JSON.parse(fs.readFileSync(file, 'utf8'));
}
function writeJSON(file, data) {
  if(hubStorage)return hubStorage.write(file,data);
  const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(data,null,2),{mode:0o600});fs.renameSync(tmp,file);
}

// Migrasi otomatis dari skema lama ke skema baru, supaya config.json yang
// sudah ada (dari deploy sebelumnya) tidak rusak.
function migrateConfig(config) {
  if (!config.locations && typeof config.officeLat === 'number') {
    config.locations = [
      { name: 'Kantor', lat: config.officeLat, lng: config.officeLng, radiusMeters: config.radiusMeters || 10, shifts: [] },
    ];
    delete config.officeLat;
    delete config.officeLng;
    delete config.radiusMeters;
  }
  if (!Array.isArray(config.locations)) config.locations = [];
  // Lokasi lama (sebelum fitur shift) belum punya field shifts.
  let changed = false;
  for (const loc of config.locations) {
    if (!Array.isArray(loc.shifts)) { loc.shifts = []; changed = true; }
    // Batas jarak maksimal (Task #38): lebih dari ini, absen DITOLAK (bukan cuma ditandai).
    if (loc.maxDistanceMeters === undefined) { loc.maxDistanceMeters = 50; changed = true; }
  }
  // Kode shift jadwal per jabatan (kunci = nama jabatan huruf kecil). Jabatan tanpa entri memakai kode default.
  if (!config.jadwalKodeShift || typeof config.jadwalKodeShift !== 'object') {
    config.jadwalKodeShift = { packing: { FL: { label: 'Full', jam: '05:00-17:00' } } };
    changed = true;
  }
  // Karyawan lama (sebelum fitur foto/No ID/jabatan) belum punya field-field ini.
  if (!Array.isArray(config.employees)) config.employees = [];
  for (const emp of config.employees) {
    if (emp.idNumber === undefined) { emp.idNumber = ''; changed = true; }
    if (emp.position === undefined) { emp.position = ''; changed = true; }
    if (emp.lokasiKerja === undefined) { emp.lokasiKerja = ''; changed = true; }
    if (emp.photoFilename === undefined) { emp.photoFilename = null; changed = true; }
    if (emp.gajiPokok === undefined) { emp.gajiPokok = 0; changed = true; }
    if (emp.upahLemburPerJam === undefined) { emp.upahLemburPerJam = 0; changed = true; }
    if (emp.tunjanganFungsional === undefined) { emp.tunjanganFungsional = 0; changed = true; }
    if (emp.tunjanganNatura === undefined) { emp.tunjanganNatura = 0; changed = true; }
    if (emp.dapatUangMakan === undefined) { emp.dapatUangMakan = true; changed = true; }
    if (emp.dapatTunjanganNatura === undefined) { emp.dapatTunjanganNatura = true; changed = true; }
    if (emp.dapatKerajinan === undefined) { emp.dapatKerajinan = true; changed = true; }
    if (emp.email === undefined) { emp.email = ''; changed = true; }
    if (emp.tanggalMasuk === undefined) { emp.tanggalMasuk = ''; changed = true; }
    if (emp.status === undefined) { emp.status = 'aktif'; changed = true; }
    if (emp.namaDepan === undefined || emp.namaBelakang === undefined) {
      const parts = String(emp.name || '').trim().split(/\s+/);
      emp.namaDepan = parts[0] || '';
      emp.namaBelakang = parts.slice(1).join(' ');
      changed = true;
    }
  }
  // Pengaturan gaji lama (sebelum fitur perhitungan gaji) belum punya field-field ini.
  const gajiDefaults = {
    uangMakanPerHari: 7000,
    uangTransportPerHari: 5000,
    jatahOffPerPeriode: 5,
    pengaliPotonganOff: 2,
    toleransiTerlambatMenit: 15,
    maksTerlambatUntukKerajinan: 2,
  };
  for (const key of Object.keys(gajiDefaults)) {
    if (config[key] === undefined) { config[key] = gajiDefaults[key]; changed = true; }
  }
  // Config lama (sebelum login admin pakai email) belum punya field ini.
  if (config.adminEmail === undefined) { config.adminEmail = process.env.ADMIN_EMAIL || "admin@example.invalid"; changed = true; }
  if (changed || typeof config.officeLat === 'number') writeJSON(CONFIG_FILE, config);
  return config;
}

// ---------- Parser CSV sederhana (tanpa dependensi eksternal) ----------
// Mendukung koma sebagai pemisah dan tanda kutip ganda untuk teks yang mengandung koma.
const { unzipEntries, xmlDecode, readSheetCells } = require('./lib/xlsx-read');
const { parseJadwalXlsx, jadwalUntukKaryawan, buatTemplateJadwal, normalizeName: normalizeNamaJadwal, WEEKDAY_NAMES, SHIFT_CODES } = require('./lib/jadwal');

// Jadwal disimpan per bulan + jabatan + lokasi kerja. Jadwal lama (tanpa jabatan dan lokasi) tetap memakai kunci bulan saja.
function normGrupJadwal(v) { return String(v || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
// PKL (Praktik Kerja Lapangan) tidak dibayar: dicatat kehadirannya, tapi tidak masuk perhitungan gaji.
function apakahPKL(emp) { return normGrupJadwal(emp && emp.position) === 'pkl'; }
function kunciJadwal(month, jabatan, lokasi) {
  const j = normGrupJadwal(jabatan), l = normGrupJadwal(lokasi);
  return (j || l) ? `${month}|${j}|${l}` : month;
}
// Gabungkan jadwal lama dengan upload baru untuk grup yang sama. Hari yang sama dari upload baru menggantikan yang lama.
function gabungRowsJadwal(lama, baru) {
  const map = new Map();
  for (const r of lama) map.set(normGrupJadwal(r.name), { ...r, days: { ...r.days } });
  for (const r of baru) {
    const k = normGrupJadwal(r.name);
    const ada = map.get(k);
    if (ada) { ada.name = r.name; ada.days = { ...ada.days, ...r.days }; }
    else map.set(k, { ...r, days: { ...r.days } });
  }
  return [...map.values()];
}
// Kunci kode shift: "jabatan|lokasi" (paling spesifik), "jabatan" saja, atau "" (default).
function kunciKodeShift(jabatan, lokasi) {
  const j = normGrupJadwal(jabatan), l = normGrupJadwal(lokasi);
  return j && l ? j + '|' + l : j;
}
// Urutan pencarian: jabatan+lokasi -> jabatan -> default. Mengembalikan kode dan sumbernya.
function kodeShiftUntuk(config, jabatan, lokasi) {
  const semua = config.jadwalKodeShift || {};
  const j = normGrupJadwal(jabatan), l = normGrupJadwal(lokasi);
  const kandidat = [];
  if (j && l) kandidat.push([j + '|' + l, 'jabatan-lokasi']);
  if (j) kandidat.push([j, 'jabatan']);
  kandidat.push(['', 'default']);
  for (const [k, sumber] of kandidat) {
    if (semua[k] && Object.keys(semua[k]).length) return { kode: semua[k], sumber };
  }
  return { kode: SHIFT_CODES, sumber: 'bawaan' };
}
function kodeShiftJabatan(config, jabatan, lokasi) { return kodeShiftUntuk(config, jabatan, lokasi).kode; }
function cocokGrupJadwal(emp, jabatan, lokasi) {
  return (!normGrupJadwal(jabatan) || normGrupJadwal(emp.position) === normGrupJadwal(jabatan))
    && (!normGrupJadwal(lokasi) || normGrupJadwal(emp.lokasiKerja) === normGrupJadwal(lokasi));
}
function parseXlsxRows(buf) {
  const files = unzipEntries(buf);
  const shared = [];
  if (files['xl/sharedStrings.xml']) {
    const xml = files['xl/sharedStrings.xml'].toString('utf8');
    for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(xmlDecode([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join('')));
    }
  }
  const sheetName = Object.keys(files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()[0];
  if (!sheetName) throw new Error('Sheet tidak ditemukan di file Excel');
  const xml = files[sheetName].toString('utf8');
  const rows = [];
  for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const ref = (attrs.match(/r="([A-Z]+)\d+"/) || [])[1];
      const type = (attrs.match(/t="([^"]+)"/) || [])[1];
      const inner = cm[2] || '';
      let val = '';
      if (type === 's') val = shared[Number((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1])] || '';
      else if (type === 'inlineStr') val = xmlDecode([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
      else val = xmlDecode((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || '');
      let col = row.length;
      if (ref) { col = 0; for (const ch of ref) col = col * 26 + (ch.charCodeAt(0) - 64); col -= 1; }
      while (row.length < col) row.push('');
      row[col] = val;
    }
    if (row.some((v) => String(v).trim() !== '')) rows.push(row);
  }
  return rows;
}

function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const pushField = () => { row.push(field); field = ''; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  const clean = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (inQuotes) {
      if (c === '"') {
        if (clean[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      pushField();
    } else if (c === '\n') {
      pushRow();
    } else {
      field += c;
    }
  }
  if (field.length > 0 || row.length > 0) pushRow();
  return rows.filter((r) => r.some((f) => String(f).trim() !== ''));
}

// Cari shift berdasarkan nama di dalam sebuah lokasi.
function findShift(location, shiftName) {
  if (!location || !location.shifts) return null;
  return location.shifts.find((s) => s.name === shiftName) || null;
}

// ---------- Lembur ----------
// Jam kerja standar sebelum dihitung lembur.
const JAM_KERJA_STANDAR_MENIT = 8 * 60;

// Jadwal kerja per karyawan (jam masuk & jam pulang dari form karyawan). null kalau belum diisi.
function jadwalKerjaKaryawan(config, namaKaryawan) {
  const emp = ((config && config.employees) || []).find((e) => e.name === namaKaryawan);
  if (!emp || !emp.jadwalMulai || !emp.jadwalSelesai) return null;
  return { mulai: emp.jadwalMulai, selesai: emp.jadwalSelesai };
}

function timeToMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

// Mengelompokkan records per (karyawan, tanggal), ambil jam masuk paling awal
// dan jam keluar paling akhir, lalu hitung lembur = (pulang - masuk) - 8 jam.
// Mengembalikan Map: "nama|tanggal" -> menit lembur (0 jika tidak lembur atau data tidak lengkap).
// Lembur per karyawan per tanggal, dihitung SAMA dengan slip gaji: lembur awal & akhir
// dibandingkan jadwal shift yang dipilih, plus lembur tambahan (tombol Lembur Masuk/Pulang).
// Hasil per key "employee|date" = { awal, akhir, tambahan } dalam menit; jam ditampilkan lewat
// totalLemburJam() supaya pembulatan bertingkatnya identik dengan slip gaji.
function computeLemburByEmployeeDate(records, config) {
  const daily = computePayrollDailyByEmployeeDate(records, (config && config.toleransiTerlambatMenit) || 0, config);
  const tambahan = computeLemburTambahanByEmployeeDate(records);
  const result = {};
  for (const k of Object.keys(daily)) result[k] = { awal: daily[k].lemburAwalMenit, akhir: daily[k].lemburAkhirMenit, tambahan: 0 };
  for (const k of Object.keys(tambahan)) {
    if (!result[k]) result[k] = { awal: 0, akhir: 0, tambahan: 0 };
    result[k].tambahan += tambahan[k];
  }
  return result;
}
function emptyLemburParts() { return { awal: 0, akhir: 0, tambahan: 0 }; }
function addLemburParts(acc, p) { acc.awal += p.awal; acc.akhir += p.akhir; acc.tambahan += p.tambahan; return acc; }
function totalLemburJam(p) { return roundJamBertingkat(p.awal) + roundJamBertingkat(p.akhir) + roundJamBertingkat(p.tambahan); }

// Lembur eksplisit (tombol "Lembur Masuk"/"Lembur Pulang"): di luar jadwal shift, tanpa
// potongan jam kerja standar — seluruh durasi antara Lembur Masuk dan Lembur Pulang dihitung
// sebagai jam lembur. Mengembalikan Map: "nama|tanggal" -> menit lembur tambahan.
function computeLemburTambahanByEmployeeDate(records) {
  const grouped = {};
  for (const r of records) {
    const key = r.employee + '|' + r.dateKey;
    if (!grouped[key]) grouped[key] = { masuk: null, keluar: null };
    const menit = timeToMinutes(r.timeHHMM);
    if (r.type === 'lembur_masuk') {
      if (grouped[key].masuk === null || menit < grouped[key].masuk) grouped[key].masuk = menit;
    } else if (r.type === 'lembur_keluar') {
      if (grouped[key].keluar === null || menit > grouped[key].keluar) grouped[key].keluar = menit;
    }
  }
  const result = {};
  for (const key of Object.keys(grouped)) {
    const { masuk, keluar } = grouped[key];
    result[key] = (masuk !== null && keluar !== null && keluar > masuk) ? (keluar - masuk) : 0;
  }
  return result;
}

// ---------- Perhitungan gaji (metode JADWAL: dibandingkan ke jam shift resmi) ----------
// Untuk tiap (karyawan, tanggal): shift acuan diambil dari record MASUK (karyawan memilih shift
// saat absen masuk). Dari situ dihitung:
// - lemburAwalMenit: datang sebelum jam shift mulai
// - terlambatMenit : datang sesudah jam shift mulai, dikurangi toleransi
// - lemburAkhirMenit: pulang sesudah jam shift selesai
// - pulangCepatMenit: pulang sebelum jam shift selesai (hanya jika ada record keluar hari itu)
function computePayrollDailyByEmployeeDate(records, toleransiMenit, config) {
  const grouped = {}; // key: employee|date -> { masuk, keluar, shiftStart, shiftEnd }
  for (const r of records) {
    const key = r.employee + '|' + r.dateKey;
    if (!grouped[key]) grouped[key] = { masuk: null, keluar: null, shiftStart: null, shiftEnd: null, keluarLoc: null };
    const g = grouped[key];
    if (r.type === 'masuk') {
      g.masuk = timeToMinutes(r.timeHHMM);
      if (r.shiftStart) g.shiftStart = timeToMinutes(r.shiftStart);
      if (r.shiftEnd) g.shiftEnd = timeToMinutes(r.shiftEnd);
    } else if (r.type === 'keluar') {
      g.keluar = timeToMinutes(r.timeHHMM);
      g.keluarLoc = r.nearestLocation || null;
    }
  }
  // Fallback jadwal shift standar (08:00 + 8 jam kerja) dipakai kalau record tidak punya
  // shiftStart/shiftEnd sendiri — misalnya absen yang di-input manual oleh admin (tombol
  // "+ Isi" di menu Absensi), yang tidak melalui pemilihan shift seperti absen GPS biasa.
  // Tanpa fallback ini, jam lembur/pulang-cepat tidak pernah terhitung untuk absen manual.
  const fallbackShiftStartDefault = timeToMinutes((config && config.workStartTime) || '08:00');
  const fallbackShiftEndDefault = fallbackShiftStartDefault + JAM_KERJA_STANDAR_MENIT;
  const result = {};
  for (const key of Object.keys(grouped)) {
    const g = grouped[key];
    // Jadwal kerja karyawan (dari form karyawan) jadi patokan. Kalau belum diisi, pakai default.
    const jadwalEmp = jadwalKerjaKaryawan(config, key.split('|')[0]);
    const fallbackShiftStart = jadwalEmp ? timeToMinutes(jadwalEmp.mulai) : fallbackShiftStartDefault;
    const fallbackShiftEnd = jadwalEmp ? timeToMinutes(jadwalEmp.selesai) : fallbackShiftEndDefault;
    // Lupa absen masuk (cuma ada absen pulang): absen pulang tidak menyimpan shift, jadi shift
    // ditebak dari lokasi absen pulang -- shift di lokasi itu yang jam pulangnya paling dekat.
    if (g.masuk === null && g.keluar !== null && g.shiftStart === null) {
      const inferred = inferShiftFromKeluar(g.keluarLoc, g.keluar, config);
      if (inferred) { g.shiftStart = inferred.start; g.shiftEnd = inferred.end; }
    }
    const shiftStart = g.shiftStart !== null ? g.shiftStart : fallbackShiftStart;
    const shiftEnd = g.shiftEnd !== null ? g.shiftEnd : fallbackShiftEnd;
    // Aturan alpa: karyawan dianggap HADIR kalau ada absen masuk ATAU absen pulang. Kalau cuma
    // salah satu, itu "lupa absen": hadir penuh tanpa potongan, jam yang kosong dianggap sama
    // dengan jadwal shift (jadi tidak menimbulkan lembur, terlambat, atau pulang cepat).
    const out = {
      lemburAwalMenit: 0, terlambatMenit: 0, lemburAkhirMenit: 0, pulangCepatMenit: 0,
      hadir: g.masuk !== null || g.keluar !== null,
      lupaMasuk: g.masuk === null && g.keluar !== null,
      lupaPulang: g.masuk !== null && g.keluar === null,
    };
    if (g.masuk !== null) {
      if (g.masuk < shiftStart) out.lemburAwalMenit = shiftStart - g.masuk;
      else if (g.masuk > shiftStart + toleransiMenit) out.terlambatMenit = g.masuk - shiftStart;
    }
    if (g.keluar !== null) {
      if (g.keluar > shiftEnd) out.lemburAkhirMenit = g.keluar - shiftEnd;
      else if (g.keluar < shiftEnd) out.pulangCepatMenit = shiftEnd - g.keluar;
    }
    result[key] = out;
  }
  return result;
}

// Absen masuk dianggap terlambat kalau lewat dari jam mulai shift + toleransi.
function isLateMasuk(r, config) {
  const start = timeToMinutes(r.shiftStart || config.workStartTime || '08:00');
  const t = timeToMinutes(r.timeHHMM);
  if (start === null || t === null) return false;
  return t > start + (config.toleransiTerlambatMenit ?? 15);
}

// Tebak shift untuk hari yang cuma punya absen pulang (lupa absen masuk): ambil shift di lokasi
// absen pulang yang jam pulangnya paling dekat dengan jam absen pulang karyawan.
function inferShiftFromKeluar(locName, keluarMenit, config) {
  const loc = ((config && config.locations) || []).find((l) => l.name === locName);
  if (!loc || !loc.shifts || loc.shifts.length === 0) return null;
  let best = null;
  for (const sh of loc.shifts) {
    const end = timeToMinutes(sh.endTime);
    const diff = Math.abs(end - keluarMenit);
    if (!best || diff < best.diff) best = { diff, start: timeToMinutes(sh.startTime), end, name: sh.name, startTime: sh.startTime, endTime: sh.endTime };
  }
  return best;
}

// Total menit bekerja (shift biasa + lembur tambahan) per karyawan per tanggal.
// Dipakai untuk cek aturan "potongan keterlambatan tidak berlaku kalau H-1 kerja >= 12 jam".
function computeWorkedMinutesByEmployeeDate(records) {
  const grouped = {};
  for (const r of records) {
    const key = r.employee + '|' + r.dateKey;
    if (!grouped[key]) grouped[key] = { masuk: null, keluar: null, lemburMasuk: null, lemburKeluar: null };
    const g = grouped[key];
    const menit = timeToMinutes(r.timeHHMM);
    if (r.type === 'masuk') { if (g.masuk === null || menit < g.masuk) g.masuk = menit; }
    else if (r.type === 'keluar') { if (g.keluar === null || menit > g.keluar) g.keluar = menit; }
    else if (r.type === 'lembur_masuk') { if (g.lemburMasuk === null || menit < g.lemburMasuk) g.lemburMasuk = menit; }
    else if (r.type === 'lembur_keluar') { if (g.lemburKeluar === null || menit > g.lemburKeluar) g.lemburKeluar = menit; }
  }
  const result = {};
  for (const key of Object.keys(grouped)) {
    const g = grouped[key];
    let total = 0;
    if (g.masuk !== null && g.keluar !== null && g.keluar > g.masuk) total += (g.keluar - g.masuk);
    if (g.lemburMasuk !== null && g.lemburKeluar !== null && g.lemburKeluar > g.lemburMasuk) total += (g.lemburKeluar - g.lemburMasuk);
    result[key] = total;
  }
  return result;
}

function shiftDateKey(dateKey, deltaDays) {
  const d = new Date(dateKey + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

// Admin mengisi jam pengajuan izin sakit: dihitung dengan aturan yang sama dengan pengajuan karyawan.
function applyJamPengajuanAdmin(entry, body, config) {
  if (entry.type !== 'sakit' || !body.jamPengajuan) return;
  const r = ketelambatanSakit(body.jamPengajuan, config);
  entry.jamPengajuan = body.jamPengajuan;
  entry.pengajuanTerlambat = r.pengajuanTerlambat;
  entry.terlambatSakitMenit = r.terlambatSakitMenit;
}

// Aturan izin sakit: harus diajukan 1 jam sebelum jam masuk. Kalau lewat, hari pertama terlambat
// dengan menit dari jam masuk sampai waktu pengajuan. jamHHMM = jam pengajuan (HH:MM).
function ketelambatanSakit(jamHHMM, config) {
  const jamMasuk = timeToMinutes((config && config.workStartTime) || '08:00');
  const pengajuan = timeToMinutes(jamHHMM);
  if (pengajuan > jamMasuk - 60) return { pengajuanTerlambat: true, terlambatSakitMenit: Math.max(0, pengajuan - jamMasuk) };
  return { pengajuanTerlambat: false, terlambatSakitMenit: 0 };
}

// Validasi input izin/cuti dari admin. Mengembalikan pesan error, atau null jika valid.
function validasiLeaveAdmin(body, config) {
  const TIPE = ['sakit', 'cuti', 'izin', 'alpa'];
  const STATUS = ['approved', 'pending', 'rejected'];
  const YMD = /^\d{4}-\d{2}-\d{2}$/;
  if (!config.employees.some((e) => e.phone === String(body.phone || '').trim())) return 'Karyawan tidak terdaftar.';
  if (!TIPE.includes(body.type)) return 'Jenis tidak valid.';
  if (!YMD.test(body.startDate || '') || !YMD.test(body.endDate || '')) return 'Tanggal mulai dan selesai wajib diisi.';
  if (body.endDate < body.startDate) return 'Tanggal selesai tidak boleh sebelum tanggal mulai.';
  if (body.status && !STATUS.includes(body.status)) return 'Status tidak valid.';
  if (body.jamPengajuan && !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.jamPengajuan)) return 'Jam pengajuan tidak valid.';
  return null;
}

// Daftar tanggal (urut naik) dalam periode [from, to] di mana karyawan tidak hadir dan
// tidak sedang cuti/izin yang disetujui. Dipakai untuk aturan potongan alpa (Task #37):
// hari tidak masuk yang jatuh SEBELUM tanggal masuk kerja karyawan hanya kena 1x upah harian.
function computeAbsentDates(employeeName, from, to, presentDateSet, leaves) {
  const dates = [];
  let cur = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  while (cur <= end) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  const leaveSet = new Set();
  for (const l of leaves) {
    if (l.employee !== employeeName || l.status !== 'approved') continue;
    const start = l.startDate > from ? l.startDate : from;
    const end2 = l.endDate < to ? l.endDate : to;
    if (start > end2) continue;
    let d2 = new Date(start + 'T00:00:00Z');
    const endD2 = new Date(end2 + 'T00:00:00Z');
    while (d2 <= endD2) { leaveSet.add(d2.toISOString().slice(0, 10)); d2.setUTCDate(d2.getUTCDate() + 1); }
  }
  return dates.filter((dk) => !presentDateSet.has(dk) && !leaveSet.has(dk));
}

function countDaysInclusive(from, to) {
  const a = new Date(from + 'T00:00:00Z');
  const b = new Date(to + 'T00:00:00Z');
  return Math.round((b - a) / 86400000) + 1;
}

// Periode gajian berjalan: tanggal 26 bulan lalu s.d. tanggal 25 bulan ini (WIB).
function defaultPayrollPeriod() {
  const todayKey = dateKeyJakarta(new Date().toISOString());
  const [y, m, d] = todayKey.split('-').map(Number);
  let toY = y, toM = m;
  if (d < 26) {
    // Sebelum tanggal 26: periode berjalan masih periode sebelumnya (berakhir tanggal 25 bulan ini).
    toY = y; toM = m;
  } else {
    // Tanggal 26 ke atas: periode berjalan berakhir tanggal 25 bulan depan.
    toM = m + 1;
    if (toM > 12) { toM = 1; toY = y + 1; }
  }
  let fromY = toY, fromM = toM - 1;
  if (fromM < 1) { fromM = 12; fromY = toY - 1; }
  const pad = (n) => String(n).padStart(2, '0');
  return {
    from: `${fromY}-${pad(fromM)}-26`,
    to: `${toY}-${pad(toM)}-25`,
  };
}

// Hitung rekap gaji per karyawan untuk satu periode (records sudah difilter ke rentang periode).
// Jumlah hari cuti/izin yang SUDAH DISETUJUI admin, per karyawan, yang beririsan dengan
// periode [from, to]. Hari-hari ini tidak dihitung sebagai "tidak hadir"/OFF di payroll.
function countApprovedLeaveDaysByEmployee(leaves, from, to) {
  const result = {};
  for (const l of leaves) {
    if (l.status !== 'approved') continue;
    const start = l.startDate > from ? l.startDate : from;
    const end = l.endDate < to ? l.endDate : to;
    if (start > end) continue;
    result[l.employee] = (result[l.employee] || 0) + countDaysInclusive(start, end);
  }
  return result;
}

// Total pembayaran/potongan kasbon per karyawan yang jatuh di dalam periode [from, to].
// Bulan kalender kasbon untuk periode gaji yang berakhir di tanggal `to` (YYYY-MM-DD).
// Periode gaji berakhir tanggal 25. Periode terakhir yang sudah selesai pada hari `hariIni` (YYYY-MM-DD).
function periodeGajiTerakhirSelesai(hariIni) {
  const [y, m, d] = hariIni.split('-').map(Number);
  // Jika hari ini setelah tanggal 25, periode yang berakhir bulan ini sudah selesai.
  const akhirBulan = d > 25 ? new Date(Date.UTC(y, m - 1, 25)) : new Date(Date.UTC(y, m - 2, 25));
  const to = akhirBulan.toISOString().slice(0, 10);
  const from = new Date(Date.UTC(akhirBulan.getUTCFullYear(), akhirBulan.getUTCMonth() - 1, 26)).toISOString().slice(0, 10);
  return { from, to };
}
function bulanKasbonUntukPeriode(to) {
  const [y, m] = to.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` };
}
function sumKasbonPaymentsByEmployee(payments, bulan) {
  // bulan = 'YYYY-MM'. Pembayaran memakai bulanKasbon kalau diisi, kalau tidak pakai bulan tanggal bayar.
  const result = {};
  for (const p of payments) {
    const bulanPay = p.bulanKasbon || String(p.tanggal || '').slice(0, 7);
    if (bulanPay !== bulan) continue;
    result[p.employee] = (result[p.employee] || 0) + p.jumlah;
  }
  return result;
}

// Ledger kasbon satu karyawan untuk periode [from, to] (Task #49/#50): daftar transaksi
// (pinjam + bayar) yang jatuh di periode ini, dengan saldo berjalan (Sisa) yang dihitung
// dari SELURUH histori kasbon karyawan itu - bukan cuma transaksi yang masuk periode -
// supaya saldo tetap nyambung dari bulan-bulan sebelumnya. Dipakai bareng oleh endpoint
// /api/kasbon/export (format .xlsx) dan /api/period-report (data buat laporan email bulanan).
function buildKasbonLedger(phone, from, to, kasbonAll, payments) {
  const empKasbon = kasbonAll.filter((k) => k.phone === phone && (k.status === 'disetujui' || k.status === 'lunas'));
  const kasbonIds = new Set(empKasbon.map((k) => k.id));
  const empPayments = payments.filter((p) => kasbonIds.has(p.kasbonId));
  const jenisByKasbonId = {};
  empKasbon.forEach((k) => { jenisByKasbonId[k.id] = k.jenis; });

  const transaksi = [];
  empKasbon.forEach((k) => transaksi.push({ tanggal: k.tanggal, createdAt: k.createdAt, tipe: 'pinjam', jenis: k.jenis, jumlah: k.jumlah }));
  empPayments.forEach((p) => transaksi.push({ tanggal: p.tanggal, createdAt: p.createdAt, tipe: 'bayar', jenis: jenisByKasbonId[p.kasbonId] || 'cicil', jumlah: p.jumlah }));
  transaksi.sort((a, b) => (a.tanggal + a.createdAt).localeCompare(b.tanggal + b.createdAt));

  let saldo = 0;
  const hasil = [];
  transaksi.forEach((t) => {
    saldo += t.tipe === 'pinjam' ? t.jumlah : -t.jumlah;
    if (t.tanggal < from || t.tanggal > to) return;
    hasil.push({ tanggal: t.tanggal, tipe: t.tipe, jenis: t.jenis, jumlah: t.jumlah, saldoSetelah: Math.max(0, saldo) });
  });
  return hasil;
}

// ---------- Kunci periode gaji ----------
// Periode yang dikunci menyimpan hasil hitungan gajinya saat dikunci, jadi slip periode itu
// tidak berubah lagi walau ada data yang diedit belakangan. Absen di dalam periode terkunci
// juga tidak bisa ditambah/diubah/dihapus sampai kuncinya dibuka.
function findPayrollLock(from, to) {
  return readJSON(PAYROLL_LOCKS_FILE).find((l) => l.from === from && l.to === to) || null;
}
function findLockCoveringDate(dateKey) {
  return readJSON(PAYROLL_LOCKS_FILE).find((l) => dateKey >= l.from && dateKey <= l.to) || null;
}
function getPayrollForPeriod(records, config, from, to) {
  const lock = findPayrollLock(from, to);
  if (lock) return lock.payroll.filter((p) => !apakahPKL((config.employees || []).find((e) => e.name === p.employee)));
  return computePayrollSummary(records, config, from, to);
}

// Sakit per kejadian: 2 hari pertama berturut-turut gratis, kecuali ada surat dokter (tidak dipotong).
// Hari sisanya yang jatuh di periode dan tidak ada absen masuk dihitung untuk potongan 1x upah harian.
function hitungSakitDiPotong(employee, from, to, leaves, presentDates) {
  const list = leaves
    .filter((l) => l.employee === employee && l.type === 'sakit' && l.status === 'approved')
    .map((l) => ({ s: l.startDate, e: l.endDate, dokter: !!l.suratDokter, t: l.updatedAt || l.createdAt || '' }))
    .sort((a, b) => a.s.localeCompare(b.s));
  const episodes = [];
  for (const x of list) {
    const cur = episodes[episodes.length - 1];
    if (cur && x.s <= shiftDateKey(cur.e, 1)) {
      // Pengajuan yang tumpang tindih: ikut status surat dokter dari data yang paling baru.
      if (x.e > cur.e) cur.e = x.e;
      if (x.t >= cur.t) { cur.dokter = x.dokter; cur.t = x.t; }
    } else {
      episodes.push({ ...x });
    }
  }
  const charged = [];
  for (const ep of episodes) {
    if (ep.dokter) continue;
    let dk = ep.s;
    let i = 0;
    while (dk <= ep.e) {
      if (i >= 2 && dk >= from && dk <= to && !(presentDates && presentDates.has(dk))) charged.push(dk);
      dk = shiftDateKey(dk, 1);
      i++;
    }
  }
  return charged;
}

function computePayrollSummary(records, config, from, to) {
  const totalHariPeriode = countDaysInclusive(from, to);
  const toleransi = config.toleransiTerlambatMenit || 0;
  const daily = computePayrollDailyByEmployeeDate(records, toleransi, config);
  const lemburTambahan = computeLemburTambahanByEmployeeDate(records);
  // Keterangan alpa hanya catatan admin: tidak dihitung sebagai izin/cuti, jadi gaji tidak berubah.
  const leavesGaji = readJSON(LEAVES_FILE).filter((l) => l.type !== 'alpa');
  // Pengajuan sakit yang terlambat: hari pertamanya bukan hari sakit (dihitung terlambat).
  const leavesHitung = leavesGaji
    .map((l) => (l.pengajuanTerlambat ? { ...l, startDate: shiftDateKey(l.startDate, 1) } : l))
    .filter((l) => l.startDate <= l.endDate);
  const cutiDisetujui = countApprovedLeaveDaysByEmployee(leavesHitung, from, to);
  const sakitDisetujui = countApprovedLeaveDaysByEmployee(leavesHitung.filter((l) => l.type === 'sakit'), from, to);
  const izinDisetujui = countApprovedLeaveDaysByEmployee(leavesHitung.filter((l) => l.type === 'izin'), from, to);
  const cutiSajaDisetujui = countApprovedLeaveDaysByEmployee(leavesHitung.filter((l) => l.type !== 'sakit' && l.type !== 'izin'), from, to);
  // Kasbon pakai bulan kalender, bukan periode gaji: gaji 26 Okt - 25 Nov (dibayar Desember)
  // memotong pembayaran kasbon tanggal 1 - 30 November.
  const kasbonBulan = bulanKasbonUntukPeriode(to).from.slice(0, 7);
  const kasbonPotongan = sumKasbonPaymentsByEmployee(readJSON(KASBON_PAYMENTS_FILE), kasbonBulan);
  const leaves = leavesGaji;
  // Total menit kerja per employee|tanggal, dipakai buat cek "kerja >=12 jam di H-1" (Task #36).
  const workedMinutesMap = computeWorkedMinutesByEmployeeDate(records);

  const makeEmpty = (employee) => ({
    employee, hariHadir: 0, lemburAwalMenit: 0, terlambatMenit: 0, terlambatMenitPotongan: 0, terlambatKali: 0,
    lemburAkhirMenit: 0, pulangCepatMenit: 0, lemburTambahanMenit: 0, presentDates: new Set(), lupaAbsenHari: 0,
    // Jam hasil pembulatan PER HARI (aturan 0-14 menit dibuang, 15-44 jadi 0,5, 45+ naik 1 jam).
    jamAwal: 0, jamAkhir: 0, jamPulangCepat: 0, jamTerlambat: 0, jamTerlambatPotongan: 0, jamTambahan: 0,
  });
  const todayKeyLupa = dateKeyJakarta(new Date().toISOString());

  const byEmployee = {};
  const empByName = {};
  for (const emp of config.employees) empByName[emp.name] = emp;

  // Izin/sakit/cuti yang disetujui membebaskan potongan pulang cepat di tanggal itu.
  const leaveCover = new Set();
  for (const l of leaves) {
    if (l.status !== 'approved' || l.type === 'alpa') continue;
    for (let dk = l.startDate; dk <= l.endDate; dk = shiftDateKey(dk, 1)) leaveCover.add(l.employee + '|' + dk);
  }
  for (const key of Object.keys(daily)) {
    const [employee, dateKey] = key.split('|');
    if (!byEmployee[employee]) byEmployee[employee] = makeEmpty(employee);
    const e = byEmployee[employee];
    const d = daily[key];
    if (leaveCover.has(key)) d.pulangCepatMenit = 0;
    if (d.hadir) { e.hariHadir += 1; e.presentDates.add(dateKey); }
    // Lupa pulang di hari ini belum dihitung (karyawan mungkin masih bekerja).
    if (d.lupaMasuk || (d.lupaPulang && dateKey < todayKeyLupa)) e.lupaAbsenHari += 1;
    e.lemburAwalMenit += d.lemburAwalMenit;
    e.lemburAkhirMenit += d.lemburAkhirMenit;
    e.pulangCepatMenit += d.pulangCepatMenit;
    e.jamAwal += roundJamBertingkat(d.lemburAwalMenit);
    e.jamAkhir += roundJamBertingkat(d.lemburAkhirMenit);
    // Jam lembur siang per hari: dipakai untuk aturan 2 jam pertama vs jam berikutnya.
    if (!e.jamAkhirHarian) e.jamAkhirHarian = [];
    e.jamAkhirHarian.push(roundJamBertingkat(d.lemburAkhirMenit));
    e.jamPulangCepat += roundJamBertingkat(d.pulangCepatMenit);
    // Task #36: terlambat tidak dihitung sama sekali kalau H-1 karyawan kerja >= 12 jam.
    const prevKey = employee + '|' + shiftDateKey(dateKey, -1);
    const prevWorkedMenit = workedMinutesMap[prevKey] || 0;
    const excusedByOvertimeH1 = prevWorkedMenit >= 12 * 60;
    if (d.terlambatMenit > 0 && !excusedByOvertimeH1) {
      e.terlambatMenit += d.terlambatMenit;
      // Kali terlambat dipakai untuk syarat kerajinan: hanya dihitung kalau hasil pembulatan per hari > 0 jam
      // (sisa menit di bawah 15 dibuang seperti lembur).
      if (roundJamBertingkat(d.terlambatMenit) > 0) e.terlambatKali += 1;
      e.jamTerlambat += roundJamBertingkat(d.terlambatMenit);
      e.terlambatMenitPotongan += d.terlambatMenit;
      e.jamTerlambatPotongan += roundJamBertingkat(d.terlambatMenit);
    }
  }
  // Jam lembur tambahan (tombol Lembur Masuk/Pulang) bisa ada pada tanggal tanpa absen
  // shift biasa sama sekali, jadi digabung terpisah dari grup `daily` di atas.
  for (const key of Object.keys(lemburTambahan)) {
    const [employee] = key.split('|');
    if (!byEmployee[employee]) byEmployee[employee] = makeEmpty(employee);
    byEmployee[employee].lemburTambahanMenit += lemburTambahan[key];
    byEmployee[employee].jamTambahan += roundJamBertingkat(lemburTambahan[key]);
  }
  // Pengajuan sakit yang terlambat: menit dari jam masuk sampai pengajuan dihitung sebagai terlambat.
  for (const l of leavesGaji) {
    if (!l.pengajuanTerlambat || l.status !== 'approved') continue;
    if (l.startDate < from || l.startDate > to) continue;
    if (!byEmployee[l.employee]) byEmployee[l.employee] = makeEmpty(l.employee);
    const e = byEmployee[l.employee];
    const m = Number(l.terlambatSakitMenit) || 0;
    if (m > 0) { e.terlambatMenit += m; e.terlambatKali += 1; e.terlambatMenitPotongan += m; e.jamTerlambat += roundJamBertingkat(m); e.jamTerlambatPotongan += roundJamBertingkat(m); }
  }
  // Pastikan semua karyawan terdaftar muncul walau tidak ada record sama sekali di periode ini.
  for (const emp of config.employees) {
    if (!byEmployee[emp.name]) byEmployee[emp.name] = makeEmpty(emp.name);
  }

  const result = Object.values(byEmployee).map((e) => {
    const emp = empByName[e.employee] || {};
    const gajiPokok = Number(emp.gajiPokok) || 0;
    const tunjanganFungsional = Number(emp.tunjanganFungsional) || 0;
    // Tunjangan natura otomatis 10% dari gaji pokok, hanya untuk karyawan yang dicentang
    // "Dapat Tunjangan Natura" (sama seperti pilihan uang makan).
    const tunjanganNatura = emp.dapatTunjanganNatura !== false ? Math.round(gajiPokok * 0.1) : 0;
    const gajiHarian = gajiPokok / 30;
    // Upah per jam = gaji pokok / 240 (30 hari x 8 jam). Dipakai sebagai dasar lembur dan potongan per jam.
    const upahJam = gajiPokok / 240;

    // Task #37: hari tidak masuk tanpa alasan yang jatuh SEBELUM tanggal masuk kerja karyawan
    // hanya kena potongan 1x upah harian (bukan pengaliPotonganOff / biasanya 2x), karena
    // karyawan memang belum mulai bekerja saat itu.
    // Jangan hitung hari di MASA DEPAN sebagai alpa — kalau periode gajian belum selesai
    // (misal lagi dilihat sebelum tanggal 25), hari yang belum kejalanin bukan alpa.
    const todayKeyForAbsent = dateKeyJakarta(new Date().toISOString());
    const absentTo = to < todayKeyForAbsent ? to : todayKeyForAbsent;
    const absentDates = to < from ? [] : computeAbsentDates(e.employee, from, absentTo, e.presentDates, leaves);
    const hariTidakHadir = absentDates.length;
    const tanggalMasuk = emp.tanggalMasuk || null;
    // Hari alpa sebelum tanggal masuk kerja selalu kena potongan penuh dan TIDAK ikut memakai
    // jatah off gratis -- jatah itu haknya karyawan yang sudah bekerja, bukan buat hari sebelum
    // dia resmi join. Kuota jatah off cuma dipakai buat hari alpa SETELAH tanggal masuk kerja,
    // diambil dulu dari hari2 absen yang PALING AWAL secara kronologis di antara hari2 itu.
    // Hari alpa SETELAH tanggal resign (karyawan sudah keluar) cuma dipotong 1x upah harian,
    // tidak ikut kuota off dan tidak kena pengali 2x. Hari alpa sebelum resign tetap pakai aturan biasa.
    const tanggalResign = emp.tanggalResign || null;
    const resignAbsentDates = tanggalResign ? absentDates.filter((dk) => dk >= tanggalResign) : [];
    const regularAbsentDates = tanggalResign ? absentDates.filter((dk) => dk < tanggalResign) : absentDates;
    const preJoinAbsentDates = tanggalMasuk ? regularAbsentDates.filter((dk) => dk < tanggalMasuk) : [];
    const postJoinAbsentDates = tanggalMasuk ? regularAbsentDates.filter((dk) => dk >= tanggalMasuk) : regularAbsentDates;
    // Kalau karyawan baru mulai kerja DI TENGAH periode ini, jatah off-nya diprorata dari
    // jumlah hari sejak dia masuk kerja sampai akhir periode -- aturannya 1 kali jatah off
    // per 7 hari kerja (6 hari kerja + 1 hari off), bukan jatah penuh satu periode utuh.
    // Contoh: periode 30 hari, karyawan baru masuk kerja di pertengahan (15 hari sisa periode
    // sejak dia masuk kerja) -> jatahnya cuma 2 (15 hari / 7 = 2,14, dibulatkan ke bawah).
    // Kalau dia sudah bekerja sejak sebelum/sejak awal periode ini, pakai jatah penuh seperti biasa.
    const joinedMidPeriode = !!(tanggalMasuk && tanggalMasuk > from && tanggalMasuk <= to);
    const jatah = joinedMidPeriode
      ? Math.floor(countDaysInclusive(tanggalMasuk, to) / 7)
      : (config.jatahOffPerPeriode || 0);
    const postJoinOverQuota = Math.max(0, postJoinAbsentDates.length - jatah);
    const chargedPostJoinDates = postJoinOverQuota > 0 ? postJoinAbsentDates.slice(postJoinAbsentDates.length - postJoinOverQuota) : [];
    const chargedAbsentDates = [...preJoinAbsentDates, ...chargedPostJoinDates, ...resignAbsentDates];
    const offBerlebih = chargedAbsentDates.length;
    const sakitDiPotong = hitungSakitDiPotong(e.employee, from, to, leaves, e.presentDates);
    const potonganSakit = Math.round(sakitDiPotong.length * gajiHarian);
    const hariCuti = cutiDisetujui[e.employee] || 0;
    const potonganKasbon = kasbonPotongan[e.employee] || 0;

    const dapatUangMakan = emp.dapatUangMakan !== false;
    const uangMakan = dapatUangMakan ? e.hariHadir * (config.uangMakanPerHari || 0) : 0;
    const uangTransport = e.hariHadir * (config.uangTransportPerHari || 0);
    const lemburAwalJam = e.jamAwal;
    const lemburAkhirJam = e.jamAkhir;
    const pulangCepatJam = e.jamPulangCepat;
    const terlambatJam = e.jamTerlambat;
    const terlambatJamPotongan = e.jamTerlambatPotongan;
    const lemburTambahanJam = e.jamTambahan;

    // Tarif global lembur pagi/siang (pengaturan gaji). Kalau 0, pakai upah lembur/jam karyawan.
    // Tarif lembur pagi/siang per karyawan (form karyawan). Kalau kosong, pakai upah lembur/jam karyawan.
    const tarifAwalJam = Number(emp.tarifLemburPagiPerJam) > 0 ? Number(emp.tarifLemburPagiPerJam) : upahJam;
    const lemburAwalRp = Math.round(lemburAwalJam * tarifAwalJam);
    // Lembur siang per hari: 2 jam pertama pakai upah per jam karyawan, jam berikutnya pakai
    // tarif lanjutan (kalau kosong, pakai upah per jam karyawan juga).
    const tarifAkhirLanjutJam = Number(emp.tarifLemburSiangLanjutPerJam) > 0 ? Number(emp.tarifLemburSiangLanjutPerJam) : upahJam;
    const lemburAkhirRp = Math.round((e.jamAkhirHarian || []).reduce((sum, j) =>
      sum + Math.min(j, 2) * upahJam + Math.max(0, j - 2) * tarifAkhirLanjutJam, 0));
    // Lembur tambahan pakai upah lembur siang (fallback upah per jam karyawan).
    const lemburTambahanRp = Math.round(lemburTambahanJam * tarifAkhirLanjutJam);
    const totalPendapatan = gajiPokok + tunjanganFungsional + tunjanganNatura + uangMakan + lemburAwalRp + lemburAkhirRp + lemburTambahanRp;

    // Kerajinan = 10% dari total pendapatan, hanya untuk karyawan yang dicentang "Dapat Kerajinan"
    // dan memenuhi syarat (tidak ada OFF berlebih, terlambat tidak lewat batas).
    const dapatKerajinan = emp.dapatKerajinan !== false;
    const kerajinanEligible = dapatKerajinan && offBerlebih === 0 && e.terlambatKali <= (config.maksTerlambatUntukKerajinan ?? 2);
    const kerajinan = kerajinanEligible ? Math.round(totalPendapatan * 0.1) : 0;

    const potonganOff = Math.round(chargedAbsentDates.reduce((sum, dk) => {
      const pengali = ((tanggalMasuk && dk < tanggalMasuk) || (tanggalResign && dk >= tanggalResign))
        ? 1
        : (config.pengaliPotonganOff || 0);
      return sum + gajiHarian * pengali;
    }, 0));
    const potonganTerlambat = Math.round(terlambatJamPotongan * upahJam);
    const potonganPulangCepat = Math.round(pulangCepatJam * upahJam);
    const totalPotongan = potonganOff + potonganSakit + potonganTerlambat + potonganPulangCepat + potonganKasbon;

    const gajiBersih = totalPendapatan + kerajinan + uangTransport - totalPotongan;

    return {
      employee: e.employee,
      gajiPokok, tunjanganFungsional, tunjanganNatura, upahPerJam: Math.round(upahJam), dapatKerajinan,
      hariHadir: e.hariHadir, hariCuti, hariTidakHadir, offBerlebih,
      hariSakit: sakitDisetujui[e.employee] || 0, hariIzin: izinDisetujui[e.employee] || 0,
      hariCutiSaja: cutiSajaDisetujui[e.employee] || 0, lupaAbsenHari: e.lupaAbsenHari,
      terlambatKali: e.terlambatKali, terlambatMenit: e.terlambatMenit, terlambatJam, pulangCepatJam, lemburAwalJam, lemburAkhirJam,
      lemburTambahanJam, lemburTambahanRp,
      uangMakan, uangTransport, lemburAwalRp, lemburAkhirRp, totalPendapatan,
      kerajinanEligible, kerajinan,
      potonganOff, potonganSakit, sakitDiPotongHari: sakitDiPotong.length, potonganTerlambat, potonganPulangCepat, potonganKasbon, totalPotongan,
      gajiBersih,
    };
  });
  return result.filter((p) => !apakahPKL(empByName[p.employee]));
}

// Jarak terpendek ke lokasi mana pun, dan lokasi mana yang terdekat.
function nearestLocation(lat, lng, locations) {
  let best = null;
  for (const loc of locations) {
    const d = distanceMeters(lat, lng, loc.lat, loc.lng);
    if (!best || d < best.distanceMeters) {
      best = {
        name: loc.name,
        distanceMeters: d,
        radiusMeters: loc.radiusMeters,
        maxDistanceMeters: loc.maxDistanceMeters,
        withinRadius: d <= loc.radiusMeters,
        melebihiJarakMaksimal: typeof loc.maxDistanceMeters === 'number' && d > loc.maxDistanceMeters,
        shifts: loc.shifts || [],
      };
    }
  }
  return best;
}

// ---------- Haversine distance (meter) ----------
function distanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// ---------- Body parser ----------
function readBody(req, maxBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

// ---------- Sesi login admin ----------
// Setiap login membuat token acak baru yang berlaku 7 hari. Yang disimpan di server hanya
// hash token-nya, jadi isi file sesi tidak bisa dipakai untuk login. Logout atau ganti password
// admin mencabut sesi. Disimpan di file supaya admin tidak ter-logout tiap server restart.
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
function hashToken(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }
function activeSessions() { return readJSON(SESSIONS_FILE).filter((x) => x.expiresAt > Date.now()); }
function createAdminSession() {
  const token = crypto.randomBytes(32).toString('hex');
  const sessions = activeSessions();
  sessions.push({ tokenHash: hashToken(token), createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS });
  writeJSON(SESSIONS_FILE, sessions);
  return token;
}
function isValidAdminToken(token) {
  if (!token) return false;
  const h = hashToken(token);
  return activeSessions().some((x) => x.tokenHash === h);
}
function revokeAdminSession(token) {
  const h = hashToken(token);
  writeJSON(SESSIONS_FILE, activeSessions().filter((x) => x.tokenHash !== h));
}
function revokeOtherAdminSessions(keepToken) {
  const h = hashToken(keepToken);
  writeJSON(SESSIONS_FILE, activeSessions().filter((x) => x.tokenHash === h));
}
function bearerToken(req) {
  const auth = req.headers['authorization'] || '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : '';
}
function checkAdmin(req, config) {
  return isValidAdminToken(bearerToken(req));
}

// ---------- Password owner ----------
// Password terpisah dari password admin, khusus untuk tindakan owner (buka kunci periode gaji).
// Disimpan sebagai hash scrypt + salt, tidak pernah dikirim ke browser.
function hashOwnerPassword(pw, salt) {
  return crypto.scryptSync(String(pw), salt, 32).toString('hex');
}
function checkOwnerPassword(config, pw) {
  if (!config.ownerPasswordHash || !config.ownerPasswordSalt || !pw) return false;
  const a = Buffer.from(hashOwnerPassword(pw, config.ownerPasswordSalt), 'hex');
  const b = Buffer.from(config.ownerPasswordHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function hashPassword(pw) {
  return crypto.createHash('sha256').update(String(pw)).digest('hex');
}

const { buildXlsx, tulisZipStream, XLSX_STYLE } = require('./lib/xlsx-write');
const keu = require('./lib/keuangan');
const financeImport = require('./lib/finance-import');
const hpp = require('./lib/hpp');
const invoice = require('./lib/invoice');
const invoiceDok = require('./lib/invoice-dok');
const kwitansi = require('./lib/kwitansi');
const ttd = require('./lib/ttd');
let LOGO_PNG = null;
try { LOGO_PNG = fs.readFileSync(path.join(__dirname, 'public', 'logo.png')); } catch (e) { /* invoice tetap jadi tanpa logo */ }
const penjualan = require('./lib/penjualan');
// Embedded POS is deliberately opt-in. Bind it to an explicit data directory to ensure
// deployments/tests never silently point to a different store.
const POS_ENABLED = process.env.HUB_POS_ENABLED === '1' && process.env.HUB_POS_DATA_DIR === DATA_DIR;
const embeddedPos = POS_ENABLED ? require('./pos/server')({
  dataFile:path.join(DATA_DIR,'pos-data.json'),
  storage:hubStorage,
  databaseUrl:process.env.POS_DATABASE_URL || '',
  secret:process.env.POS_APP_SECRET,
  adminPassword:process.env.POS_ADMIN_PASSWORD,
  reportToken:process.env.POS_REPORT_TOKEN,
  waVerify:process.env.POS_WA_VERIFY_TOKEN,
  waAppSecret:process.env.POS_WA_APP_SECRET,
  ycSecret:process.env.POS_YCLOUD_WEBHOOK_SECRET,
  getHubHpp:()=>readJSON(HPP_FILE),
  getHubCustomers:()=>readJSON(INVOICE_FILE).pelanggan||[],
  getHubCustomerLedger:()=>({data:readJSON(INVOICE_FILE),finance:readJSON(KEUANGAN_FILE)}),
  getHubPeople:()=>{const c=migrateConfig(readJSON(CONFIG_FILE));return {locations:c.locations.map(l=>({name:l.name})),employees:c.employees.map(e=>({name:e.name,phone:e.phone,email:e.email||'',position:e.position,location:e.lokasiKerja,status:e.status||'aktif'}))}},
  getHubAdminCredential:()=>{const c=readJSON(CONFIG_FILE);return {email:c.adminEmail,revision:c.adminPasswordHash+':'+(c.adminAuthRevision||'')}},
  verifyHubAdmin:(pw,otp)=>authAdminPassword(pw,otp),
  auditEvent,
  getHubRecipes:()=>{
    const data=readJSON(HPP_FILE);
    return data.produk.map(p=>({id:p.id,name:p.nama,active:p.aktif!==false,
      cost:p.resep.every(r=>data.bahan.some(b=>b.id===r.bahanId&&b.aktif!==false))?hpp.hitungHpp(data,p).hppPerUnit:null}));
  },
  isHubAdmin:req=>isValidAdminToken(bearerToken(req))
}) : null;

// ---- Koneksi baca-saja ke aplikasi kasir (kasirku-bakery) untuk rekap penjualan ----
// KASIRKU_URL & KASIRKU_REPORT_TOKEN diisi di environment Render. Hasil di-cache sebentar supaya
// pindah-pindah tab tidak memanggil kasir berulang kali (server kasir paket gratis bisa "tidur"
// dan butuh sampai ±1 menit untuk bangun).
const KASIRKU_URL = (process.env.KASIRKU_URL || '').replace(/\/+$/, '');
const KASIRKU_TOKEN = process.env.KASIRKU_REPORT_TOKEN || '';
const kasirCache = new Map();
async function ambilKasir(from, to, segar) {
  if (embeddedPos) return penjualan.validasiReport(await embeddedPos.salesReport(from,to),from,to);
  if (!KASIRKU_URL || !KASIRKU_TOKEN) { const e = new Error('Belum tersambung ke aplikasi kasir (KASIRKU_URL / KASIRKU_REPORT_TOKEN belum diisi).'); e.status = 503; throw e; }
  const key = from + '|' + to, c = kasirCache.get(key);
  if (!segar && c && Date.now() - c.at < 2 * 60 * 1000) return c.data;
  let res;
  try {
    res = await fetch(`${KASIRKU_URL}/api/report/sales?from=${from}&to=${to}`, { headers: { 'X-Report-Token': KASIRKU_TOKEN }, signal: AbortSignal.timeout(75000) });
  } catch (err) {
    const e = new Error('Aplikasi kasir tidak bisa dihubungi (mungkin sedang bangun dari tidur). Coba lagi sebentar.'); e.status = 502; throw e;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error('Aplikasi kasir menolak permintaan: ' + (body.error || res.status)); e.status = 502; throw e; }
  penjualan.validasiReport(body, from, to);
  kasirCache.set(key, { at: Date.now(), data: body });
  if (kasirCache.size > 50) kasirCache.delete(kasirCache.keys().next().value);
  return body;
}

// Kunci laporan: diturunkan dari password admin, supaya tidak perlu disimpan
// terpisah. Otomatis berubah kalau password admin diganti.
function reportKey(config) {
  return config.adminReportKey;
}

// Buat notifikasi baru untuk karyawan (dipakai saat admin approve/reject cuti & kasbon).
function addNotification(phone, message, type) {
  const notifications = readJSON(NOTIFICATIONS_FILE);
  notifications.push({
    id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
    phone, message, type: type || 'info', read: false,
    createdAt: new Date().toISOString(),
  });
  writeJSON(NOTIFICATIONS_FILE, notifications);
}

// Pengingat lupa absen untuk karyawan (muncul di lonceng aplikasi karyawan). Dibuat saat
// karyawan membuka aplikasi, karena server tidak punya penjadwal sendiri. Setiap hari hanya
// diingatkan sekali (ditandai refKey). Yang dicek: 7 hari terakhir yang cuma punya absen masuk
// atau cuma absen pulang, plus hari ini kalau sudah lewat 1 jam dari jam pulang shift tapi
// belum absen pulang.
function generateLupaAbsenReminders(phone, config) {
  const emp = config.employees.find((e) => e.phone === phone);
  if (!emp) return;
  const todayKey = dateKeyJakarta(new Date().toISOString());
  const fromKey = shiftDateKey(todayKey, -7);
  const byDate = {};
  for (const r of readJSON(RECORDS_FILE)) {
    if (r.phone !== phone && r.employee !== emp.name) continue;
    if (r.dateKey < fromKey || r.dateKey > todayKey) continue;
    if (r.type !== 'masuk' && r.type !== 'keluar') continue;
    if (!byDate[r.dateKey]) byDate[r.dateKey] = {};
    byDate[r.dateKey][r.type] = r;
  }
  const notifications = readJSON(NOTIFICATIONS_FILE);
  const existing = new Set(notifications.filter((n) => n.phone === phone && n.refKey).map((n) => n.refKey));
  const nowMenit = timeToMinutes(timeHHMMJakarta(new Date().toISOString()));
  let added = false;
  const push = (refKey, message) => {
    if (existing.has(refKey)) return;
    notifications.push({
      id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      phone, message, type: 'lupa_absen', read: false, refKey, createdAt: new Date().toISOString(),
    });
    existing.add(refKey);
    added = true;
  };
  for (const [dk, g] of Object.entries(byDate).sort()) {
    const tgl = formatTanggalIndo(dk);
    if (dk < todayKey && g.masuk && !g.keluar) {
      const jam = g.masuk.shiftEnd ? ` (${g.masuk.shiftEnd})` : '';
      push(`lupa-absen|${dk}`, `Kamu lupa absen pulang tanggal ${tgl}. Jam pulang dicatat otomatis sesuai shift${jam}. Hubungi admin kalau jamnya berbeda.`);
    } else if (g.keluar && !g.masuk) {
      const sh = inferShiftFromKeluar(g.keluar.nearestLocation, timeToMinutes(g.keluar.timeHHMM), config);
      const jam = sh ? ` (${sh.startTime})` : '';
      push(`lupa-absen|${dk}`, `Kamu lupa absen masuk tanggal ${tgl}. Jam masuk dicatat otomatis sesuai shift${jam}. Hubungi admin kalau jamnya berbeda.`);
    } else if (dk === todayKey && g.masuk && !g.keluar && g.masuk.shiftEnd
      && nowMenit >= timeToMinutes(g.masuk.shiftEnd) + 60) {
      push(`belum-pulang|${dk}`, 'Kamu belum absen pulang hari ini. Jangan lupa absen pulang ya.');
    }
  }
  if (added) writeJSON(NOTIFICATIONS_FILE, notifications);
}

// Buat notifikasi baru untuk admin (dipakai saat karyawan ajukan cuti/izin atau kasbon baru).
function addAdminNotification(message, type, refId) {
  const notifications = readJSON(ADMIN_NOTIFICATIONS_FILE);
  notifications.push({
    id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
    message, type: type || 'info', refId: refId || null, read: false,
    createdAt: new Date().toISOString(),
  });
  writeJSON(ADMIN_NOTIFICATIONS_FILE, notifications);
}

// ---------- Static file serving ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

function serveStatic(req, res, urlPath) {
  let filePath = urlPath === '/' ? '/index.html' : urlPath;
  filePath = path.join(PUBLIC_DIR, path.normalize(filePath).replace(/^\.\.(\/|\\)/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function servePhoto(req, res, filename) {
  const safe = path.basename(filename);
  const filePath = path.join(PHOTOS_DIR, safe);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
    res.end(data);
  });
}

// ---------- Aggregation helpers ----------
function dateKeyJakarta(isoTimestamp) {
  // Pakai offset WIB (+7) secara sederhana dan konsisten
  const d = new Date(isoTimestamp);
  const jakarta = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  return jakarta.toISOString().slice(0, 10); // YYYY-MM-DD
}
function timeHHMMJakarta(isoTimestamp) {
  const d = new Date(isoTimestamp);
  const jakarta = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  return jakarta.toISOString().slice(11, 16);
}

// ---------- Helper format untuk Slip Gaji (tampilan web & export .xlsx) ----------
const BULAN_INDO = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
function formatTanggalIndo(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return `${d} ${BULAN_INDO[m - 1]} ${y}`;
}
function formatTanggalSlash(ymd) {
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
}
function formatJamKoma(n) {
  return (Math.round(n * 10) / 10).toFixed(1).replace('.', ',');
}
// Pembulatan jam bertingkat untuk lembur/terlambat/pulang cepat (dikali upah per jam):
// sisa menit dari jam penuh 0-14 -> 0.0, 15-44 -> 0.5, 45-59 -> 1.0 (naik ke jam berikutnya).
// Contoh: 3 jam 15 menit (195 menit) -> 3.5 jam.
function roundJamBertingkat(menit) {
  if (!menit || menit <= 0) return 0;
  const jamPenuh = Math.floor(menit / 60);
  const sisaMenit = menit % 60;
  let tambahan;
  if (sisaMenit < 15) tambahan = 0;
  else if (sisaMenit < 45) tambahan = 0.5;
  else tambahan = 1;
  return jamPenuh + tambahan;
}
function formatRupiahServer(n) {
  const sign = n < 0 ? '-' : '';
  return sign + 'Rp ' + Math.abs(Math.round(n)).toLocaleString('id-ID');
}
// Tanggal 1 s.d. akhir bulan dari "YYYY-MM" (dipakai untuk periode Laporan Kasbon, Task #49:
// periode kasbon = 1 bulan kalender penuh, terpisah dari periode gajian 26-25).
function monthRange(yyyyMm) {
  const [y, m] = String(yyyyMm).split('-').map(Number);
  const from = `${y}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate(); // hari ke-0 bulan berikutnya = hari terakhir bulan ini
  const to = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { from, to };
}

// Nama sheet Excel tidak boleh mengandung \ / ? * [ ] : dan maksimal 31 karakter.
function safeSheetName(name) {
  return (name || 'Slip').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Slip';
}

// ---------- Request handler ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathName = url.pathname;
    res.setHeader('X-Content-Type-Options','nosniff');
    if(pathName.startsWith('/api/')||pathName.startsWith('/pos/api/'))res.setHeader('Cache-Control','no-store');
    if(pathName==='/pos'||pathName.startsWith('/pos/')){
      if(!embeddedPos)return sendJSON(res,503,{error:'POS terintegrasi belum diaktifkan.'});
      return await embeddedPos.route(req,res);
    }
    const config = migrateConfig(readJSON(CONFIG_FILE));
    if(pathName.startsWith('/api/')&&req.method!=='GET'&&req.method!=='OPTIONS'&&checkAdmin(req,config)){
      const module=pathName.split('/')[2];res.once('finish',()=>auditEvent('Admin',module,req.method,res.statusCode));
    }


    // CORS (untuk kemudahan jika frontend dipisah)
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    if(pathName==='/api/pos-status'&&req.method==='GET')return sendJSON(res,200,{enabled:!!embeddedPos});
    if(pathName==='/api/business/people'){
      if(!checkAdmin(req,config))return sendJSON(res,401,{error:'Unauthorized'});
      if(!embeddedPos)return sendJSON(res,503,{error:'POS belum aktif.'});
      if(req.method==='GET')return sendJSON(res,200,await embeddedPos.peopleMaster());
      if(req.method==='POST'){
        const b=JSON.parse((await readBody(req,16384)).toString('utf8')||'{}');
        try{return sendJSON(res,200,await embeddedPos.configurePeople(b));}
        catch(e){return sendJSON(res,e.status||500,{error:e.status?e.message:'Gagal menyimpan pengaturan.'});}
      }
      return sendJSON(res,405,{error:'Method not allowed'});
    }
    if(pathName==='/api/business/recipe-links'){
      if(!checkAdmin(req,config))return sendJSON(res,401,{error:'Unauthorized'});
      if(!embeddedPos)return sendJSON(res,503,{error:'POS belum aktif.'});
      if(req.method==='GET')return sendJSON(res,200,await embeddedPos.recipeMaster());
      if(req.method==='POST'){
        const b=JSON.parse((await readBody(req,8192)).toString('utf8')||'{}');
        if(b.action==='create'){try{return sendJSON(res,200,await embeddedPos.createRecipeProduct(b));}catch(e){return sendJSON(res,e.status||500,{error:e.status?e.message:'Gagal membuat produk.'});}}
        if(typeof b.productId!=='string'||!(b.recipeId===null||typeof b.recipeId==='string'))return sendJSON(res,400,{error:'Produk dan resep wajib dipilih.'});
        try{return sendJSON(res,200,await embeddedPos.setRecipeLink(b.productId,b.recipeId));}catch(e){return sendJSON(res,e.status||500,{error:e.status?e.message:'Gagal menyimpan hubungan resep.'});}
      }
      return sendJSON(res,405,{error:'Method not allowed'});
    }
    // Delegated management accounts are intentionally read-only, separate from the owner/POS bridge.
    if(pathName==='/api/security/delegates'){
      if(!checkAdmin(req,config))return sendJSON(res,401,{error:'Unauthorized'});
      const d=readJSON(DELEGATES_FILE);
      if(req.method==='GET')return sendJSON(res,200,{users:d.users.map(delegates.publicUser),roles:delegates.ROLES});
      if(req.method!=='POST')return sendJSON(res,405,{error:'Method not allowed'});
      if(!loginAllowed('delegate:'+req.socket.remoteAddress))return sendJSON(res,429,{error:'Coba lagi satu menit.'});
      const b=JSON.parse((await readBody(req,8192)).toString('utf8')||'{}');
      if(!authAdminPassword(b.ownerPassword,b.otp))return sendJSON(res,403,{error:'Password atau kode owner salah'});
      try{delegates.configure(d,b,config.adminEmail);writeJSON(DELEGATES_FILE,d);return sendJSON(res,200,{ok:true});}
      catch(e){return sendJSON(res,400,{error:e.message});}
    }
    if(pathName.startsWith('/api/management/')){
      const d=readJSON(DELEGATES_FILE),u=delegates.session(d,bearerToken(req));
      if(!u)return sendJSON(res,401,{error:'Sesi berakhir'});
      if(pathName==='/api/management/logout'&&req.method==='POST'){d.sessions=d.sessions.filter(x=>x.hash!==security.digest(bearerToken(req)));writeJSON(DELEGATES_FILE,d);return sendJSON(res,200,{ok:true});}
      if(pathName!=='/api/management/summary'||req.method!=='GET')return sendJSON(res,405,{error:'Akun hanya dapat membaca ringkasan'});
      const today=dateKeyJakarta(new Date().toISOString()),from=today.slice(0,7)+'-01';
      let summary;
      if(u.role==='Keuangan'){
        const k=readJSON(KEUANGAN_FILE),f=keu.laporan(k,from,today),open=readJSON(INVOICE_FILE).invoice.map(x=>invoice.ringkas(x,k,today)).filter(x=>!x.batal&&x.sisa>0);
        summary=[['Pendapatan tercatat',f.totalPendapatan,'Rp'],['Beban tercatat',f.totalBeban,'Rp'],['Selisih pembukuan',f.labaBersih,'Rp'],['Saldo akun',k.akun.reduce((n,a)=>n+keu.saldoAkun(k,a.id),0),'Rp'],['Piutang terbuka',open.reduce((n,x)=>n+x.sisa,0),'Rp']];
      }else if(u.role==='SDM'){
        const employees=config.employees.filter(e=>e.status!=='nonaktif'),attendance=readJSON(RECORDS_FILE).filter(r=>[r.serverTime,r.timestamp,r.time].some(v=>v&&!isNaN(Date.parse(v))&&dateKeyJakarta(v)===today));
        summary=[['Karyawan aktif',employees.length,''],['Catatan absensi hari ini',attendance.length,''],['Pengajuan izin menunggu',readJSON(LEAVES_FILE).filter(x=>x.status==='pending'||x.status==='menunggu').length,''],['Pengajuan kasbon menunggu',readJSON(KASBON_FILE).filter(x=>x.status==='pending'||x.status==='menunggu').length,'']];
      }else{
        const r=embeddedPos?await embeddedPos.businessReport(from,today):null;
        summary=r?[['Struk retail',r.receipts,''],['Penjualan retail',r.sales,'Rp'],['Pembayaran PO',r.poCash,'Rp'],['Waste (nilai HPP)',r.wasteCost,'Rp'],['Produk aktif',r.productCount,'']]:[];
      }
      return sendJSON(res,200,{user:delegates.publicUser(u),from,to:today,summary});
    }

    if(pathName==='/api/business/target'&&req.method==='POST'){
      if(!checkAdmin(req,config))return sendJSON(res,401,{error:'Unauthorized'});
      const b=JSON.parse((await readBody(req,8192)).toString('utf8')||'{}');
      if(!keu.isDate(b.from)||!keu.isDate(b.to)||isNaN(Date.parse(b.from))||isNaN(Date.parse(b.to))||b.from>b.to||!Number.isSafeInteger(b.amount)||b.amount<0||b.amount>1e12)return sendJSON(res,400,{error:'Target atau periode tidak valid'});
      const data=readJSON(TARGETS_FILE);data[b.from+'|'+b.to]=b.amount;writeJSON(TARGETS_FILE,data);return sendJSON(res,200,{ok:true});
    }
    // Business snapshot: existing financial books and payment flows, never sum POS twice.
    if(pathName==='/api/business'&&req.method==='GET'){
      if(!checkAdmin(req,config))return sendJSON(res,401,{error:'Unauthorized'});
      const today=dateKeyJakarta(new Date().toISOString()),from=url.searchParams.get('from')||today.slice(0,7)+'-01',to=url.searchParams.get('to')||today;
      if(!keu.isDate(from)||!keu.isDate(to)||isNaN(Date.parse(from))||isNaN(Date.parse(to))||from>to)return sendJSON(res,400,{error:'Periode tidak valid'});
      const k=readJSON(KEUANGAN_FILE),inv=readJSON(INVOICE_FILE),h=readJSON(HPP_FILE),f=keu.laporan(k,from,to);
      const open=inv.invoice.map(x=>invoice.ringkas(x,k,today)).filter(x=>!x.batal&&x.sisa>0);
      const accounts=k.akun.map(a=>({nama:a.nama,saldo:keu.saldoAkun(k,a.id)}));
      const pending=keu.itemPerluDicatat(k,readJSON(KASBON_FILE),readJSON(PAYROLL_LOCKS_FILE));
      const unpaidPayroll=pending.gaji.filter(g=>g.to>=from&&g.to<=to);
      const labor=f.beban.filter(b=>b.kategori==='Gaji').reduce((n,b)=>n+b.total,0);
      const dataQuality={bookStart:k.mulai||null,zeroExpenses:f.totalPendapatan>0&&f.totalBeban===0,negativeAccounts:accounts.filter(a=>a.saldo<0).length,unpostedPayroll:unpaidPayroll.length,unpostedPayrollAmount:unpaidPayroll.reduce((n,g)=>n+g.beban,0),unpostedKasbon:pending.kasbon.filter(g=>g.tanggal>=from&&g.tanggal<=to).length};

      let pos=null,posError=null,reconciliation=null;
      if(embeddedPos){try{pos=await embeddedPos.businessReport(from,to);const rr=penjualan.rekap(await embeddedPos.salesReport(from,to),k);reconciliation={unposted:rr.perHari.filter(x=>x.catat==='belum').length,conflicts:rr.perHari.filter(x=>x.catat==='selisih').length,posted:rr.perHari.filter(x=>x.catat==='sudah').length}}catch(e){posError=e.message}}
      return sendJSON(res,200,{from,to,target:readJSON(TARGETS_FILE)[from+'|'+to]??null,finance:{income:f.totalPendapatan,expense:f.totalBeban,result:f.labaBersih,labor,expenseCategories:f.beban,cashIn:f.kasMasuk,cashOut:f.kasKeluar,accounts,balance:accounts.reduce((s,a)=>s+a.saldo,0)},receivables:{count:open.length+(pos?.receivables?.count||0),total:open.reduce((s,x)=>s+x.sisa,0)+(pos?.receivables?.total||0),late:open.filter(x=>x.telat).reduce((s,x)=>s+x.sisa,0)+(pos?.receivables?.late||0)},reconciliation,dataQuality,storage:hubStorage?'sqlite':'json',recipeCount:h.produk.filter(p=>p.aktif!==false).length,pos,posError,posEnabled:!!embeddedPos});
    }

    // ---- Public config (tanpa password admin, tanpa daftar nomor) ----
    if (pathName === '/api/public-config' && req.method === 'GET') {
      return sendJSON(res, 200, {
        locationCount: config.locations.length,
      });
    }

    // ---- Cek nomor telepon terdaftar (sebelum ambil foto) ----
    if (pathName === '/api/check-phone' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const emp = config.employees.find((e) => e.phone === String(body.phone || '').trim());
      if (!emp) return sendJSON(res, 404, { error: 'Nomor telepon tidak terdaftar' });
      if (emp.status === 'nonaktif') return sendJSON(res, 403, { error: 'Akun karyawan ini sudah tidak aktif. Hubungi admin.' });
      return sendJSON(res, 200, {
        name: emp.name,
        idNumber: emp.idNumber || '',
        position: emp.position || '',
        photoUrl: emp.photoFilename ? `/api/employee-photo/${encodeURIComponent(emp.phone)}` : null,
      });
    }

    // ---- Riwayat absensi milik karyawan sendiri (identifikasi pakai nomor telepon, tanpa login admin) ----
    if (pathName === '/api/my-records' && req.method === 'GET') {
      const phone = String(url.searchParams.get('phone') || '').trim();
      const month = url.searchParams.get('month') || dateKeyJakarta(new Date().toISOString()).slice(0, 7);
      const emp = config.employees.find((e) => e.phone === phone);
      if (!emp) return sendJSON(res, 404, { error: 'Nomor telepon tidak terdaftar' });

      const allPhoneRecords = readJSON(RECORDS_FILE).filter((r) => r.phone === phone);
      const records = allPhoneRecords
        .filter((r) => r.dateKey.startsWith(month))
        .sort((a, b) => (a.dateKey + a.timeHHMM < b.dateKey + b.timeHHMM ? 1 : -1)); // terbaru dulu

      const lemburMap = computeLemburByEmployeeDate(records, config);
      const result = records.map((r) => ({
        dateKey: r.dateKey,
        timeHHMM: r.timeHHMM,
        type: r.type,
        shift: r.shift,
        shiftStart: r.shiftStart || null,
        shiftEnd: r.shiftEnd || null,
        nearestLocation: r.nearestLocation,
        withinRadius: r.withinRadius,
        distanceMeters: r.distanceMeters,
      }));
      const totalLemburJamBulanIni = totalLemburJam(Object.values(lemburMap).reduce(addLemburParts, emptyLemburParts()));

      // Ringkasan bulan ini: hari hadir & total keterlambatan (dibandingkan jam mulai shift yang dipilih).
      const hariHadirSet = new Set();
      let terlambatMenit = 0;
      for (const r of records) {
        hariHadirSet.add(r.dateKey);
        if (r.type === 'masuk') {
          const startTime = r.shiftStart || config.workStartTime;
          if (startTime && r.timeHHMM > startTime) {
            terlambatMenit += timeToMinutes(r.timeHHMM) - timeToMinutes(startTime);
          }
        }
      }
      const todayKey = dateKeyJakarta(new Date().toISOString());
      // Status hari ini selalu dihitung dari seluruh data (bukan hanya bulan yang sedang dilihat),
      // supaya tombol Absen Masuk/Keluar tetap akurat walau karyawan sedang membuka riwayat bulan lain.
      const todayRecords = allPhoneRecords.filter((r) => r.dateKey === todayKey);
      const todayMasuk = todayRecords.find((r) => r.type === 'masuk');
      const todayKeluar = todayRecords.find((r) => r.type === 'keluar');
      const todayLemburMasuk = todayRecords.find((r) => r.type === 'lembur_masuk');
      const todayLemburKeluar = todayRecords.find((r) => r.type === 'lembur_keluar');

      // Izin/Cuti disetujui yang jatuh di bulan ini (untuk kartu ringkasan "Izin").
      const [sy, sm] = month.split('-').map(Number);
      const monthStart = `${month}-01`;
      const monthEndDate = new Date(sy, sm, 0).getDate();
      const monthEnd = `${month}-${String(monthEndDate).padStart(2, '0')}`;
      const myLeaves = readJSON(LEAVES_FILE).filter((l) => l.phone === phone && l.status === 'approved' && l.type !== 'alpa');
      const ijinDateSet = new Set();
      myLeaves.forEach((l) => {
        if (l.endDate < monthStart || l.startDate > monthEnd) return;
        const from = l.startDate < monthStart ? monthStart : l.startDate;
        const to = l.endDate > monthEnd ? monthEnd : l.endDate;
        let cur = new Date(from + 'T00:00:00');
        const end = new Date(to + 'T00:00:00');
        while (cur <= end) {
          ijinDateSet.add(dateKeyJakarta(cur.toISOString()));
          cur.setDate(cur.getDate() + 1);
        }
      });
      const ijinHari = ijinDateSet.size;

      // Tidak Hadir: hari berjalan bulan ini (s.d. hari ini kalau bulan sekarang) dikurangi hadir & izin.
      const nowKey = dateKeyJakarta(new Date().toISOString());
      const elapsedDay = month === nowKey.slice(0, 7) ? Number(nowKey.slice(8, 10)) : monthEndDate;
      const tidakHadir = Math.max(0, elapsedDay - hariHadirSet.size - ijinHari);

      return sendJSON(res, 200, {
        name: emp.name,
        idNumber: emp.idNumber || '',
        position: emp.position || '',
        photoUrl: emp.photoFilename ? `/api/employee-photo/${encodeURIComponent(emp.phone)}` : null,
        month,
        records: result,
        totalLemburJam: totalLemburJamBulanIni,
        toleransiMenit: config.toleransiTerlambatMenit || 0,
        summary: {
          hariHadir: hariHadirSet.size,
          terlambatJam: Math.floor(terlambatMenit / 60),
          terlambatMenit: terlambatMenit % 60,
          tidakHadir,
          ijin: ijinHari,
        },
        today: {
          dateKey: todayKey,
          masuk: todayMasuk ? todayMasuk.timeHHMM : null,
          keluar: todayKeluar ? todayKeluar.timeHHMM : null,
          lemburMasuk: todayLemburMasuk ? todayLemburMasuk.timeHHMM : null,
          lemburKeluar: todayLemburKeluar ? todayLemburKeluar.timeHHMM : null,
          shift: todayMasuk ? (todayMasuk.shift || null) : null,
          shiftStart: todayMasuk ? (todayMasuk.shiftStart || null) : null,
          shiftEnd: todayMasuk ? (todayMasuk.shiftEnd || null) : null,
          location: todayMasuk ? (todayMasuk.nearestLocation || null) : null,
        },
        // Hari izin/cuti/sakit yang disetujui di bulan ini (ditampilkan di Riwayat sebagai "Tidak masuk").
        leaveDays: myLeaves.flatMap((l) => {
          if (l.endDate < monthStart || l.startDate > monthEnd) return [];
          const out = [];
          let cur = l.startDate < monthStart ? monthStart : l.startDate;
          const end = l.endDate > monthEnd ? monthEnd : l.endDate;
          while (cur <= end) { out.push({ dateKey: cur, type: l.type }); cur = shiftDateKey(cur, 1); }
          return out;
        }),
      });
    }

    // ---- Slip gaji milik karyawan sendiri (identifikasi pakai nomor telepon, tanpa login admin) ----
    if (pathName === '/api/my-payslip' && req.method === 'GET') {
      const phone = String(url.searchParams.get('phone') || '').trim();
      const emp = config.employees.find((e) => e.phone === phone);
      if (!emp) return sendJSON(res, 404, { error: 'Nomor telepon tidak terdaftar' });

      // Karyawan hanya bisa melihat slip periode yang sudah selesai (tanggal akhir sudah lewat).
      const hariIni = dateKeyJakarta(new Date().toISOString());
      const defaultPeriod = periodeGajiTerakhirSelesai(hariIni);
      const from = url.searchParams.get('from') || defaultPeriod.from;
      const to = url.searchParams.get('to') || defaultPeriod.to;
      if (to >= hariIni) {
        return sendJSON(res, 403, { error: 'Slip gaji periode ini belum bisa dilihat. Slip tersedia setelah periode selesai.' });
      }

      const records = readJSON(RECORDS_FILE).filter((r) => r.dateKey >= from && r.dateKey <= to);
      const payroll = getPayrollForPeriod(records, config, from, to);
      const slip = payroll.find((p) => p.employee === emp.name) || null;

      return sendJSON(res, 200, {
        from, to,
        employee: { name: emp.name, idNumber: emp.idNumber || '', position: emp.position || '' },
        slip,
      });
    }

    // ---- Lokasi terdekat + daftar shift lokasi itu (dipakai saat absen masuk) ----
    if (pathName === '/api/nearest-location' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const { lat, lng } = body;
      if (typeof lat !== 'number' || typeof lng !== 'number') {
        return sendJSON(res, 400, { error: 'Lokasi tidak valid' });
      }
      if (config.locations.length === 0) {
        return sendJSON(res, 400, { error: 'Belum ada lokasi kantor yang diatur. Hubungi admin.' });
      }
      const nearest = nearestLocation(lat, lng, config.locations);
      return sendJSON(res, 200, {
        name: nearest.name,
        distanceMeters: Math.round(nearest.distanceMeters),
        withinRadius: nearest.withinRadius,
        maxDistanceMeters: nearest.maxDistanceMeters,
        melebihiJarakMaksimal: nearest.melebihiJarakMaksimal,
        shifts: nearest.shifts,
      });
    }

    // ---- Login admin (email + password) ----
    if (pathName === '/api/login' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const emailOk = String(body.email || '').trim().toLowerCase() === String(config.adminEmail || '').trim().toLowerCase();
      if(!loginAllowed('login:'+req.socket.remoteAddress))return sendJSON(res,429,{error:'Terlalu banyak percobaan. Coba lagi satu menit.'});
      if (emailOk && authAdminPassword(body.password,body.otp)) {
        auditEvent('Admin','login','POST',200);
        return sendJSON(res, 200, { token: createAdminSession() });
      }
      if(!emailOk){const d=readJSON(DELEGATES_FILE),login=delegates.signIn(d,body.email,body.password);if(login){writeJSON(DELEGATES_FILE,d);auditEvent(login.user.id,'management/login','POST',200);return sendJSON(res,200,{...login,delegate:true});}}
      return sendJSON(res, 401, { error: 'Email, password, atau kode autentikasi salah' });
    }

    if (pathName === '/api/logout' && req.method === 'POST') {
      const t = bearerToken(req);
      if (t) revokeAdminSession(t);
      return sendJSON(res, 200, { ok: true });
    }

    // ---------- Login sidik jari / Face ID (passkey) untuk admin ----------
    if (pathName === '/api/passkey/login/opsi' && req.method === 'POST') {
      const list = readJSON(PASSKEY_FILE);
      if (!list.length) return sendJSON(res, 200, { ada: false });
      const { rpId } = passkey.situs(req);
      const challenge = passkeyTantangan.buat({ tujuan: 'masuk' }, 300000);
      return sendJSON(res, 200, { ada: true, opsi: { challenge, rpId, userVerification: 'required', timeout: 120000, berlaku: 300, allowCredentials: list.map((p) => ({ type: 'public-key', id: p.id })) } });
    }
    if (pathName === '/api/passkey/login' && req.method === 'POST') {
      if(!loginAllowed('login:'+req.socket.remoteAddress))return sendJSON(res,429,{error:'Terlalu banyak percobaan. Coba lagi satu menit.'});
      const b = JSON.parse((await readBody(req, 16384)).toString('utf8') || '{}');
      const challenge = passkey.challengeDari(b.clientDataJSON);
      const t = passkeyTantangan.ambil(challenge);
      if (!t || t.tujuan !== 'masuk') return sendJSON(res, 400, { error: 'Sesi sidik jari kedaluwarsa. Coba lagi.' });
      const list = readJSON(PASSKEY_FILE), cred = list.find((p) => p.id === b.id);
      if (!cred) return sendJSON(res, 401, { error: 'Perangkat ini belum terdaftar. Masuk pakai password lalu daftarkan sidik jari.' });
      try {
        const r = passkey.verifikasiMasuk(b, cred, { challenge, ...passkey.situs(req) });
        cred.count = r.count; cred.terakhir = new Date().toISOString();
        writeJSON(PASSKEY_FILE, list);
      } catch (e) { return sendJSON(res, 401, { error: e.message }); }
      auditEvent('Admin','login-sidik-jari','POST',200);
      return sendJSON(res, 200, { token: createAdminSession() });
    }
    if (pathName === '/api/passkey' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const c = readJSON(CONFIG_FILE);
      return sendJSON(res, 200, { mfa: !!c.adminMfaSecret, list: readJSON(PASSKEY_FILE).map(({ id, nama, dibuat, terakhir }) => ({ id, nama, dibuat, terakhir })) });
    }
    // Daftar perangkat baru: wajib password admin (dan kode MFA kalau aktif).
    if (pathName === '/api/passkey/daftar/opsi' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      if(!loginAllowed('passkey:'+req.socket.remoteAddress))return sendJSON(res,429,{error:'Coba lagi satu menit.'});
      const b = JSON.parse((await readBody(req, 8192)).toString('utf8') || '{}');
      if (!authAdminPassword(b.password, b.otp)) return sendJSON(res, 403, { error: 'Password atau kode autentikasi salah.' });
      const list = readJSON(PASSKEY_FILE);
      if (list.length >= 10) return sendJSON(res, 400, { error: 'Maksimal 10 perangkat. Hapus yang tidak dipakai dulu.' });
      const { rpId } = passkey.situs(req);
      const nama = String(b.nama || '').trim().slice(0, 40) || 'Perangkat';
      const challenge = passkeyTantangan.buat({ tujuan: 'daftar', sesi: hashToken(bearerToken(req)), nama });
      const c = readJSON(CONFIG_FILE);
      return sendJSON(res, 200, { opsi: passkey.opsiDaftar({ challenge, rpId, rpName: "Erly's Hub", userId: passkey.b64u(crypto.createHash('sha256').update('admin:' + (c.adminEmail || '')).digest()), userName: c.adminEmail || 'Admin', kecuali: list.map((p) => p.id) }) });
    }
    if (pathName === '/api/passkey/daftar' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const b = JSON.parse((await readBody(req, 16384)).toString('utf8') || '{}');
      const challenge = passkey.challengeDari(b.clientDataJSON);
      const t = passkeyTantangan.ambil(challenge);
      if (!t || t.tujuan !== 'daftar' || t.sesi !== hashToken(bearerToken(req))) return sendJSON(res, 400, { error: 'Sesi pendaftaran kedaluwarsa. Ulangi.' });
      let cred;
      try { cred = passkey.verifikasiDaftar(b, { challenge, ...passkey.situs(req) }); } catch (e) { return sendJSON(res, 400, { error: e.message }); }
      const list = readJSON(PASSKEY_FILE);
      if (list.some((p) => p.id === cred.id)) return sendJSON(res, 400, { error: 'Perangkat ini sudah terdaftar.' });
      list.push({ ...cred, nama: t.nama, dibuat: new Date().toISOString(), terakhir: null });
      writeJSON(PASSKEY_FILE, list);
      auditEvent('Admin','passkey-daftar','POST',200);
      return sendJSON(res, 200, { ok: true, id: cred.id });
    }
    const mPkHapus = pathName.match(/^\/api\/passkey\/([\w-]+)\/hapus$/);
    if (mPkHapus && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const list = readJSON(PASSKEY_FILE), sisa = list.filter((p) => p.id !== mPkHapus[1]);
      if (sisa.length === list.length) return sendJSON(res, 404, { error: 'Perangkat tidak ditemukan.' });
      writeJSON(PASSKEY_FILE, sisa);
      auditEvent('Admin','passkey-hapus','POST',200);
      return sendJSON(res, 200, { ok: true });
    }

    // Buat / ganti password owner. Kalau sudah pernah dibuat, wajib isi password owner lama.
    if (pathName === '/api/owner-password' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const newPassword = String(body.newPassword || '');
      if (newPassword.length < 6) return sendJSON(res, 400, { error: 'Password owner minimal 6 karakter.' });
      if (security.verifyPassword(config,newPassword)) return sendJSON(res, 400, { error: 'Password owner harus berbeda dari password admin.' });
      const fresh = readJSON(CONFIG_FILE);
      if (fresh.ownerPasswordHash && !checkOwnerPassword(fresh, body.currentPassword)) {
        return sendJSON(res, 403, { error: 'Password owner lama salah.' });
      }
      fresh.ownerPasswordSalt = crypto.randomBytes(16).toString('hex');
      fresh.ownerPasswordHash = hashOwnerPassword(newPassword, fresh.ownerPasswordSalt);
      writeJSON(CONFIG_FILE, fresh);
      return sendJSON(res, 200, { ok: true });
    }

    // ---- Absen (check-in / check-out / lembur masuk / lembur pulang) ----
// Percobaan absen yang gagal dicatat supaya admin bisa melihat siapa yang sering gagal absen.
function logFailedAttempt({ phone, employee, type, reason, detail, lat, lng, distanceMeters, nearestLocation }) {
  const serverTime = new Date().toISOString();
  const list = readJSON(FAILED_ATTEMPTS_FILE);
  list.push({
    id: crypto.randomUUID(),
    phone: phone ? String(phone) : null,
    employee: employee || null,
    type: type || null,
    reason, // 'telepon_tidak_terdaftar' | 'nonaktif' | 'jarak_terlalu_jauh' | 'shift_kosong' | 'lokasi_belum_diatur' | 'data_tidak_lengkap' | 'shift_tidak_dikenali' | 'gps' | 'kamera'
    detail: detail || '',
    lat: typeof lat === 'number' ? lat : null,
    lng: typeof lng === 'number' ? lng : null,
    distanceMeters: typeof distanceMeters === 'number' ? Math.round(distanceMeters) : null,
    nearestLocation: nearestLocation || null,
    serverTime,
    dateKey: dateKeyJakarta(serverTime),
    timeHHMM: timeHHMMJakarta(serverTime),
  });
  // Simpan 2000 terakhir saja agar file tidak membengkak.
  writeJSON(FAILED_ATTEMPTS_FILE, list.slice(-2000));

  // Notifikasi ke admin maksimal 1 kali per karyawan per hari, supaya admin tahu
  // kalau karyawan tidak absen karena kendala aplikasi, bukan karena tidak hadir.
  // Notifikasi admin hanya sekali per karyawan per hari (jam percobaan pertama). Semua jam ada di dashboard.
  const who = employee || phone;
  if (who) {
    const dateKey = dateKeyJakarta(serverTime);
    const refId = `absen-gagal:${who}:${dateKey}`;
    const sudahAda = readJSON(ADMIN_NOTIFICATIONS_FILE).some((n) => n.refId === refId);
    if (!sudahAda) {
      addAdminNotification(pesanAbsenGagal(who, reasonLabelAbsen(reason), timeHHMMJakarta(serverTime)), 'absen_gagal', refId);
    }
  }
}

function pesanAbsenGagal(who, alasan, jam) {
  return `${who} gagal absen hari ini pukul ${jam}. Alasan: ${alasan}. Kemungkinan karena kendala aplikasi, bukan karena tidak hadir.`;
}

// Label alasan absen gagal (dipakai notifikasi admin dan dashboard).
function reasonLabelAbsen(reason) {
  return ({
    telepon_tidak_terdaftar: 'nomor tidak terdaftar', nonaktif: 'akun non-aktif', jarak_terlalu_jauh: 'terlalu jauh dari lokasi',
    shift_kosong: 'shift belum dipilih', shift_tidak_dikenali: 'shift tidak dikenali', lokasi_belum_diatur: 'lokasi kantor belum diatur',
    data_tidak_lengkap: 'data tidak lengkap', gps: 'GPS gagal', kamera: 'kamera gagal',
  })[reason] || reason;
}

    // Laporan dari app karyawan saat GPS atau kamera gagal (request tidak sampai ke /api/checkin).
    if (pathName === '/api/checkin-gagal' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const emp = config.employees.find((e) => e.phone === String(body.phone || '').trim());
      const reason = body.reason === 'kamera' ? 'kamera' : 'gps';
      logFailedAttempt({
        phone: emp ? emp.phone : String(body.phone || '').trim() || null,
        employee: emp ? emp.name : null,
        type: typeof body.type === 'string' ? body.type : null,
        reason,
        detail: String(body.detail || '').slice(0, 300),
      });
      return sendJSON(res, 200, { ok: true });
    }

    if (pathName === '/api/checkin' && req.method === 'POST') {
      const raw = await readBody(req);
      const body = JSON.parse(raw.toString('utf8'));
      const { phone, type, lat, lng, photoBase64, deviceTime, shift } = body;

      const validTypes = ['masuk', 'keluar', 'lembur_masuk', 'lembur_keluar'];
      if (!phone || !validTypes.includes(type) || typeof lat !== 'number' || typeof lng !== 'number' || !photoBase64) {
        const empKosong = config.employees.find((e) => e.phone === String(phone || '').trim());
        logFailedAttempt({ phone: empKosong ? empKosong.phone : (phone ? String(phone) : null), employee: empKosong ? empKosong.name : null, type, reason: 'data_tidak_lengkap', detail: 'Field wajib kosong atau tidak valid', lat, lng });
        return sendJSON(res, 400, { error: 'Data tidak lengkap (nomor telepon, tipe, lokasi, foto wajib diisi)' });
      }
      const emp = config.employees.find((e) => e.phone === String(phone).trim());
      if (!emp) {
        logFailedAttempt({ phone, type, reason: 'telepon_tidak_terdaftar', detail: 'Nomor tidak ada di daftar karyawan', lat, lng });
        return sendJSON(res, 400, { error: 'Nomor telepon tidak terdaftar. Hubungi admin untuk didaftarkan.' });
      }
      if (emp.status === 'nonaktif') {
        logFailedAttempt({ phone: emp.phone, employee: emp.name, type, reason: 'nonaktif', detail: 'Akun karyawan non-aktif', lat, lng });
        return sendJSON(res, 403, { error: 'Akun karyawan ini sudah tidak aktif. Hubungi admin.' });
      }

      if (config.locations.length === 0) {
        logFailedAttempt({ phone: emp.phone, employee: emp.name, type, reason: 'lokasi_belum_diatur', detail: 'Belum ada lokasi kantor', lat, lng });
        return sendJSON(res, 400, { error: 'Belum ada lokasi kantor yang diatur. Hubungi admin.' });
      }
      const nearest = nearestLocation(lat, lng, config.locations);
      const withinRadius = nearest.withinRadius;

      // Task #38: batas jarak maksimal (hard limit) — kalau lebih jauh dari ini, absen DITOLAK
      // sepenuhnya (bukan cuma ditandai "di luar radius" seperti sebelumnya).
      if (nearest.melebihiJarakMaksimal) {
        logFailedAttempt({ phone: emp.phone, employee: emp.name, type, reason: 'jarak_terlalu_jauh', detail: `Jarak ${Math.round(nearest.distanceMeters)} m, maksimal ${nearest.maxDistanceMeters} m`, lat, lng, distanceMeters: nearest.distanceMeters, nearestLocation: nearest.name });
        return sendJSON(res, 400, {
          error: `Lokasi kamu terlalu jauh dari ${nearest.name} (jarak ${Math.round(nearest.distanceMeters)} m, maksimal ${nearest.maxDistanceMeters} m). Absen tidak bisa disimpan, pastikan kamu berada dekat lokasi kerja.`,
        });
      }

      // Shift wajib dipilih saat absen masuk reguler; dicocokkan ke daftar shift lokasi terdekat.
      // Lembur Masuk/Lembur Pulang tidak terikat jadwal shift ataupun batasan waktu.
      let shiftInfo = null;
      if (type === 'masuk') {
        if (!shift) {
          logFailedAttempt({ phone: emp.phone, employee: emp.name, type, reason: 'shift_kosong', detail: 'Shift belum dipilih', lat, lng, nearestLocation: nearest.name });
          return sendJSON(res, 400, { error: 'Pilih shift terlebih dahulu.' });
        }
        shiftInfo = (nearest.shifts || []).find((s) => s.name === shift) || null;
        if (!shiftInfo) {
          logFailedAttempt({ phone: emp.phone, employee: emp.name, type, reason: 'shift_tidak_dikenali', detail: `Shift "${shift}" tidak ada di lokasi ini`, lat, lng, nearestLocation: nearest.name });
          return sendJSON(res, 400, { error: 'Shift tidak dikenali untuk lokasi ini.' });
        }
      }

      const id = crypto.randomUUID();
      const serverTime = new Date().toISOString();
      const photoFilename = `${id}.jpg`;
      const base64Data = photoBase64.replace(/^data:image\/\w+;base64,/, '');
      fs.writeFileSync(path.join(PHOTOS_DIR, photoFilename), Buffer.from(base64Data, 'base64'));

      const record = {
        id,
        phone: emp.phone,
        employee: emp.name,
        type, // 'masuk' | 'keluar' | 'lembur_masuk' | 'lembur_keluar'
        lat,
        lng,
        nearestLocation: nearest.name,
        distanceMeters: Math.round(nearest.distanceMeters),
        withinRadius,
        shift: shiftInfo ? shiftInfo.name : null,
        shiftStart: shiftInfo ? shiftInfo.startTime : null,
        shiftEnd: shiftInfo ? shiftInfo.endTime : null,
        photoFilename,
        serverTime,
        deviceTime: deviceTime || null,
        dateKey: dateKeyJakarta(serverTime),
        timeHHMM: timeHHMMJakarta(serverTime),
      };

      const records = readJSON(RECORDS_FILE);
      records.push(record);
      writeJSON(RECORDS_FILE, records);

      return sendJSON(res, 200, {
        ok: true,
        withinRadius,
        nearestLocation: nearest.name,
        distanceMeters: Math.round(nearest.distanceMeters),
        message: withinRadius
          ? `Absen berhasil, lokasi terverifikasi di ${nearest.name}.`
          : `Absen tercatat, tetapi lokasi di luar radius ${nearest.name} (jarak ${Math.round(nearest.distanceMeters)} m).`,
      });
    }

    // ---- Foto ----
    if (pathName.startsWith('/api/photo/') && req.method === 'GET') {
      // Lindungi foto dengan token admin sederhana lewat query ?t=
      const token = url.searchParams.get('t');
      if (!isValidAdminToken(token)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      const filename = pathName.replace('/api/photo/', '');
      return servePhoto(req, res, filename);
    }

    // ---- Foto profil karyawan (untuk ditampilkan di halaman riwayat & admin) ----
    if (pathName.startsWith('/api/employee-photo/') && req.method === 'GET') {
      const phone = decodeURIComponent(pathName.replace('/api/employee-photo/', ''));
      const emp = config.employees.find((e) => e.phone === phone);
      if (!emp || !emp.photoFilename) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const filePath = path.join(EMPLOYEE_PHOTOS_DIR, path.basename(emp.photoFilename));
      return fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
        res.end(data);
      });
    }

    // ---- Endpoint admin (butuh token) ----
    if (pathName === '/api/records' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const date = url.searchParams.get('date'); // YYYY-MM-DD
      const records = readJSON(RECORDS_FILE);
      const filtered = date ? records.filter((r) => r.dateKey === date) : records;
      // Lupa absen di tanggal ini: jam yang kosong diisi otomatis sesuai jadwal shift
      // (hanya untuk ditampilkan; lupa pulang di hari ini belum dianggap lupa).
      const lupaAbsen = {};
      if (date) {
        const todayKey = dateKeyJakarta(new Date().toISOString());
        const byEmp = {};
        for (const r of filtered) {
          if (!byEmp[r.employee]) byEmp[r.employee] = {};
          byEmp[r.employee][r.type] = r;
        }
        // Karyawan yang punya izin, cuti, atau sakit yang disetujui di tanggal ini tidak ditandai lupa absen.
        const adaIzinCutiSakit = new Set(
          readJSON(LEAVES_FILE)
            .filter((l) => l.status === 'approved' && ['izin', 'cuti', 'sakit'].includes(l.type)
              && l.startDate <= date && l.endDate >= date)
            .map((l) => l.employee)
        );
        for (const [name, g] of Object.entries(byEmp)) {
          if (adaIzinCutiSakit.has(name)) continue;
          if (g.masuk && !g.keluar && date < todayKey) {
            const jadwalEmp = jadwalKerjaKaryawan(config, name);
            const jam = g.masuk.shiftEnd || (jadwalEmp && jadwalEmp.selesai) || null;
            if (jam) lupaAbsen[name] = { type: 'keluar', jam, shift: g.masuk.shift || '' };
          } else if (!g.masuk && g.keluar) {
            const sh = inferShiftFromKeluar(g.keluar.nearestLocation, timeToMinutes(g.keluar.timeHHMM), config);
            const jadwalEmp = jadwalKerjaKaryawan(config, name);
            if (sh) lupaAbsen[name] = { type: 'masuk', jam: sh.startTime, shift: sh.name };
            else if (jadwalEmp) lupaAbsen[name] = { type: 'masuk', jam: jadwalEmp.mulai, shift: '' };
          }
        }
      }
      return sendJSON(res, 200, { records: filtered, lupaAbsen });
    }

    // Admin: input manual jam absen (karyawan lupa absen masuk/pulang/lembur masuk/lembur pulang).
    if (pathName === '/api/records/manual' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const { phone, type, dateKey, timeHHMM, locationName, shift } = body;
      const emp = config.employees.find((e) => e.phone === String(phone || '').trim());
      if (!emp) return sendJSON(res, 400, { error: 'Karyawan tidak ditemukan.' });
      if (!['masuk', 'keluar', 'lembur_masuk', 'lembur_keluar'].includes(type)) {
        return sendJSON(res, 400, { error: 'Jenis absen tidak valid.' });
      }
      if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return sendJSON(res, 400, { error: 'Tanggal tidak valid.' });
      if (!timeHHMM || !/^\d{2}:\d{2}$/.test(timeHHMM)) return sendJSON(res, 400, { error: 'Jam tidak valid (format HH:MM).' });
      const lockManual = findLockCoveringDate(dateKey);
      if (lockManual) return sendJSON(res, 400, { error: `Periode ${lockManual.from} s.d. ${lockManual.to} sudah dikunci. Buka kunci dulu di menu Gaji.` });

      // Shift wajib dipilih utk jenis Masuk (dipakai untuk hitung lembur/terlambat akurat,
      // bukan fallback shift standar) — dicocokkan ke daftar shift lokasi yang dipilih admin.
      let shiftInfo = null;
      let resolvedLocationName = 'Input Manual Admin';
      if (type === 'masuk') {
        if (!locationName || !shift) return sendJSON(res, 400, { error: 'Pilih lokasi dan shift terlebih dahulu.' });
        const loc = (config.locations || []).find((l) => l.name === locationName);
        if (!loc) return sendJSON(res, 400, { error: 'Lokasi tidak dikenali.' });
        shiftInfo = (loc.shifts || []).find((s) => s.name === shift) || null;
        if (!shiftInfo) return sendJSON(res, 400, { error: 'Shift tidak dikenali untuk lokasi ini.' });
        resolvedLocationName = loc.name;
      }

      const records = readJSON(RECORDS_FILE);
      const exists = records.find((r) => r.phone === emp.phone && r.dateKey === dateKey && r.type === type);
      if (exists) return sendJSON(res, 400, { error: 'Sudah ada data absen untuk jenis & tanggal ini. Gunakan Edit untuk mengubahnya.' });

      const record = {
        id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        phone: emp.phone,
        employee: emp.name,
        type,
        lat: null,
        lng: null,
        nearestLocation: resolvedLocationName,
        distanceMeters: 0,
        withinRadius: true,
        shift: shiftInfo ? shiftInfo.name : null,
        shiftStart: shiftInfo ? shiftInfo.startTime : null,
        shiftEnd: shiftInfo ? shiftInfo.endTime : null,
        photoFilename: null,
        serverTime: new Date().toISOString(),
        deviceTime: null,
        dateKey,
        timeHHMM,
        manualByAdmin: true,
      };
      records.push(record);
      writeJSON(RECORDS_FILE, records);
      return sendJSON(res, 200, { ok: true, record });
    }

    // Admin: edit jam absen yang sudah ada (perbaikan kesalahan / lupa absen).
    if (pathName.startsWith('/api/records/') && pathName.split('/').length === 4 && req.method === 'PUT') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const records = readJSON(RECORDS_FILE);
      const r = records.find((x) => x.id === id);
      if (!r) return sendJSON(res, 404, { error: 'Data absen tidak ditemukan' });
      const lockEdit = findLockCoveringDate(r.dateKey);
      if (lockEdit) return sendJSON(res, 400, { error: `Periode ${lockEdit.from} s.d. ${lockEdit.to} sudah dikunci. Buka kunci dulu di menu Gaji.` });
      if (!body.timeHHMM || !/^\d{2}:\d{2}$/.test(body.timeHHMM)) return sendJSON(res, 400, { error: 'Jam tidak valid (format HH:MM).' });
      r.timeHHMM = body.timeHHMM;
      // Kalau admin ikut ubah lokasi/shift (hanya relevan utk record jenis masuk).
      if (r.type === 'masuk' && body.locationName && body.shift) {
        const loc = (config.locations || []).find((l) => l.name === body.locationName);
        if (!loc) return sendJSON(res, 400, { error: 'Lokasi tidak dikenali.' });
        const shiftInfo = (loc.shifts || []).find((s) => s.name === body.shift) || null;
        if (!shiftInfo) return sendJSON(res, 400, { error: 'Shift tidak dikenali untuk lokasi ini.' });
        r.nearestLocation = loc.name;
        r.shift = shiftInfo.name;
        r.shiftStart = shiftInfo.startTime;
        r.shiftEnd = shiftInfo.endTime;
      }
      r.manualByAdmin = true;
      writeJSON(RECORDS_FILE, records);
      return sendJSON(res, 200, { ok: true, record: r });
    }

    // Admin: hapus satu data absen (Masuk/Pulang/Lembur Masuk/Lembur Pulang) karena salah input.
    if (pathName.startsWith('/api/records/') && pathName.split('/').length === 4 && req.method === 'DELETE') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      let records = readJSON(RECORDS_FILE);
      const exists = records.find((x) => x.id === id);
      if (!exists) return sendJSON(res, 404, { error: 'Data absen tidak ditemukan' });
      const lockDel = findLockCoveringDate(exists.dateKey);
      if (lockDel) return sendJSON(res, 400, { error: `Periode ${lockDel.from} s.d. ${lockDel.to} sudah dikunci. Buka kunci dulu di menu Gaji.` });
      records = records.filter((x) => x.id !== id);
      writeJSON(RECORDS_FILE, records);
      return sendJSON(res, 200, { ok: true });
    }

    if (pathName === '/api/summary' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      // Task #58: rekap absensi dgn rentang tanggal bebas (sebelumnya cuma per bulan kalender).
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (!from || !to) return sendJSON(res, 400, { error: 'Parameter from & to (YYYY-MM-DD) wajib diisi' });
      const records = readJSON(RECORDS_FILE).filter((r) => r.dateKey >= from && r.dateKey <= to);
      const lemburMap = computeLemburByEmployeeDate(records, config);

      const byEmployee = {};
      for (const emp of config.employees) {
        byEmployee[emp.name] = { employee: emp.name, hariHadir: new Set(), totalAbsen: 0, diLuarRadius: 0, terlambat: 0, lemburMenit: emptyLemburParts() };
      }
      for (const r of records) {
        if (!byEmployee[r.employee]) {
          byEmployee[r.employee] = { employee: r.employee, hariHadir: new Set(), totalAbsen: 0, diLuarRadius: 0, terlambat: 0, lemburMenit: emptyLemburParts() };
        }
        const e = byEmployee[r.employee];
        e.hariHadir.add(r.dateKey);
        e.totalAbsen += 1;
        if (!r.withinRadius) e.diLuarRadius += 1;
        // Pakai jam mulai shift yang dipilih karyawan saat absen masuk (fallback ke default global untuk record lama).
        const startTime = r.shiftStart || config.workStartTime;
        if (r.type === 'masuk' && startTime && r.timeHHMM > startTime) {
          e.terlambat += 1;
        }
      }
      // Jumlahkan lembur per (karyawan, tanggal) sekali saja per kombinasi.
      for (const key of Object.keys(lemburMap)) {
        const [employee] = key.split('|');
        if (byEmployee[employee]) addLemburParts(byEmployee[employee].lemburMenit, lemburMap[key]);
      }
      const summary = Object.values(byEmployee).map((e) => ({
        employee: e.employee,
        hariHadir: e.hariHadir.size,
        totalAbsen: e.totalAbsen,
        diLuarRadius: e.diLuarRadius,
        terlambat: e.terlambat,
        lemburJam: totalLemburJam(e.lemburMenit),
      }));
      return sendJSON(res, 200, { from, to, summary, workStartTime: config.workStartTime });
    }

    // ---- Export rekap absensi ke CSV untuk rentang tanggal bebas yang dipilih admin ----
    // Template import data absensi (kolom sama dengan export detail, ditambah Lokasi & Shift).
    if (pathName === '/api/records/import-template' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const header = ['Nama', 'No ID', 'Tanggal', 'Jam Masuk', 'Jam Pulang', 'Lembur Masuk', 'Lembur Pulang', 'Lokasi', 'Shift'];
      const contoh = ['Nama Karyawan', '', '2026-11-01', '08:30', '16:30', '', '', 'Yogya Jatibarang', 'Shift 1'];
      const referensi = [['Lokasi', 'Shift', 'Mulai', 'Selesai']];
      (config.locations || []).forEach((l) => (l.shifts || []).forEach((sh) => referensi.push([l.name, sh.name, sh.startTime, sh.endTime])));
      const xlsxBuffer = buildXlsx([
        { name: 'Absensi', rows: [header.map((v) => ({ v, s: XLSX_STYLE.BOLD })), contoh] },
        { name: 'Referensi Shift', rows: [referensi[0].map((v) => ({ v, s: XLSX_STYLE.BOLD })), ...referensi.slice(1)] },
      ]);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="template-import-absensi.xlsx"',
      });
      return res.end(xlsxBuffer);
    }

    // Import data absensi dari Excel. simpan=false: hanya preview. Baris yang ada error dilewati seluruhnya.
    if (pathName === '/api/records/import' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (!body.base64) return sendJSON(res, 400, { error: 'File belum dipilih' });
      let cells;
      try { cells = readSheetCells(Buffer.from(String(body.base64), 'base64')); }
      catch (e) { return sendJSON(res, 400, { error: 'File tidak bisa dibaca. Pastikan formatnya .xlsx.' }); }

      const grid = {};
      for (const c of cells) { if (!grid[c.row]) grid[c.row] = {}; grid[c.row][c.col] = c.v; }
      const norm = (v) => String(v === undefined || v === null ? '' : v).toLowerCase().replace(/\(.*?\)/g, '').trim();
      const kolom = {};
      Object.entries(grid[1] || {}).forEach(([col, v]) => { kolom[norm(v)] = Number(col); });
      const colNama = kolom['nama'], colNoId = kolom['no id'], colTanggal = kolom['tanggal'];
      const colMasuk = kolom['jam masuk'], colPulang = kolom['jam pulang'];
      const colLemburMasuk = kolom['lembur masuk'], colLemburPulang = kolom['lembur pulang'];
      const colLokasi = kolom['lokasi'], colShift = kolom['shift'];
      if (!colNama || !colTanggal) return sendJSON(res, 400, { error: 'Kolom "Nama" dan "Tanggal" wajib ada di baris pertama.' });

      const teks = (v) => (v === undefined || v === null ? '' : String(v).trim());
      const normNama = (v) => teks(v).toLowerCase().replace(/\s+/g, ' ');
      const tanggalDari = (v) => {
        if (typeof v === 'number' && isFinite(v)) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
        const t = teks(v);
        return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
      };
      const jamDari = (v) => {
        if (teks(v) === '') return { ok: true, jam: '' };
        if (typeof v === 'number' && isFinite(v) && v >= 0 && v < 1) {
          const m = Math.round(v * 1440) % 1440;
          return { ok: true, jam: String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0') };
        }
        const m = teks(v).match(/^(\d{1,2}):(\d{2})$/);
        if (m && Number(m[1]) < 24 && Number(m[2]) < 60) return { ok: true, jam: m[1].padStart(2, '0') + ':' + m[2] };
        return { ok: false, jam: '' };
      };

      const existing = readJSON(RECORDS_FILE);
      const sudahAda = new Set(existing.map((r) => r.phone + '|' + r.dateKey + '|' + r.type));
      const batch = new Set();
      const newRecords = [];
      const baris = [];
      const jenisKolom = [['masuk', colMasuk, 'Jam Masuk'], ['keluar', colPulang, 'Jam Pulang'], ['lembur_masuk', colLemburMasuk, 'Lembur Masuk'], ['lembur_keluar', colLemburPulang, 'Lembur Pulang']];
      const lastRow = Math.max(1, ...Object.keys(grid).map(Number));

      for (let r = 2; r <= lastRow; r++) {
        const row = grid[r];
        if (!row) continue;
        const get = (c) => (c ? row[c] : undefined);
        const nama = teks(get(colNama)), noId = teks(get(colNoId));
        const adaJam = jenisKolom.some(([, c]) => teks(get(c)) !== '');
        if (!nama && !noId && teks(get(colTanggal)) === '' && !adaJam) continue;

        const item = { baris: r, nama, tanggal: '', status: 'gagal', pesan: '', jumlah: 0 };
        const errs = [];
        const emp = (noId && config.employees.find((e) => (e.idNumber || '') === noId))
          || config.employees.find((e) => normNama(e.name) === normNama(nama));
        if (!emp) errs.push('Karyawan tidak ditemukan (periksa Nama atau No ID)');
        const dk = tanggalDari(get(colTanggal));
        if (!dk) errs.push('Tanggal tidak valid (gunakan YYYY-MM-DD)');
        else item.tanggal = dk;
        if (dk) {
          const lock = findLockCoveringDate(dk);
          if (lock) errs.push(`Periode ${lock.from} s.d. ${lock.to} sudah dikunci`);
        }
        if (!adaJam) errs.push('Tidak ada jam absen yang diisi');

        // Jam masuk wajib disertai lokasi dan shift yang dikenali (sama seperti input manual)
        const jamMasuk = jamDari(get(colMasuk));
        let lokasiInfo = null, shiftInfo = null;
        if (!jamMasuk.ok) errs.push('Jam Masuk tidak valid (gunakan HH:MM)');
        if (jamMasuk.jam) {
          lokasiInfo = (config.locations || []).find((l) => l.name === teks(get(colLokasi))) || null;
          if (!lokasiInfo) errs.push('Lokasi untuk Jam Masuk tidak dikenali');
          else {
            shiftInfo = (lokasiInfo.shifts || []).find((sh) => sh.name === teks(get(colShift))) || null;
            if (!shiftInfo) errs.push('Shift untuk Jam Masuk tidak dikenali di lokasi tersebut');
          }
        }

        const recs = [];
        const dilewati = [];
        if (emp && dk && errs.length === 0) {
          for (const [jenis, col, label] of jenisKolom) {
            const j = jenis === 'masuk' ? jamMasuk : jamDari(get(col));
            if (!j.ok) { errs.push(label + ' tidak valid (gunakan HH:MM)'); continue; }
            if (!j.jam) continue;
            const key = emp.phone + '|' + dk + '|' + jenis;
            if (sudahAda.has(key)) { dilewati.push(label); continue; } // jam yang sudah ada tidak diubah
            if (batch.has(key)) { errs.push(label + ' ganda di file'); continue; }
            batch.add(key);
            recs.push({
              id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
              phone: emp.phone, employee: emp.name, type: jenis,
              lat: null, lng: null,
              nearestLocation: jenis === 'masuk' ? lokasiInfo.name : 'Input Manual Admin',
              distanceMeters: 0, withinRadius: true,
              shift: jenis === 'masuk' && shiftInfo ? shiftInfo.name : null,
              shiftStart: jenis === 'masuk' && shiftInfo ? shiftInfo.startTime : null,
              shiftEnd: jenis === 'masuk' && shiftInfo ? shiftInfo.endTime : null,
              photoFilename: null, serverTime: new Date().toISOString(), deviceTime: null,
              dateKey: dk, timeHHMM: j.jam, manualByAdmin: true,
            });
          }
        }

        if (errs.length) item.pesan = errs.join('; ');
        else if (recs.length === 0) {
          item.pesan = dilewati.length ? 'Semua jam untuk tanggal ini sudah ada, tidak ada yang diubah' : 'Tidak ada jam yang bisa disimpan';
        } else {
          item.status = 'siap';
          item.jumlah = recs.length;
          item.pesan = recs.length + ' jam akan disimpan' + (dilewati.length ? '; dilewati karena sudah ada: ' + dilewati.join(', ') : '');
          newRecords.push(...recs);
        }
        baris.push(item);
      }

      const siap = baris.filter((b) => b.status === 'siap').length;
      const simpan = body.simpan === true;
      if (simpan && newRecords.length) {
        const all = readJSON(RECORDS_FILE);
        all.push(...newRecords);
        writeJSON(RECORDS_FILE, all);
      }
      return sendJSON(res, 200, {
        ok: true, simpan,
        barisSiap: siap, barisGagal: baris.length - siap,
        jumlahData: newRecords.length, tersimpan: simpan ? newRecords.length : 0,
        baris,
      });
    }

    if (pathName === '/api/records/export' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      const mode = url.searchParams.get('mode') === 'detail' ? 'detail' : 'summary';
      const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'xlsx';
      // Filter karyawan opsional: daftar nomor telepon dipisah koma. Kosong/tidak diisi = semua karyawan.
      const phonesParam = (url.searchParams.get('employees') || '').trim();
      const selectedPhones = phonesParam ? phonesParam.split(',').map((s) => s.trim()).filter(Boolean) : null;
      if (!from || !to) return sendJSON(res, 400, { error: 'Parameter from dan to (YYYY-MM-DD) wajib diisi' });
      if (to < from) return sendJSON(res, 400, { error: 'Tanggal selesai tidak boleh sebelum tanggal mulai' });

      const empMeta = {};
      config.employees.forEach((e) => { empMeta[e.name] = e; });
      const selectedEmployees = selectedPhones
        ? config.employees.filter((e) => selectedPhones.includes(e.phone))
        : config.employees;
      const selectedNames = new Set(selectedEmployees.map((e) => e.name));

      const records = readJSON(RECORDS_FILE)
        .filter((r) => r.dateKey >= from && r.dateKey <= to)
        .filter((r) => !selectedPhones || selectedNames.has(r.employee))
        .sort((a, b) => (a.dateKey + a.timeHHMM).localeCompare(b.dateKey + b.timeHHMM));

      let headerRow, dataRows, filenameBase;

      if (mode === 'detail') {
        // Satu baris per karyawan per tanggal (Jam Masuk/Pulang/Lembur Masuk/Lembur Pulang sekaligus).
        const byKey = {};
        const order = [];
        records.forEach((r) => {
          const key = r.employee + '|' + r.dateKey;
          if (!byKey[key]) { byKey[key] = { employee: r.employee, dateKey: r.dateKey }; order.push(key); }
          byKey[key][r.type] = r;
        });
        headerRow = ['Nama', 'No ID', 'Tanggal', 'Jam Masuk', 'Jam Pulang', 'Lembur Masuk', 'Lembur Pulang', 'Lokasi', 'Shift', 'Keterangan'];
        dataRows = order.map((key) => {
          const g = byKey[key];
          const ref = g.masuk || g.keluar || g.lembur_masuk || g.lembur_keluar;
          const emp = empMeta[g.employee] || {};
          const anyInvalid = (g.masuk && !g.masuk.withinRadius) || (g.keluar && !g.keluar.withinRadius);
          const startTime = (g.masuk && g.masuk.shiftStart) || config.workStartTime;
          const terlambat = g.masuk && startTime && g.masuk.timeHHMM > startTime;
          const keterangan = [terlambat ? 'Terlambat' : '', anyInvalid ? 'Di luar radius' : ''].filter(Boolean).join('; ');
          return [
            g.employee, emp.idNumber || '', g.dateKey,
            g.masuk ? g.masuk.timeHHMM : '', g.keluar ? g.keluar.timeHHMM : '',
            g.lembur_masuk ? g.lembur_masuk.timeHHMM : '', g.lembur_keluar ? g.lembur_keluar.timeHHMM : '',
            ref ? (ref.nearestLocation || '') : '', ref ? (ref.shift || '') : '', keterangan,
          ];
        });
        filenameBase = `detail-absensi-${from}_${to}`;
      } else {
        // Ringkasan per karyawan (hari hadir, terlambat, di luar radius, lembur jam) untuk rentang tanggal.
        const lemburMap = computeLemburByEmployeeDate(records, config);
        const byEmployee = {};
        for (const emp of selectedEmployees) {
          byEmployee[emp.name] = { employee: emp.name, idNumber: emp.idNumber || '', hariHadir: new Set(), totalAbsen: 0, diLuarRadius: 0, terlambat: 0, lemburMenit: emptyLemburParts() };
        }
        for (const r of records) {
          if (!byEmployee[r.employee]) {
            if (selectedPhones && !selectedNames.has(r.employee)) continue;
            byEmployee[r.employee] = { employee: r.employee, idNumber: (empMeta[r.employee] && empMeta[r.employee].idNumber) || '', hariHadir: new Set(), totalAbsen: 0, diLuarRadius: 0, terlambat: 0, lemburMenit: emptyLemburParts() };
          }
          const e = byEmployee[r.employee];
          e.hariHadir.add(r.dateKey);
          e.totalAbsen += 1;
          if (!r.withinRadius) e.diLuarRadius += 1;
          const startTime = r.shiftStart || config.workStartTime;
          if (r.type === 'masuk' && startTime && r.timeHHMM > startTime) e.terlambat += 1;
        }
        for (const key of Object.keys(lemburMap)) {
          const [employee] = key.split('|');
          if (byEmployee[employee]) addLemburParts(byEmployee[employee].lemburMenit, lemburMap[key]);
        }
        headerRow = ['Nama', 'No ID', 'Hari Hadir', 'Total Catatan Absen', 'Terlambat (kali)', 'Di Luar Radius', 'Lembur (jam)'];
        dataRows = Object.values(byEmployee).map((e) => [
          e.employee, e.idNumber, e.hariHadir.size, e.totalAbsen, e.terlambat, e.diLuarRadius,
          totalLemburJam(e.lemburMenit),
        ]);
        filenameBase = `rekap-absensi-${from}_${to}`;
      }

      if (format === 'csv') {
        const esc = (v) => {
          const s = String(v === undefined || v === null ? '' : v);
          return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
        };
        const lines = [headerRow, ...dataRows].map((row) => row.map(esc).join(','));
        const csv = '﻿' + lines.join('\r\n'); // BOM biar Excel baca UTF-8 dengan benar
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filenameBase}.csv"`,
        });
        return res.end(csv);
      }

      // Default: file Excel (.xlsx), satu sheet berisi header + data.
      const xlsxBuffer = buildXlsx([{ name: mode === 'detail' ? 'Detail Absensi' : 'Rekap Absensi', rows: [headerRow, ...dataRows] }]);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filenameBase}.xlsx"`,
      });
      return res.end(xlsxBuffer);
    }

    // ---- Rekap gaji untuk admin (rentang tanggal bebas, biasanya periode gajian 26 - 25) ----
    if (pathName === '/api/payroll' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (!from || !to) return sendJSON(res, 400, { error: 'Parameter from dan to (YYYY-MM-DD) wajib diisi' });
      const records = readJSON(RECORDS_FILE).filter((r) => r.dateKey >= from && r.dateKey <= to);
      const payroll = getPayrollForPeriod(records, config, from, to);
      const lock = findPayrollLock(from, to);
      return sendJSON(res, 200, { from, to, payroll, locked: !!lock, lockedAt: lock ? lock.lockedAt : null });
    }

    // Kunci periode gaji: simpan hasil hitungan saat ini dan blokir edit absen di periode itu.
    if (pathName === '/api/payroll/lock' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const { from, to } = body;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '') || from > to) {
        return sendJSON(res, 400, { error: 'Periode tidak valid.' });
      }
      const locks = readJSON(PAYROLL_LOCKS_FILE);
      const overlap = locks.find((l) => !(to < l.from || from > l.to));
      if (overlap) return sendJSON(res, 400, { error: `Periode ini bertabrakan dengan periode terkunci ${overlap.from} s.d. ${overlap.to}.` });
      const records = readJSON(RECORDS_FILE).filter((r) => r.dateKey >= from && r.dateKey <= to);
      const payroll = computePayrollSummary(records, config, from, to);
      const lockedAt = new Date().toISOString();
      locks.push({ from, to, lockedAt, payroll });
      writeJSON(PAYROLL_LOCKS_FILE, locks);
      return sendJSON(res, 200, { ok: true, lockedAt });
    }

    // Buka kunci periode: hapus hasil tersimpan, hitungan kembali mengikuti data absen terbaru.
    if (pathName === '/api/payroll/lock' && req.method === 'DELETE') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      if (!config.ownerPasswordHash) return sendJSON(res, 403, { error: 'Password owner belum dibuat. Buat dulu di menu Pengaturan.' });
      if (!checkOwnerPassword(config, req.headers['x-owner-password'])) return sendJSON(res, 403, { error: 'Password owner salah.' });
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      const locks = readJSON(PAYROLL_LOCKS_FILE);
      const remaining = locks.filter((l) => !(l.from === from && l.to === to));
      if (remaining.length === locks.length) return sendJSON(res, 404, { error: 'Periode ini tidak terkunci.' });
      writeJSON(PAYROLL_LOCKS_FILE, remaining);
      return sendJSON(res, 200, { ok: true });
    }

    // Export Slip Gaji ke .xlsx — HANYA karyawan yang dipilih (dicentang) di admin UI.
    if (pathName === '/api/payroll/export' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (!from || !to) return sendJSON(res, 400, { error: 'Parameter from dan to (YYYY-MM-DD) wajib diisi' });
      const phonesParam = (url.searchParams.get('employees') || '').trim();
      const selectedPhones = phonesParam ? phonesParam.split(',').map((s) => s.trim()).filter(Boolean) : [];
      if (selectedPhones.length === 0) return sendJSON(res, 400, { error: 'Pilih minimal satu karyawan untuk di-export' });
      const selectedNames = new Set(config.employees.filter((e) => selectedPhones.includes(e.phone)).map((e) => e.name));

      const records = readJSON(RECORDS_FILE).filter((r) => r.dateKey >= from && r.dateKey <= to);
      const payroll = getPayrollForPeriod(records, config, from, to).filter((p) => selectedNames.has(p.employee));
      if (payroll.length === 0) return sendJSON(res, 400, { error: 'Tidak ada karyawan yang dibayar di pilihan ini (PKL tidak masuk perhitungan gaji).' });

      const todayStr = formatTanggalSlash(dateKeyJakarta(new Date().toISOString()));
      const periodeStr = `${formatTanggalIndo(from)} - ${formatTanggalIndo(to)}`;
      const B = XLSX_STYLE.BOLD, BU = XLSX_STYLE.BOLD_UNDERLINE, BT = XLSX_STYLE.BOLD_TOPBORDER;
      const bold = (v) => ({ v, s: B });
      const sect = (v) => ({ v, s: BU });
      const total = (v) => ({ v, s: BT });

      const sheets = payroll.map((p) => {
        const emp = config.employees.find((e) => e.name === p.employee) || {};
        const rows = [
          [bold('No ID'), ':', emp.idNumber || '-', '', bold('Department'), ':', emp.position || '-'],
          [bold('Nama'), ':', p.employee, '', bold('Periode'), ':', periodeStr],
          [],
          [sect('PENDAPATAN'), '', '', '', sect('POTONGAN'), '', ''],
          [bold('Gaji Pokok'), ':', formatRupiahServer(p.gajiPokok || 0), '', bold(`Tidak Masuk (${(p.offBerlebih || 0) + (p.sakitDiPotongHari || 0)})`), ':', formatRupiahServer((p.potonganOff || 0) + (p.potonganSakit || 0))],
          [bold('Tunjangan Fungsional'), ':', formatRupiahServer(p.tunjanganFungsional || 0), '', bold(`Terlambat (${formatJamKoma(p.terlambatJam || 0)})`), ':', formatRupiahServer(p.potonganTerlambat)],
          [bold('Tunjangan Natura'), ':', formatRupiahServer(p.tunjanganNatura || 0), '', bold('Pulang Cepat'), ':', formatRupiahServer(p.potonganPulangCepat)],
          [bold('Uang Makan'), ':', formatRupiahServer(p.uangMakan), '', bold('Kasbon'), ':', formatRupiahServer(p.potonganKasbon || 0)],
          [bold(`Lembur Awal (${formatJamKoma(p.lemburAwalJam)} j)`), ':', formatRupiahServer(p.lemburAwalRp)],
          [bold(`Lembur Akhir (${formatJamKoma(p.lemburAkhirJam)} j)`), ':', formatRupiahServer(p.lemburAkhirRp)],
          [bold(`Lembur Tambahan (${formatJamKoma(p.lemburTambahanJam)} j)`), ':', formatRupiahServer(p.lemburTambahanRp)],
          [],
          [total('TOTAL PENDAPATAN'), total(':'), total(formatRupiahServer(p.totalPendapatan)), '', total('TOTAL POTONGAN'), total(':'), total(formatRupiahServer(p.totalPotongan))],
          [],
          [total('KERAJINAN'), total(':'), total(formatRupiahServer(p.kerajinanEligible ? p.kerajinan : 0))],
          [total('TRANSPORT'), total(':'), total(formatRupiahServer(p.uangTransport))],
          [total('GAJI BERSIH'), total(':'), total(formatRupiahServer(p.gajiBersih)), '', '', '', total(todayStr)],
        ];
        return { name: safeSheetName(p.employee), rows };
      });
      if (sheets.length === 0) sheets.push({ name: 'Slip Gaji', rows: [['Tidak ada data']] });

      const xlsxBuffer = buildXlsx(sheets);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="slip-gaji-${from}_${to}.xlsx"`,
      });
      return res.end(xlsxBuffer);
    }

    if (pathName === '/api/payroll/rekap-export' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (!from || !to) return sendJSON(res, 400, { error: 'Parameter from dan to (YYYY-MM-DD) wajib diisi' });

      const records = readJSON(RECORDS_FILE).filter((r) => r.dateKey >= from && r.dateKey <= to);
      const payroll = getPayrollForPeriod(records, config, from, to);
      if (payroll.length === 0) return sendJSON(res, 400, { error: 'Tidak ada karyawan yang dibayar pada periode ini (PKL tidak masuk perhitungan gaji).' });

      const empByName = new Map(config.employees.map((e) => [e.name, e]));
      const periodeStr = `${formatTanggalIndo(from)} - ${formatTanggalIndo(to)}`;
      const B = XLSX_STYLE.BOLD;
      const header = ['NO', 'NO ID', 'KARYAWAN', 'TANGGAL MASUK', 'BAGIAN', 'GAJI POKOK', 'TUNJ. FUNGSIONAL', 'TUNJ. NATURA', 'UPAH/JAM', 'HARI HADIR', 'UANG MAKAN',
        'LEMBUR AWAL (JAM)', 'LEMBUR AWAL (Rp)', 'LEMBUR AKHIR (JAM)', 'LEMBUR AKHIR (Rp)', 'LEMBUR TAMBAHAN (JAM)', 'LEMBUR TAMBAHAN (Rp)',
        'TOTAL PENDAPATAN', 'KERAJINAN', 'TRANSPORT', 'POTONGAN OFF', 'TERLAMBAT (KALI)', 'POTONGAN TERLAMBAT', 'POTONGAN PULANG CEPAT', 'KASBON', 'TOTAL POTONGAN', 'GAJI BERSIH'];
      const sumKeys = ['gajiPokok', 'tunjanganFungsional', 'tunjanganNatura', 'uangMakan', 'lemburAwalJam', 'lemburAwalRp', 'lemburAkhirJam', 'lemburAkhirRp',
        'lemburTambahanJam', 'lemburTambahanRp', 'totalPendapatan', 'kerajinanPaid', 'uangTransport', 'potonganOff', 'terlambatKali', 'potonganTerlambat',
        'potonganPulangCepat', 'potonganKasbon', 'totalPotongan', 'gajiBersih'];
      const rows = [
        [{ v: `REKAP GAJI KARYAWAN - ${periodeStr}`, s: B }],
        [],
        header.map((h) => ({ v: h, s: B })),
      ];
      const totals = {};
      payroll.forEach((p, i) => {
        const emp = empByName.get(p.employee) || {};
        const kerajinanPaid = p.kerajinanEligible ? p.kerajinan : 0;
        const vals = { ...p, kerajinanPaid, potonganKasbon: p.potonganKasbon || 0 };
        for (const k of sumKeys) totals[k] = (totals[k] || 0) + (Number(vals[k]) || 0);
        rows.push([
          i + 1, emp.idNumber || '-', p.employee, emp.tanggalMasuk || '-', emp.position || '-',
          p.gajiPokok || 0, p.tunjanganFungsional || 0, p.tunjanganNatura || 0, p.upahPerJam || 0, p.hariHadir || 0, p.uangMakan || 0,
          Number(p.lemburAwalJam) || 0, p.lemburAwalRp || 0, Number(p.lemburAkhirJam) || 0, p.lemburAkhirRp || 0,
          Number(p.lemburTambahanJam) || 0, p.lemburTambahanRp || 0,
          p.totalPendapatan || 0, kerajinanPaid, p.uangTransport || 0, p.potonganOff || 0, p.terlambatKali || 0,
          p.potonganTerlambat || 0, p.potonganPulangCepat || 0, vals.potonganKasbon, p.totalPotongan || 0, p.gajiBersih || 0,
        ]);
      });
      const totalRow = header.map(() => '');
      totalRow[2] = { v: 'TOTAL', s: B };
      const colMap = { 5: 'gajiPokok', 6: 'tunjanganFungsional', 7: 'tunjanganNatura', 10: 'uangMakan', 11: 'lemburAwalJam', 12: 'lemburAwalRp', 13: 'lemburAkhirJam', 14: 'lemburAkhirRp', 15: 'lemburTambahanJam', 16: 'lemburTambahanRp', 17: 'totalPendapatan', 18: 'kerajinanPaid', 19: 'uangTransport', 20: 'potonganOff', 21: 'terlambatKali', 22: 'potonganTerlambat', 23: 'potonganPulangCepat', 24: 'potonganKasbon', 25: 'totalPotongan', 26: 'gajiBersih' };
      for (const [idx, key] of Object.entries(colMap)) totalRow[idx] = { v: Math.round((totals[key] || 0) * 100) / 100, s: B };
      rows.push([]);
      rows.push(totalRow);

      const xlsxBuffer = buildXlsx([{ name: 'Rekap Gaji', rows }]);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="rekap-gaji-${from}_${to}.xlsx"`,
      });
      return res.end(xlsxBuffer);
    }

    // ---- Laporan untuk otomasi (dilindungi report key, bukan token admin) ----
    if (pathName === '/api/daily-report' && req.method === 'GET') {
      const key = url.searchParams.get('key');
      if (key !== reportKey(config)) return sendJSON(res, 403, { error: 'Forbidden' });
      const date = url.searchParams.get('date') || dateKeyJakarta(new Date().toISOString());
      const records = readJSON(RECORDS_FILE)
        .filter((r) => r.dateKey === date)
        .sort((a, b) => a.timeHHMM.localeCompare(b.timeHHMM));

      if (records.length === 0) {
        return sendJSON(res, 200, { date, text: `Laporan Absensi ${date}\n\nTidak ada absen tercatat pada tanggal ini.` });
      }
      const lemburMap = computeLemburByEmployeeDate(records, config);
      const lines = records.map(
        (r) =>
          `- ${r.employee} | ${r.type === 'masuk' ? 'Masuk' : 'Keluar'} ${r.timeHHMM} WIB${r.shift ? ` (${r.shift})` : ''} | ${
            r.withinRadius
              ? `lokasi valid (${r.nearestLocation || 'kantor'})`
              : `di luar radius ${r.nearestLocation || 'kantor'} (${r.distanceMeters} m)`
          }`
      );
      const lemburLines = Object.entries(lemburMap)
        .filter(([, parts]) => totalLemburJam(parts) > 0)
        .map(([key, parts]) => `- ${key.split('|')[0]}: lembur ${totalLemburJam(parts)} jam`);
      const lemburSection = lemburLines.length ? `\n\nLembur:\n${lemburLines.join('\n')}` : '';
      const text = `Laporan Absensi ${date}\nTotal catatan: ${records.length}\n\n${lines.join('\n')}${lemburSection}`;
      return sendJSON(res, 200, { date, text, records });
    }

    if (pathName === '/api/monthly-report' && req.method === 'GET') {
      const key = url.searchParams.get('key');
      if (key !== reportKey(config)) return sendJSON(res, 403, { error: 'Forbidden' });
      const month = url.searchParams.get('month') || dateKeyJakarta(new Date().toISOString()).slice(0, 7);
      const records = readJSON(RECORDS_FILE).filter((r) => r.dateKey.startsWith(month));
      const lemburMap = computeLemburByEmployeeDate(records, config);

      const byEmployee = {};
      for (const emp of config.employees) {
        byEmployee[emp.name] = { employee: emp.name, hariHadir: new Set(), totalAbsen: 0, diLuarRadius: 0, terlambat: 0, lemburMenit: emptyLemburParts() };
      }
      for (const r of records) {
        if (!byEmployee[r.employee]) {
          byEmployee[r.employee] = { employee: r.employee, hariHadir: new Set(), totalAbsen: 0, diLuarRadius: 0, terlambat: 0, lemburMenit: emptyLemburParts() };
        }
        const e = byEmployee[r.employee];
        e.hariHadir.add(r.dateKey);
        e.totalAbsen += 1;
        if (!r.withinRadius) e.diLuarRadius += 1;
        const startTime = r.shiftStart || config.workStartTime;
        if (r.type === 'masuk' && startTime && r.timeHHMM > startTime) {
          e.terlambat += 1;
        }
      }
      for (const key of Object.keys(lemburMap)) {
        const [employee] = key.split('|');
        if (byEmployee[employee]) addLemburParts(byEmployee[employee].lemburMenit, lemburMap[key]);
      }
      const summary = Object.values(byEmployee).map((e) => ({
        employee: e.employee,
        hariHadir: e.hariHadir.size,
        totalAbsen: e.totalAbsen,
        diLuarRadius: e.diLuarRadius,
        terlambat: e.terlambat,
        lemburJam: totalLemburJam(e.lemburMenit),
      }));
      const lines = summary.map(
        (s) =>
          `- ${s.employee}: ${s.hariHadir} hari hadir, ${s.terlambat} kali terlambat, ${s.diLuarRadius} absen di luar radius, ${s.lemburJam} jam lembur`
      );
      const text = `Rekap Absensi Bulan ${month}\n\n${lines.join('\n')}`;
      return sendJSON(res, 200, { month, text, summary });
    }

    // ---- Rekap untuk rentang tanggal bebas (dipakai untuk periode gajian, misalnya 26 - 25) ----
    // Dilindungi report key, bukan token admin, supaya bisa dipanggil otomatis oleh scheduled task.
    if (pathName === '/api/period-report' && req.method === 'GET') {
      const key = url.searchParams.get('key');
      if (key !== reportKey(config)) return sendJSON(res, 403, { error: 'Forbidden' });
      const from = url.searchParams.get('from'); // YYYY-MM-DD
      const to = url.searchParams.get('to'); // YYYY-MM-DD
      if (!from || !to) return sendJSON(res, 400, { error: 'Parameter from dan to (YYYY-MM-DD) wajib diisi' });

      const records = readJSON(RECORDS_FILE)
        .filter((r) => r.dateKey >= from && r.dateKey <= to)
        .sort((a, b) => (a.dateKey + a.timeHHMM).localeCompare(b.dateKey + b.timeHHMM));

      const lemburMap = computeLemburByEmployeeDate(records, config);
      const byEmployee = {};
      for (const emp of config.employees) {
        byEmployee[emp.name] = { employee: emp.name, hariHadir: new Set(), totalAbsen: 0, diLuarRadius: 0, terlambat: 0, lemburMenit: emptyLemburParts() };
      }
      for (const r of records) {
        if (!byEmployee[r.employee]) {
          byEmployee[r.employee] = { employee: r.employee, hariHadir: new Set(), totalAbsen: 0, diLuarRadius: 0, terlambat: 0, lemburMenit: emptyLemburParts() };
        }
        const e = byEmployee[r.employee];
        e.hariHadir.add(r.dateKey);
        e.totalAbsen += 1;
        if (!r.withinRadius) e.diLuarRadius += 1;
        const startTime = r.shiftStart || config.workStartTime;
        if (r.type === 'masuk' && startTime && r.timeHHMM > startTime) {
          e.terlambat += 1;
        }
      }
      for (const key2 of Object.keys(lemburMap)) {
        const [employee] = key2.split('|');
        if (byEmployee[employee]) addLemburParts(byEmployee[employee].lemburMenit, lemburMap[key2]);
      }
      const summary = Object.values(byEmployee).map((e) => ({
        employee: e.employee,
        hariHadir: e.hariHadir.size,
        totalAbsen: e.totalAbsen,
        diLuarRadius: e.diLuarRadius,
        terlambat: e.terlambat,
        lemburJam: totalLemburJam(e.lemburMenit),
      }));

      const detail = records.map((r) => ({
        tanggal: r.dateKey,
        jam: r.timeHHMM,
        karyawan: r.employee,
        tipe: r.type === 'masuk' ? 'Masuk' : 'Keluar',
        shift: r.shift || '',
        lokasi: r.nearestLocation || '',
        validRadius: r.withinRadius ? 'Valid' : `Di luar radius (${r.distanceMeters} m)`,
      }));

      const payroll = getPayrollForPeriod(records, config, from, to);

      // Daftar kasbon yang masih aktif (belum lunas) per karyawan, untuk transparansi potongan
      // kasbon di laporan gaji (termasuk cicilan per bulan yang disepakati).
      const kasbonAll = readJSON(KASBON_FILE);
      const kasbonPayments = readJSON(KASBON_PAYMENTS_FILE);
      const kasbonAktif = kasbonAll
        .filter((k) => k.status !== 'ditolak' && k.status !== 'lunas')
        .map((k) => {
          const dibayar = kasbonPayments.filter((p) => p.kasbonId === k.id).reduce((s, p) => s + p.jumlah, 0);
          return {
            employee: k.employee, jenis: k.jenis, jumlah: k.jumlah,
            cicilanPerBulan: k.cicilanPerBulan || null, dibayar, sisa: Math.max(0, k.jumlah - dibayar),
            status: k.status, catatan: k.catatan || '',
          };
        });

      // Ledger kasbon (Task #49/#50) untuk laporan email bulanan: periode TERPISAH dari
      // periode gajian (26-25) di atas - pakai 1 bulan kalender penuh, yaitu bulan tempat
      // `to` jatuh (karena `to` selalu tanggal 25 bulan berjalan, dan gajian terjadi awal
      // bulan berikutnya, jadi "1 bulan sebelum gajian" = bulan berjalan itu sendiri).
      const kasbonBulan = to.slice(0, 7);
      const kasbonPeriode = monthRange(kasbonBulan);
      const kasbonLedger = config.employees.map((emp) => ({
        employee: emp.name,
        transaksi: buildKasbonLedger(emp.phone, kasbonPeriode.from, kasbonPeriode.to, kasbonAll, kasbonPayments),
      })).filter((e) => e.transaksi.length > 0);

      return sendJSON(res, 200, {
        from, to, summary, detail, payroll, kasbonAktif,
        kasbonLedgerPeriode: kasbonPeriode, kasbonLedger,
      });
    }

    // Backup seluruh data (semua file .json + foto absen + foto karyawan) dalam satu file .zip.
    if (pathName === '/api/backup' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      auditEvent('Admin','backup','GET',200);
      // Daftar file saja; isi file dibaca satu per satu saat ditulis ke response (hemat memori).
      const entries = hubStorage?hubStorage.backup():[];
      for (const f of fs.readdirSync(DATA_DIR)) {
        const full = path.join(DATA_DIR, f);
        if (((!hubStorage&&f.endsWith('.json')) || ['ttd-invoice.png','ttd-kwitansi.png'].includes(f)) && fs.statSync(full).isFile()) entries.push({ name: f, path: full });
      }
      for (const dir of ['photos', 'employee-photos']) {
        const d = path.join(DATA_DIR, dir);
        if (!fs.existsSync(d)) continue;
        for (const f of fs.readdirSync(d)) {
          const full = path.join(d, f);
          if (fs.statSync(full).isFile()) entries.push({ name: `${dir}/${f}`, path: full });
        }
      }
      const tanggal = dateKeyJakarta(new Date().toISOString());
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="backup-absensi-${tanggal}.zip"`,
      });
      await tulisZipStream(res, entries);
      return;
    }

    // TOTP is opt-in, requires current password and a verified first code.
    if(pathName==='/api/security/mfa'){
      if(!checkAdmin(req,config))return sendJSON(res,401,{error:'Unauthorized'});
      if(req.method==='GET')return sendJSON(res,200,{enabled:!!config.adminMfaSecret});
      if(req.method!=='POST')return sendJSON(res,405,{error:'Method not allowed'});
      if(!loginAllowed('mfa:'+req.socket.remoteAddress))return sendJSON(res,429,{error:'Coba lagi satu menit.'});
      const b=JSON.parse((await readBody(req,8192)).toString('utf8')||'{}');
      const c=readJSON(CONFIG_FILE),session=hashToken(bearerToken(req));
      if(!security.verifyPassword(c,b.password))return sendJSON(res,403,{error:'Password salah.'});
      if(b.action==='start'&&!c.adminMfaSecret){
        for(const [k,v] of mfaPending)if(v.until<Date.now())mfaPending.delete(k);
        const secret=security.newMfa();mfaPending.set(session,{secret,until:Date.now()+600000});
        return sendJSON(res,200,{secret,expiresIn:600});
      }
      if(b.action==='confirm'&&!c.adminMfaSecret){
        const pending=mfaPending.get(session),step=pending&&pending.until>Date.now()?security.acceptTotp(pending.secret,b.otp):null;
        if(step===null)return sendJSON(res,400,{error:'Kode tidak valid atau setup kedaluwarsa.'});
        const codes=security.recoveryCodes();c.adminMfaSecret=pending.secret;c.adminMfaStep=step;c.adminMfaRecovery=codes.map(security.digest);
        c.adminAuthRevision=crypto.randomUUID();writeJSON(CONFIG_FILE,c);mfaPending.delete(session);revokeOtherAdminSessions(bearerToken(req));
        return sendJSON(res,200,{enabled:true,recoveryCodes:codes});
      }
      if(b.action==='disable'&&c.adminMfaSecret&&security.consumeMfa(c,b.otp)){
        delete c.adminMfaSecret;delete c.adminMfaStep;delete c.adminMfaRecovery;c.adminAuthRevision=crypto.randomUUID();
        writeJSON(CONFIG_FILE,c);revokeOtherAdminSessions(bearerToken(req));return sendJSON(res,200,{enabled:false});
      }
      return sendJSON(res,400,{error:'Aksi atau kode autentikasi tidak valid.'});
    }
    if(pathName==='/api/security/audit'&&req.method==='GET'){
      if(!checkAdmin(req,config))return sendJSON(res,401,{error:'Unauthorized'});
      return sendJSON(res,200,{entries:readJSON(AUDIT_FILE).slice(-200).reverse()});
    }

    if (pathName === '/api/config' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      return sendJSON(res, 200, { ...security.safeConfig(config), ownerPasswordSet: !!config.ownerPasswordHash, mfaEnabled:!!config.adminMfaSecret });
    }

    // Profil admin (email dan password). Perubahan wajib memakai password lama.
    if (pathName === '/api/admin/profil' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (!security.verifyPassword(config,body.passwordLama)) return sendJSON(res, 403, { error: 'Password lama salah.' });
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJSON(res, 400, { error: 'Email tidak valid.' });
      const passwordBaru = String(body.passwordBaru || '');
      if (passwordBaru && passwordBaru.length < 6) return sendJSON(res, 400, { error: 'Password baru minimal 6 karakter.' });
      if (passwordBaru && passwordBaru !== String(body.konfirmasi || '')) return sendJSON(res, 400, { error: 'Konfirmasi password tidak sama.' });
      const fresh = migrateConfig(readJSON(CONFIG_FILE));
      const emailChanged=fresh.adminEmail!==email;fresh.adminEmail = email;
      if (passwordBaru) security.setPassword(fresh,passwordBaru);
      writeJSON(CONFIG_FILE, fresh);
      if (passwordBaru||emailChanged) revokeOtherAdminSessions(bearerToken(req));
      return sendJSON(res, 200, { ok: true, adminEmail: email, passwordDiganti: !!passwordBaru });
    }

    if (pathName === '/api/config' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      // Password owner hanya bisa diubah lewat /api/owner-password (butuh password owner lama).
      delete body.ownerPasswordHash; delete body.ownerPasswordSalt; delete body.ownerPasswordSet;
      // Password admin hanya bisa diubah lewat /api/admin/profil (butuh password lama).
      const allowed=['locations','employees','workStartTime','reportEmail','uangMakanPerHari','uangTransportPerHari','jatahOffPerPeriode','pengaliPotonganOff','toleransiTerlambatMenit','maksTerlambatUntukKerajinan','photoRetentionDays'];
      const updated = { ...config, ...Object.fromEntries(allowed.filter(k=>Object.hasOwn(body,k)).map(k=>[k,body[k]])) };
      writeJSON(CONFIG_FILE, updated);
      return sendJSON(res, 200, { ok: true });
    }

    // ---- Upload foto profil karyawan ----
    if (pathName === '/api/employees/photo' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const { phone, photoBase64 } = body;
      const fresh = migrateConfig(readJSON(CONFIG_FILE));
      const emp = fresh.employees.find((e) => e.phone === String(phone || '').trim());
      if (!emp) return sendJSON(res, 404, { error: 'Karyawan tidak ditemukan' });
      if (!photoBase64) return sendJSON(res, 400, { error: 'Foto kosong' });
      const filename = `${emp.phone}.jpg`;
      const base64Data = String(photoBase64).replace(/^data:image\/\w+;base64,/, '');
      fs.writeFileSync(path.join(EMPLOYEE_PHOTOS_DIR, filename), Buffer.from(base64Data, 'base64'));
      emp.photoFilename = filename;
      writeJSON(CONFIG_FILE, fresh);
      return sendJSON(res, 200, { ok: true, photoUrl: `/api/employee-photo/${encodeURIComponent(emp.phone)}` });
    }

    // ---- Import data karyawan dari CSV (ekspor dari Excel: File > Save As > CSV) ----
    // Kolom yang dikenali (header baris pertama, tidak case-sensitive, urutan bebas):
    // Nama / Name, No Telepon / Phone / No HP, No ID / NIK / ID, Jabatan / Posisi / Position
    if (pathName === '/api/employees/import' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      // Bisa file Excel (.xlsx, dikirim base64) atau CSV (teks).
      let rows;
      if (body.xlsxBase64) {
        try {
          rows = parseXlsxRows(Buffer.from(String(body.xlsxBase64).replace(/^data:[^,]*,/, ''), 'base64'));
        } catch (e) {
          return sendJSON(res, 400, { error: 'File Excel tidak bisa dibaca: ' + e.message });
        }
      } else {
        const csvText = body.csv;
        if (!csvText || typeof csvText !== 'string') return sendJSON(res, 400, { error: 'File kosong atau tidak valid' });
        rows = parseCSV(csvText);
      }
      rows = rows.map((r) => r.map((v) => String(v ?? '')));
      if (rows.length < 2) return sendJSON(res, 400, { error: 'File tidak punya data (minimal 1 baris header + 1 baris data)' });

      const header = rows[0].map((h) => String(h).trim().toLowerCase());
      const findCol = (...names) => header.findIndex((h) => names.includes(h));
      const colName = findCol('nama', 'name');
      const colPhone = findCol('no telepon', 'telepon', 'phone', 'no hp', 'nomor telepon', 'nomor hp', 'hp');
      const colId = findCol('no id', 'nik', 'id', 'id number', 'nomor id');
      const colPos = findCol('jabatan', 'posisi', 'position');
      const colLokasiKerja = findCol('lokasi kerja', 'lokasi', 'outlet', 'cabang');

      if (colName === -1 || colPhone === -1) {
        return sendJSON(res, 400, { error: 'Kolom "Nama" dan "No Telepon" wajib ada di file.' });
      }

      const fresh = migrateConfig(readJSON(CONFIG_FILE));
      let added = 0, updated = 0;
      const errors = [];
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        const name = (r[colName] || '').trim();
        let phone = (r[colPhone] || '').trim();
        // Excel sering menyimpan nomor HP sebagai angka sehingga angka 0 di depan hilang (812... -> 0812...).
        if (/^8\d{7,}$/.test(phone)) phone = '0' + phone;
        const idNumber = colId !== -1 ? (r[colId] || '').trim() : '';
        const position = colPos !== -1 ? (r[colPos] || '').trim() : '';
        const lokasiKerja = colLokasiKerja !== -1 ? (r[colLokasiKerja] || '').trim() : '';
        if (!name || !phone) { errors.push(`Baris ${i + 1}: nama/no telepon kosong, dilewati`); continue; }

        const existing = fresh.employees.find((e) => e.phone === phone);
        if (existing) {
          existing.name = name;
          existing.idNumber = idNumber || existing.idNumber || '';
          existing.position = position || existing.position || '';
          existing.lokasiKerja = lokasiKerja || existing.lokasiKerja || '';
          updated++;
        } else {
          fresh.employees.push({ phone, name, idNumber, position, lokasiKerja, photoFilename: null });
          added++;
        }
      }
      writeJSON(CONFIG_FILE, fresh);
      return sendJSON(res, 200, { ok: true, added, updated, errors });
    }

    // ---- Export data karyawan ke CSV (bisa dibuka di Excel) ----
    if (pathName === '/api/employees/export' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const cols = ['Nama', 'No Telepon', 'No ID', 'Jabatan', 'Lokasi Kerja', 'Email', 'Tanggal Masuk', 'Status', 'Gaji Pokok', 'Upah Lembur Per Jam'];
      // Export data karyawan dalam format Excel (.xlsx).
      const rows = [cols];
      for (const e of config.employees) {
        rows.push([
          e.name, e.phone, e.idNumber || '', e.position || '', e.lokasiKerja || '', e.email || '',
          e.tanggalMasuk || '', e.status || 'aktif', Number(e.gajiPokok) || 0, Number(e.upahLemburPerJam) || 0,
        ]);
      }
      const xlsxBuffer = buildXlsx([{ name: 'Data Karyawan', rows }]);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="data-karyawan.xlsx"',
        'Content-Length': xlsxBuffer.length,
      });
      return res.end(xlsxBuffer);
    }

    // ---- Izin/Cuti ----
    // Karyawan mengajukan (tanpa login admin, identifikasi via nomor telepon).
    if (pathName === '/api/leaves' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const { phone, type, startDate, endDate, reason } = body;
      const emp = config.employees.find((e) => e.phone === String(phone || '').trim());
      if (!emp) return sendJSON(res, 400, { error: 'Nomor telepon tidak terdaftar.' });
      if (!type || !startDate || !endDate) return sendJSON(res, 400, { error: 'Jenis, tanggal mulai, dan tanggal selesai wajib diisi.' });
      if (endDate < startDate) return sendJSON(res, 400, { error: 'Tanggal selesai tidak boleh sebelum tanggal mulai.' });
      const nowIso = new Date().toISOString();
      const entry = {
        id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        phone: emp.phone, employee: emp.name, type, startDate, endDate,
        reason: reason || '', status: 'pending',
        createdAt: nowIso, reviewedAt: null,
      };
      // Izin sakit harus diajukan 1 jam sebelum jam masuk. Kalau lewat, pengajuan tetap masuk
      // tapi hari pertama dihitung terlambat (menit dari jam masuk sampai waktu pengajuan).
      if (type === 'sakit') {
        const hariIni = dateKeyJakarta(nowIso);
        if (startDate < hariIni) return sendJSON(res, 400, { error: 'Pengajuan sakit untuk tanggal yang sudah lewat tidak bisa lewat aplikasi. Hubungi admin.' });
        if (startDate === hariIni) {
          const r = ketelambatanSakit(timeHHMMJakarta(nowIso), config);
          entry.pengajuanTerlambat = r.pengajuanTerlambat;
          entry.terlambatSakitMenit = r.terlambatSakitMenit;
        }
      }
      const leaves = readJSON(LEAVES_FILE);
      leaves.push(entry);
      writeJSON(LEAVES_FILE, leaves);
      const jenisLabel = { sakit: 'Sakit', cuti: 'Cuti', izin: 'Izin' };
      addAdminNotification(`${emp.name} mengajukan ${jenisLabel[type] || type} (${startDate} s.d. ${endDate})`, 'leave_new', entry.id);
      return sendJSON(res, 200, { ok: true, leave: entry });
    }
    // Riwayat pengajuan izin/cuti milik karyawan sendiri.
    if (pathName === '/api/my-leaves' && req.method === 'GET') {
      const phone = String(url.searchParams.get('phone') || '').trim();
      // Keterangan alpa tidak ditampilkan ke karyawan (hanya catatan admin).
      const leaves = readJSON(LEAVES_FILE).filter((l) => l.phone === phone && l.type !== 'alpa')
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return sendJSON(res, 200, { leaves });
    }
    // Admin: daftar semua pengajuan izin/cuti, opsional filter per tanggal (yang sedang berjalan pada tanggal itu) atau status.
    if (pathName === '/api/leaves' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      let leaves = readJSON(LEAVES_FILE);
      const date = url.searchParams.get('date');
      const status = url.searchParams.get('status');
      if (date) leaves = leaves.filter((l) => l.startDate <= date && date <= l.endDate);
      if (status) leaves = leaves.filter((l) => l.status === status);
      leaves.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return sendJSON(res, 200, { leaves });
    }
    // Export rekap Izin/Cuti ke .xlsx. Tanpa param date/status = semua data ("Semua Data" di UI).
    // Dengan date/status = sesuai filter yang lagi aktif ("Sesuai Filter" di UI).
    if (pathName === '/api/leaves/export' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      let leaves = readJSON(LEAVES_FILE);
      const date = url.searchParams.get('date');
      const status = url.searchParams.get('status');
      if (date) leaves = leaves.filter((l) => l.startDate <= date && date <= l.endDate);
      if (status) leaves = leaves.filter((l) => l.status === status);
      leaves.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

      const statusLabel = { pending: 'Pending', approved: 'Disetujui', rejected: 'Ditolak' };
      const typeLabel = { sakit: 'Sakit', cuti: 'Cuti', izin: 'Izin', alpa: 'Alpa (keterangan)' };
      const headerRow = ['Nama', 'Jenis', 'Mulai', 'Selesai', 'Alasan', 'Status'];
      const dataRows = leaves.map((l) => [
        l.employee || '', typeLabel[l.type] || l.type || '', l.startDate || '', l.endDate || '', l.reason || '', statusLabel[l.status] || l.status || '',
      ]);
      const xlsxBuffer = buildXlsx([{ name: 'Izin Cuti', rows: [headerRow, ...dataRows] }]);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="izin-cuti${date ? '-' + date : ''}${status ? '-' + status : ''}.xlsx"`,
      });
      return res.end(xlsxBuffer);
    }
    // Admin: daftar notifikasi admin (pengajuan cuti/izin & kasbon baru) + jumlah belum dibaca.
    if (pathName === '/api/admin-notifications' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const notifications = readJSON(ADMIN_NOTIFICATIONS_FILE).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      const unreadCount = notifications.filter((n) => !n.read).length;
      return sendJSON(res, 200, { notifications, unreadCount });
    }
    // Admin: tandai satu notifikasi admin sudah dibaca.
    if (pathName.startsWith('/api/admin-notifications/') && pathName.endsWith('/read') && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      const notifications = readJSON(ADMIN_NOTIFICATIONS_FILE);
      const n = notifications.find((x) => x.id === id);
      if (!n) return sendJSON(res, 404, { error: 'Notifikasi tidak ditemukan' });
      n.read = true;
      writeJSON(ADMIN_NOTIFICATIONS_FILE, notifications);
      return sendJSON(res, 200, { ok: true });
    }
    // Admin: tandai semua notifikasi admin sudah dibaca.
    if (pathName === '/api/admin-notifications/read-all' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const notifications = readJSON(ADMIN_NOTIFICATIONS_FILE);
      notifications.forEach((n) => { n.read = true; });
      writeJSON(ADMIN_NOTIFICATIONS_FILE, notifications);
      return sendJSON(res, 200, { ok: true });
    }
    // Admin: approve/reject pengajuan.
    if (pathName.startsWith('/api/leaves/') && pathName.endsWith('/approve') && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      const leaves = readJSON(LEAVES_FILE);
      const l = leaves.find((x) => x.id === id);
      if (!l) return sendJSON(res, 404, { error: 'Pengajuan tidak ditemukan' });
      l.status = 'approved'; l.reviewedAt = new Date().toISOString();
      writeJSON(LEAVES_FILE, leaves);
      addNotification(l.phone, 'Pengajuan Cuti/Izin Anda telah diterima.', 'leave_approved');
      return sendJSON(res, 200, { ok: true });
    }
    if (pathName.startsWith('/api/leaves/') && pathName.endsWith('/reject') && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      const leaves = readJSON(LEAVES_FILE);
      const l = leaves.find((x) => x.id === id);
      if (!l) return sendJSON(res, 404, { error: 'Pengajuan tidak ditemukan' });
      l.status = 'rejected'; l.reviewedAt = new Date().toISOString();
      writeJSON(LEAVES_FILE, leaves);
      addNotification(l.phone, 'Pengajuan Cuti/Izin Anda telah ditolak.', 'leave_rejected');
      return sendJSON(res, 200, { ok: true });
    }

    // Admin: input izin/cuti langsung untuk karyawan. Status default Disetujui (langsung berlaku).
    if (pathName === '/api/leaves/admin' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const err = validasiLeaveAdmin(body, config);
      if (err) return sendJSON(res, 400, { error: err });
      const emp = config.employees.find((e) => e.phone === String(body.phone).trim());
      const status = body.type === 'alpa' ? 'approved' : (body.status || 'approved');
      const now = new Date().toISOString();
      const leaves = readJSON(LEAVES_FILE);
      const entry = {
        id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        phone: emp.phone, employee: emp.name, type: body.type, startDate: body.startDate, endDate: body.endDate,
        reason: String(body.reason || ''), status,
        suratDokter: body.type === 'sakit' && !!body.suratDokter,
        createdAt: now, reviewedAt: status === 'pending' ? null : now, createdBy: 'admin',
      };
      applyJamPengajuanAdmin(entry, body, config);
      leaves.push(entry);
      writeJSON(LEAVES_FILE, leaves);
      return sendJSON(res, 200, { ok: true, leave: entry });
    }
    // Admin: ubah data izin/cuti (jenis, karyawan, tanggal, alasan, status).
    if (pathName.startsWith('/api/leaves/') && req.method === 'PUT') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const err = validasiLeaveAdmin(body, config);
      if (err) return sendJSON(res, 400, { error: err });
      const leaves = readJSON(LEAVES_FILE);
      const l = leaves.find((x) => x.id === id);
      if (!l) return sendJSON(res, 404, { error: 'Pengajuan tidak ditemukan' });
      const emp = config.employees.find((e) => e.phone === String(body.phone).trim());
      const status = body.type === 'alpa' ? 'approved' : (body.status || l.status);
      if (status !== l.status) l.reviewedAt = status === 'pending' ? null : new Date().toISOString();
      Object.assign(l, {
        phone: emp.phone, employee: emp.name, type: body.type, startDate: body.startDate, endDate: body.endDate,
        reason: String(body.reason || ''), status,
        suratDokter: body.type === 'sakit' && !!body.suratDokter,
        updatedAt: new Date().toISOString(),
      });
      delete l.pengajuanTerlambat; delete l.terlambatSakitMenit; delete l.jamPengajuan;
      applyJamPengajuanAdmin(l, body, config);
      writeJSON(LEAVES_FILE, leaves);
      return sendJSON(res, 200, { ok: true, leave: l });
    }

    // ---- Kasbon ----
    // Karyawan mengajukan kasbon baru.
    if (pathName === '/api/kasbon' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const { phone, jenis, jumlah, cicilanPerBulan, catatan } = body;
      const emp = config.employees.find((e) => e.phone === String(phone || '').trim());
      if (!emp) return sendJSON(res, 400, { error: 'Nomor telepon tidak terdaftar.' });
      if (!['cicil', 'potlang'].includes(jenis)) return sendJSON(res, 400, { error: 'Jenis kasbon harus "cicil" atau "potlang".' });
      const jml = Number(jumlah);
      if (!jml || jml <= 0) return sendJSON(res, 400, { error: 'Jumlah pinjaman harus lebih dari 0.' });
      let cicilan = null;
      if (jenis === 'cicil') {
        cicilan = Number(cicilanPerBulan);
        if (!cicilan || cicilan <= 0) return sendJSON(res, 400, { error: 'Cicilan per bulan harus diisi untuk kasbon cicil.' });
      }
      const kasbonList = readJSON(KASBON_FILE);
      const entry = {
        id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        phone: emp.phone, employee: emp.name, jenis, jumlah: jml, cicilanPerBulan: cicilan, catatan: catatan || '',
        status: 'pending', // pending -> disetujui admin -> lunas
        tanggal: dateKeyJakarta(new Date().toISOString()),
        createdAt: new Date().toISOString(),
      };
      kasbonList.push(entry);
      writeJSON(KASBON_FILE, kasbonList);
      addAdminNotification(`${emp.name} mengajukan kasbon ${jenis === 'cicil' ? 'cicil' : 'potong lunas'} sebesar Rp${jml.toLocaleString('id-ID')}`, 'kasbon_new', entry.id);
      return sendJSON(res, 200, { ok: true, kasbon: entry });
    }
    // Admin: input kasbon manual langsung (Task #48) - dua kegunaan: (1) catat "sisa kasbon
    // bulan lalu" (data lama yang sebelumnya dicatat manual di luar sistem) lewat field
    // sudahDibayar, (2) bikin kasbon tambahan baru kapan aja tanpa lewat pengajuan karyawan.
    // Beda dari POST /api/kasbon (dipanggil app karyawan): endpoint ini butuh login admin,
    // statusnya langsung 'disetujui' (skip approval), dan bisa sekaligus catat jumlah yang
    // sudah dibayar sebagai payment awal/backdated supaya sisa langsung akurat.
    if (pathName === '/api/kasbon/admin-create' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const { phone, jenis, jumlah, cicilanPerBulan, catatan, tanggal, sudahDibayar } = body;
      const emp = config.employees.find((e) => e.phone === String(phone || '').trim());
      if (!emp) return sendJSON(res, 400, { error: 'Karyawan tidak ditemukan.' });
      if (!['cicil', 'potlang'].includes(jenis)) return sendJSON(res, 400, { error: 'Jenis kasbon harus "cicil" atau "potlang".' });
      const jml = Number(jumlah);
      if (!jml || jml <= 0) return sendJSON(res, 400, { error: 'Jumlah pinjaman harus lebih dari 0.' });
      let cicilan = null;
      if (jenis === 'cicil') {
        cicilan = Number(cicilanPerBulan);
        if (!cicilan || cicilan <= 0) return sendJSON(res, 400, { error: 'Cicilan per bulan harus diisi untuk kasbon cicil.' });
      }
      const tgl = (tanggal && /^\d{4}-\d{2}-\d{2}$/.test(tanggal)) ? tanggal : dateKeyJakarta(new Date().toISOString());
      const kasbonList = readJSON(KASBON_FILE);
      const entry = {
        id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        phone: emp.phone, employee: emp.name, jenis, jumlah: jml, cicilanPerBulan: cicilan, catatan: catatan || '',
        status: 'disetujui', // admin yang input langsung, tidak perlu approval
        tanggal: tgl,
        createdAt: new Date().toISOString(),
      };
      kasbonList.push(entry);

      let dibayarAwal = Math.max(0, Number(sudahDibayar) || 0);
      if (dibayarAwal > jml) dibayarAwal = jml;
      if (dibayarAwal > 0) {
        const payments = readJSON(KASBON_PAYMENTS_FILE);
        payments.push({
          id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
          kasbonId: entry.id, phone: emp.phone, employee: emp.name, jumlah: dibayarAwal,
          tanggal: tgl, createdAt: new Date().toISOString(),
        });
        writeJSON(KASBON_PAYMENTS_FILE, payments);
        if (dibayarAwal >= jml) entry.status = 'lunas';
      }
      writeJSON(KASBON_FILE, kasbonList);
      return sendJSON(res, 200, { ok: true, kasbon: entry });
    }
    // Riwayat kasbon milik karyawan sendiri + sisa.
    if (pathName === '/api/my-kasbon' && req.method === 'GET') {
      const phone = String(url.searchParams.get('phone') || '').trim();
      const kasbonList = readJSON(KASBON_FILE).filter((k) => k.phone === phone);
      const payments = readJSON(KASBON_PAYMENTS_FILE);
      const result = kasbonList.map((k) => {
        const dibayar = payments.filter((p) => p.kasbonId === k.id).reduce((s, p) => s + p.jumlah, 0);
        return { ...k, dibayar, sisa: Math.max(0, k.jumlah - dibayar) };
      }).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return sendJSON(res, 200, { kasbon: result });
    }
    // Riwayat notifikasi milik karyawan sendiri (status pengajuan cuti/izin & kasbon).
    // ---- Jadwal kerja ----
    // Admin: unduh template Excel jadwal untuk satu bulan (nama karyawan aktif sudah terisi).
    if (pathName === '/api/jadwal/template' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const month = String(url.searchParams.get('month') || '');
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return sendJSON(res, 400, { error: 'Bulan tidak valid (format YYYY-MM)' });
      const jabatan = String(url.searchParams.get('jabatan') || '').trim();
      const lokasi = String(url.searchParams.get('lokasi') || '').trim();
      const nama = config.employees.filter((e) => e.status !== 'nonaktif' && cocokGrupJadwal(e, jabatan, lokasi)).map((e) => e.name);
      const rows = buatTemplateJadwal(month, nama, { TEBAL: XLSX_STYLE.BOLD, BIRU: XLSX_STYLE.FILL_BIRU, HIJAU: XLSX_STYLE.FILL_HIJAU });
      const xlsxBuffer = buildXlsx([{ name: 'Jadwal', rows }]);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="template-jadwal-${month}${[jabatan, lokasi].filter(Boolean).map((v) => '-' + v.replace(/[^A-Za-z0-9]+/g, '_')).join('')}.xlsx"`,
      });
      return res.end(xlsxBuffer);
    }

    // Admin upload file Excel jadwal bulanan. Jadwal langsung terlihat karyawan setelah diupload.
    if (pathName === '/api/jadwal/upload' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const month = String(body.month || '');
      if (!body.base64) return sendJSON(res, 400, { error: 'File jadwal belum dipilih' });
      let data;
      const jabatan = String(body.jabatan || '').trim();
      const lokasi = String(body.lokasi || '').trim();
      try { data = parseJadwalXlsx(Buffer.from(String(body.base64), 'base64'), month, kodeShiftJabatan(config, jabatan, lokasi)); }
      catch (e) { return sendJSON(res, 400, { error: e.message }); }
      // Teks pendek mirip kode shift yang tidak dikenal untuk jabatan ini: beri peringatan ke admin.
      const kodeTakDikenal = new Set();
      for (const r of data.rows) for (const e of Object.values(r.days)) if (e.teks && /^[A-Za-z0-9]{1,4}$/.test(String(e.teks).trim())) kodeTakDikenal.add(String(e.teks).trim().toUpperCase());
      if (kodeTakDikenal.size) data.warnings = [...(data.warnings || []), `Kode ${[...kodeTakDikenal].join(", ")} tidak terdaftar di Kode Shift ${jabatan || "default"}. Sel tersebut tampil sebagai teks biasa.`];
      const all = readJSON(JADWAL_FILE);
      const kunci = kunciJadwal(month, jabatan, lokasi);
      const prev = all[kunci];
      const uploadedAt = new Date().toISOString();
      const file = String(body.filename || '').slice(0, 200);
      const notesGabung = [...(prev && prev.notes ? prev.notes : []), ...(data.notes || [])];
      all[kunci] = {
        month,
        jabatan,
        lokasi,
        uploadedAt,
        uploadedFile: file,
        uploads: [...(prev && prev.uploads ? prev.uploads : []), { uploadedAt, uploadedFile: file, jumlahBaris: data.rows.length }],
        rows: gabungRowsJadwal(prev && prev.rows ? prev.rows : [], data.rows),
        legend: data.legend,
        notes: [...new Map(notesGabung.map((n) => [JSON.stringify(n), n])).values()],
        mismatches: data.mismatches,
        warnings: data.warnings,
        sharedAt: prev ? prev.sharedAt : null,
        sharedPhones: prev ? prev.sharedPhones : [],
        shareHistory: prev ? prev.shareHistory : [],
      };
      writeJSON(JADWAL_FILE, all);
      return sendJSON(res, 200, { ok: true, month, jumlahKaryawan: data.rows.length, legend: data.legend, notes: data.notes, mismatches: data.mismatches, warnings: data.warnings, digabung: !!prev });
    }

    // Admin: lihat jadwal satu bulan + daftar karyawan (untuk memilih siapa yang dibagikan).
    if (pathName === '/api/jadwal' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const month = String(url.searchParams.get('month') || '');
      const jabatan = String(url.searchParams.get('jabatan') || '').trim();
      const lokasi = String(url.searchParams.get('lokasi') || '').trim();
      const semuaJadwal = readJSON(JADWAL_FILE);
      const data = semuaJadwal[kunciJadwal(month, jabatan, lokasi)] || null;
      const karyawan = config.employees.map((e) => ({ name: e.name, phone: e.phone, status: e.status || 'aktif' }));
      const unik = (arr) => [...new Map(arr.map((v) => String(v || '').trim()).filter(Boolean).map((v) => [normGrupJadwal(v), v])).values()].sort((a, b) => a.localeCompare(b));
      const pilihanJabatan = unik(config.employees.map((e) => e.position));
      const pilihanLokasi = unik([...config.employees.map((e) => e.lokasiKerja), ...(config.locations || []).map((l) => l.name)]);
      const grupBulanIni = Object.values(semuaJadwal).filter((m) => m.month === month)
        .map((m) => ({ jabatan: m.jabatan || '', lokasi: m.lokasi || '', jumlah: (m.rows || []).length }));
      const kodeInfo = kodeShiftUntuk(config, jabatan, lokasi);
      const kodeShift = kodeInfo.kode;
      const rows = data ? data.rows.map((r) => {
        const emp = config.employees.find((e) => normalizeNamaJadwal(e.name) === normalizeNamaJadwal(r.name));
        return { name: r.name, phone: emp ? emp.phone : null, days: r.days };
      }) : [];
      return sendJSON(res, 200, { month, jabatan, lokasi, jadwal: data ? { ...data, rows } : null, karyawan, pilihanJabatan, pilihanLokasi, grupBulanIni, kodeShift, kodeShiftSumber: kodeInfo.sumber });
    }

    // Admin: ubah kode shift untuk satu jabatan. Daftar kosong = kembali ke kode default.
    if (pathName === '/api/jadwal/kode-shift' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const kunci = kunciKodeShift(body.jabatan, body.lokasi);
      const daftar = Array.isArray(body.kode) ? body.kode : [];
      const hasil = {};
      for (const k of daftar) {
        const kode = String(k.kode || '').trim().toUpperCase();
        const label = String(k.label || '').trim().slice(0, 40);
        const mulai = String(k.mulai || '').trim(), selesai = String(k.selesai || '').trim();
        if (!/^[A-Z0-9]{1,4}$/.test(kode)) return sendJSON(res, 400, { error: `Kode "${kode || '(kosong)'}" tidak valid. Pakai 1-4 huruf atau angka.` });
        if (kode === 'X') return sendJSON(res, 400, { error: 'Kode X sudah dipakai untuk libur.' });
        if (hasil[kode]) return sendJSON(res, 400, { error: `Kode ${kode} ditulis lebih dari sekali.` });
        if (!/^\d{2}:\d{2}$/.test(mulai) || !/^\d{2}:\d{2}$/.test(selesai)) return sendJSON(res, 400, { error: `Jam untuk kode ${kode} belum lengkap.` });
        hasil[kode] = { label: label || kode, jam: `${mulai}-${selesai}` };
      }
      const fresh = migrateConfig(readJSON(CONFIG_FILE));
      fresh.jadwalKodeShift = { ...(fresh.jadwalKodeShift || {}) };
      if (Object.keys(hasil).length) fresh.jadwalKodeShift[kunci] = hasil;
      else delete fresh.jadwalKodeShift[kunci];
      writeJSON(CONFIG_FILE, fresh);
      return sendJSON(res, 200, { ok: true, kodeShift: kodeShiftJabatan(fresh, body.jabatan, body.lokasi) });
    }

    // Admin: bagikan jadwal ke karyawan yang dipilih. Setiap karyawan dapat notifikasi.
    if (pathName === '/api/jadwal/share' && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const month = String(body.month || '');
      const all = readJSON(JADWAL_FILE);
      const kunci = kunciJadwal(month, body.jabatan, body.lokasi);
      const data = all[kunci];
      if (!data) return sendJSON(res, 404, { error: 'Jadwal bulan ini belum diupload' });
      const pilihan = Array.isArray(body.phones) ? body.phones.map((p) => String(p)) : [];
      const terpilih = config.employees.filter((e) => pilihan.includes(String(e.phone))
        && data.rows.some((r) => normalizeNamaJadwal(r.name) === normalizeNamaJadwal(e.name)));
      if (terpilih.length === 0) return sendJSON(res, 400, { error: 'Pilih minimal satu karyawan yang punya jadwal di bulan ini' });
      const [y, m] = month.split('-').map(Number);
      const namaBulan = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'][m - 1];
      const at = new Date().toISOString();
      for (const e of terpilih) {
        addNotification(e.phone, `Jadwal kerja ${namaBulan} ${y} sudah dibagikan. Buka menu Jadwal untuk melihatnya.`, 'jadwal');
      }
      data.sharedAt = at;
      data.sharedPhones = [...new Set([...(data.sharedPhones || []), ...terpilih.map((e) => e.phone)])];
      data.shareHistory = [...(data.shareHistory || []), { at, phones: terpilih.map((e) => e.phone) }];
      all[kunci] = data;
      writeJSON(JADWAL_FILE, all);
      return sendJSON(res, 200, { ok: true, dibagikan: terpilih.length });
    }

    // Karyawan: jadwal kerja miliknya dari semua bulan yang sudah diupload (tidak perlu menunggu dibagikan).
    if (pathName === '/api/my-jadwal' && req.method === 'GET') {
      const phone = String(url.searchParams.get('phone') || '').trim();
      const emp = config.employees.find((e) => e.phone === phone);
      if (!emp) return sendJSON(res, 200, { bulan: [] });
      // Satu jadwal per bulan. Kalau nama karyawan ada di beberapa jadwal pada bulan yang sama,
      // pakai jadwal yang jabatan dan lokasinya cocok dengan data karyawan, lalu yang terakhir diupload.
      const perBulan = new Map();
      for (const m of Object.values(readJSON(JADWAL_FILE))) {
        const kode = kodeShiftJabatan(config, m.jabatan, m.lokasi);
        const hari = jadwalUntukKaryawan(m, emp.name, kode);
        if (!hari.length) continue;
        const skor = (m.jabatan || m.lokasi) ? (cocokGrupJadwal(emp, m.jabatan, m.lokasi) ? 2 : 1) : 0;
        const kandidat = { month: m.month, uploadedAt: m.uploadedAt, jabatan: m.jabatan || '', lokasi: m.lokasi || '', hari, legend: m.legend, notes: m.notes, kodeShift: kode, skor };
        const ada = perBulan.get(m.month);
        if (!ada || skor > ada.skor || (skor === ada.skor && String(m.uploadedAt) > String(ada.uploadedAt))) perBulan.set(m.month, kandidat);
      }
      const bulan = [...perBulan.values()].sort((a, b) => (a.month < b.month ? 1 : -1));
      return sendJSON(res, 200, { bulan, namaHari: WEEKDAY_NAMES });
    }

    if (pathName === '/api/my-notifications' && req.method === 'GET') {
      const phone = String(url.searchParams.get('phone') || '').trim();
      generateLupaAbsenReminders(phone, config);
      const notifications = readJSON(NOTIFICATIONS_FILE)
        .filter((n) => n.phone === phone)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return sendJSON(res, 200, { notifications });
    }
    // Tandai semua notifikasi milik karyawan sebagai sudah dibaca.
    if (pathName === '/api/notifications/mark-read' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const phone = String(body.phone || '').trim();
      const notifications = readJSON(NOTIFICATIONS_FILE);
      let changed = false;
      notifications.forEach((n) => { if (n.phone === phone && !n.read) { n.read = true; changed = true; } });
      if (changed) writeJSON(NOTIFICATIONS_FILE, notifications);
      return sendJSON(res, 200, { ok: true });
    }

    // Admin: daftar semua kasbon + sisa per karyawan (dipakai menu Kasbon & Dashboard).
    if (pathName === '/api/kasbon' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const kasbonList = readJSON(KASBON_FILE);
      const payments = readJSON(KASBON_PAYMENTS_FILE);
      const result = kasbonList.map((k) => {
        const dibayar = payments.filter((p) => p.kasbonId === k.id).reduce((s, p) => s + p.jumlah, 0);
        return { ...k, dibayar, sisa: Math.max(0, k.jumlah - dibayar) };
      }).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return sendJSON(res, 200, { kasbon: result });
    }
    // Export rekap Kasbon ke .xlsx — seluruh data (halaman Kasbon tidak punya filter tanggal/status).
    // Export Laporan Kasbon (Task #49): format LEDGER per transaksi per karyawan, bukan
    // tabel ringkasan flat. Periode = 1 bulan kalender penuh (param "bulan"=YYYY-MM), beda
    // dari periode gajian 26-25. Kolom Sisa = saldo berjalan dihitung dari SELURUH histori
    // kasbon karyawan (bukan cuma transaksi yang masuk periode filter), supaya angkanya
    // nyambung dari bulan-bulan sebelumnya - tapi baris yang DITAMPILKAN tetap difilter
    // sesuai bulan yang dipilih.
    if (pathName === '/api/kasbon/export' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const bulan = url.searchParams.get('bulan'); // YYYY-MM
      if (!bulan || !/^\d{4}-\d{2}$/.test(bulan)) return sendJSON(res, 400, { error: 'Parameter bulan (YYYY-MM) wajib diisi' });
      const { from, to } = monthRange(bulan);
      const phonesParam = (url.searchParams.get('employees') || '').trim();
      const selectedPhones = phonesParam ? phonesParam.split(',').map((s) => s.trim()).filter(Boolean) : [];
      if (selectedPhones.length === 0) return sendJSON(res, 400, { error: 'Pilih minimal satu karyawan untuk di-export' });

      const kasbonAll = readJSON(KASBON_FILE);
      const payments = readJSON(KASBON_PAYMENTS_FILE);
      const BU = XLSX_STYLE.BOLD_UNDERLINE;
      const bold = (v) => ({ v, s: XLSX_STYLE.BOLD });
      const headerCell = (v) => ({ v, s: BU });

      const sheets = selectedPhones.map((phone) => {
        const emp = config.employees.find((e) => e.phone === phone);
        const employeeName = emp ? emp.name : phone;
        const ledger = buildKasbonLedger(phone, from, to, kasbonAll, payments);

        const rows = [
          [bold('No ID'), ':', emp ? (emp.idNumber || '-') : '-'],
          [bold('Nama Karyawan'), ':', employeeName],
          [bold('Periode'), ':', `${formatTanggalSlash(from)} s/d ${formatTanggalSlash(to)}`],
          [],
          [headerCell('Tanggal'), headerCell('Kasbon: Cicil'), headerCell('Kasbon: Potlang'), headerCell('Bayar: Cicil'), headerCell('Bayar: Potlang'), headerCell('Sisa')],
        ];
        ledger.forEach((t) => {
          rows.push([
            formatTanggalSlash(t.tanggal),
            t.tipe === 'pinjam' && t.jenis === 'cicil' ? formatRupiahServer(t.jumlah) : '',
            t.tipe === 'pinjam' && t.jenis === 'potlang' ? formatRupiahServer(t.jumlah) : '',
            t.tipe === 'bayar' && t.jenis === 'cicil' ? formatRupiahServer(t.jumlah) : '',
            t.tipe === 'bayar' && t.jenis === 'potlang' ? formatRupiahServer(t.jumlah) : '',
            formatRupiahServer(t.saldoSetelah),
          ]);
        });
        if (ledger.length === 0) rows.push(['Tidak ada transaksi kasbon pada periode ini.']);

        return { name: safeSheetName(employeeName), rows };
      });

      const xlsxBuffer = buildXlsx(sheets);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="laporan-kasbon-${bulan}.xlsx"`,
      });
      return res.end(xlsxBuffer);
    }
    // Admin: setujui pengajuan kasbon.
    if (pathName.startsWith('/api/kasbon/') && pathName.endsWith('/approve') && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      const kasbonList = readJSON(KASBON_FILE);
      const k = kasbonList.find((x) => x.id === id);
      if (!k) return sendJSON(res, 404, { error: 'Kasbon tidak ditemukan' });
      k.status = 'disetujui';
      writeJSON(KASBON_FILE, kasbonList);
      addNotification(k.phone, 'Pengajuan Kasbon Anda telah diterima.', 'kasbon_approved');
      return sendJSON(res, 200, { ok: true });
    }
    // Admin: tolak pengajuan kasbon.
    if (pathName.startsWith('/api/kasbon/') && pathName.endsWith('/reject') && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      const kasbonList = readJSON(KASBON_FILE);
      const k = kasbonList.find((x) => x.id === id);
      if (!k) return sendJSON(res, 404, { error: 'Kasbon tidak ditemukan' });
      k.status = 'ditolak';
      writeJSON(KASBON_FILE, kasbonList);
      addNotification(k.phone, 'Pengajuan Kasbon Anda telah ditolak.', 'kasbon_rejected');
      return sendJSON(res, 200, { ok: true });
    }
    // Admin: edit data kasbon (perbaikan kesalahan input).
    if (pathName.startsWith('/api/kasbon/') && pathName.split('/').length === 4 && req.method === 'PUT') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const kasbonList = readJSON(KASBON_FILE);
      const k = kasbonList.find((x) => x.id === id);
      if (!k) return sendJSON(res, 404, { error: 'Kasbon tidak ditemukan' });
      if (body.jenis && ['cicil', 'potlang'].includes(body.jenis)) k.jenis = body.jenis;
      if (body.jumlah !== undefined) {
        const jml = Number(body.jumlah);
        if (!jml || jml <= 0) return sendJSON(res, 400, { error: 'Jumlah pinjaman harus lebih dari 0.' });
        k.jumlah = jml;
      }
      if (k.jenis === 'cicil') {
        if (body.cicilanPerBulan !== undefined) {
          const cicilan = Number(body.cicilanPerBulan);
          if (!cicilan || cicilan <= 0) return sendJSON(res, 400, { error: 'Cicilan per bulan harus lebih dari 0.' });
          k.cicilanPerBulan = cicilan;
        }
      } else {
        k.cicilanPerBulan = null;
      }
      if (body.catatan !== undefined) k.catatan = body.catatan;
      writeJSON(KASBON_FILE, kasbonList);
      return sendJSON(res, 200, { ok: true, kasbon: k });
    }
    // Admin: hapus data kasbon (beserta histori pembayarannya).
    if (pathName.startsWith('/api/kasbon/') && pathName.split('/').length === 4 && req.method === 'DELETE') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      let kasbonList = readJSON(KASBON_FILE);
      const exists = kasbonList.find((x) => x.id === id);
      if (!exists) return sendJSON(res, 404, { error: 'Kasbon tidak ditemukan' });
      kasbonList = kasbonList.filter((x) => x.id !== id);
      writeJSON(KASBON_FILE, kasbonList);
      const payments = readJSON(KASBON_PAYMENTS_FILE).filter((p) => p.kasbonId !== id);
      writeJSON(KASBON_PAYMENTS_FILE, payments);
      return sendJSON(res, 200, { ok: true });
    }
    // Admin: catat pembayaran/cicilan kasbon (dipotong dari gaji atau dibayar manual).
    // Admin: ubah bulan kasbon pada pembayaran yang sudah ada (null = ikut tanggal bayar).
    // Admin: ubah bulan kasbon untuk semua pembayaran pada tanggal bayar tertentu (?tanggal=YYYY-MM-DD).
    if (pathName === '/api/kasbon-payments' && req.method === 'PUT') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const tgl = url.searchParams.get('tanggal') || '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) return sendJSON(res, 400, { error: 'Parameter tanggal (YYYY-MM-DD) wajib diisi' });
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const bulan = String(body.bulanKasbon || '');
      if (!/^\d{4}-\d{2}$/.test(bulan)) return sendJSON(res, 400, { error: 'Bulan kasbon harus format YYYY-MM.' });
      const payments = readJSON(KASBON_PAYMENTS_FILE);
      const changed = payments.filter((x) => x.tanggal === tgl);
      changed.forEach((x) => { x.bulanKasbon = bulan; });
      writeJSON(KASBON_PAYMENTS_FILE, payments);
      return sendJSON(res, 200, { ok: true, updated: changed.length });
    }
    if (pathName.startsWith('/api/kasbon-payments/') && req.method === 'PUT') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const pid = pathName.split('/')[3];
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const bulan = body.bulanKasbon === null || body.bulanKasbon === '' ? null : String(body.bulanKasbon || '');
      if (bulan !== null && !/^\d{4}-\d{2}$/.test(bulan)) return sendJSON(res, 400, { error: 'Bulan kasbon harus format YYYY-MM.' });
      const payments = readJSON(KASBON_PAYMENTS_FILE);
      const pay = payments.find((x) => x.id === pid);
      if (!pay) return sendJSON(res, 404, { error: 'Pembayaran tidak ditemukan' });
      pay.bulanKasbon = bulan;
      writeJSON(KASBON_PAYMENTS_FILE, payments);
      return sendJSON(res, 200, { ok: true, payment: pay });
    }
    if (pathName.startsWith('/api/kasbon/') && pathName.endsWith('/bayar') && req.method === 'POST') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const id = pathName.split('/')[3];
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const kasbonList = readJSON(KASBON_FILE);
      const k = kasbonList.find((x) => x.id === id);
      if (!k) return sendJSON(res, 404, { error: 'Kasbon tidak ditemukan' });
      const payments = readJSON(KASBON_PAYMENTS_FILE);
      const dibayarSoFar = payments.filter((p) => p.kasbonId === id).reduce((s, p) => s + p.jumlah, 0);
      const sisa = Math.max(0, k.jumlah - dibayarSoFar);
      let jumlah = Number(body.jumlah);
      if (k.jenis === 'potlang' || !jumlah) jumlah = sisa; // potlang selalu lunas sekaligus
      if (jumlah <= 0) return sendJSON(res, 400, { error: 'Tidak ada sisa kasbon untuk dibayar.' });
      if (jumlah > sisa) jumlah = sisa;
      const bulanKasbon = /^\d{4}-\d{2}$/.test(String(body.bulanKasbon || '')) ? String(body.bulanKasbon) : null;
      payments.push({
        id: Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        kasbonId: id, phone: k.phone, employee: k.employee, jumlah,
        tanggal: body.tanggal || dateKeyJakarta(new Date().toISOString()),
        bulanKasbon, // bulan kalender kasbon yang dibayar (YYYY-MM); null = ikut tanggal bayar
        createdAt: new Date().toISOString(),
      });
      writeJSON(KASBON_PAYMENTS_FILE, payments);
      if (jumlah >= sisa) { k.status = 'lunas'; writeJSON(KASBON_FILE, kasbonList); }
      return sendJSON(res, 200, { ok: true });
    }

    // ---- Keuangan: kas & akun, transaksi, laporan (lib/keuangan.js) ----
    if (pathName.startsWith('/api/keuangan')) {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      let data = readJSON(KEUANGAN_FILE);
      const sumber = () => ({ kasbonList: readJSON(KASBON_FILE), locks: readJSON(PAYROLL_LOCKS_FILE) });
      const bacaBody = async () => JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');

      if (pathName === '/api/keuangan' && req.method === 'GET') {
        const { kasbonList, locks } = sumber();
        return sendJSON(res, 200, {
          mulai: data.mulai,
          akun: data.akun.map((a) => Object.assign({}, a, { saldo: keu.saldoAkun(data, a.id) })),
          trx: data.trx,
          perluDicatat: keu.itemPerluDicatat(data, kasbonList, locks),
          piutangKaryawan: keu.piutangKaryawan(kasbonList, readJSON(KASBON_PAYMENTS_FILE)),
          customCategories:data.customCategories||{masuk:[],keluar:[]},
          kategori: { masuk: keu.categories(data,'masuk'), keluar: keu.categories(data,'keluar'), metode: keu.METODE_BAYAR, lokasi: keu.LOKASI, divisi: keu.DIVISI },
        });
      }
      if (pathName === '/api/keuangan/piutang' && req.method === 'GET') {
        const inv=readJSON(INVOICE_FILE), fin=readJSON(KEUANGAN_FILE);
        const rows=inv.invoice.map(i=>invoice.ringkas(i,fin)).filter(i=>!i.batal&&i.sisa>0).map(i=>({source:'invoice',id:i.id,number:i.nomor,name:inv.pelanggan.find(p=>p.id===i.pelangganId)?.nama||'',total:i.total,paid:i.dibayar,remaining:i.sisa}));
        if(embeddedPos){
          const pos=await embeddedPos.customerPurchases();
          for(const [source,list] of [['retail',pos.history.filter(h=>h.credit&&!h.demo)],['order',pos.orders.filter(o=>o.status!=='cancel'&&!o.demo)]]){
            for(const n of list){const total=source==='retail'?n.total:n.t?.total,paid=(n.pays||[]).reduce((a,p)=>a+p.a,0);if(total>paid)rows.push({source,id:n.id,number:n.no||n.code,name:n.cust?.name||'',total,paid,remaining:total-paid});}
          }
        }
        return sendJSON(res,200,{rows});
      }
      if(pathName==='/api/keuangan/kategori'&&req.method==='POST'){
        const body=await bacaBody();data=readJSON(KEUANGAN_FILE);
        try{keu.saveCategory(data,body);writeJSON(KEUANGAN_FILE,data);return sendJSON(res,200,{ok:true});}catch(e){return sendJSON(res,e.status||500,{error:e.message});}
      }
      if (['/api/keuangan/import/preview','/api/keuangan/import/commit'].includes(pathName) && req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req, 5*1024*1024)).toString('utf8'));
          data=readJSON(KEUANGAN_FILE);
          if(pathName.endsWith('/preview')) return sendJSON(res,200,financeImport.preview(body,data));
          const count=financeImport.commit(body,data);
          writeJSON(KEUANGAN_FILE,data);
          return sendJSON(res,200,{ok:true,count});
        } catch(e) { return sendJSON(res,400,{error:e.message}); }
      }
      if (pathName === '/api/keuangan/laporan' && req.method === 'GET') {
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        if (!keu.isDate(from) || !keu.isDate(to) || from > to) return sendJSON(res, 400, { error: 'Periode tidak valid.' });
        return sendJSON(res, 200, keu.laporan(data, from, to));
      }
      if (pathName === '/api/keuangan/export' && req.method === 'GET') {
        const q = (k) => url.searchParams.get(k) || '';
        const from = q('from'), to = q('to'), jenis = q('jenis') === 'transaksi' ? 'transaksi' : 'laporan', format = q('format') === 'csv' ? 'csv' : 'xlsx';
        if (!keu.isDate(from) || !keu.isDate(to) || from > to) return sendJSON(res, 400, { error: 'Periode tidak valid.' });
        const sheets = keu.tabelExport(data, jenis, from, to, { jenis: q('tipe'), akun: q('akun') },
          { bold: XLSX_STYLE.BOLD, header: XLSX_STYLE.BOLD_UNDERLINE, total: XLSX_STYLE.BOLD_TOPBORDER });
        const nama = `${jenis === 'transaksi' ? 'transaksi' : 'laporan-keuangan'}-${from}-sd-${to}`;
        if (format === 'csv') {
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nama}.csv"` });
          return res.end(keu.keCsv(sheets));
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${nama}.xlsx"` });
        return res.end(buildXlsx(sheets));
      }
      // Simpan akun kas (baru atau ubah). Akun pertama sekaligus menetapkan tanggal mulai pembukuan.
      if (pathName === '/api/keuangan/akun' && req.method === 'POST') {
        const body = await bacaBody();
        data=readJSON(KEUANGAN_FILE);
        const nama = String(body.nama || '').trim().slice(0, 60);
        if (!nama) return sendJSON(res, 400, { error: 'Nama akun wajib diisi.' });
        const saldoAwal = Math.round(Number(body.saldoAwal) || 0);
        let a = body.id ? data.akun.find((x) => x.id === body.id) : null;
        if (body.id && !a) return sendJSON(res, 404, { error: 'Akun tidak ditemukan.' });
        if (a) Object.assign(a, { nama, saldoAwal });
        else { a = { id: keu.newId(), nama, saldoAwal }; data.akun.push(a); }
        if (!data.mulai) data.mulai = dateKeyJakarta(new Date().toISOString());
        writeJSON(KEUANGAN_FILE, data);
        return sendJSON(res, 200, { ok: true, akun: a });
      }
      if (pathName === '/api/keuangan/mulai' && req.method === 'POST') {
        const body = await bacaBody();
        data=readJSON(KEUANGAN_FILE);
        if (!keu.isDate(body.mulai)) return sendJSON(res, 400, { error: 'Tanggal tidak valid.' });
        data.mulai = body.mulai;
        writeJSON(KEUANGAN_FILE, data);
        return sendJSON(res, 200, { ok: true });
      }
      if (pathName === '/api/keuangan/trx' && req.method === 'POST') {
        const body = await bacaBody();
        data=readJSON(KEUANGAN_FILE);
        const requestId=typeof body.requestId==='string'&&/^[a-zA-Z0-9_-]{12,80}$/.test(body.requestId)?body.requestId:null;
        if(requestId&&data.trx.some(t=>t.requestId===requestId))return sendJSON(res,409,{error:'Transaksi ini sudah dicatat. Tutup formulir dan periksa riwayat.'});
        if(body.jenis==='masuk'&&keu.LINKED.includes(body.kategori)){
          try{
            if(!keu.LOKASI.includes(body.lokasi)||!keu.DIVISI.includes(body.divisi)||!keu.METODE_BAYAR.includes(body.metode))throw Object.assign(Error('Pilih lokasi, divisi dan metode bayar.'),{status:400});
            if(body.source==='invoice'){
              const inv=readJSON(INVOICE_FILE),p=invoice.bayar(inv,data,body.noteId,body);
              if(requestId)data.trx.find(t=>t.id===p.trxId).requestId=requestId;
              writeMany([[KEUANGAN_FILE,data],[INVOICE_FILE,inv]]);return sendJSON(res,200,{ok:true,pembayaran:p});
            }
            if(!embeddedPos)throw Object.assign(Error('POS tidak tersedia.'),{status:409});
            const result=await embeddedPos.financeSettlement(body,ref=>{
              const fresh=readJSON(KEUANGAN_FILE);
              if(requestId&&fresh.trx.some(t=>t.requestId===requestId))throw Object.assign(Error('Transaksi ini sudah dicatat.'),{status:409});
              const trx=keu.trxSistem(fresh,{...body,lokasi:keu.LOKASI.find(x=>x===ref.lokasi||x===ref.namaOutlet)||body.lokasi,ket:[ref.nota,ref.pelanggan,body.ket].filter(Boolean).join(' · '),ref:{tipe:'pos-payment',id:ref.id}});
              if(requestId)trx.requestId=requestId;
              return [[KEUANGAN_FILE,fresh]];
            });
            return sendJSON(res,200,result);
          }catch(e){return sendJSON(res,e.status||400,{error:e.message});}
        }
        if(body.jenis==='masuk'&&body.kategori==='Penjualan konsinyasi'&&Number(body.komisi)>0){
          try{
            const fee=Number(body.komisi),gross=Number(body.jumlah);
            if(!Number.isSafeInteger(fee)||fee>=gross)throw Object.assign(Error('Komisi harus lebih kecil dari penjualan bruto.'),{status:400});
            const a=keu.buatTransaksi(data,body,sumber()),b=keu.buatTransaksi(data,{...body,jenis:'keluar',kategori:'Komisi & biaya konsinyasi',jumlah:fee},sumber());
            const id=keu.newId();if(requestId)a.requestId=requestId;a.ref={tipe:'konsinyasi',id};b.ref={tipe:'konsinyasi',id};data.trx.push(a,b);writeJSON(KEUANGAN_FILE,data);return sendJSON(res,200,{ok:true,trx:a});
          }catch(e){return sendJSON(res,e.status||400,{error:e.message});}
        }
        let t;
        try { t = keu.buatTransaksi(data, body, sumber()); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        if(requestId)t.requestId=requestId;
        data.trx.push(t);
        writeJSON(KEUANGAN_FILE, data);
        return sendJSON(res, 200, { ok: true, trx: t });
      }
      // Edit transaksi manual (wajib alasan). Nilai lama tersimpan di riwayat transaksi.
      const mEdit = pathName.match(/^\/api\/keuangan\/trx\/([\w-]+)\/edit$/);
      if (mEdit && req.method === 'POST') {
        const body = await bacaBody();
        let t;
        try { t = keu.editTransaksi(data, mEdit[1], body); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        writeJSON(KEUANGAN_FILE, data);
        return sendJSON(res, 200, { ok: true, trx: t });
      }
      // Transaksi tidak dihapus, hanya ditandai batal (dengan alasan) supaya jejaknya tetap ada.
      const mBatal = pathName.match(/^\/api\/keuangan\/trx\/([\w-]+)\/batal$/);
      if (mBatal && req.method === 'POST') {
        const body = await bacaBody();
        data=readJSON(KEUANGAN_FILE);
        const alasan = String(body.alasan || '').trim().slice(0, 200);
        if (!alasan) return sendJSON(res, 400, { error: 'Alasan pembatalan wajib diisi.' });
        const t = data.trx.find((x) => x.id === mBatal[1]);
        if (!t) return sendJSON(res, 404, { error: 'Transaksi tidak ditemukan.' });
        if (t.batal) return sendJSON(res, 400, { error: 'Transaksi sudah dibatalkan.' });
        if(t.ref?.tipe==='pos-payment')return sendJSON(res,409,{error:'Pembayaran terhubung nota POS. Koreksi harus dilakukan melalui alur rekonsiliasi manajemen; tidak boleh membatalkan kas saja.'});
        const targets=t.ref?.tipe==='konsinyasi'?data.trx.filter(x=>x.ref?.tipe==='konsinyasi'&&x.ref.id===t.ref.id):[t];
        for(const x of targets)Object.assign(x, { batal: true, alasanBatal: alasan, dibatalkan: new Date().toISOString() });
        writeJSON(KEUANGAN_FILE, data);
        return sendJSON(res, 200, { ok: true });
      }
      return sendJSON(res, 404, { error: 'Not found' });
    }

    // ---- Master pelanggan: one canonical store shared with invoices and POS ----
    if(pathName==='/api/customers'||pathName.startsWith('/api/customers/')){
      if(!checkAdmin(req,config))return sendJSON(res,401,{error:'Unauthorized'});
      try{
        if(req.method==='GET'){
          const detail=pathName.match(/^\/api\/customers\/([\w-]+)$/);
          if(pathName!=='/api/customers'&&!detail)return sendJSON(res,404,{error:'Pelanggan tidak ditemukan'});
          const d=readJSON(INVOICE_FILE),k=readJSON(KEUANGAN_FILE);
          const pos=embeddedPos?await embeddedPos.customerPurchases():null;
          const r=require('./lib/customers').customerReport(d,k,pos,dateKeyJakarta(new Date().toISOString()));
          const {customers,...meta}=r;
          if(detail){const item=customers.find(x=>x.customer.id===detail[1]);return item?sendJSON(res,200,{...meta,...item}):sendJSON(res,404,{error:'Pelanggan tidak ditemukan'})}
          return sendJSON(res,200,{...meta,customers:customers.map(({customer,summary})=>({customer,summary}))});
        }
        if(req.method==='POST'){
          const body=JSON.parse((await readBody(req,128*1024)).toString('utf8')||'{}'),d=readJSON(INVOICE_FILE);
          if(pathName==='/api/customers'){const p=invoice.simpanPelanggan(d,body);writeJSON(INVOICE_FILE,d);return sendJSON(res,200,{ok:true,pelanggan:p})}
          const m=pathName.match(/^\/api\/customers\/([\w-]+)\/aktif$/);
          if(m){invoice.setAktifPelanggan(d,m[1],!!body.aktif);writeJSON(INVOICE_FILE,d);return sendJSON(res,200,{ok:true})}
        }
        return sendJSON(res,405,{error:'Method not allowed'});
      }catch(e){return sendJSON(res,e.status||500,{error:e.status?e.message:'Master pelanggan tidak dapat dimuat'})}
    }

    // ---- Invoice & pelanggan (lib/invoice.js). Pembayaran langsung jadi transaksi Keuangan. ----
    if (pathName.startsWith('/api/invoice')) {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      let data = readJSON(INVOICE_FILE);
      let keuData = readJSON(KEUANGAN_FILE);
      const hariIni = dateKeyJakarta(new Date().toISOString());
      const bacaBody = async () => JSON.parse((await readBody(req, 128 * 1024)).toString('utf8') || '{}');
      const coba = (fn) => { try { return { ok: fn() }; } catch (e) { return { err: e }; } };
      const gagal = (e) => sendJSON(res, e.status || 500, { error: e.message });

      if (pathName === '/api/invoice' && req.method === 'GET') {
        return sendJSON(res, 200, {
          hariIni, profil: Object.assign(invoice.emptyData().profil, data.profil), pelanggan: data.pelanggan,
          nomorTerakhir: invoice.nomorTerakhir(data, hariIni.slice(0, 4)), pajak: invoice.PAJAK,
          invoice: data.invoice.map((i) => invoice.ringkas(i, keuData, hariIni)),
          akun: keuData.akun.map((a) => ({ id: a.id, nama: a.nama })), metode: keu.METODE_BAYAR,
          ttd: ttd.ttdDataUrl(DATA_DIR),
        });
      }
      // Unduh satu invoice: PDF (siap kirim), Excel (bergaya template, bisa diedit), atau CSV.
      const mUnduh = pathName.match(/^\/api\/invoice\/([\w-]+)\/unduh$/);
      if (mUnduh && req.method === 'GET') {
        const raw = data.invoice.find((x) => x.id === mUnduh[1]);
        if (!raw) return sendJSON(res, 404, { error: 'Invoice tidak ditemukan.' });
        const inv = invoice.ringkas(raw, keuData, hariIni);
        const pel = data.pelanggan.find((x) => x.id === inv.pelangganId) || { nama: '' };
        const profil = Object.assign(invoice.emptyData().profil, data.profil);
        const nama = invoiceDok.namaFile(inv, pel), format = url.searchParams.get('format');
        const kirim = (tipe, ext, isi) => {
          res.writeHead(200, { 'Content-Type': tipe, 'Content-Disposition': `attachment; filename="${nama.replace(/[^\x20-\x7e]/g, '_')}.${ext}"; filename*=UTF-8''${encodeURIComponent(nama)}.${ext}` });
          return res.end(isi);
        };
        if (format === 'xlsx') return kirim('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx', invoiceDok.invoiceXlsx(inv, pel, profil, LOGO_PNG, ttd.ttdUntuk(DATA_DIR, 'invoice')));
        if (format === 'csv') return kirim('text/csv; charset=utf-8', 'csv', invoiceDok.invoiceCsv(inv, pel, profil));
        return kirim('application/pdf', 'pdf', invoiceDok.invoicePdf(inv, pel, profil, LOGO_PNG, ttd.ttdUntuk(DATA_DIR, 'invoice')));
      }
      // Kwitansi satu pembayaran: PDF, Excel, atau CSV. Nomor kwitansi diberikan saat pembayaran dicatat.
      const mKw = pathName.match(/^\/api\/invoice\/([\w-]+)\/bayar\/([\w-]+)\/kwitansi$/);
      if (mKw && req.method === 'GET') {
        const raw = data.invoice.find((x) => x.id === mKw[1]);
        const rawPay = raw && (raw.pembayaran || []).find((x) => x.id === mKw[2]);
        if (!rawPay) return sendJSON(res, 404, { error: 'Pembayaran tidak ditemukan.' });
        if (invoice.pastikanKwitansi(data, rawPay)) writeJSON(INVOICE_FILE, data);
        const inv = invoice.ringkas(raw, keuData, hariIni);
        const pay = inv.pembayaran.find((x) => x.id === mKw[2]);
        const pel = data.pelanggan.find((x) => x.id === inv.pelangganId) || { nama: '' };
        const profil = Object.assign(invoice.emptyData().profil, data.profil);
        const k = invoice.kwitansiData(inv, pel, pay, profil);
        const nama = kwitansi.namaFile(k), format = url.searchParams.get('format');
        const kirim = (tipe, ext, isi) => {
          res.writeHead(200, { 'Content-Type': tipe, 'Content-Disposition': `attachment; filename="${nama.replace(/[^\x20-\x7e]/g, '_')}.${ext}"; filename*=UTF-8''${encodeURIComponent(nama)}.${ext}` });
          return res.end(isi);
        };
        if (format === 'xlsx') return kirim('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx', kwitansi.kwitansiXlsx(k, LOGO_PNG, ttd.ttdUntuk(DATA_DIR, 'kwitansi')));
        if (format === 'csv') return kirim('text/csv; charset=utf-8', 'csv', kwitansi.kwitansiCsv(k));
        return kirim('application/pdf', 'pdf', kwitansi.kwitansiPdf(k, LOGO_PNG, ttd.ttdUntuk(DATA_DIR, 'kwitansi')));
      }
      if (pathName === '/api/invoice/export' && req.method === 'GET') {
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        if (!keu.isDate(from) || !keu.isDate(to) || from > to) return sendJSON(res, 400, { error: 'Periode tidak valid.' });
        if (url.searchParams.get('format') === 'pdf') {
          const list = data.invoice.filter((i) => i.tanggal >= from && i.tanggal <= to).map((i) => invoice.ringkas(i, keuData, hariIni)).sort((a, b) => a.nomor.localeCompare(b.nomor));
          const namaPel = (id) => (data.pelanggan.find((x) => x.id === id) || {}).nama || '';
          res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="invoice-${from}-sd-${to}.pdf"` });
          return res.end(invoiceDok.daftarPdf(list, namaPel, from, to, Object.assign(invoice.emptyData().profil, data.profil), LOGO_PNG));
        }
        const sheets = invoice.tabelExport(data, keuData, from, to, { bold: XLSX_STYLE.BOLD, header: XLSX_STYLE.BOLD_UNDERLINE, total: XLSX_STYLE.BOLD_TOPBORDER }, hariIni);
        const nama = `invoice-${from}-sd-${to}`;
        if (url.searchParams.get('format') === 'csv') {
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nama}.csv"` });
          return res.end(keu.keCsv(sheets));
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${nama}.xlsx"` });
        return res.end(buildXlsx(sheets));
      }
      if (req.method !== 'POST') return sendJSON(res, 404, { error: 'Not found' });
      // Tanda tangan invoice / kwitansi: simpan (PNG data URL) atau hapus. Body lebih besar dari biasanya.
      const mTtd = pathName.match(/^\/api\/invoice\/ttd\/(invoice|kwitansi)(\/hapus)?$/);
      if (mTtd) {
        if (mTtd[2]) { ttd.hapusTtd(DATA_DIR, mTtd[1]); return sendJSON(res, 200, { ok: true, ttd: ttd.ttdDataUrl(DATA_DIR) }); }
        let b;
        try { b = JSON.parse((await readBody(req, 512 * 1024)).toString('utf8') || '{}'); } catch (e) { return sendJSON(res, 400, { error: 'Gambar tanda tangan terlalu besar.' }); }
        const r = coba(() => ttd.simpanTtd(DATA_DIR, mTtd[1], b.png)); if (r.err) return gagal(r.err);
        return sendJSON(res, 200, { ok: true, ttd: ttd.ttdDataUrl(DATA_DIR) });
      }
      const body = await bacaBody();
      data=readJSON(INVOICE_FILE);keuData=readJSON(KEUANGAN_FILE);

      if (pathName === '/api/invoice/profil') {
        const r = coba(() => invoice.simpanProfil(data, body, hariIni.slice(0, 4))); if (r.err) return gagal(r.err);
        writeJSON(INVOICE_FILE, data);
        return sendJSON(res, 200, { ok: true, profil: data.profil });
      }
      if (pathName === '/api/invoice/pelanggan') {
        const r = coba(() => invoice.simpanPelanggan(data, body)); if (r.err) return gagal(r.err);
        writeJSON(INVOICE_FILE, data); return sendJSON(res, 200, { ok: true, pelanggan: r.ok });
      }
      const mPelAktif = pathName.match(/^\/api\/invoice\/pelanggan\/([\w-]+)\/aktif$/);
      if (mPelAktif) {
        const r = coba(() => invoice.setAktifPelanggan(data, mPelAktif[1], body.aktif)); if (r.err) return gagal(r.err);
        writeJSON(INVOICE_FILE, data); return sendJSON(res, 200, { ok: true });
      }
      if (pathName === '/api/invoice/simpan') {
        const r = coba(() => invoice.simpanInvoice(data, keuData, body)); if (r.err) return gagal(r.err);
        writeJSON(INVOICE_FILE, data); return sendJSON(res, 200, { ok: true, invoice: invoice.ringkas(r.ok, keuData, hariIni) });
      }
      const mBayar = pathName.match(/^\/api\/invoice\/([\w-]+)\/bayar$/);
      if (mBayar) {
        const r = coba(() => invoice.bayar(data, keuData, mBayar[1], body)); if (r.err) return gagal(r.err);
        // Keuangan ditulis dulu: kalau penulisan invoice gagal, uangnya tetap tercatat di kas.
        writeMany([[KEUANGAN_FILE,keuData],[INVOICE_FILE,data]]);
        return sendJSON(res, 200, { ok: true, pembayaran: r.ok });
      }
      const mBatalBayar = pathName.match(/^\/api\/invoice\/([\w-]+)\/bayar\/([\w-]+)\/batal$/);
      if (mBatalBayar) {
        const r = coba(() => invoice.batalBayar(data, keuData, mBatalBayar[1], mBatalBayar[2], body.alasan)); if (r.err) return gagal(r.err);
        writeJSON(KEUANGAN_FILE, keuData); return sendJSON(res, 200, { ok: true });
      }
      const mBatal = pathName.match(/^\/api\/invoice\/([\w-]+)\/batal$/);
      if (mBatal) {
        const r = coba(() => invoice.batalInvoice(data, keuData, mBatal[1], body.alasan)); if (r.err) return gagal(r.err);
        writeJSON(INVOICE_FILE, data); return sendJSON(res, 200, { ok: true });
      }
      return sendJSON(res, 404, { error: 'Not found' });
    }

    // ---- Rekap penjualan dari aplikasi kasir (lib/penjualan.js) ----
    if (pathName.startsWith('/api/penjualan')) {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      const segar = url.searchParams.get('segar') === '1';

      if ((pathName === '/api/penjualan' || pathName === '/api/penjualan/export') && req.method === 'GET') {
        if (!keu.isDate(from) || !keu.isDate(to) || from > to) return sendJSON(res, 400, { error: 'Periode tidak valid.' });
        let rep;
        try { rep = await ambilKasir(from, to, segar); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        const keuData = readJSON(KEUANGAN_FILE);
        const r = penjualan.rekap(rep, keuData, { toko: url.searchParams.get('toko') || '' });
        if (pathName === '/api/penjualan') {
          return sendJSON(res, 200, Object.assign(r, { akun: keuData.akun.map((a) => ({ id: a.id, nama: a.nama })), petaAkun: keuData.petaAkun || {} }));
        }
        const sheets = penjualan.tabelExport(r, { bold: XLSX_STYLE.BOLD, header: XLSX_STYLE.BOLD_UNDERLINE, total: XLSX_STYLE.BOLD_TOPBORDER });
        const nama = `rekap-penjualan-${from}-sd-${to}`;
        if (url.searchParams.get('format') === 'csv') {
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nama}.csv"` });
          return res.end(keu.keCsv(sheets));
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${nama}.xlsx"` });
        return res.end(buildXlsx(sheets));
      }
      // Rencana pencatatan satu hari (untuk ditampilkan di modal sebelum dicatat).
      if (pathName === '/api/penjualan/rencana' && req.method === 'GET') {
        const tgl = url.searchParams.get('tgl');
        if (!keu.isDate(tgl)) return sendJSON(res, 400, { error: 'Tanggal tidak valid.' });
        let rep;
        try { rep = await ambilKasir(tgl, tgl, true); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        const keuData = readJSON(KEUANGAN_FILE);
        const rencana = penjualan.rencanaCatat(rep, tgl).map((x) => Object.assign(x, { sudah: keu.sudahDicatat(keuData, x.ref.tipe, x.ref.id) }));
        const konflik = penjualan.periksaCatatan(keuData, tgl, rencana).konflik.map((t) => ({ kategori: t.kategori, metode: t.metode || 'Tunai', jumlah: t.jumlah, ref: t.ref.id }));
        return sendJSON(res, 200, { tgl, rencana, konflik, akun: keuData.akun.map((a) => ({ id: a.id, nama: a.nama })), petaAkun: keuData.petaAkun || {} });
      }
      if (pathName === '/api/penjualan/catat' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 16 * 1024)).toString('utf8') || '{}');
        if (!keu.isDate(body.tgl)) return sendJSON(res, 400, { error: 'Tanggal tidak valid.' });
        let rep;
        // Selalu ambil data terbaru dari kasir saat mencatat (bukan dari cache), jumlahnya dihitung server.
        try { rep = await ambilKasir(body.tgl, body.tgl, true); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        // Baca ulang setelah operasi jaringan: jangan menimpa transaksi yang masuk saat menunggu kasir.
        const keuData = readJSON(KEUANGAN_FILE);
        const akunPer = {};
        for (const k of keu.METODE_BAYAR.concat('refund',...keu.METODE_BAYAR.concat('refund').map(m=>'central:'+m))) {
          const v = body.akun && body.akun[k];
          if (typeof v === 'string' && keuData.akun.some((a) => a.id === v)) akunPer[k] = v;
        }
        let hasil;
        try { hasil = penjualan.catat(keuData, rep, body.tgl, akunPer); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        keuData.petaAkun = Object.assign({}, keuData.petaAkun || {}, akunPer); // diingat untuk berikutnya
        writeJSON(KEUANGAN_FILE, keuData);
        return sendJSON(res, 200, { ok: true, dibuat: hasil.dibuat.length, dilewati: hasil.dilewati.length });
      }
      return sendJSON(res, 404, { error: 'Not found' });
    }

    // ---- HPP: bahan baku, resep & kalkulasi harga pokok produksi (lib/hpp.js) ----
    if (pathName.startsWith('/api/hpp')) {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      let data = readJSON(HPP_FILE);
      const bacaBody = async () => JSON.parse((await readBody(req, 128 * 1024)).toString('utf8') || '{}');

      if (pathName === '/api/hpp' && req.method === 'GET') {
        const produkDenganHpp = data.produk.map((p) => Object.assign({ aktif: p.aktif !== false }, p, { hpp: hpp.hitungHpp(data, p) }));
        return sendJSON(res, 200, { bahan: data.bahan, produk: produkDenganHpp });
      }
      if (pathName === '/api/hpp/export' && req.method === 'GET') {
        const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'xlsx';
        const sheets = hpp.tabelExport(data, { bold: XLSX_STYLE.BOLD, header: XLSX_STYLE.BOLD_UNDERLINE, total: XLSX_STYLE.BOLD_TOPBORDER });
        const nama = `hpp-erlys-hub-${dateKeyJakarta(new Date().toISOString())}`;
        if (format === 'csv') {
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nama}.csv"` });
          return res.end(hpp.keCsv(sheets));
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${nama}.xlsx"` });
        return res.end(buildXlsx(sheets));
      }
      if (pathName === '/api/hpp/bahan' && req.method === 'POST') {
        const body = await bacaBody();
        data=readJSON(HPP_FILE);
        let b;
        try { b = hpp.buatBahan(data, body); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        writeJSON(HPP_FILE, data);
        return sendJSON(res, 200, { ok: true, bahan: b });
      }
      const mBahanAktif = pathName.match(/^\/api\/hpp\/bahan\/([\w-]+)\/aktif$/);
      if (mBahanAktif && req.method === 'POST') {
        const body = await bacaBody();
        data=readJSON(HPP_FILE);
        try { hpp.setAktifBahan(data, mBahanAktif[1], !!body.aktif); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        writeJSON(HPP_FILE, data);
        return sendJSON(res, 200, { ok: true });
      }
      if (pathName === '/api/hpp/produk' && req.method === 'POST') {
        const body = await bacaBody();
        data=readJSON(HPP_FILE);
        let p;
        try { p = hpp.buatProduk(data, body); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        writeJSON(HPP_FILE, data);
        return sendJSON(res, 200, { ok: true, produk: Object.assign({}, p, { hpp: hpp.hitungHpp(data, p) }) });
      }
      const mProdukAktif = pathName.match(/^\/api\/hpp\/produk\/([\w-]+)\/aktif$/);
      if (mProdukAktif && req.method === 'POST') {
        const body = await bacaBody();
        data=readJSON(HPP_FILE);
        try { hpp.setAktifProduk(data, mProdukAktif[1], !!body.aktif); } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
        writeJSON(HPP_FILE, data);
        return sendJSON(res, 200, { ok: true });
      }
      return sendJSON(res, 404, { error: 'Not found' });
    }

    // ---- Dashboard: ringkasan live hari ini ----
    if (pathName === '/api/dashboard-summary' && req.method === 'GET') {
      if (!checkAdmin(req, config)) return sendJSON(res, 401, { error: 'Unauthorized' });
      const todayKey = dateKeyJakarta(new Date().toISOString());
      const recordsToday = readJSON(RECORDS_FILE).filter((r) => r.dateKey === todayKey);
      const karyawanMasuk = new Set(recordsToday.filter((r) => r.type === 'masuk').map((r) => r.employee)).size;
      const leavesToday = readJSON(LEAVES_FILE).filter((l) => l.status === 'approved' && l.type !== 'alpa' && l.startDate <= todayKey && todayKey <= l.endDate);
      const positionByName = {};
      config.employees.forEach((e) => { positionByName[e.name] = e.position || ''; });

      // "Terbaru" (Task #54): bukan cuma hari ini, tapi data PALING BARU secara
      // keseluruhan (diurutkan tanggal+jam terbaru duluan). Ambil 50 dulu, ditampilkan
      // 5 per halaman di frontend dengan tombol Sebelumnya/Selanjutnya.
      // Absensi Terbaru di Dashboard hanya menampilkan absen hari ini (WIB), terbaru di atas.
      const recentRecords = recordsToday
        .slice()
        .sort((a, b) => (a.timeHHMM < b.timeHHMM ? 1 : -1))
        .map((r) => ({
          employee: r.employee, position: positionByName[r.employee] || '', type: r.type,
          timeHHMM: r.timeHHMM, nearestLocation: r.nearestLocation, dateKey: r.dateKey,
          late: r.type === 'masuk' && isLateMasuk(r, config),
        }));
      const kasbonTerbaru = readJSON(KASBON_FILE)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, 50)
        .map((k) => ({ id: k.id, employee: k.employee, jenis: k.jenis, jumlah: k.jumlah, status: k.status }));
      const leaveTerbaru = readJSON(LEAVES_FILE)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, 50)
        .map((l) => ({ id: l.id, employee: l.employee, type: l.type, startDate: l.startDate, endDate: l.endDate, status: l.status, reason: l.reason || '' }));

      const masukHariIni = {};
      recordsToday.filter((r) => r.type === 'masuk').forEach((r) => {
        if (!masukHariIni[r.employee] || r.timeHHMM < masukHariIni[r.employee].timeHHMM) masukHariIni[r.employee] = r;
      });
      const terlambatHariIni = Object.values(masukHariIni).filter((r) => isLateMasuk(r, config)).length;
      const totalKaryawan = config.employees.filter((e) => e.status !== 'nonaktif').length;
      const reasonLabel = {
        telepon_tidak_terdaftar: 'Nomor tidak terdaftar', nonaktif: 'Akun non-aktif', jarak_terlalu_jauh: 'Terlalu jauh dari lokasi',
        shift_kosong: 'Shift belum dipilih', shift_tidak_dikenali: 'Shift tidak dikenali', lokasi_belum_diatur: 'Lokasi kantor belum diatur',
        data_tidak_lengkap: 'Data tidak lengkap', gps: 'GPS gagal', kamera: 'Kamera gagal',
      };
      // Satu baris per karyawan + alasan (kalau alasannya sama, cukup ditampilkan 1 kali).
      const gagalGroup = {};
      readJSON(FAILED_ATTEMPTS_FILE)
        .filter((f) => f.dateKey === todayKey)
        .sort((a, b) => (a.timeHHMM < b.timeHHMM ? 1 : -1))
        .forEach((f) => {
          const key = `${f.employee || f.phone}|${f.reason}`;
          if (!gagalGroup[key]) {
            gagalGroup[key] = {
              id: f.id, employee: f.employee || f.phone || '-', type: f.type, timeHHMM: f.timeHHMM,
              reason: f.reason, reasonLabel: reasonLabel[f.reason] || f.reason, detail: f.detail,
              distanceMeters: f.distanceMeters, nearestLocation: f.nearestLocation, count: 0,
            };
          }
          gagalGroup[key].count += 1;
          // Jam yang ditampilkan adalah jam percobaan pertama hari itu (sama dengan notifikasi).
          if (f.timeHHMM < gagalGroup[key].timeHHMM) gagalGroup[key].timeHHMM = f.timeHHMM;
        });
      const absenGagalHariIni = Object.values(gagalGroup).slice(0, 50);
      return sendJSON(res, 200, {
        date: todayKey,
        absenGagalHariIni,
        totalKaryawan,
        karyawanMasuk,
        belumAbsen: Math.max(0, totalKaryawan - karyawanMasuk),
        terlambatHariIni,
        toleransiTerlambatMenit: config.toleransiTerlambatMenit ?? 15,
        leavePending: readJSON(LEAVES_FILE).filter((l) => l.status === 'pending').length,
        kasbonPending: readJSON(KASBON_FILE).filter((k) => k.status === 'pending').length,
        karyawanCuti: leavesToday.length,
        recentRecords,
        kasbonTerbaru,
        leaveTerbaru,
      });
    }

    // ---- Static files (halaman) ----
    if (req.method === 'GET') {
      return serveStatic(req, res, pathName);
    }

    sendJSON(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error(err);
    sendJSON(res, 500, { error: 'Server error: ' + err.message });
  }
});

// Pembersihan foto absen lama: file di PHOTOS_DIR yang lebih tua dari batas hari dihapus.
// Data absen dan gaji tidak diubah; hanya file gambarnya. Foto karyawan tidak disentuh.
const PHOTO_RETENTION_DAYS_DEFAULT = 7;
function bersihkanFotoLama() {
  let config;
  try { config = readJSON(CONFIG_FILE); } catch (e) { return; }
  const hari = Number(config.photoRetentionDays) > 0 ? Number(config.photoRetentionDays) : PHOTO_RETENTION_DAYS_DEFAULT;
  const batas = Date.now() - hari * 24 * 60 * 60 * 1000;
  let dihapus = 0;
  try {
    for (const f of fs.readdirSync(PHOTOS_DIR)) {
      const full = path.join(PHOTOS_DIR, f);
      const st = fs.statSync(full);
      if (st.isFile() && st.mtimeMs < batas) { fs.unlinkSync(full); dihapus++; }
    }
  } catch (e) { console.error('Gagal membersihkan foto lama:', e.message); }
  if (dihapus) console.log(`Pembersihan foto: ${dihapus} foto lebih dari ${hari} hari dihapus.`);
}

(embeddedPos ? embeddedPos.ready : Promise.resolve()).then(()=>server.listen(PORT, () => {
  console.log(`Erly's Hub jalan di http://localhost:${PORT}`);
  setTimeout(bersihkanFotoLama, 60 * 1000);
  setInterval(bersihkanFotoLama, 6 * 60 * 60 * 1000);
})).catch(e=>{ console.error('Startup gagal:', e.message); process.exitCode=1; });
