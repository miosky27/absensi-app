// Tes integrasi HTTP: Invoice (pembayaran -> Keuangan) dan Rekap Penjualan yang mengambil data
// dari aplikasi kasir. Aplikasi kasir di sini diganti server palsu kecil yang meniru
// /api/report/sales milik kasirku-bakery (termasuk cek token).
const test = require('node:test');
const portKosong = require('./helpers/port');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOKEN = 'token-uji-rahasia';
const wib = (s) => Date.parse(s + '+07:00');
const LAPORAN = {
  app: 'kasirku', outlets: [{ id: 't1', n: 'Toko Pusat' }],
  struk: [{ no: '#1', out: 't1', at: wib('2026-12-01T10:00:00'), total: 50000, qty: 2, pays: [{ m: 'cash', a: 50000 }] },
    { no: '#2', out: 't1', at: wib('2026-12-01T11:00:00'), total: 30000, qty: 1, pays: [{ m: 'qris', a: 30000 }] }],
  poPays: [], refunds: [],
};

function kasirPalsu(mode = 'normal') {
  return new Promise((ok) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname !== '/api/report/sales') { res.writeHead(404); return res.end('{}'); }
      if (req.headers['x-report-token'] !== TOKEN) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":"token laporan tidak valid"}'); }
      const from = u.searchParams.get('from'), to = u.searchParams.get('to');
      const t0 = wib(from + 'T00:00:00'), t1 = wib(to + 'T23:59:59');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (mode === 'invalid') return res.end('{}');
      const kirim = () => res.end(JSON.stringify(Object.assign({}, LAPORAN, { from, to, struk: LAPORAN.struk.filter((s) => s.at >= t0 && s.at <= t1) })));
      if (mode === 'slow') setTimeout(kirim, 100); else kirim();
    });
    srv.listen(0, '127.0.0.1', () => ok(srv));
  });
}

async function startHub(env) {
  const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'absensi-test-inv-')), 'new-data');
  const port = await portKosong();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, HUB_STORAGE: '', ADMIN_EMAIL: 'test@example.invalid', ADMIN_PASSWORD: 'test-only-hub-pass', DATA_DIR: dataDir, PORT: String(port), ...env }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'test@example.invalid', password: 'test-only-hub-pass' }) })).json();
  const auth = { Authorization: 'Bearer ' + login.token };
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { ...auth, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { base, auth, call, stop: () => proc.kill() };
}

test('invoice lewat HTTP: pembayaran masuk ke Keuangan, batal dari Keuangan ikut menaikkan sisa', async (t) => {
  const s = await startHub({});
  t.after(() => s.stop());
  assert.equal((await fetch(s.base + '/api/invoice')).status, 401);

  const akun = (await s.call('POST', '/api/keuangan/akun', { nama: 'Bank', saldoAwal: 0 })).body;
  const akunId = akun.akun ? akun.akun.id : (await s.call('GET', '/api/keuangan')).body.akun[0].id;
  const pel = await s.call('POST', '/api/invoice/pelanggan', { nama: 'PT Maju Jaya', jenis: 'korporat' });
  assert.equal(pel.status, 200);
  const inv = await s.call('POST', '/api/invoice/simpan', {
    pelangganId: pel.body.pelanggan.id, jenis: 'korporat', tanggal: '2026-12-08',
    items: [{ nama: 'Snack box', qty: 50, harga: 20000 }], diskon: 0, ongkir: 0,
  });
  assert.equal(inv.status, 200);
  assert.equal(inv.body.invoice.total, 1000000);
  assert.equal(inv.body.invoice.nomor, '0001/XII/2026');

  const bayar = await s.call('POST', `/api/invoice/${inv.body.invoice.id}/bayar`, { tgl: '2026-12-08', jumlah: 400000, metode: 'Transfer', akun: akunId });
  assert.equal(bayar.status, 200);
  let keu = (await s.call('GET', '/api/keuangan')).body;
  const trx = keu.trx.find((x) => x.ref && x.ref.tipe === 'invoice');
  assert.equal(trx.jumlah, 400000);
  assert.equal(trx.kategori, 'Pesanan korporat/acara');
  assert.equal(keu.akun[0].saldo, 400000);

  let list = (await s.call('GET', '/api/invoice')).body;
  assert.equal(list.invoice[0].status, 'dp');
  assert.equal(list.invoice[0].sisa, 600000);

  // Batalkan dari menu Keuangan -> invoice kembali "belum".
  const b = await s.call('POST', `/api/keuangan/trx/${trx.id}/batal`, { alasan: 'salah catat' });
  assert.equal(b.status, 200);
  list = (await s.call('GET', '/api/invoice')).body;
  assert.equal(list.invoice[0].status, 'belum');
  assert.equal(list.invoice[0].sisa, 1000000);

  for (const [f, tipe, awal] of [['pdf', 'application/pdf', '%PDF'], ['xlsx', 'spreadsheetml', 'PK'], ['csv', 'text/csv', '\ufeff']]) {
    assert.equal((await fetch(`${s.base}/api/invoice/${inv.body.invoice.id}/unduh?format=${f}`)).status, 401);
    const u = await fetch(`${s.base}/api/invoice/${inv.body.invoice.id}/unduh?format=${f}`, { headers: s.auth });
    assert.equal(u.status, 200);
    assert.ok(u.headers.get('content-type').includes(tipe), f);
    assert.match(u.headers.get('content-disposition'), /Invoice 0001-XII-2026 PT Maju Jaya/);
    const isi = Buffer.from(await u.arrayBuffer());
    assert.ok(isi.toString('utf8').startsWith(awal), f);
  }
  const lp = await fetch(s.base + '/api/invoice/export?from=2026-12-01&to=2026-12-31&format=pdf', { headers: s.auth });
  assert.equal(lp.status, 200);
  assert.equal(lp.headers.get('content-type'), 'application/pdf');
  const exp = await fetch(s.base + '/api/invoice/export?from=2026-12-01&to=2026-12-31&format=csv', { headers: s.auth });
  assert.equal(exp.status, 200);
  assert.ok((await exp.text()).includes('0001/XII/2026'));
});

