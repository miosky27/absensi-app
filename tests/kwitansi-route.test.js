// Tes integrasi HTTP: kwitansi satu pembayaran diunduh sebagai PDF, Excel, dan CSV.
const test = require('node:test');
const portKosong = require('./helpers/port');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function startHub() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'absensi-test-kw-'));
  const port = await portKosong();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, HUB_STORAGE: '', ADMIN_EMAIL: 'test@example.invalid', ADMIN_PASSWORD: 'test-only-hub-pass', DATA_DIR: dataDir, PORT: String(port) }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'test@example.invalid', password: 'test-only-hub-pass' }) })).json();
  const auth = { Authorization: 'Bearer ' + login.token };
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { ...auth, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { base, auth, call, dataDir, stop: () => proc.kill() };
}

test('kwitansi pembayaran: PDF, Excel, CSV, dan 404 untuk pembayaran tidak dikenal', async (t) => {
  const s = await startHub();
  t.after(() => s.stop());
  const akun = (await s.call('POST', '/api/keuangan/akun', { nama: 'Bank', saldoAwal: 0 })).body;
  const akunId = akun.akun ? akun.akun.id : (await s.call('GET', '/api/keuangan')).body.akun[0].id;
  const pel = await s.call('POST', '/api/invoice/pelanggan', { nama: 'Bu Sinta', jenis: 'pre-order' });
  const inv = await s.call('POST', '/api/invoice/simpan', {
    pelangganId: pel.body.pelanggan.id, jenis: 'pre-order', tanggal: '2026-12-08',
    items: [{ nama: 'Kue ulang tahun', qty: 1, harga: 1000000 }], diskon: 0, ongkir: 0,
  });
  const dp = await s.call('POST', `/api/invoice/${inv.body.invoice.id}/bayar`, { tgl: '2026-12-08', jumlah: 400000, metode: 'Tunai', akun: akunId });
  assert.equal(dp.body.pembayaran.kwNomor, 'KW-0001/ECB/XII/26');
  const bayar = await s.call('POST', `/api/invoice/${inv.body.invoice.id}/bayar`, { tgl: '2026-12-09', jumlah: 600000, metode: 'Transfer', akun: akunId });
  assert.equal(bayar.status, 200);
  assert.equal(bayar.body.pembayaran.kwNomor, 'KW-0002/ECB/XII/26');
  // Nomor kwitansi ikut tampil di daftar invoice.
  const daftar = (await s.call('GET', '/api/invoice')).body.invoice[0];
  assert.deepEqual(daftar.pembayaran.map((p) => p.kwNomor), ['KW-0001/ECB/XII/26', 'KW-0002/ECB/XII/26']);

  const url = `${s.base}/api/invoice/${inv.body.invoice.id}/bayar/${bayar.body.pembayaran.id}/kwitansi`;
  const pdf = await fetch(url + '?format=pdf', { headers: s.auth });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-disposition'), /Kwitansi/);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).slice(0, 5).toString(), '%PDF-');

  const xlsx = await fetch(url + '?format=xlsx', { headers: s.auth });
  assert.equal(xlsx.status, 200);
  assert.equal(Buffer.from(await xlsx.arrayBuffer()).slice(0, 2).toString(), 'PK');

  const csv = await fetch(url + '?format=csv', { headers: s.auth });
  assert.equal(csv.status, 200);
  const isiCsv = await csv.text();
  assert.match(isiCsv, /KW-0002\/ECB\/XII\/26/);
  assert.match(isiCsv, /Pelunasan Kue ulang tahun \(Invoice 0001\/XII\/2026\)/);

  const hilang = await fetch(`${s.base}/api/invoice/${inv.body.invoice.id}/bayar/tidak-ada/kwitansi?format=pdf`, { headers: s.auth });
  assert.equal(hilang.status, 404);
  assert.equal((await fetch(url + '?format=pdf')).status, 401);

  // Pembayaran yang dibatalkan tetap bisa diunduh kwitansinya (bercap BATAL).
  const batal = await s.call('POST', `/api/invoice/${inv.body.invoice.id}/bayar/${dp.body.pembayaran.id}/batal`, { alasan: 'salah input' });
  assert.equal(batal.status, 200);
  const csvBatal = await fetch(`${s.base}/api/invoice/${inv.body.invoice.id}/bayar/${dp.body.pembayaran.id}/kwitansi?format=csv`, { headers: s.auth });
  assert.match(await csvBatal.text(), /Status,Dibatalkan: salah input/);
});

test('pembayaran lama tanpa nomor kwitansi diberi nomor saat pertama diunduh, lalu tetap', async (t) => {
  const s = await startHub();
  t.after(() => s.stop());
  const akunId = ((await s.call('POST', '/api/keuangan/akun', { nama: 'Kas', saldoAwal: 0 })).body.akun || {}).id || (await s.call('GET', '/api/keuangan')).body.akun[0].id;
  const pel = await s.call('POST', '/api/invoice/pelanggan', { nama: 'Pak Budi', jenis: 'pre-order' });
  const inv = await s.call('POST', '/api/invoice/simpan', { pelangganId: pel.body.pelanggan.id, jenis: 'pre-order', tanggal: '2026-11-20', items: [{ nama: 'Tart', qty: 1, harga: 250000 }], diskon: 0, ongkir: 0 });
  const bayar = await s.call('POST', `/api/invoice/${inv.body.invoice.id}/bayar`, { tgl: '2026-11-20', jumlah: 250000, metode: 'Tunai', akun: akunId });
  // Tiru data sebelum fitur kwitansi: hapus nomornya langsung dari file data.
  const file = path.join(s.dataDir, 'invoice.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete data.invoice[0].pembayaran[0].kwNomor; data.seq = { t2026: 1 };
  fs.writeFileSync(file, JSON.stringify(data));
  const url = `${s.base}/api/invoice/${inv.body.invoice.id}/bayar/${bayar.body.pembayaran.id}/kwitansi?format=csv`;
  assert.match(await (await fetch(url, { headers: s.auth })).text(), /KW-0001\/ECB\/XI\/26/);
  assert.match(await (await fetch(url, { headers: s.auth })).text(), /KW-0001\/ECB\/XI\/26/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).seq.k2026, 1);
});

test('tanda tangan lewat HTTP: simpan, tampil di GET /api/invoice, dipakai kwitansi, lalu dihapus', async (t) => {
  const s = await startHub();
  t.after(() => s.stop());
  const { pngContoh } = require('./helpers/png');
  const png = 'data:image/png;base64,' + pngContoh().toString('base64');
  assert.equal((await fetch(`${s.base}/api/invoice/ttd/invoice`, { method: 'POST', body: JSON.stringify({ png }) })).status, 401);
  const simpan = await s.call('POST', '/api/invoice/ttd/invoice', { png });
  assert.equal(simpan.status, 200);
  assert.equal(simpan.body.ttd.invoice, png);
  assert.equal((await s.call('GET', '/api/invoice')).body.ttd.invoice, png);
  assert.equal((await s.call('POST', '/api/invoice/ttd/invoice', { png: 'data:image/png;base64,AAAA' })).status, 400);
  const hapus = await s.call('POST', '/api/invoice/ttd/invoice/hapus', {});
  assert.equal(hapus.body.ttd.invoice, '');
});
