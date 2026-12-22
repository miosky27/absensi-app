// KasirKu Bakery – server sinkron multi-toko + inbox WhatsApp
// Tanpa framework. Dependensi: pg (hanya saat DATABASE_URL diisi).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Mounted module. Never inherits Hub or legacy POS production secrets implicitly.
module.exports = function createPosModule(options) {
const SECRET = options.secret || crypto.randomBytes(32).toString('hex');
const ADMIN_PW = options.adminPassword || '';
const WA_VERIFY = options.waVerify || '';
const WA_APP_SECRET = options.waAppSecret || '';
const YC_SECRET = options.ycSecret || '';
const REPORT_TOKEN = options.reportToken || '';
const {INTERNAL,CK_LOCATION,sharedKitchen,obj:emptyInventory}=require('./operations');
const COLS = ['orders', 'history', 'waste', 'returns', 'wa', 'cfg', 'hpp', 'stock', 'products', 'suppliers', 'recv', 'supret', 'suppay', 'shifts', 'promos'];
const KEEP = ['cfg', 'hpp', 'products', 'suppliers', 'promos']; // data master yang tidak ikut terhapus saat reset
const CODE_FIELD = { orders: ['code', 'PO-', 'seqPo'], history: ['no', '#', 'seq'], returns: ['code', 'RT-', 'seqRt'] };

/* ---------------- storage ---------------- */
// Dua backend dengan antarmuka sama: Postgres (produksi) atau file JSON (lokal/tes).
function fileStore(file,storage) {
  let db = { ver: 0, docs: {}, users: {}, meta: {}, imgs: {} };
  try { db = storage?storage.read(file):JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if(e.code!=='ENOENT') throw e; }
  const flush = () => { if(storage)return storage.write(file,db);const tmp=file+'.tmp'; fs.writeFileSync(tmp,JSON.stringify(db),{mode:0o600}); fs.renameSync(tmp,file); };
  const key = (c, i) => c + '\u0000' + i;
  return {
    async init() {},
    async apply(ops,batch,extra) {
      if(batch){
        const old=db.batches?.[batch.key];if(old){if(old.hash!==batch.hash)throw Object.assign(Error('ID batch digunakan untuk data berbeda'),{status:409});return old.ver;}
      }
      const before=db;db=structuredClone(db);
      try{
      for (const op of ops) {
        const k = key(op.col, op.id);
        db.ver++;
        if (op.del) db.docs[k] = { col: op.col, id: op.id, data: null, ver: db.ver };
        else if (op.delta != null) {
          const cur = db.docs[k] && db.docs[k].data ? db.docs[k].data.q : 0;
          if(!Number.isSafeInteger(cur+op.delta)||(cur+op.delta<0&&op.delta<0&&!(storage&&op.allowDeficit===true)))throw Object.assign(Error('Stok tidak mencukupi atau jumlah tidak valid'),{status:409});
          db.docs[k] = { col: op.col, id: op.id, data: { q: cur + op.delta }, ver: db.ver };
        } else db.docs[k] = { col: op.col, id: op.id, data: op.data, ver: db.ver };
      }
      if(batch){db.batches=db.batches||{};db.batches[batch.key]={hash:batch.hash,ver:db.ver};}
      if(extra){if(!storage)throw Error("Penyimpanan terpadu wajib aktif");storage.writeMany([[file,db],...extra()]);}else flush(); return db.ver;
      }catch(e){db=before;throw e;}
    },
    async batch(key){return db.batches?.[key]||null},
    async get(col, id) { const d = db.docs[key(col, id)]; return d && d.data; },
    async since(v) { return { ver: db.ver, changes: Object.values(db.docs).filter(d => d.ver > v).sort((a, b) => a.ver - b.ver).map(d => ({ col: d.col, id: d.id, data: d.data })) }; },
    async findCode(col, field, code, exceptId) { return Object.values(db.docs).some(d => d.col === col && d.id !== exceptId && d.data && d.data[field] === code); },
    async nextSeq(name, min) { const v = Math.max(db.meta[name] || 0, min || 0) + 1; db.meta[name] = v; flush(); return v; },
    async bumpSeq(name, val) { if ((db.meta[name] || 0) < val) { db.meta[name] = val; flush(); } },
    async meta() { return { ...db.meta }; },
    async users() { return Object.values(db.users); },
    async putUser(u) { db.users[u.id] = u; flush(); },
    async delUser(id) { delete db.users[id]; flush(); },
    async all() { return Object.values(db.docs).filter(d => d.data).map(d => ({ col: d.col, id: d.id, data: d.data })); },
    async stockEntries(){ return Object.values(db.docs).filter(d=>d.col==='stock'&&d.data).map(d=>({col:d.col,id:d.id,data:d.data})); },
    async list(col) { return Object.values(db.docs).filter(d => d.col === col && d.data).map(d => d.data); },
    async rangeAt(col, from, to) { return Object.values(db.docs).filter(d => d.col === col && d.data && d.data.at >= from && d.data.at <= to).map(d => d.data); },
    async putImg(id, mime, b64) { db.imgs = db.imgs || {}; db.imgs[id] = { mime, b64 }; flush(); },
    async getImg(id) { return db.imgs && db.imgs[id]; },
    async reset() { db.ver++; const v = db.ver; for (const k in db.docs) { if (!KEEP.includes(db.docs[k].col)) db.docs[k] = { ...db.docs[k], data: null, ver: v }; } db.meta = {}; flush(); return v; },
  };
}

function pgStore(url) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false }, max: 5 });
  const q = (t, p) => pool.query(t, p);
  return {
    async init() {
      await q(`CREATE SEQUENCE IF NOT EXISTS doc_ver;
        CREATE TABLE IF NOT EXISTS docs(col text NOT NULL, id text NOT NULL, data jsonb, ver bigint NOT NULL, PRIMARY KEY(col,id));
        CREATE INDEX IF NOT EXISTS docs_ver ON docs(ver);
        CREATE TABLE IF NOT EXISTS users(id text PRIMARY KEY, data jsonb NOT NULL);
        CREATE TABLE IF NOT EXISTS meta(k text PRIMARY KEY, v bigint NOT NULL);
        CREATE TABLE IF NOT EXISTS imgs(id text PRIMARY KEY, mime text NOT NULL, data bytea NOT NULL);`);
    },
    async apply(ops) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        for (const op of ops) {
          if (op.del) await c.query(`INSERT INTO docs(col,id,data,ver) VALUES($1,$2,NULL,nextval('doc_ver')) ON CONFLICT(col,id) DO UPDATE SET data=NULL, ver=nextval('doc_ver')`, [op.col, op.id]);
          else if (op.delta != null) await c.query(`INSERT INTO docs(col,id,data,ver) VALUES($1,$2,jsonb_build_object('q',$3::int),nextval('doc_ver'))
            ON CONFLICT(col,id) DO UPDATE SET data=jsonb_build_object('q',COALESCE((docs.data->>'q')::int,0)+$3::int), ver=nextval('doc_ver')`, [op.col, op.id, op.delta]);
          else await c.query(`INSERT INTO docs(col,id,data,ver) VALUES($1,$2,$3,nextval('doc_ver')) ON CONFLICT(col,id) DO UPDATE SET data=$3, ver=nextval('doc_ver')`, [op.col, op.id, JSON.stringify(op.data)]);
        }
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
      return (await q(`SELECT COALESCE(MAX(ver),0)::bigint AS v FROM docs`)).rows[0].v * 1;
    },
    async get(col, id) { const r = await q('SELECT data FROM docs WHERE col=$1 AND id=$2', [col, id]); return r.rows[0] && r.rows[0].data; },
    async since(v) {
      const r = await q('SELECT col,id,data,ver FROM docs WHERE ver>$1 ORDER BY ver LIMIT 5000', [v]);
      const ver = r.rows.length ? r.rows[r.rows.length - 1].ver * 1 : Math.max(v, (await q('SELECT COALESCE(MAX(ver),0)::bigint AS v FROM docs')).rows[0].v * 1);
      return { ver, changes: r.rows.map(x => ({ col: x.col, id: x.id, data: x.data })) };
    },
    async findCode(col, field, code, exceptId) { const r = await q(`SELECT 1 FROM docs WHERE col=$1 AND id<>$2 AND data->>$3=$4 LIMIT 1`, [col, exceptId, field, code]); return r.rowCount > 0; },
    async nextSeq(name, min) { const r = await q(`INSERT INTO meta(k,v) VALUES($1,$2+1) ON CONFLICT(k) DO UPDATE SET v=GREATEST(meta.v,$2)+1 RETURNING v`, [name, min || 0]); return r.rows[0].v * 1; },
    async bumpSeq(name, val) { await q(`INSERT INTO meta(k,v) VALUES($1,$2) ON CONFLICT(k) DO UPDATE SET v=GREATEST(meta.v,$2)`, [name, val]); },
    async meta() { const r = await q('SELECT k,v FROM meta'); const o = {}; r.rows.forEach(x => o[x.k] = x.v * 1); return o; },
    async users() { return (await q('SELECT data FROM users')).rows.map(r => r.data); },
    async putUser(u) { await q('INSERT INTO users(id,data) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET data=$2', [u.id, JSON.stringify(u)]); },
    async delUser(id) { await q('DELETE FROM users WHERE id=$1', [id]); },
    async all() { return (await q('SELECT col,id,data FROM docs WHERE data IS NOT NULL ORDER BY col,id')).rows; },
    async stockEntries(){ return (await q("SELECT col,id,data FROM docs WHERE col='stock' AND data IS NOT NULL")).rows; },
    async list(col) { return (await q('SELECT data FROM docs WHERE col=$1 AND data IS NOT NULL', [col])).rows.map(r => r.data); },
    async rangeAt(col, from, to) { return (await q(`SELECT data FROM docs WHERE col=$1 AND data IS NOT NULL AND (data->>'at')::numeric BETWEEN $2 AND $3`, [col, from, to])).rows.map(r => r.data); },
    async putImg(id, mime, b64) { await q('INSERT INTO imgs(id,mime,data) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING', [id, mime, Buffer.from(b64, 'base64')]); },
    async getImg(id) { const r = await q('SELECT mime,data FROM imgs WHERE id=$1', [id]); return r.rows[0] && { mime: r.rows[0].mime, b64: r.rows[0].data.toString('base64') }; },
    async reset() { await q(`UPDATE docs SET data=NULL, ver=nextval('doc_ver') WHERE col NOT IN ('cfg','hpp','products','suppliers','promos') AND data IS NOT NULL; DELETE FROM meta;`); return (await q('SELECT COALESCE(MAX(ver),0)::bigint AS v FROM docs')).rows[0].v * 1; },
  };
}

