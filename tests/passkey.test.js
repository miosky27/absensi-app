// Login sidik jari (passkey): authenticator palsu di Node menandatangani seperti HP asli.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const portKosong = require('./helpers/port');
const pk = require('../lib/passkey');

// CBOR encoder kecil untuk membuat attestationObject palsu.
function cbor(v) {
  const head = (major, n) => n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw Error('tipe');
}

function authenticator(rpId, origin) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = crypto.randomBytes(16);
  const rpHash = crypto.createHash('sha256').update(rpId).digest();
  let count = 0;
  const clientData = (type, challenge, o = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: o }));
  return {
    credId: credId.toString('base64url'),
    buat(challenge, { flags = 0x45 } = {}) {
      const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
      const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
      const authData = Buffer.concat([rpHash, Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), len, credId, cose]);
      return { id: credId.toString('base64url'), clientDataJSON: clientData('webauthn.create', challenge).toString('base64url'), attestationObject: cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])).toString('base64url') };
    },
    masuk(challenge, { flags = 0x05, o, setel } = {}) {
      count = setel === undefined ? count + 1 : setel;
      const c = Buffer.alloc(4); c.writeUInt32BE(count);
      const ad = Buffer.concat([rpHash, Buffer.from([flags]), c]);
      const cd = clientData('webauthn.get', challenge, o);
      const sig = crypto.sign('sha256', Buffer.concat([ad, crypto.createHash('sha256').update(cd).digest()]), privateKey);
      return { id: credId.toString('base64url'), clientDataJSON: cd.toString('base64url'), authenticatorData: ad.toString('base64url'), signature: sig.toString('base64url') };
    },
  };
}

const SITUS = { rpId: 'localhost', origin: 'http://localhost:3000' };

test('verifikasi daftar dan masuk: tanda tangan, UV, origin, dan penghitung', () => {
  const a = authenticator(SITUS.rpId, SITUS.origin);
  const cred = pk.verifikasiDaftar(a.buat('c1'), { challenge: 'c1', ...SITUS });
  assert.equal(cred.id, a.credId);
  assert.equal(cred.alg, -7);
  assert.match(cred.pem, /BEGIN PUBLIC KEY/);
  // Tanpa verifikasi biometrik (flag UV) ditolak.
  assert.throws(() => pk.verifikasiDaftar(a.buat('c2', { flags: 0x41 }), { challenge: 'c2', ...SITUS }), /Sidik jari/);
  // Tantangan salah ditolak.
  assert.throws(() => pk.verifikasiDaftar(a.buat('c3'), { challenge: 'lain', ...SITUS }), /Tantangan/);

  const r = pk.verifikasiMasuk(a.masuk('m1'), cred, { challenge: 'm1', ...SITUS });
  assert.equal(r.count, 1);
  cred.count = r.count;
  assert.throws(() => pk.verifikasiMasuk(a.masuk('m2', { o: 'https://palsu.example' }), cred, { challenge: 'm2', ...SITUS }), /Alamat situs/);
  assert.throws(() => pk.verifikasiMasuk(a.masuk('m3', { flags: 0x01 }), cred, { challenge: 'm3', ...SITUS }), /Sidik jari/);
  // Penghitung tidak naik = salinan perangkat.
  assert.throws(() => pk.verifikasiMasuk(a.masuk('m4', { setel: cred.count }), cred, { challenge: 'm4', ...SITUS }), /salinan/);
  // Kunci lain tidak bisa memakai kredensial ini.
  const b = authenticator(SITUS.rpId, SITUS.origin);
  assert.throws(() => pk.verifikasiMasuk(b.masuk('m5'), cred, { challenge: 'm5', ...SITUS }), /Tanda tangan/);
  // RP lain ditolak.
  const c = authenticator('situs-lain.example', SITUS.origin);
  assert.throws(() => pk.verifikasiDaftar(c.buat('c4'), { challenge: 'c4', ...SITUS }), /situs lain/);
});

test('route passkey: daftar wajib password, lalu masuk tanpa password', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'absensi-test-pk-'));
  const port = await portKosong();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, HUB_STORAGE: '', ADMIN_EMAIL: 'test@example.invalid', ADMIN_PASSWORD: 'test-only-hub-pass', DATA_DIR: dataDir, PORT: String(port) }, stdio: 'ignore' });
  t.after(() => proc.kill());
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const post = async (p, body, headers = {}) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) }); return { status: r.status, body: await r.json() }; };
  const login = await post('/api/login', { email: 'test@example.invalid', password: 'test-only-hub-pass' });
  const auth = { Authorization: 'Bearer ' + login.body.token };

  // Belum ada perangkat.
  assert.deepEqual((await post('/api/passkey/login/opsi')).body, { ada: false });
  // Daftar tanpa login ditolak; dengan password salah ditolak.
  assert.equal((await post('/api/passkey/daftar/opsi', { password: 'test-only-hub-pass' })).status, 401);
  assert.equal((await post('/api/passkey/daftar/opsi', { password: 'salah' }, auth)).status, 403);

  const a = authenticator('localhost', base);
  const opsi = (await post('/api/passkey/daftar/opsi', { password: 'test-only-hub-pass', nama: 'HP Android' }, auth)).body.opsi;
  assert.equal(opsi.rp.id, 'localhost');
  assert.equal(opsi.authenticatorSelection.userVerification, 'required');
  const daftar = await post('/api/passkey/daftar', a.buat(opsi.challenge), auth);
  assert.equal(daftar.status, 200, JSON.stringify(daftar.body));
  // Tantangan sekali pakai.
  assert.equal((await post('/api/passkey/daftar', a.buat(opsi.challenge), auth)).status, 400);

  const daftarList = await (await fetch(base + '/api/passkey', { headers: auth })).json();
  assert.equal(daftarList.list.length, 1);
  assert.equal(daftarList.list[0].nama, 'HP Android');
  assert.equal(daftarList.list[0].pem, undefined);

  const lo = (await post('/api/passkey/login/opsi')).body;
  assert.equal(lo.ada, true);
  assert.deepEqual(lo.opsi.allowCredentials.map((x) => x.id), [a.credId]);
  const masuk = await post('/api/passkey/login', a.masuk(lo.opsi.challenge));
  assert.equal(masuk.status, 200, JSON.stringify(masuk.body));
  const r = await fetch(base + '/api/passkey', { headers: { Authorization: 'Bearer ' + masuk.body.token } });
  assert.equal(r.status, 200);
  // Tantangan login sudah terpakai.
  assert.equal((await post('/api/passkey/login', a.masuk(lo.opsi.challenge))).status, 400);

  // Hapus perangkat: login sidik jari tidak tersedia lagi.
  assert.equal((await post(`/api/passkey/${a.credId}/hapus`, {}, auth)).status, 200);
  assert.deepEqual((await post('/api/passkey/login/opsi')).body, { ada: false });
});
