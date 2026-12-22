'use strict';
// Login sidik jari / Face ID untuk admin lewat passkey (WebAuthn), tanpa library luar.
// Sensor biometrik dikelola HP/laptop. Server hanya menerima tanda tangan kunci publik
// yang dibuat perangkat setelah pengguna terverifikasi (flag UV).
const crypto = require('crypto');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');

// ---------- CBOR minimal (cukup untuk attestationObject dan kunci COSE) ----------
function cborDecode(buf, pos = 0) {
  const first = buf[pos++];
  if (first === undefined) throw Error('CBOR terpotong');
  const major = first >> 5, info = first & 31;
  let len;
  if (info < 24) len = info;
  else if (info === 24) { len = buf.readUInt8(pos); pos += 1; }
  else if (info === 25) { len = buf.readUInt16BE(pos); pos += 2; }
  else if (info === 26) { len = buf.readUInt32BE(pos); pos += 4; }
  else if (info === 27) { len = Number(buf.readBigUInt64BE(pos)); pos += 8; }
  else throw Error('CBOR tidak didukung');
  switch (major) {
    case 0: return { value: len, pos };
    case 1: return { value: -1 - len, pos };
    case 2: if (pos + len > buf.length) throw Error('CBOR terpotong'); return { value: buf.subarray(pos, pos + len), pos: pos + len };
    case 3: if (pos + len > buf.length) throw Error('CBOR terpotong'); return { value: buf.subarray(pos, pos + len).toString('utf8'), pos: pos + len };
    case 4: { const arr = []; for (let i = 0; i < len; i++) { const r = cborDecode(buf, pos); arr.push(r.value); pos = r.pos; } return { value: arr, pos }; }
    case 5: { const map = new Map(); for (let i = 0; i < len; i++) { const k = cborDecode(buf, pos); const v = cborDecode(buf, k.pos); map.set(k.value, v.value); pos = v.pos; } return { value: map, pos }; }
    case 7: if (info === 20) return { value: false, pos }; if (info === 21) return { value: true, pos }; if (info === 22) return { value: null, pos }; throw Error('CBOR tidak didukung');
    default: throw Error('CBOR tidak didukung');
  }
}

// COSE -> kunci publik Node. Hanya ES256 (-7) dan RS256 (-257), dua yang dipakai HP/laptop.
function coseToKey(cose) {
  const kty = cose.get(1), alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    return { alg, key: crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64u(cose.get(-2)), y: b64u(cose.get(-3)) } }) };
  }
  if (kty === 3 && alg === -257) {
    return { alg, key: crypto.createPublicKey({ format: 'jwk', key: { kty: 'RSA', n: b64u(cose.get(-1)), e: b64u(cose.get(-2)) } }) };
  }
  throw Error('Jenis kunci perangkat tidak didukung.');
}

function parseAuthData(ad) {
  if (ad.length < 37) throw Error('Data perangkat tidak valid.');
  const out = { rpIdHash: ad.subarray(0, 32), flags: ad[32], count: ad.readUInt32BE(33) };
  if (out.flags & 0x40) {
    const idLen = ad.readUInt16BE(53);
    out.credId = ad.subarray(55, 55 + idLen);
    out.cose = cborDecode(ad, 55 + idLen).value;
  }
  return out;
}

function cekClient(clientDataB64, type, challenge, origin) {
  const raw = unb64u(clientDataB64);
  let c; try { c = JSON.parse(raw.toString('utf8')); } catch { throw Error('Data browser tidak valid.'); }
  if (c.type !== type) throw Error('Jenis permintaan salah.');
  if (c.challenge !== challenge) throw Error('Tantangan tidak cocok. Ulangi.');
  if (c.origin !== origin) throw Error('Alamat situs tidak cocok.');
  return raw;
}

