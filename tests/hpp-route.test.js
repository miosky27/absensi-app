// Tes integrasi ringan untuk /api/hpp/* : memastikan route, auth, dan alur CRUD lewat HTTP
// beneran jalan (bukan cuma logic murni di lib/hpp.js yang sudah dites di tests/hpp.test.js).
const test = require('node:test');
const portKosong = require('./helpers/port');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ADMIN_EMAIL = 'test@example.invalid';
const ADMIN_PASSWORD = 'test-only-hub-pass';

async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'absensi-test-hpp-'));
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
  const get = async (p, headers = auth) => { const r = await fetch(base + p, { headers }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const send = async (method, p, body, headers = auth) => {
    const r = await fetch(base + p, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { proc, base, auth, get, send, stop: () => proc.kill() };
}

test('alur HPP lewat HTTP: tanpa login ditolak, lalu CRUD bahan+produk dan hitung HPP', async (t) => {
  const s = await startServer();
  t.after(() => s.stop());

  const anonRes = await fetch(s.base + '/api/hpp');
  assert.equal(anonRes.status, 401);

  const kosong = await s.get('/api/hpp');
  assert.equal(kosong.status, 200);
  assert.deepEqual(kosong.body.bahan, []);
  assert.deepEqual(kosong.body.produk, []);

  const bGagal = await s.send('POST', '/api/hpp/bahan', { nama: '', satuan: 'gram', harga: 10 });
  assert.equal(bGagal.status, 400);

  const b1 = await s.send('POST', '/api/hpp/bahan', { nama: 'Tepung Terigu', satuan: 'gram', harga: 10 });
  assert.equal(b1.status, 200);
  const bahanId = b1.body.bahan.id;

  const p1 = await s.send('POST', '/api/hpp/produk', {
    nama: 'Roti Tawar', porsiHasil: 10, bufferPersen: 10,
    resep: [{ bahanId, jumlah: 1000 }],
    biayaLain: [{ nama: 'Kemasan', jumlah: 500 }],
  });
  assert.equal(p1.status, 200);
  assert.equal(p1.body.produk.hpp.hppPerUnit, Math.round((10000 / 0.9 / 10 + 500) * 100) / 100);

  const list = await s.get('/api/hpp');
  assert.equal(list.body.produk.length, 1);
  assert.equal(list.body.produk[0].hpp.produkId, p1.body.produk.id);

  // Nonaktifkan bahan: data lama tetap ada, tapi tidak lagi ditawarkan sebagai aktif.
  const nonaktif = await s.send('POST', `/api/hpp/bahan/${bahanId}/aktif`, { aktif: false });
  assert.equal(nonaktif.status, 200);
  const listSetelah = await s.get('/api/hpp');
  assert.equal(listSetelah.body.bahan.find((x) => x.id === bahanId).aktif, false);
  assert.equal(listSetelah.body.produk[0].hpp.hppPerUnit, p1.body.produk.hpp.hppPerUnit); // HPP produk lama tidak berubah

  // Export tidak error dan mengembalikan file CSV yang memuat nama produk.
  const expRes = await fetch(s.base + '/api/hpp/export?format=csv', { headers: s.auth });
  assert.equal(expRes.status, 200);
  const csvText = await expRes.text();
  assert.ok(csvText.includes('Roti Tawar'));
});
