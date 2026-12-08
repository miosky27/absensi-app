// Pembuat PDF kecil tanpa library: teks (font standar Helvetica), garis, kotak, dan gambar PNG.
// Koordinat memakai titik (pt) dari kiri-atas halaman A4 (595 x 842), dikonversi ke sistem PDF
// (kiri-bawah) saat menulis. Cukup untuk dokumen seperti invoice dan tabel laporan.
const zlib = require('zlib');

const A4 = { w: 595.28, h: 841.89 };
const A5_MENDATAR = { w: 595.28, h: 419.53 };

// Lebar huruf (per 1000 unit) Helvetica & Helvetica-Bold untuk karakter 32..126 (dari AFM Adobe).
const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const FONT = { reg: { id: 'F1', base: 'Helvetica', w: W_REG }, bold: { id: 'F2', base: 'Helvetica-Bold', w: W_BOLD }, italic: { id: 'F3', base: 'Helvetica-Oblique', w: W_REG }, boldItalic: { id: 'F4', base: 'Helvetica-BoldOblique', w: W_BOLD } };

// Unicode -> byte WinAnsiEncoding (Latin-1 + beberapa tanda baca umum).
const WINANSI = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };
function encode(str) {
  const out = [];
  for (const ch of String(str ?? '')) {
    const c = ch.codePointAt(0);
    if (WINANSI[ch]) out.push(WINANSI[ch]);
    else if (c >= 32 && c <= 255 && !(c >= 127 && c < 160)) out.push(c);
    else if (c === 9) out.push(32);
    else out.push(63); // '?'
  }
  return Buffer.from(out);
}
function lebar(str, font, size) {
  const w = (FONT[font] || FONT.reg).w;
  let t = 0;
  for (const b of encode(str)) t += b >= 32 && b <= 126 ? w[b - 32] : b === 0x97 ? 1000 : b === 0x96 || b === 0x95 ? 556 : 556;
  return (t * size) / 1000;
}
// Pecah teks jadi beberapa baris supaya muat lebar tertentu.
function bungkus(str, font, size, maxW) {
  const hasil = [];
  for (const para of String(str ?? '').split('\n')) {
    let baris = '';
    for (const kata of para.split(/\s+/).filter(Boolean)) {
      const coba = baris ? baris + ' ' + kata : kata;
      if (lebar(coba, font, size) <= maxW || !baris) baris = coba;
      else { hasil.push(baris); baris = kata; }
      // kata tunggal yang terlalu panjang dipotong paksa
      while (lebar(baris, font, size) > maxW && baris.length > 1) {
        let n = baris.length - 1;
        while (n > 1 && lebar(baris.slice(0, n), font, size) > maxW) n--;
        hasil.push(baris.slice(0, n)); baris = baris.slice(n);
      }
    }
    hasil.push(baris);
  }
  return hasil;
}

const rgb = (hex) => { const h = hex.replace('#', ''); return [0, 2, 4].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)).join(' '); };
const n = (v) => (Math.round(v * 100) / 100).toString();

// ---- PNG -> data gambar PDF (RGB + alpha terpisah sebagai SMask) ----
function bacaPng(buf) {
  if (!buf || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let p = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), tipe = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (tipe === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (tipe === 'IDAT') idat.push(data);
    else if (tipe === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace || (type !== 6 && type !== 2)) return null; // hanya RGB/RGBA 8-bit
  const bpp = type === 6 ? 4 : 3, stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0, b = y ? px[dst - stride + x] : 0, c = y && x >= bpp ? px[dst - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + x] = v & 255;
    }
  }
  const warna = Buffer.alloc(w * h * 3), alpha = type === 6 ? Buffer.alloc(w * h) : null;
  for (let i = 0; i < w * h; i++) {
    warna[i * 3] = px[i * bpp]; warna[i * 3 + 1] = px[i * bpp + 1]; warna[i * 3 + 2] = px[i * bpp + 2];
    if (alpha) alpha[i] = px[i * 4 + 3];
  }
  return { w, h, warna: zlib.deflateSync(warna), alpha: alpha && zlib.deflateSync(alpha) };
}

