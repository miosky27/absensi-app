// Tanda tangan (gambar PNG) untuk invoice dan kwitansi, disimpan sebagai file di DATA_DIR:
// ttd-invoice.png dan ttd-kwitansi.png. Kwitansi tanpa tanda tangan sendiri memakai milik invoice.
const fs = require('fs');
const path = require('path');
const { bacaPng } = require('./pdf-mini');

const JENIS_TTD = ['invoice', 'kwitansi'];
const MAKS_BYTE = 300 * 1024;
const file = (dir, jenis) => path.join(dir, `ttd-${jenis}.png`);
function bad(m) { const e = new Error(m); e.status = 400; return e; }

// dataUrl: "data:image/png;base64,...". Harus PNG 8-bit RGB/RGBA (hasil canvas browser) supaya bisa masuk PDF.
function simpanTtd(dir, jenis, dataUrl) {
  if (!JENIS_TTD.includes(jenis)) throw bad('Jenis tanda tangan tidak dikenal.');
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw bad('Tanda tangan harus berupa gambar PNG.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > MAKS_BYTE) throw bad('Gambar tanda tangan terlalu besar (maksimal 300 KB).');
  let ok = null;
  try { ok = bacaPng(buf); } catch (e) { ok = null; }
  if (!ok) throw bad('Format gambar tanda tangan tidak didukung. Coba coret ulang atau unggah gambar lain.');
  fs.writeFileSync(file(dir, jenis), buf);
  return buf;
}

function hapusTtd(dir, jenis) {
  if (!JENIS_TTD.includes(jenis)) throw bad('Jenis tanda tangan tidak dikenal.');
  try { fs.unlinkSync(file(dir, jenis)); } catch (e) { /* memang belum ada */ }
}

const bacaFile = (dir, jenis) => { try { return fs.readFileSync(file(dir, jenis)); } catch (e) { return null; } };

// Tanda tangan yang dipakai dokumen: kwitansi jatuh ke milik invoice kalau belum punya sendiri.
function ttdUntuk(dir, jenis) {
  if (jenis === 'kwitansi') return bacaFile(dir, 'kwitansi') || bacaFile(dir, 'invoice');
  return bacaFile(dir, 'invoice');
}

// Untuk halaman admin: data URL masing-masing (kosong kalau belum ada), tanpa jatuh ke milik invoice.
function ttdDataUrl(dir) {
  const o = {};
  for (const j of JENIS_TTD) { const b = bacaFile(dir, j); o[j] = b ? 'data:image/png;base64,' + b.toString('base64') : ''; }
  return o;
}

module.exports = { JENIS_TTD, simpanTtd, hapusTtd, ttdUntuk, ttdDataUrl };
