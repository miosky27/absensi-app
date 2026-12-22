'use strict';
// Login sidik jari / Face ID (passkey) untuk admin.
// Safari hanya memunculkan sensor kalau dipanggil langsung dari ketukan, jadi tantangan
// login disiapkan lebih dulu dan pendaftaran dibuat dua langkah.
const pkB64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const pkBuf = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const pkDidukung = !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);
const pkPesan = (e) => e && e.name === 'NotAllowedError' ? 'Dibatalkan atau waktu habis. Coba lagi.'
  : e && e.name === 'InvalidStateError' ? 'Perangkat ini sudah terdaftar.'
  : (e && e.message) || 'Gagal.';

let pkOpsiMasuk = null;
async function pkSiapkanMasuk() {
  if (!pkDidukung) return;
  try {
    const r = await (await fetch('/api/passkey/login/opsi', { method: 'POST' })).json();
    pkOpsiMasuk = r.ada ? { ...r.opsi, siap: Date.now() } : null;
    document.getElementById('pkLoginBtn').style.display = r.ada ? '' : 'none';
  } catch { /* tetap bisa masuk pakai password */ }
}

document.getElementById('pkLoginBtn').addEventListener('click', async () => {
  const err = document.getElementById('loginErr');
  err.textContent = '';
  if (!pkOpsiMasuk || Date.now() - pkOpsiMasuk.siap > 240000) {
    await pkSiapkanMasuk();
    if (!pkOpsiMasuk) { err.textContent = 'Belum ada perangkat terdaftar.'; return; }
  }
  const o = pkOpsiMasuk;
  pkOpsiMasuk = null;
  try {
    const cred = await navigator.credentials.get({ publicKey: {
      challenge: pkBuf(o.challenge), rpId: o.rpId, userVerification: 'required', timeout: o.timeout,
      allowCredentials: o.allowCredentials.map((c) => ({ type: 'public-key', id: pkBuf(c.id) })),
    } });
    const res = await fetch('/api/passkey/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      id: cred.id, clientDataJSON: pkB64(cred.response.clientDataJSON),
      authenticatorData: pkB64(cred.response.authenticatorData), signature: pkB64(cred.response.signature),
    }) });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error);
    token = d.token;
    localStorage.setItem('absensi_admin_token', token);
    showApp();
  } catch (e) {
    err.textContent = pkPesan(e);
  } finally {
    pkSiapkanMasuk();
  }
});
pkSiapkanMasuk();

// ---------- Pengaturan: kelola perangkat ----------
function pkNamaPerangkat() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) { const m = ua.match(/Android[^;]*;\s*([^;)]+?)(?:\sBuild|\))/); return m && !/^K$/.test(m[1]) ? m[1].trim().slice(0, 40) : 'HP Android'; }
  if (/Mac OS X/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Laptop Windows';
  return 'Perangkat';
}
const pkTgl = (s) => s ? new Date(s).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }) : 'belum pernah';

async function pkKelola() {
  try {
    const r = await hubApi('/api/passkey');
    const rows = r.list.map((p) => '<div class="biz-record"><div><b>' + esc(p.nama) + '</b><div class="hint">Didaftarkan ' + esc(pkTgl(p.dibuat)) + ' · terakhir dipakai ' + esc(pkTgl(p.terakhir)) + '</div></div><button type="button" class="btn secondary small" data-pk-hapus="' + esc(p.id) + '">Hapus</button></div>').join('')
      || '<p class="hint">Belum ada perangkat terdaftar.</p>';
    const tombol = pkDidukung ? '<button type="button" class="btn" id="pkDaftarBtn">Daftarkan perangkat ini</button>'
      : '<p class="hint" style="color:var(--red)">Browser ini tidak mendukung sidik jari / Face ID. Buka lewat Chrome atau Safari terbaru di HP.</p>';
    hubOpen('Sidik jari / Face ID', '<p class="hint">Masuk ke Erly’s Hub tanpa mengetik password. Sidik jari tetap tersimpan di HP, tidak dikirim ke aplikasi. Password tetap bisa dipakai kapan saja.</p>' + rows + tombol, '', null);
    const d = document.getElementById('pkDaftarBtn');
    if (d) d.onclick = () => setTimeout(() => pkDaftar(r.mfa), 0);
    document.querySelectorAll('[data-pk-hapus]').forEach((b) => b.onclick = async () => {
      if (!confirm('Hapus perangkat ini? Perangkat tersebut tidak bisa lagi masuk pakai sidik jari.')) return;
      try { await hubApi('/api/passkey/' + encodeURIComponent(b.dataset.pkHapus) + '/hapus', { method: 'POST' }); pkKelola(); pkSiapkanMasuk(); } catch (e) { alert(e.message); }
    });
  } catch (e) { alert(e.message); }
}

function pkDaftar(mfa) {
  hubOpen('Daftarkan perangkat ini',
    '<p class="hint">Masukkan password admin untuk memastikan ini kamu.</p>'
    + '<div class="field"><label for="pkNama">Nama perangkat</label><input id="pkNama" maxlength="40" value="' + esc(pkNamaPerangkat()) + '"></div>'
    + '<div class="field"><label for="pkPw">Password admin</label><input id="pkPw" type="password" autocomplete="current-password"></div>'
    + (mfa ? '<div class="field"><label for="pkOtp">Kode autentikasi</label><input id="pkOtp" autocomplete="one-time-code" maxlength="16"></div>' : ''),
    'Lanjut', async () => {
      const r = await hubApi('/api/passkey/daftar/opsi', { method: 'POST', body: { nama: hubVal('pkNama'), password: hubVal('pkPw'), otp: hubVal('pkOtp') } });
      setTimeout(() => pkPindai(r.opsi), 0);
    });
}

function pkPindai(o) {
  hubOpen('Pindai sidik jari / Face ID', '<p>Ketuk tombol di bawah, lalu tempelkan jari atau arahkan wajah ke HP.</p><button type="button" class="btn" id="pkPindaiBtn" style="width:100%">Pindai sekarang</button><p class="hint" id="pkPindaiMsg" style="margin-top:10px"></p>', '', null);
  const btn = document.getElementById('pkPindaiBtn');
  btn.onclick = async () => {
    const msg = document.getElementById('pkPindaiMsg');
    btn.disabled = true;
    msg.textContent = '';
    try {
      const cred = await navigator.credentials.create({ publicKey: {
        ...o, challenge: pkBuf(o.challenge), user: { ...o.user, id: pkBuf(o.user.id) },
        excludeCredentials: o.excludeCredentials.map((c) => ({ type: 'public-key', id: pkBuf(c.id) })),
      } });
      await hubApi('/api/passkey/daftar', { method: 'POST', body: {
        id: cred.id, clientDataJSON: pkB64(cred.response.clientDataJSON), attestationObject: pkB64(cred.response.attestationObject),
      } });
      pkSiapkanMasuk();
      pkKelola();
    } catch (e) {
      msg.textContent = pkPesan(e) + (e && e.name === 'NotAllowedError' ? ' Kalau gagal terus, tutup lalu ulangi dari awal.' : '');
      msg.style.color = 'var(--red)';
      btn.disabled = false;
    }
  };
}

document.getElementById('securityPasskey').onclick = pkKelola;