function cekAuthData(a, rpId) {
  if (!crypto.timingSafeEqual(a.rpIdHash, crypto.createHash('sha256').update(rpId).digest())) throw Error('Perangkat terdaftar untuk situs lain.');
  if (!(a.flags & 0x01)) throw Error('Sentuhan pengguna tidak terdeteksi.');
  if (!(a.flags & 0x04)) throw Error('Sidik jari / Face ID belum diverifikasi.');
}

// ---------- Tantangan sekali pakai ----------
function tantangan() {
  const map = new Map();
  return {
    buat(info, ttlMs = 120000) {
      for (const [k, v] of map) if (v.until < Date.now()) map.delete(k);
      while (map.size >= 1000) map.delete(map.keys().next().value);
      const c = b64u(crypto.randomBytes(32));
      map.set(c, { ...info, until: Date.now() + ttlMs });
      return c;
    },
    ambil(c) {
      const v = map.get(c);
      map.delete(c);
      return v && v.until >= Date.now() ? v : null;
    },
  };
}

// Challenge dibaca dari clientDataJSON tanpa verifikasi, hanya untuk mencari entri tantangan.
function challengeDari(clientDataB64) {
  try { return JSON.parse(unb64u(clientDataB64).toString('utf8')).challenge || ''; } catch { return ''; }
}

function opsiDaftar({ challenge, rpId, rpName, userId, userName, kecuali }) {
  return {
    challenge, rp: { id: rpId, name: rpName },
    user: { id: userId, name: userName, displayName: userName },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    excludeCredentials: (kecuali || []).map((id) => ({ type: 'public-key', id })),
    attestation: 'none', timeout: 120000,
  };
}

function verifikasiDaftar(body, { challenge, origin, rpId }) {
  cekClient(body.clientDataJSON, 'webauthn.create', challenge, origin);
  const att = cborDecode(unb64u(body.attestationObject)).value;
  if (!(att instanceof Map) || !Buffer.isBuffer(att.get('authData'))) throw Error('Data pendaftaran tidak valid.');
  const a = parseAuthData(att.get('authData'));
  cekAuthData(a, rpId);
  if (!a.credId || !a.cose) throw Error('Kunci perangkat tidak ada.');
  const { alg, key } = coseToKey(a.cose);
  return { id: b64u(a.credId), alg, pem: key.export({ type: 'spki', format: 'pem' }), count: a.count };
}

function verifikasiMasuk(body, cred, { challenge, origin, rpId }) {
  const clientRaw = cekClient(body.clientDataJSON, 'webauthn.get', challenge, origin);
  const adRaw = unb64u(body.authenticatorData);
  const a = parseAuthData(adRaw);
  cekAuthData(a, rpId);
  const data = Buffer.concat([adRaw, crypto.createHash('sha256').update(clientRaw).digest()]);
  const key = crypto.createPublicKey(cred.pem);
  const sig = unb64u(body.signature);
  const ok = cred.alg === -7 ? crypto.verify('sha256', data, { key, dsaEncoding: 'der' }, sig) : crypto.verify('sha256', data, key, sig);
  if (!ok) throw Error('Tanda tangan perangkat tidak valid.');
  // Penghitung naik = normal. Perangkat yang selalu 0 (banyak HP) tetap diterima.
  if ((a.count || cred.count) && a.count <= cred.count) throw Error('Perangkat terdeteksi sebagai salinan. Daftarkan ulang.');
  return { count: a.count };
}

// Origin dan RP ID dari host permintaan (Render meneruskan x-forwarded-proto).
function situs(req, env = process.env) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const hostname = host.replace(/:\d+$/, '').toLowerCase();
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.socket.encrypted ? 'https' : 'http');
  return { rpId: env.PASSKEY_RP_ID || hostname, origin: env.PASSKEY_ORIGIN || proto + '://' + host.toLowerCase() };
}

module.exports = { cborDecode, parseAuthData, coseToKey, tantangan, challengeDari, opsiDaftar, verifikasiDaftar, verifikasiMasuk, situs, b64u, unb64u };