const store = options.databaseUrl ? pgStore(options.databaseUrl) : fileStore(options.dataFile,options.storage);

/* ---------------- auth ---------------- */
const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
const sign = obj => { const b = Buffer.from(JSON.stringify(obj)).toString('base64url'); return b + '.' + crypto.createHmac('sha256', SECRET).update(b).digest('base64url'); };
function verifyTok(t) {
  if (!t) return null; const [b, s] = t.split('.');
  if (!b || !s) return null;
  const exp = crypto.createHmac('sha256', SECRET).update(b).digest('base64url');
  if (s.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(exp))) return null;
  const o = JSON.parse(Buffer.from(b, 'base64url').toString()); return o.exp > Date.now() ? o : null;
}
const normPhone = v => { let d = String(v || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '62' + d.slice(1); else if (d.startsWith('8')) d = '62' + d; return d.length >= 9 && d.length <= 15 ? d : ''; };
const normEmail=v=>String(v??'').trim().toLowerCase();
const isEmail=v=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const loginPhone=v=>/^\+?[0-9\s().-]+$/.test(v)?normPhone(v):'';
function adminRevision(c){return c&&typeof (c.revision||c.password)==='string'&&(c.revision||c.password)?crypto.createHmac('sha256',SECRET).update(JSON.stringify([normEmail(c.email),c.revision||c.password])).digest('hex'):null;}
function passwordEqual(a,b){if(typeof a!=='string'||typeof b!=='string'||!a||!b)return false;const digest=v=>crypto.createHash('sha256').update(v).digest();return crypto.timingSafeEqual(digest(a),digest(b));}
const pub = u => ({ id: u.id, name: u.name, phone: u.phone || null, role: u.role, out: u.out || null, kk: u.kk || null, admin: !!u.admin });
const checkPw = (u, pw) => { const h = u.hash || u.pin; if (!h || !u.salt) return false; const a = Buffer.from(hashPin(pw || '', u.salt), 'hex'), b = Buffer.from(h, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const setPw = (u, pw) => { u.salt = crypto.randomBytes(8).toString('hex'); u.hash = hashPin(pw, u.salt); delete u.pin; return u; };
async function ensureOwner() {
  const us = await store.users();
  let adm = us.find(u => u.admin) || us.find(u => u.id === 'u-owner' && !u.phone);
  const envTag = ADMIN_PW ? crypto.createHash('sha256').update(ADMIN_PW).digest('hex').slice(0, 16) : '';
  if (!adm) {
    const pw = ADMIN_PW || crypto.randomBytes(6).toString('base64url');
    adm = setPw({ id: 'u-admin', name: 'Admin', role: 'Owner', admin: true, envTag }, pw);
    await store.putUser(adm);
    console.log('Akun POS admin disiapkan.');
    return;
  }
  let ch = false;
  if (!adm.admin) { adm.admin = true; adm.name = 'Admin'; adm.role = 'Owner'; ch = true; }
  if (envTag && adm.envTag !== envTag) { setPw(adm, ADMIN_PW); adm.envTag = envTag; ch = true; console.log('Password Admin diatur dari env.'); }
  if (ch) await store.putUser(adm);
}
const attempts = new Map();
function limited(ip) { const now = Date.now(), a = (attempts.get(ip) || []).filter(t => now - t < 60000); attempts.set(ip, a); return a.length >= 8; }
function failed(ip) { (attempts.get(ip) || attempts.set(ip, []).get(ip)).push(Date.now()); }

/* ---------------- http helpers ---------------- */
function send(res, code, body, type) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(data);
}
function readBody(req, limit = 5e6) {
  return new Promise((ok, bad) => { let n = 0; const ch = []; req.on('data', c => { n += c.length; if (n > limit) { bad(new Error('too large')); req.destroy(); } else ch.push(c); }); req.on('end', () => ok(Buffer.concat(ch))); req.on('error', bad); });
}
const json = buf => { try { return JSON.parse(buf.toString() || '{}'); } catch (e) { return {}; } };

/* ---------------- sync ---------------- */
async function fixCodes(ops) {
  // Server penentu kode PO/struk/retur: kalau bentrok dengan dokumen lain, beri nomor baru.
  for (const op of ops) {
    const cf = CODE_FIELD[op.col]; if (!cf || !op.data || op.del) continue;
    const [field, prefix, seqName] = cf, code = op.data[field] || '';
    const num = parseInt(String(code).replace(/\D/g, ''), 10) || 0;
    if (code && !(await store.findCode(op.col, field, code, op.id))) { await store.bumpSeq(seqName, num); continue; }
    const prev = await store.get(op.col, op.id);
    if (prev && prev[field]) { op.data[field] = prev[field]; continue; }
    op.data[field] = prefix + String(await store.nextSeq(seqName, num)).padStart(4, '0');
  }
}
function validOps(ops) {
  if (!Array.isArray(ops) || ops.length > 2000) return false;
  return ops.every(o => o && COLS.includes(o.col) && typeof o.id === 'string' && /^[a-zA-Z0-9_:-]{1,100}$/.test(o.id) && !['__proto__','constructor','prototype'].includes(o.id) &&
    (o.col==='stock' ? Number.isSafeInteger(o.delta)&&Math.abs(o.delta)<=1e9&&!o.del : o.delta==null&&(o.del===true||o.data&&typeof o.data==='object'&&!Array.isArray(o.data))));
}

/* ---------------- WhatsApp Cloud API webhook ---------------- */
async function waIncoming(body) {
  const ops = [];
  for (const e of body.entry || []) for (const ch of e.changes || []) {
    const v = ch.value || {}, names = {};
    (v.contacts || []).forEach(c => names[c.wa_id] = c.profile && c.profile.name);
    for (const m of v.messages || []) {
      let text = '';
      if (m.type === 'text') text = m.text.body;
      else if (m.type === 'button') text = m.button.text;
      else if (m.type === 'interactive') text = JSON.stringify(m.interactive);
      else if (m.type === 'location') text = '📍 Lokasi: ' + m.location.latitude + ',' + m.location.longitude;
      else text = '[' + m.type + ']' + (m.image && m.image.caption ? ' ' + m.image.caption : '');
      const from = String(m.from || m.user_id || '').replace(/[^0-9A-Za-z.]/g, '');
      ops.push({ col: 'wa', id: 'wa-' + m.id, data: { id: 'wa-' + m.id, from, name: names[m.from] || (v.contacts && v.contacts[0] && v.contacts[0].profile && v.contacts[0].profile.name) || '', text, at: (parseInt(m.timestamp, 10) * 1000) || Date.now(), status: 'baru' } });
    }
  }
  if (ops.length) await store.apply(ops);
  return ops.length;
}

// YCloud (BSP, mendukung coexistence): event whatsapp.inbound_message.received
async function ycIncoming(ev) {
  if (!ev || ev.type !== 'whatsapp.inbound_message.received' || !ev.whatsappInboundMessage) return 0;
  const m = ev.whatsappInboundMessage, from = String(m.from || '').replace(/\D/g, '');
  let text = '';
  if (m.type === 'text') text = (m.text && m.text.body) || '';
  else if (m.type === 'button') text = (m.button && m.button.text) || '';
  else if (m.type === 'interactive') { const i = m.interactive || {}; text = (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || '[interaktif]'; }
  else if (m.type === 'location' && m.location) text = '📍 Lokasi: ' + m.location.latitude + ',' + m.location.longitude + (m.location.address ? ' — ' + m.location.address : '');
  else { const md = m[m.type] || {}; text = '[' + m.type + ']' + (md.caption ? ' ' + md.caption : ''); }
  const id = 'wa-' + (m.wamid || m.id || ev.id);
  const at = Date.parse(m.sendTime || ev.createTime) || Date.now();
  await store.apply([{ col: 'wa', id, data: { id, from, name: (m.customerProfile && m.customerProfile.name) || '', text, at, status: 'baru', via: 'ycloud' } }]);
  return 1;
}
function ycVerify(raw, hdr) {
  if (!YC_SECRET) return true;
  const parts = {}; String(hdr || '').split(',').forEach(kv => { const [k, v] = kv.split('='); if (k && v) parts[k.trim()] = v.trim(); });
  if (!parts.t || !/^[0-9a-f]{64}$/i.test(parts.s || '')) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false;
  const mac = crypto.createHmac('sha256', YC_SECRET).update(parts.t + '.').update(raw).digest();
  return crypto.timingSafeEqual(mac, Buffer.from(parts.s, 'hex'));
}


const STRICT=!!options.storage;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function scoped(me,col,id,data,products){
 if(me.role==='Owner')return true;
 if(col==='cfg'||col==='hpp'||col==='products'||col==='promos')return true;
 if(col==='suppliers')return ['Produksi','Gudang','SPV','Kasir'].includes(me.role);
 if(col==='suppay'||col==='wa')return false;
 if(col==='stock')return !!me.out&&id.startsWith(me.out+':');
 if(!data)return false;
 if(me.out)return data.out===me.out;
 if(me.kk){
  if(col==='recv'||col==='waste')return data.ck===me.kk||data.where==='ck'&&data.out===me.kk;
  if(col==='orders')return !!data.kst?.[me.kk];
  if(col==='returns')return data.kind==='toko'&&(data.items||[]).some(i=>products.find(p=>p.id===i.id)?.k===me.kk);
 }
 return false;
}
// Customer master stays in Hub invoices; cashiers receive only point-of-sale contact fields.
const loyalty=require('../lib/customers');
const CUSTOMER_ROLES=new Set(['Owner','SPV','Kasir']);
const posCustomers=()=> (options.getHubCustomers?.()||[]).filter(p=>p.aktif!==false).map(p=>({id:p.id,name:p.nama,tel:p.telp||'',addr:p.alamat||''})).sort((a,b)=>a.name.localeCompare(b.name,'id'));
async function loyaltyBalances(){
 const l=options.getHubCustomerLedger?.();if(!l)throw err('Master pelanggan tidak tersedia',409);
 const r=loyalty.customerReport(l.data,l.finance,await customerPurchases(),new Date().toISOString().slice(0,10));
 return new Map(r.customers.map(x=>[x.customer.id,{points:x.summary.points,active:x.customer.aktif!==false}]));
}
const PAYMENT_METHODS=new Set(['cash','qris','transfer','ewallet','card']);
const validDue=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const sumPays=d=>(d.pays||[]).reduce((n,p)=>n+p.a,0);
function validatePayments(d,total,old,dated=false){
 if(!Number.isSafeInteger(total)||total<0||!Array.isArray(d.pays)||d.pays.some(p=>!p||!PAYMENT_METHODS.has(p.m)||!Number.isSafeInteger(p.a)||p.a<0)||sumPays(d)>total)throw err('Pembayaran tidak valid atau melebihi tagihan');
 const prior=old?.pays||[];
 if(d.pays.slice(prior.length).some(p=>p.financeRef))throw err('Referensi pembayaran manajemen tidak boleh dibuat dari POS',403);
 if(old&&(d.pays.length<prior.length||!same(prior,d.pays.slice(0,prior.length))))throw err('Pembayaran lama tidak boleh diubah',409);
 if(dated&&d.pays.slice(prior.length).some(p=>!Number.isSafeInteger(p.at)||p.at<d.at||p.at>Date.now()+300000||p.a<=0||typeof p.id!=='string'||!p.id))throw err('Waktu/identitas pembayaran tidak valid');
 if(dated&&new Set(d.pays.map(p=>p.id)).size!==d.pays.length)throw err('Pembayaran ganda',409);
}
async function validatePush(me,ops){
 const products=await store.list('products'),cfg=await store.get('cfg','main')||{};
 const expected=new Map(),deltas=new Map(),salesDebits=new Map();let balances;const redeemed=new Map();
 const debit=(out,item)=>{if(!item||typeof item.id!=='string'||!Number.isSafeInteger(item.qty)||item.qty<=0)throw err('Jumlah item transaksi tidak valid');const k=out+':'+item.id;expected.set(k,(expected.get(k)||0)-item.qty)};
 const knownOut=id=>(cfg.outlets||[]).some(o=>o.id===id&&o.hubLocation);
 for(const o of ops){
  const old=await store.get(o.col,o.id),d=o.data;
  if(o.col==='cfg'){
   if(me.role!=='Owner'||o.del)throw err('Setelan hanya untuk Owner',403);
   // Location mapping belongs to Hub. Do not let stale browser settings overwrite it.
   if(STRICT)d.outlets=cfg.outlets||[];
   continue;
  }
  if(STRICT&&o.col==='stock'){
    if(deltas.has(o.id))throw err('Perubahan stok ganda dalam satu transaksi.',409);
    deltas.set(o.id,o.delta);
    const [out,pid]=o.id.split(':');
    const location=cfg.outlets?.find(x=>x.id===out),product=products.find(p=>p.id===pid);
    if(location?.stockKitchen&&product&&(!product.src||product.src==='sendiri')&&!sharedKitchen(location,product))throw err('Produk dapur lain tidak memiliki stok jual di Central Kitchen Kue Basah.',409);
    if(!knownOut(out)||!products.some(p=>p.id===pid))throw err('Outlet/produk stok belum terdaftar',409);
    if(o.delta>0&&products.find(p=>p.id===pid)?.src!=='beli'&&products.find(p=>p.id===pid)?.src!=='titip')throw err('Stok produksi sendiri harus diterima dari pengiriman dapur.',409);
  }
  if(STRICT&&['history','orders','returns','shifts','waste','supret','recv'].includes(o.col)){
    if(o.del)throw err('Riwayat operasional tidak dapat dihapus lewat sinkronisasi.',403);
    if(d?.demo||d?.test)throw err('Data contoh tidak dapat dikirim ke database terpadu.',403);
    if(!old&&['history','orders'].includes(o.col)&&d.cust?.id!=null){
      if(!CUSTOMER_ROLES.has(me.role))throw err('Akses pelanggan ditolak',403);
      if(typeof d.cust.id!=='string'||!(options.getHubCustomers?.()||[]).some(p=>p.id===d.cust.id))throw err('Pelanggan master tidak ditemukan',409);
      if(typeof d.cust.name!=='string'||!d.cust.name.trim())throw err('Nama pelanggan wajib diisi');
    }
    if(!old&&['history','orders'].includes(o.col)){
      const t=o.col==='history'?d:d.t,n=loyalty.validateRedemption(t,d.items,products,cfg);
      if(n){
        if(!CUSTOMER_ROLES.has(me.role)||!d.cust?.id)throw err('Pilih pelanggan master untuk menukar poin',403);
        if(o.col==='orders'&&d.disc)throw err('Poin tidak boleh digabung dengan diskon atau promo',409);
        balances=balances||await loyaltyBalances();
        const b=balances.get(d.cust.id),used=redeemed.get(d.cust.id)||0;
        if(!b?.active||n+used>b.points)throw err('Saldo poin tidak cukup atau pelanggan tidak aktif',409);
        redeemed.set(d.cust.id,used+n);
      }
    }
    if(o.col==='history'){
      if(!Array.isArray(d.items)||!d.items.length)throw err('Nota tidak valid');
      if(d.credit===true){
        if(typeof d.cust?.name!=='string'||!d.cust.name.trim()||!validDue(d.dueDate)||!Number.isSafeInteger(d.at))throw err('Pelanggan dan jatuh tempo wajib diisi');
        validatePayments(d,d.total,old,true);
        if(old){const a={...old,pays:[]},b={...d,pays:[]};if(old.credit!==true||!same(a,b))throw err('Nota lama hanya bisa ditambah pelunasan',409);}
        else if(sumPays(d)>=d.total)throw err('Nota piutang harus mempunyai sisa tagihan');
      }else{
        if(old&&!same(old,d))throw err('Struk sudah tercatat dan tidak boleh diubah.',409);
        validatePayments(d,d.total,old);
        if(sumPays(d)!==d.total)throw err('Pembayaran belum lunas');
      }
    }
    if(o.col==='orders'){
      validatePayments(d,d.t?.total,old);
      if(!old&&d.status!=='open')throw err('Pesanan baru harus aktif');
      if(!old&&cfg.outlets?.some(x=>x.id===d.out&&x.stockKitchen)){
        if(!Array.isArray(d.items)||!d.items.length||d.items.some(i=>!products.some(p=>p.id===i.id&&p.active!==false&&['KB','RT'].includes(p.k))||!Number.isSafeInteger(i.qty)||i.qty<=0))throw err('Produk atau jumlah pesanan tidak valid');
        const needed=[...new Set(d.items.map(i=>products.find(p=>p.id===i.id).k))];
        if(!d.kst||Object.keys(d.kst).length!==needed.length||needed.some(k=>d.kst[k]!=='new'))throw err('Pesanan harus masuk antrean produksi sesuai dapur.');
      }
      if(!old&&sumPays(d)<d.t.total&&(typeof d.cust?.name!=='string'||!d.cust.name.trim()||!validDue(d.dueDate||d.pick?.d)))throw err('Jatuh tempo tidak valid');
      if(old){
        if(old.status==='cancel'&&!same(old,d))throw err('Pesanan dibatalkan',409);
        for(const k of ['out','items','t','cust','at','dueDate','code'])if(!same(old[k],d[k]))throw err('Detail nota pesanan tidak dapat diubah',409);
        if(old.status==='done'&&d.status!=='done')throw err('Pesanan sudah diserahkan',409);
        if(old.status!==d.status&&d.status==='done'&&(!Object.values(d.kst||{}).every(v=>v==='sent')||(sumPays(d)<d.t.total&&!validDue(d.dueDate||d.pick?.d))))throw err('Pesanan belum siap atau jatuh tempo belum diisi',409);
        if(old.status==='done'&&d.doneAt!==old.doneAt)throw err('Tanggal penyerahan tidak boleh diubah',409);
        if(d.pays.length>(old.pays||[]).length&&d.status==='cancel')throw err('Tidak dapat membayar pesanan batal');
        for(const p of d.pays.slice((old.pays||[]).length))if(!Number.isSafeInteger(p.at)||p.at<d.at||p.at>Date.now()+300000||p.a<=0)throw err('Waktu pembayaran tidak valid');
      }
    }
    if(d.id!==o.id)throw err('ID dokumen tidak cocok.');
    if(o.col==='history'&&!old)for(const i of d.items){
      const p=products.find(p=>p.id===i.id);
      if(!p||p.active===false||p.po)throw err('Produk tidak aktif atau hanya tersedia untuk pesanan.',409);
      debit(d.out,i);const k=d.out+':'+i.id;salesDebits.set(k,(salesDebits.get(k)||0)-i.qty);
    }
    if(o.col==='waste'&&!old&&d.where==='toko')debit(d.out,{id:d.pid,qty:d.qty});
    if(o.col==='supret'&&!old)for(const i of d.items||[])debit(d.out,i);
    if(o.col==='returns'&&d.status==='approved'&&old?.status!=='approved'){
      if(!old||old.status!=='pending')throw err('Retur belum diajukan',409);
      if(d.kind==='toko')for(const i of d.items||[])debit(d.out,i);
      else if(d.res==='tukar')for(const i of d.repl||[])debit(d.out,i);
    }
    if(o.col==='returns'&&old?.status==='approved'&&!same(old,d)&&!me.kk)throw err('Retur yang sudah disetujui tidak dapat diubah',409);
    if(d.out&&['history','orders','returns','shifts','supret'].includes(o.col)&&!knownOut(d.out))throw err('Outlet belum terhubung dengan Hub.',409);
  }
  if(me.role==='Owner')continue;
  if(['cfg','hpp','products','suppliers','suppay','promos','wa'].includes(o.col)||o.del)throw err('Akses perubahan ditolak',403);
  if(!scoped(me,o.col,o.id,d,products)||(old&&!scoped(me,o.col,o.id,old,products)))throw err('Akses lintas outlet/dapur ditolak',403);
  if(me.kk){
   if(o.col==='orders'){
    if(!old||!d.kst||!old.kst)throw err('Produksi tidak dapat membuat pesanan',403);
    const before=structuredClone(old),after=structuredClone(d);delete before.kst[me.kk];delete after.kst[me.kk];
    const next={new:'proc',proc:'ready',ready:'sent'};
    if(!same(before,after)||next[old.kst[me.kk]]!==d.kst[me.kk])throw err('Produksi hanya dapat memperbarui status dapurnya',403);
    if(STRICT&&d.kst[me.kk]==='ready'&&(old.items||[]).some(i=>products.some(p=>p.id===i.id&&p.k===me.kk&&(!p.src||p.src==='sendiri'))))throw err('Catat produksi pesanan di Bahan & Distribusi terlebih dahulu.',409);
   }else if(o.col==='returns'){
    if(!old||old.status!=='approved'||d.ack?.[me.kk]!==true)throw err('Retur belum disetujui',403);
    const before=structuredClone(old),after=structuredClone(d);before.ack=before.ack||{};after.ack=after.ack||{};delete before.ack[me.kk];delete after.ack[me.kk];if(!same(before,after))throw err('Produksi hanya dapat menerima retur',403);
   }else if(!['recv','waste'].includes(o.col))throw err('Akses dapur ditolak',403);
  }else{
   if(o.col==='returns'&&me.role==='Kasir'&&(d.status!=='pending'||old&&old.status!=='pending'))throw err('Retur harus disetujui SPV/Owner dari akun sendiri',403);
   if(o.col==='shifts'&&me.role==='Kasir'&&(d.uid!==me.id||old&&old.uid!==me.id))throw err('Shift milik kasir lain',403);
   if(o.col==='orders'&&old&&!same(old.kst,d.kst))throw err('Status produksi hanya diubah dapur',403);
   if(o.col==='recv')throw err('Penerimaan supplier dilakukan dapur',403);
  }
 }
 if(STRICT){for(const [k,q] of expected){if(deltas.get(k)!==q)throw err('Perubahan stok tidak sesuai dengan transaksi: '+k,409)}
 for(const [k,q] of deltas){if(q<0&&!expected.has(k))throw err('Pengurangan stok wajib memiliki catatan transaksi/waste/retur.',409)}}
 const allowed=new Set();
 for(const [key,q] of salesDebits){const out=cfg.outlets?.find(o=>o.id===key.split(':')[0]);if(out?.allowNegativeStock===true&&q===expected.get(key)&&q===deltas.get(key))allowed.add(key);}
 return allowed;
}

async function kitchenStockOps(me,ops,batch){
 const cfg=await store.get('cfg','main')||{},products=await store.list('products');
 const central=cfg.outlets?.find(x=>x.stockKitchen==='KB');if(!central)return ops;
 const mapped=ops.filter(o=>o.col==='stock'&&o.id.startsWith(central.id+':')&&sharedKitchen(central,products.find(p=>p.id===o.id.split(':')[1])));
 if(!mapped.length)return ops;
 const state=structuredClone(await store.get(INTERNAL,'main')||emptyInventory());
 for(const op of mapped){
  const pid=op.id.split(':')[1],key=central.stockKitchen+':'+pid,previous=Number(state.finished[key]||0),qty=previous+op.delta;
  if(op.delta>=0||!Number.isSafeInteger(qty)||(qty<0&&!op.allowDeficit))throw err('Stok produk jadi dapur tidak cukup atau perubahan tidak valid.',409);
  state.finished[key]=qty;
  state.events.push({id:crypto.randomUUID(),action:'ck-pos-stock',at:Date.now(),by:me.name,actor:me.id,kitchen:central.stockKitchen,outlet:central.id,productId:pid,name:products.find(p=>p.id===pid)?.name,previous,qty,delta:op.delta,note:'POS · '+(batch?.key||'')});
 }
 return [...ops.filter(o=>!mapped.includes(o)),{col:INTERNAL,id:'main',data:state}];
}
/* ---------------- routes ---------------- */
const INDEX = path.join(__dirname, 'public', 'index.html');
async function route(req, res) {
  await ready;
  const u = new URL(req.url, 'http://x'), p = u.pathname.slice('/pos'.length) || '/', ip = req.socket.remoteAddress || '';
  if (p === '/healthz') return send(res, 200, { ok: true });
  if (p === '/logo.png' || p === '/logo-white.png') return send(res, 200, fs.readFileSync(path.join(__dirname, '..', 'public', p.slice(1))), 'image/png');
  if (p.startsWith('/img/') && req.method === 'GET') {
    const id = p.slice(5); if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return send(res, 404, 'not found', 'text/plain');
    const im = await store.getImg(id); if (!im) return send(res, 404, 'not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': im.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }); return res.end(Buffer.from(im.b64, 'base64'));
  }
  if (p === '/' || p === '/index.html') return send(res, 200, fs.readFileSync(INDEX), 'text/html; charset=utf-8');

  // Webhook WhatsApp (verifikasi + pesan masuk)
  if (p === '/webhook/whatsapp' && req.method === 'GET') {
    if (WA_VERIFY && u.searchParams.get('hub.mode') === 'subscribe' && u.searchParams.get('hub.verify_token') === WA_VERIFY) return send(res, 200, u.searchParams.get('hub.challenge') || '', 'text/plain');
    return send(res, 403, 'forbidden', 'text/plain');
  }
  if (p === '/webhook/whatsapp' && req.method === 'POST') {
    if (!WA_APP_SECRET) return send(res,403,{error:'Webhook belum dikonfigurasi'});
    const raw = await readBody(req);
    if (WA_APP_SECRET) {
      // Meta: X-Hub-Signature-256 "sha256=<hex>"; Kapso: X-Webhook-Signature "<hex>" — keduanya HMAC-SHA256 atas body mentah
      const sig = String(req.headers['x-hub-signature-256'] || req.headers['x-webhook-signature'] || '').replace('sha256=', '').toLowerCase(), exp = crypto.createHmac('sha256', WA_APP_SECRET).update(raw).digest('hex');
      if (sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return send(res, 401, { error: 'bad signature' });
    }
    const n = await waIncoming(json(raw)); return send(res, 200, { ok: true, saved: n });
  }

  if (p === '/webhook/ycloud' && req.method === 'POST') {
    if (!YC_SECRET) return send(res,403,{error:'Webhook belum dikonfigurasi'});
    const raw = await readBody(req);
    if (!ycVerify(raw, req.headers['ycloud-signature'])) return send(res, 401, { error: 'bad signature' });
    const n = await ycIncoming(json(raw)); return send(res, 200, { ok: true, saved: n });
  }
  if (!p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
  if (p === '/api/ping') return send(res, 200, { ok: true, app: 'kasirku', wa: !!WA_VERIFY });

  // Rekap penjualan baca-saja untuk Erly's Hub. Dikunci header X-Report-Token (bukan login
  // karyawan), hanya GET, dan hanya mengembalikan angka penjualan - tidak bisa mengubah data.
  if (p === '/api/report/sales' && req.method === 'GET') {
    const given = String(req.headers['x-report-token'] || '');
    if (!REPORT_TOKEN || given.length !== REPORT_TOKEN.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(REPORT_TOKEN))) {
      failed(ip); return send(res, 401, { error: 'token laporan tidak valid' });
    }
    try { return send(res,200,await salesReport(u.searchParams.get('from'),u.searchParams.get('to'))); }
    catch(e){ return send(res,e.status||500,{error:e.status?e.message:'Laporan tidak tersedia'}); }
  }
  if (p === '/api/check-phone' && req.method === 'POST') {
    if (limited(ip)) return send(res, 429, { error: 'Terlalu banyak percobaan. Tunggu 1 menit.' });
    const ph = normPhone(json(await readBody(req)).phone); if (!ph) return send(res, 400, { error: 'Nomor telepon tidak valid' });
    const x = (await store.users()).find(v => v.phone === ph);
    if (!enabledUser(x)) { failed(ip); return send(res, 404, { error: 'Nomor belum terdaftar. Minta admin mendaftarkan nomor kamu.' }); }
    return send(res, 200, { name: x.name.split(' ')[0] });
  }
  if (p === '/api/login' && req.method === 'POST') {
    if (limited(ip)) return send(res, 429, { error: 'Terlalu banyak percobaan. Tunggu 1 menit.' });
    const b = json(await readBody(req,16384)), us = await store.users();
    const login=String(b.identifier??b.email??b.phone??'').trim(), pw=b.password;
    let x=null,revision=null;
    if(login.length<=254&&typeof pw==='string'&&pw.length<=512&&pw&&!b.admin){
      if(isEmail(login)){
        const email=normEmail(login),admin=options.getHubAdminCredential?.();
        if(admin&&email===normEmail(admin.email)){
          if(options.verifyHubAdmin?options.verifyHubAdmin(pw,b.otp):passwordEqual(pw,admin.password)){x=us.find(v=>v.admin);revision=adminRevision(admin);}
        }else{
          const employees=options.getHubPeople().employees.filter(e=>(e.status||'aktif').toLowerCase()==='aktif'&&normEmail(e.email)===email);
          if(employees.length===1){
            const ph=normPhone(employees[0].phone),matches=us.filter(v=>!v.admin&&v.hubPhone===ph&&ph&&enabledUser(v));
            if(matches.length===1&&checkPw(matches[0],pw))x=matches[0];
          }
        }
      }else{
        const phone=loginPhone(login),matches=us.filter(v=>!v.admin&&phone&&v.phone===phone&&enabledUser(v));
        if(matches.length===1&&checkPw(matches[0],pw))x=matches[0];
      }
    }
    if(!x){failed(ip);return send(res,401,{error:'Email/nomor HP, password, atau kode autentikasi salah.'});}
    options.auditEvent?.(x.id,'pos/login','POST',200);
    return send(res,200,{token:sign({uid:x.id,exp:Date.now()+(x.admin?7:30)*864e5,...(x.admin?{adminRevision:revision}:{})}),user:pub(identity(x))});
  }

  const rawToken=(req.headers.authorization || '').replace(/^Bearer /, '');
  const bridge=options.isHubAdmin && options.isHubAdmin(req);
  const tok=bridge?null:verifyTok(rawToken);
  const rawMe=bridge?(await store.users()).find(v=>v.admin):tok&&(await store.users()).find(v=>v.id===tok.uid);
  if (!enabledUser(rawMe)||(!bridge&&rawMe.admin&&(!tok.adminRevision||tok.adminRevision!==adminRevision(options.getHubAdminCredential?.())))) return send(res, 401, { error: 'Sesi habis atau akun dinonaktifkan' });
  const me=identity(rawMe);
  if(options.auditEvent&&req.method!=='GET'&&req.method!=='OPTIONS')res.once('finish',()=>options.auditEvent(me.id,'pos/'+p.split('/')[2],req.method,res.statusCode));

  if(p==='/api/operations'){
    try{
      if(req.method==='GET')return send(res,200,await inventory.data(me));
      if(req.method==='POST')return send(res,200,await inventory.apply(me,json(await readBody(req))));
      return send(res,405,{error:'Method not allowed'});
    }catch(e){return send(res,e.status||500,{error:e.status?e.message:'Operasi tidak dapat diproses'});}
  }
  if(p==='/api/loyalty'&&req.method==='GET'){
    if(!STRICT||!CUSTOMER_ROLES.has(me.role))return send(res,403,{error:'Akses poin ditolak'});
    try{const id=u.searchParams.get('customerId'),b=(await loyaltyBalances()).get(id);
      if(!b?.active)return send(res,404,{error:'Pelanggan tidak aktif atau tidak ditemukan'});
      return send(res,200,{points:b.points,value:loyalty.REDEEM_VALUE,minimum:loyalty.MIN_REDEEM});
    }catch(e){return send(res,e.status||500,{error:e.status?e.message:'Saldo poin tidak dapat dimuat'})}
  }
  if (p === '/api/me') return send(res, 200, pub(me));
  if (p === '/api/me/password' && req.method === 'POST') {
    if(me.admin) return send(res,403,{error:'Ubah password admin melalui pengaturan akun Manajemen Erly’s Hub.'});
    const b = json(await readBody(req));
    if (!checkPw(me, b.old)) return send(res, 401, { error: 'Password lama salah' });
    if (!b.new || String(b.new).length < 6) return send(res, 400, { error: 'Password baru minimal 6 karakter' });
    setPw(me, String(b.new)); await store.putUser(me); return send(res, 200, { ok: true });
  }
  if (p === '/api/pull') {
    const since = parseInt(u.searchParams.get('since') || '0', 10) || 0;
    const r = await store.since(since),products=STRICT?await store.list('products'):[];
    r.changes=r.changes.filter(c=>COLS.includes(c.col)&&(!STRICT||scoped(me,c.col,c.id,c.data,products)));
    if(STRICT){
      const cfg=await store.get('cfg','main')||{},central=cfg.outlets?.find(x=>x.stockKitchen==='KB');
      if(central&&(me.role==='Owner'||me.out===central.id)){
       const state=await store.get(INTERNAL,'main')||emptyInventory();
       const projected=products.filter(p=>sharedKitchen(central,p)).map(p=>({col:'stock',id:central.id+':'+p.id,data:{q:Number(state.finished['KB:'+p.id]||0)}}));
       const ids=new Set(projected.map(p=>p.id));r.changes=r.changes.filter(c=>c.col!=='stock'||!ids.has(c.id)).concat(projected);
      }
    }
    if(STRICT)for(const c of r.changes)if(c.col==='cfg'&&c.data){c.data={...c.data};delete c.data.pin;}
    r.meta = await store.meta(); if(CUSTOMER_ROLES.has(me.role))r.customers=posCustomers(); r.hubCosts=(await recipeMaster()).costs;r.strict=STRICT;return send(res, 200, r);
  }
  if (p === '/api/push' && req.method === 'POST') {
    const b = json(await readBody(req)); if (!validOps(b.ops)) return send(res, 400, { error: 'ops tidak valid' });
    if (me.role !== 'Owner' && b.ops.some(o => ['cfg', 'hpp', 'products', 'suppliers', 'suppay', 'promos'].includes(o.col))) return send(res, 403, { error: 'Hanya Owner yang bisa mengubah setelan, produk, HPP, supplier, atau pembayaran supplier' });
    try{
      const result=await serialize(async()=>{
        let batch=null;
        if(b.batchId!=null){if(typeof b.batchId!=='string'||!/^[a-zA-Z0-9_-]{12,80}$/.test(b.batchId))throw err('ID batch tidak valid');
          batch={key:me.id+':'+b.batchId,hash:crypto.createHash('sha256').update(JSON.stringify(b.ops)).digest('hex')};
          const old=store.batch&&await store.batch(batch.key);if(old){if(old.hash!==batch.hash)throw err('ID batch telah digunakan',409);return {ok:true,ver:old.ver,replayed:true};}
        }
        if(STRICT&&!batch)throw err('Perbarui aplikasi sebelum sinkronisasi.',409);
        const allowed=STRICT?await validatePush(me,b.ops):new Set();
        await fixCodes(b.ops);
        const audits=[];
        if(STRICT){
          const cfg=await store.get('cfg','main')||{},products=await store.list('products'),inventory=await store.get(INTERNAL,'main')||emptyInventory();
          for(const [i,o] of b.ops.filter(o=>o.col==='stock').entries()){
            const [out,pid]=o.id.split(':'),location=cfg.outlets?.find(x=>x.id===out),p=products.find(x=>x.id===pid);
            const previous=sharedKitchen(location,p)?Number(inventory.finished['KB:'+pid]||0):Number((await store.get('stock',o.id))?.q||0);
            audits.push({col:'hubStockAudit',id:crypto.createHash('sha256').update(batch.key+':'+i).digest('hex'),data:{at:Date.now(),by:me.id,name:me.name,position:o.id,delta:o.delta,previous,remaining:previous+o.delta,deficit:allowed.has(o.id)&&previous+o.delta<0,batchId:b.batchId}});
          }
        }
        const safeOps=b.ops.map(o=>o.col==='stock'?{...o,allowDeficit:allowed.has(o.id)}:o);
        const finalOps=STRICT?await kitchenStockOps(me,safeOps,batch):safeOps;
        const ver=await store.apply([...finalOps,...audits],batch);return {ok:true,ver};
      });
      return send(res,200,result);
    }catch(e){return send(res,e.status||500,{error:e.status?e.message:'Sinkronisasi gagal'});}
  }
  if (p === '/api/verify-pin' && req.method === 'POST') {
    if (limited(ip)) return send(res, 429, { error: 'Terlalu banyak percobaan' });
    const b = json(await readBody(req)), us = await store.users();
    const ok = us.find(x => (x.role === 'Owner' || (x.role === 'SPV' && (!b.out || x.out === b.out))) && checkPw(x, b.pin));
    if (!ok) { failed(ip); return send(res, 401, { error: 'Password SPV salah' }); }
    return send(res, 200, { name: ok.name + ' (' + ok.role + ')' });
  }
  if (p === '/api/wa/test' && req.method === 'POST') {
    if(STRICT||me.role!=='Owner')return send(res,403,{error:'Pesan contoh dinonaktifkan.'});
    const b = json(await readBody(req)), id = 'wa-test-' + Date.now();
    await store.apply([{ col: 'wa', id, data: { id, from: (b.from || '6281200000000').replace(/\D/g, ''), name: b.name || 'Pelanggan Tes', text: b.text || 'Halo, mau pesan kue lapis 20 pcs untuk besok jam 10.', at: Date.now(), status: 'baru', test: true } }]);
    return send(res, 200, { ok: true });
  }

  // Khusus Owner
  if (me.role !== 'Owner') return send(res, 403, { error: 'Khusus Owner' });
  if (p === '/api/img' && req.method === 'POST') {
    const b = json(await readBody(req, 3e6)), m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(b.data || '');
    if (!m) return send(res, 400, { error: 'Format gambar tidak didukung' });
    if (m[2].length > 2.6e6) return send(res, 400, { error: 'Gambar terlalu besar' });
    const id = crypto.createHash('sha256').update(m[2]).digest('base64url').slice(0, 24);
    await store.putImg(id, m[1], m[2]); return send(res, 200, { url: '/pos/img/' + id });
  }
  if (p === '/api/users/list') return send(res, 200, (await store.users()).map(pub));
  if (p === '/api/users' && req.method === 'POST') {
    if(STRICT)return send(res,403,{error:'Gunakan Master Outlet & Karyawan di Hub.'});
    const b = json(await readBody(req)), us = await store.users(), old = b.id && us.find(x => x.id === b.id);
    if(old?.hubPhone)return send(res,403,{error:'Kelola akun terhubung lewat Master Outlet & Karyawan Hub.'});
    if (old && old.admin) return send(res, 400, { error: 'Akun Admin diubah lewat Ganti password' });
    const phone = normPhone(b.phone);
    if (!b.name || !String(b.name).trim()) return send(res, 400, { error: 'Nama wajib diisi' });
    if (!phone) return send(res, 400, { error: 'Nomor HP tidak valid' });
    if (!['Owner', 'SPV', 'Kasir', 'Produksi'].includes(b.role)) return send(res, 400, { error: 'Peran tidak valid' });
    if (us.some(x => x.phone === phone && x.id !== (old && old.id))) return send(res, 400, { error: 'Nomor HP sudah dipakai karyawan lain' });
    if ((!old || b.password) && !(b.password && String(b.password).length >= 6)) return send(res, 400, { error: 'Password minimal 6 karakter' });
    const x = old ? { ...old } : { id: 'u-' + crypto.randomBytes(5).toString('hex') };
    Object.assign(x, { name: String(b.name).trim().slice(0, 40), phone, role: b.role, out: b.role === 'SPV' || b.role === 'Kasir' ? b.out || 't1' : null, kk: b.role === 'Produksi' ? b.kk || null : null });
    if (b.password) setPw(x, String(b.password));
    await store.putUser(x); return send(res, 200, pub(x));
  }
  if (p.startsWith('/api/users/') && req.method === 'DELETE') {
    if(STRICT)return send(res,403,{error:'Kelola status karyawan di Hub.'});
    const id = p.split('/').pop(), us = await store.users(), x = us.find(v => v.id === id);
    if (!x) return send(res, 404, { error: 'tidak ada' });
    if (x.hubPhone) return send(res,403,{error:'Kelola status karyawan di Hub.'});
    if (x.admin) return send(res, 400, { error: 'Akun Admin tidak bisa dihapus' });
    await store.delUser(id); return send(res, 200, { ok: true });
  }
  if (p === '/api/backup') {
    const body = JSON.stringify({ app: 'kasirku', exportedAt: new Date().toISOString(), users: (await store.users()).map(pub), meta: await store.meta(), docs: await store.all() });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="cadangan-kasir.json"', 'Cache-Control': 'no-store' }); return res.end(body);
  }
  if (p === '/api/reset' && req.method === 'POST') { if(!options.allowReset) return send(res,403,{error:'Reset data dinonaktifkan pada Erly Hub.'}); const ver = await store.reset(); return send(res, 200, { ok: true, ver }); }
  return send(res, 404, { error: 'not found' });
}

// Hub owns recipe definitions. POS retains its own SKU, selling price and stock.
const linkCol='hubRecipeLinks';
let masterQueue=Promise.resolve();
function serialize(fn){const run=masterQueue.then(fn);masterQueue=run.catch(()=>{});return run;}
const inventory=require('./operations').createOperations({store,options,serialize,recipeMaster});
const err=(message,status=400)=>Object.assign(new Error(message),{status});
const staffRoles=['Kasir','SPV','Produksi','Gudang'];
function employeeFor(u){
 if(!u||u.admin||!u.hubPhone)return null;
 return options.getHubPeople().employees.find(e=>normPhone(e.phone)===u.hubPhone&&(e.status||'aktif').toLowerCase()==='aktif');
}
function enabledUser(u){return !!u&&(u.admin||(!STRICT&&!u.hubPhone)||!!employeeFor(u));}
function identity(u){const e=employeeFor(u);return e?{...u,name:e.name}:u;}
async function peopleMaster(){
 await ready;
 const h=options.getHubPeople(),cfg=await store.get('cfg','main')||{};
 return {locations:h.locations,employees:h.employees.filter(e=>normPhone(e.phone)&&(e.status||'aktif').toLowerCase()==='aktif'),outlets:cfg.outlets||[],accounts:(await store.users()).filter(u=>!u.admin).map(u=>({...pub(identity(u)),hubPhone:u.hubPhone||null,enabled:enabledUser(u)}))};
}
function configurePeople(b){
 return serialize(async()=>{
  const h=options.getHubPeople(),oldCfg=await store.get('cfg','main');
  const cfg=structuredClone(oldCfg||{biz:"Erly's Cake & Bakery",outlets:[],tax:0,mode:'excl',round:true,footer:'Terima kasih!'});
  const locations=cfg.outlets||[];
  if(b.action==='stock-policy'){
   if(!STRICT||typeof b.enabled!=='boolean')throw err('Pengaturan stok tidak valid');
   const out=locations.find(x=>x.id===b.outletId&&x.hubLocation);if(!out)throw err('Lokasi penjualan tidak ditemukan',404);
   out.allowNegativeStock=b.enabled;
   cfg.outlets=locations;await store.apply([{col:'cfg',id:'main',data:cfg}]);
  }else if(b.action==='central-kitchen'){
   if(!STRICT)throw err('Transaksi Central Kitchen membutuhkan penyimpanan terpadu.',409);
   if(locations.some(x=>x.stockKitchen==='KB'))return peopleMaster();
   const candidates=locations.filter(x=>/^(central kitchen( kue basah)?|dapur pusat( kue basah)?|dapur kue basah)$/i.test(String(x.hubLocation||x.n).trim()));
   if(candidates.length>1)throw err('Lebih dari satu lokasi dapur ditemukan. Tinjau master lokasi sebelum aktivasi.',409);
   let out=candidates[0];
   if(out){
    const entries=await store.stockEntries();
    if(entries.some(x=>x.id.startsWith(out.id+':')&&Number(x.data.q)!==0))throw err('Lokasi dapur lama memiliki stok terpisah. Lakukan rekonsiliasi stok sebelum mengaktifkan.',409);
    if((await store.list('history')).some(x=>x.out===out.id)||(await store.list('orders')).some(x=>x.out===out.id)||(await store.get(INTERNAL,'main'))?.shipments?.some(x=>x.outlet===out.id))throw err('Lokasi dapur lama memiliki riwayat. Hubungi manajemen untuk pemetaan historis sebelum aktivasi.',409);
   }else {out={id:'out-central-kitchen-kb'};if(locations.some(x=>x.id===out.id))throw err('ID Central Kitchen sudah digunakan.',409);locations.push(out);}
   Object.assign(out,{n:CK_LOCATION,hubLocation:CK_LOCATION,stockKitchen:'KB'});
   cfg.outlets=locations;await store.apply([{col:'cfg',id:'main',data:cfg}]);
  }else if(b.action==='outlet'){
   const loc=h.locations.find(x=>x.name===b.location);
   if(!loc)throw err('Lokasi Hub tidak ditemukan');
   if(/^(central kitchen( kue basah)?|dapur pusat( kue basah)?|dapur kue basah)$/i.test(loc.name.trim()))throw err('Gunakan tombol Aktifkan POS Central Kitchen agar stok dapur tidak terpisah.');
   const existing=locations.find(x=>x.hubLocation===loc.name);
   if(existing&&existing.id!==b.outletId)throw err('Lokasi sudah terhubung',409);
   let out=locations.find(x=>x.id===b.outletId);
   if(b.outletId&&!out)throw err('Outlet POS tidak ditemukan');
   if(out?.hubLocation&&out.hubLocation!==loc.name)throw err('Outlet telah terkait lokasi lain; jangan ganti identitas historis.');
   if(!out){out={id:'out-'+crypto.createHash('sha256').update(loc.name).digest('hex').slice(0,16)};locations.push(out);}
   Object.assign(out,{n:loc.name,hubLocation:loc.name});cfg.outlets=locations;
   await store.apply([{col:'cfg',id:'main',data:cfg}]);
  }else if(b.action==='employee'){
   const phone=normPhone(b.phone),emp=h.employees.find(e=>normPhone(e.phone)===phone&&(e.status||'aktif').toLowerCase()==='aktif');
   if(!emp||!phone||!staffRoles.includes(b.role))throw err('Pilih karyawan aktif dan peran yang valid');
   const kitchen=['Produksi','Gudang'].includes(b.role);
   if(kitchen&&!['KB','RT'].includes(b.kitchen))throw err('Pilih dapur');
   if(!kitchen&&!locations.some(x=>x.id===b.outlet&&x.hubLocation))throw err('Pilih outlet yang sudah terhubung');
   const users=await store.users(),old=users.find(x=>!x.admin&&x.phone===phone);
   if(!old&&String(b.password||'').length<8)throw err('Password awal minimal 8 karakter');
   if(b.password&&String(b.password).length<8)throw err('Password minimal 8 karakter');
   const u=old?{...old}:{id:'u-'+crypto.randomBytes(12).toString('hex')};
   Object.assign(u,{name:emp.name,phone,hubPhone:phone,role:b.role,out:kitchen?null:b.outlet,kk:kitchen?b.kitchen:null});
   if(b.password)setPw(u,String(b.password));await store.putUser(u);
  }else throw err('Jenis pengaturan tidak valid');
  return peopleMaster();
 });
}
async function recipeMaster(){
  await ready;
  const recipes=options.getHubRecipes ? options.getHubRecipes() : [];
  const [products,raw]=await Promise.all([store.list('products'),store.get(linkCol,'main')]);
  const links=Array.isArray(raw?.links)?raw.links:[];
  const costs=Object.fromEntries(links.filter(l=>products.some(p=>p.id===l.productId&&(!p.src||p.src==='sendiri'))).map(l=>{
    const recipe=recipes.find(r=>r.id===l.recipeId);
    return [l.productId,{recipeId:l.recipeId,cost:recipe?.active&&Number.isFinite(recipe.cost)&&recipe.cost>0?recipe.cost:null}];
  }));
  return {recipes,products:products.map(p=>({id:p.id,name:p.name,price:p.price,active:p.active!==false,source:p.src||'sendiri'})),links,costs};
}
function setRecipeLink(productId,recipeId){
  const run=masterQueue.then(async()=>{
    const m=await recipeMaster();
    const product=m.products.find(p=>p.id===productId);
    const recipe=m.recipes.find(r=>r.id===recipeId&&r.active&&r.cost>0);
    if(!product||product.source!=='sendiri')throw Object.assign(new Error('Pilih produk produksi sendiri yang valid.'),{status:400});
    if(recipeId!==null&&!recipe)throw Object.assign(new Error('Resep aktif dengan HPP positif diperlukan.'),{status:400});
    if(recipeId!==null&&m.links.some(l=>l.recipeId===recipeId&&l.productId!==productId))throw Object.assign(new Error('Resep sudah terhubung dengan produk lain.'),{status:409});
    const links=m.links.filter(l=>l.productId!==productId);
    if(recipeId!==null)links.push({productId,recipeId});
    if(JSON.stringify(links)!==JSON.stringify(m.links))await store.apply([{col:linkCol,id:'main',data:{links}}]);
    return recipeMaster();
  });
  masterQueue=run.catch(()=>{});return run;
}
function createRecipeProduct(b){
  const run=masterQueue.then(async()=>{
    const m=await recipeMaster(),r=m.recipes.find(r=>r.id===b.recipeId&&r.active&&r.cost>0);
    const price=Number(b.price);
    if(!r||!Number.isSafeInteger(price)||price<=0||!['basah','roti','cake','kering','minum','paket','lain'].includes(b.category)||!['KB','RT'].includes(b.kitchen))throw Object.assign(new Error('Pilih resep, dapur, kategori dan harga jual yang valid.'),{status:400});
    if(m.links.some(l=>l.recipeId===r.id)||m.products.some(p=>p.name.trim().toLowerCase()===r.name.trim().toLowerCase()))throw Object.assign(new Error('Nama atau resep sudah ada. Gunakan hubungan ke produk yang sudah dibuat.'),{status:409});
    const id='hub-'+crypto.createHash('sha256').update(r.id).digest('hex').slice(0,24);
    if(m.products.some(p=>p.id===id))throw Object.assign(new Error('Produk sudah ada. Hubungkan kembali resep tersebut.'),{status:409});
    const product={id,name:r.name,price,cat:b.category,k:b.kitchen,e:'🍞',bg:'#f9eadb',src:'sendiri',po:b.po===true,active:true};
    await store.apply([{col:'products',id,data:product},{col:linkCol,id:'main',data:{links:[...m.links,{productId:id,recipeId:r.id}]}}]);
    return recipeMaster();
  });
  masterQueue=run.catch(()=>{});return run;
}
async function salesReport(from,to) {
  await ready;
  const valid=s=>typeof s==='string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
  if(!valid(from)||!valid(to)||from>to) throw Object.assign(new Error('Periode tidak valid'),{status:400});
    const t0 = Date.parse(from + 'T00:00:00+07:00'), t1 = Date.parse(to + 'T23:59:59.999+07:00');
    if (t1 - t0 > 93 * 864e5) throw Object.assign(new Error('Rentang maksimal 3 bulan'),{status:400});
    const cfg = (await store.get('cfg', 'main')) || {};
    const struk = (await store.rangeAt('history', t0, t1)).filter(h => !h.demo).map(h => ({
      no: h.no, out: h.out, at: h.at, sub: h.sub || 0, disc: h.disc || 0, tax: h.tax || 0, rounding: h.rounding || 0, total: h.total || 0,
      credit:h.credit===true, pays: h.credit===true?[]:(h.pays || []).map(x => ({ m: x.m, a: x.a || 0 })), qty: (h.items || []).reduce((s, i) => s + (i.qty || 0), 0),
    }));
    const retailPays=[];for(const h of await store.list('history'))if(h.credit===true&&!h.demo)for(const x of h.pays||[])if(x.at>=t0&&x.at<=t1)retailPays.push({no:h.no,out:h.out,m:x.m,a:x.a,at:x.at,financeRef:x.financeRef});
    const poPays = [];
    for (const o of await store.list('orders')) for (const x of o.pays || []) {
      if (x.at >= t0 && x.at <= t1) poPays.push({ code: o.code, out: o.out, cust: (o.cust && o.cust.name) || '', status: o.status, m: x.m, a: x.a || 0, at: x.at, financeRef:x.financeRef });
    }
    const refunds = (await store.rangeAt('returns', t0, t1))
      .filter(r => r.kind === 'pelanggan' && r.status === 'approved' && r.res === 'refund' && Number(r.refund) > 0)
      .map(r => ({ code: r.code, out: r.out, at: r.at, refund: Number(r.refund) || 0 }));
  return { app:'kasirku', biz:cfg.biz||'', outlets:(cfg.outlets||[]).map(o=>({id:o.id,n:o.n,...(o.stockKitchen?{stockKitchen:o.stockKitchen}: {})})),from,to,struk,retailPays,poPays,refunds };
}
async function businessReport(from,to) {
  const report=await salesReport(from,to),t0=Date.parse(from+'T00:00:00+07:00'),t1=Date.parse(to+'T23:59:59.999+07:00');
  const [history,waste,returns,products,stockDocs,hppDoc]=await Promise.all([store.rangeAt('history',t0,t1),store.rangeAt('waste',t0,t1),store.rangeAt('returns',t0,t1),store.list('products'),store.stockEntries(),store.get('hpp','main')]);
  const hm=hppDoc&&!hppDoc.demo?hppDoc.m||{}:{};
  const {costs}=await recipeMaster();
  const productsById=new Map(products.map(p=>[p.id,p]));
  const ids=new Map(),shops=new Map(report.outlets.map(x=>[x.id,{id:x.id,nama:x.n,receipts:0,sales:0,po:0,refund:0,grossItems:0,estimatedCost:0,missingCostQty:0}]));
  const shop=id=>{if(!shops.has(id))shops.set(id,{id,nama:id||'Tidak diketahui',receipts:0,sales:0,po:0,refund:0,grossItems:0,estimatedCost:0,missingCostQty:0});return shops.get(id)};
  for(const r of report.struk){const z=shop(r.out);z.receipts++;z.sales+=r.total}
  for(const r of report.poPays)shop(r.out).po+=r.a;
  for(const r of report.refunds)shop(r.out).refund+=r.refund;
  for(const h of history.filter(x=>!x.demo))for(const item of h.items||[]){
    const p=productsById.get(item.id),q=Number(item.qty)||0,price=Number(item.price ?? p?.price)||0;
    const z=ids.get(item.id)||{id:item.id,nama:item.name||p?.name||item.id,qty:0,grossItems:0,estimatedCost:0,missingCostQty:0};
    const cost=Number(Object.hasOwn(item,'hpp')?item.hpp:Object.hasOwn(costs,item.id)?costs[item.id].cost:hm[item.id]??p?.cost);
    z.qty+=q;z.grossItems+=q*price;
    const branch=shop(h.out);branch.grossItems+=q*price;
    if(Number.isFinite(cost)&&cost>0){z.estimatedCost+=q*cost;branch.estimatedCost+=q*cost;}else{z.missingCostQty+=q;branch.missingCostQty+=q;}
    ids.set(item.id,z);
  }
  const losses=new Map();
  for(const w of waste.filter(x=>!x.demo)){const k=w.pid||w.productId;if(!k)continue;const z=losses.get(k)||{id:k,name:w.name||productsById.get(k)?.name||k,wasteQty:0,wasteCost:0,returnQty:0,returnCost:0};z.wasteQty+=Number(w.qty)||0;z.wasteCost+=Number(w.val)||0;losses.set(k,z);}
  for(const r of returns.filter(x=>x.status==='approved'&&!x.demo))for(const i of r.items||[]){const k=i.id;if(!k)continue;const z=losses.get(k)||{id:k,name:productsById.get(k)?.name||k,wasteQty:0,wasteCost:0,returnQty:0,returnCost:0};z.returnQty+=Number(i.qty)||0;if((r.items||[]).length===1)z.returnCost+=Number(r.loss)||0;else z.returnCostUnknown=true;losses.set(k,z);}

  const stocks=stockDocs.filter(x=>x.col==='stock').map(x=>({id:x.id,qty:Number(x.data.q)||0}));
  const sum=(a,f)=>a.reduce((n,x)=>n+(Number(f(x))||0),0);
  const receivableRows=[...(await store.list('history')).filter(h=>h.credit===true&&!h.demo).map(h=>({total:h.total,pays:h.pays,due:h.dueDate})),...(await store.list('orders')).filter(o=>o.status!=='cancel').map(o=>({total:o.t?.total||0,pays:o.pays,due:o.dueDate||o.pick?.d}))].map(x=>({sisa:Math.max(0,x.total-sumPays(x)),due:x.due})).filter(x=>x.sisa>0);
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Jakarta'}).format(new Date());
  const receivables={count:receivableRows.length,total:sum(receivableRows,x=>x.sisa),late:sum(receivableRows.filter(x=>x.due&&x.due<today),x=>x.sisa)};
  return {receivables,receipts:report.struk.length,sales:sum(report.struk,x=>x.total),poCash:sum(report.poPays,x=>x.a),refund:sum(report.refunds,x=>x.refund),shops:[...shops.values()],products:[...ids.values()].sort((a,b)=>b.grossItems-a.grossItems),productCount:products.filter(x=>x.active!==false).length,stockPositions:stocks.length,losses:[...losses.values()].sort((a,b)=>b.wasteCost+b.returnCost-a.wasteCost-a.returnCost),wasteCost:sum(waste.filter(x=>!x.demo),x=>x.val),returnCost:sum(returns.filter(x=>x.status==='approved'&&!x.demo),x=>x.loss)};
}
const ready=(async()=>{ await store.init(); await ensureOwner();if(STRICT&&!await store.get('cfg','main'))await store.apply([{col:'cfg',id:'main',data:{biz:"Erly's Cake & Bakery",outlets:[],tax:0,mode:'excl',round:true,footer:'Terima kasih!'}}]); })();
async function customerPurchases(){
 await ready;
 const [history,orders,returns,cfg]=await Promise.all([store.list('history'),store.list('orders'),store.list('returns'),store.get('cfg','main')]);
 return {history,orders,returns,outlets:cfg?.outlets||[]};
}
async function financeSettlement(body,makeFinance){
 await ready;
 if(!options.storage)throw err('Penyimpanan terpadu tidak tersedia',409);
 return serialize(async()=>{
  const col=body.source==='retail'?'history':body.source==='order'?'orders':'';
  const d=col&&await store.get(col,body.noteId);
  if(!d||d.demo||d.status==='cancel'||(col==='history'&&!d.credit))throw err('Nota piutang tidak ditemukan',404);
  const total=col==='history'?d.total:d.t?.total,paid=sumPays(d),amount=Number(body.jumlah);
  if(!Number.isSafeInteger(amount)||amount<=0||amount>total-paid)throw err('Jumlah melebihi sisa tagihan atau tidak valid');
  if(body.kategori==='Uang muka (DP)'&&(paid!==0||amount>=total))throw err('DP harus pembayaran pertama dan kurang dari total tagihan');
  const methods={Tunai:'cash',QRIS:'qris',Transfer:'transfer','E-wallet':'ewallet',Kartu:'card'};
  if(!methods[body.metode]||!validDue(body.tgl))throw err('Tanggal atau metode pembayaran tidak valid');
  const at=Date.parse(body.tgl+'T23:59:59+07:00');
  const actual=Math.min(at,Date.now());
  if(actual<d.at||body.tgl>new Date(Date.now()+7*3600000).toISOString().slice(0,10))throw err('Tanggal pembayaran di luar periode nota');
  const id=crypto.randomUUID(),pay={id,m:methods[body.metode],a:amount,at:actual,financeRef:id};
  const cfg=await store.get('cfg','main'),out=cfg?.outlets?.find(o=>o.id===d.out);
  await store.apply([{col,id:d.id,data:{...d,pays:[...(d.pays||[]),pay]}}],null,()=>makeFinance({id,nota:d.no||d.code,pelanggan:d.cust?.name||'',lokasi:out?.hubLocation,namaOutlet:out?.n}));
  return {ok:true,sisa:total-paid-amount};
 });
}
return {ready,route,salesReport,financeSettlement,businessReport,recipeMaster,setRecipeLink,createRecipeProduct,peopleMaster,configurePeople,customerPurchases};
};