test('rekap penjualan lewat HTTP: belum tersambung, token salah, lalu tersambung & catat ke Keuangan', async (t) => {
  const kasir = await kasirPalsu();
  t.after(() => kasir.close());
  const url = `http://127.0.0.1:${kasir.address().port}`;

  const tanpa = await startHub({ KASIRKU_URL: '', KASIRKU_REPORT_TOKEN: '' });
  const r0 = await tanpa.call('GET', '/api/penjualan?from=2026-12-01&to=2026-12-01');
  tanpa.stop();
  assert.equal(r0.status, 503);
  assert.match(r0.body.error, /Belum tersambung/);

  const salah = await startHub({ KASIRKU_URL: url, KASIRKU_REPORT_TOKEN: 'salah' });
  const r1 = await salah.call('GET', '/api/penjualan?from=2026-12-01&to=2026-12-01');
  salah.stop();
  assert.equal(r1.status, 502);
  assert.match(r1.body.error, /menolak/);

  const s = await startHub({ KASIRKU_URL: url, KASIRKU_REPORT_TOKEN: TOKEN });
  t.after(() => s.stop());
  await s.call('POST', '/api/keuangan/akun', { nama: 'Kas Tunai', saldoAwal: 0 });
  await s.call('POST', '/api/keuangan/akun', { nama: 'QRIS', saldoAwal: 0 });
  const akun = (await s.call('GET', '/api/keuangan')).body.akun;
  const kas = akun.find((a) => a.nama === 'Kas Tunai').id, qris = akun.find((a) => a.nama === 'QRIS').id;

  const r = await s.call('GET', '/api/penjualan?from=2026-12-01&to=2026-12-01');
  assert.equal(r.status, 200);
  assert.equal(r.body.total.penjualan, 80000);
  assert.equal(r.body.perHari[0].catat, 'belum');

  const ren = await s.call('GET', '/api/penjualan/rencana?tgl=2026-12-01');
  assert.equal(ren.body.rencana.length, 2);

  const c = await s.call('POST', '/api/penjualan/catat', { tgl: '2026-12-01', akun: { Tunai: kas, QRIS: qris, hacker: 'x' } });
  assert.equal(c.status, 200);
  assert.equal(c.body.dibuat, 2);
  const keu = (await s.call('GET', '/api/keuangan')).body;
  assert.equal(keu.akun.find((a) => a.id === kas).saldo, 50000);
  assert.equal(keu.akun.find((a) => a.id === qris).saldo, 30000);
  const again = await s.call('POST', '/api/penjualan/catat', { tgl: '2026-12-01', akun: { Tunai: kas, QRIS: qris } });
  assert.equal(again.body.dibuat, 0);
  const r2 = await s.call('GET', '/api/penjualan?from=2026-12-01&to=2026-12-01&segar=1');
  assert.equal(r2.body.perHari[0].catat, 'sudah');
  assert.deepEqual(Object.keys(r2.body.petaAkun).sort(), ['QRIS', 'Tunai']);
});

test('HTTP: laporan kasir rusak tidak tampil nol dan tidak mencatat transaksi', async (t) => {
  const kasir = await kasirPalsu('invalid');
  t.after(() => kasir.close());
  const s = await startHub({ KASIRKU_URL: 'http://127.0.0.1:' + kasir.address().port, KASIRKU_REPORT_TOKEN: TOKEN });
  t.after(() => s.stop());
  const r = await s.call('GET', '/api/penjualan?from=2026-12-01&to=2026-12-01');
  assert.equal(r.status, 502);
  assert.match(r.body.error, /tidak valid/);
  const c = await s.call('POST', '/api/penjualan/catat', { tgl: '2026-12-01', akun: {} });
  assert.equal(c.status, 502);
  assert.equal((await s.call('GET', '/api/keuangan')).body.trx.length, 0);
});
test('HTTP: dua pencatatan bersamaan tidak menggandakan penjualan', async (t) => {
  const kasir = await kasirPalsu('slow');
  t.after(() => kasir.close());
  const s = await startHub({ KASIRKU_URL: 'http://127.0.0.1:' + kasir.address().port, KASIRKU_REPORT_TOKEN: TOKEN });
  t.after(() => s.stop());
  await s.call('POST', '/api/keuangan/akun', { nama: 'Kas Tunai', saldoAwal: 0 });
  const kas = (await s.call('GET', '/api/keuangan')).body.akun[0].id;
  const body = { tgl: '2026-12-01', akun: { Tunai: kas, QRIS: kas } };
  const hasil = await Promise.all([s.call('POST', '/api/penjualan/catat', body), s.call('POST', '/api/penjualan/catat', body)]);
  assert.ok(hasil.every((r) => r.status === 200));
  assert.equal(hasil.reduce((n, r) => n + r.body.dibuat, 0), 2);
  const data = (await s.call('GET', '/api/keuangan')).body;
  assert.equal(data.trx.length, 2);
  assert.equal(data.akun[0].saldo, 80000);
});