class Pdf {
  // opts.ukuran = { w, h } dalam pt (bawaan A4 tegak), misalnya A5 mendatar untuk kwitansi.
  constructor(opts = {}) { this.halaman = []; this.gambar = []; this.judul = opts.judul || ''; this.uk = opts.ukuran || A4; this.H = this.uk.h; this.opasitas = new Set(); }
  // Operator transparansi (ExtGState) untuk opasitas 0..1; kosong kalau tidak dipakai.
  _gs(op) {
    if (op === undefined || op >= 1) return '';
    const a = Math.max(0, Math.min(1, op)).toFixed(2); this.opasitas.add(a);
    return `/GS${a.replace('.', '_')} gs `;
  }
  tambahHalaman() { this.cur = []; this.halaman.push(this.cur); return this; }
  // y = jarak dari atas halaman ke garis dasar teks.
  teks(x, y, str, o = {}) {
    const font = o.font || 'reg', size = o.size || 10;
    let tx = x;
    if (o.align === 'right') tx = x - lebar(str, font, size);
    else if (o.align === 'center') tx = x - lebar(str, font, size) / 2;
    this.cur.push(`BT ${rgb(o.color || '#222222')} rg /${FONT[font].id} ${n(size)} Tf ${n(tx)} ${n(this.H - y)} Td <${encode(str).toString('hex')}> Tj ET`);
    return this;
  }
  // Teks diputar (derajat) di sekitar titik (x, y) - dipakai untuk cap LUNAS/BATAL.
  teksPutar(x, y, str, deg, o = {}) {
    const r = (deg * Math.PI) / 180, c = Math.cos(r).toFixed(4), s = Math.sin(r).toFixed(4), font = o.font || 'bold', size = o.size || 20;
    const gs = this._gs(o.opasitas);
    this.cur.push(`q ${gs}${c} ${s} ${-s} ${c} ${n(x)} ${n(this.H - y)} cm BT ${rgb(o.color || '#222222')} rg /${FONT[font].id} ${n(size)} Tf ${n(-lebar(str, font, size) / 2)} ${n(-size / 3)} Td <${encode(str).toString('hex')}> Tj ET Q`);
    return this;
  }
  kotak(x, y, w, h, o = {}) {
    const ops = [];
    if (o.isi) ops.push(`${rgb(o.isi)} rg`);
    if (o.garis) ops.push(`${rgb(o.garis)} RG ${n(o.tebal || 0.75)} w`);
    ops.push(`${n(x)} ${n(this.H - y - h)} ${n(w)} ${n(h)} re ${o.isi && o.garis ? 'B' : o.isi ? 'f' : 'S'}`);
    this.cur.push('q ' + ops.join(' ') + ' Q');
    return this;
  }
  garis(x1, y1, x2, y2, o = {}) {
    this.cur.push(`q ${rgb(o.warna || '#999999')} RG ${n(o.tebal || 0.5)} w ${o.putus ? `[${o.putus.join(' ')}] 0 d ` : ''}${n(x1)} ${n(this.H - y1)} m ${n(x2)} ${n(this.H - y2)} l S Q`);
    return this;
  }
  // Gambar dari buffer PNG. Mengembalikan false kalau format PNG tidak didukung.
  // Gambar PNG yang dimuat ke dalam kotak maxW x maxH dengan rasio tetap. o.rata: 'kiri' | 'tengah' (x = titik tengah).
  // Dipakai untuk tanda tangan. Mengembalikan tinggi yang dipakai, atau 0 kalau gambar tidak bisa dibaca.
  gambarMuat(buf, x, y, maxW, maxH, o = {}) {
    if (!buf || buf.length < 24) return 0;
    const iw = buf.readUInt32BE(16), ih = buf.readUInt32BE(20);
    if (!iw || !ih) return 0;
    const skala = Math.min(maxW / iw, maxH / ih), w = iw * skala, h = ih * skala;
    const kiri = o.rata === 'tengah' ? x - w / 2 : x;
    const atas = y + (maxH - h) / 2;
    return this.gambarPng(buf, kiri, atas, w, h) ? h : 0;
  }
  // o.opasitas (0..1) membuat gambar transparan, misalnya untuk watermark.
  gambarPng(buf, x, y, w, h, o = {}) {
    let img = this.gambar.find((g) => g.src === buf);
    if (!img) { const d = bacaPng(buf); if (!d) return false; img = Object.assign({ src: buf, id: 'Im' + (this.gambar.length + 1) }, d); this.gambar.push(img); }
    const tinggi = h || (w * img.h) / img.w;
    const gs = this._gs(o.opasitas);
    this.cur.push(`q ${gs}${n(w)} 0 0 ${n(tinggi)} ${n(x)} ${n(this.H - y - tinggi)} cm /${img.id} Do Q`);
    return true;
  }
  buat() {
    const obj = []; // isi objek ke-i (nomor objek = i + 1)
    const tambah = (isi) => { obj.push(isi); return obj.length; };
    const stream = (dict, data) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]);
    const katalog = tambah(null), pages = tambah(null);
    const fontRef = {};
    for (const f of Object.values(FONT)) fontRef[f.id] = tambah(`<< /Type /Font /Subtype /Type1 /BaseFont /${f.base} /Encoding /WinAnsiEncoding >>`);
    const imgRef = {};
    for (const g of this.gambar) {
      const smask = g.alpha ? tambah(stream(`/Type /XObject /Subtype /Image /Width ${g.w} /Height ${g.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, g.alpha)) : 0;
      imgRef[g.id] = tambah(stream(`/Type /XObject /Subtype /Image /Width ${g.w} /Height ${g.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode${smask ? ` /SMask ${smask} 0 R` : ''}`, g.warna));
    }
    const gsRes = [...this.opasitas].map((a) => `/GS${a.replace('.', '_')} << /Type /ExtGState /ca ${a} /CA ${a} >>`).join(' ');
    const res = `<< /Font << ${Object.entries(fontRef).map(([k, v]) => `/${k} ${v} 0 R`).join(' ')} >> /XObject << ${Object.entries(imgRef).map(([k, v]) => `/${k} ${v} 0 R`).join(' ')} >>${gsRes ? ` /ExtGState << ${gsRes} >>` : ''} >>`;
    const kids = this.halaman.map((ops) => {
      const isi = tambah(stream('/Filter /FlateDecode', zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'))));
      return tambah(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${n(this.uk.w)} ${n(this.H)}] /Resources ${res} /Contents ${isi} 0 R >>`);
    });
    obj[katalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
    obj[pages - 1] = `<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
    const info = tambah(`<< /Title <feff${Buffer.from(this.judul, 'utf16le').swap16().toString('hex')}> /Producer (Erly's Hub) >>`);

    const bagian = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
    let posisi = bagian[0].length; const offset = [];
    obj.forEach((isi, i) => {
      const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.isBuffer(isi) ? isi : Buffer.from(isi, 'latin1'), Buffer.from('\nendobj\n')]);
      offset.push(posisi); posisi += b.length; bagian.push(b);
    });
    const xref = `xref\n0 ${obj.length + 1}\n0000000000 65535 f \n` + offset.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    bagian.push(Buffer.from(xref + `trailer\n<< /Size ${obj.length + 1} /Root ${katalog} 0 R /Info ${info} 0 R >>\nstartxref\n${posisi}\n%%EOF\n`));
    return Buffer.concat(bagian);
  }
}

module.exports = { Pdf, A4, A5_MENDATAR, lebar, bungkus, encode, bacaPng };
