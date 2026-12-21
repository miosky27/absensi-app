'use strict';
document.getElementById('securityProfile').onclick=bukaAdminProfil;
const mfaField=(label,id,type='password')=>'<div class="field"><label for="'+id+'">'+label+'</label><input type="'+type+'" id="'+id+'" autocomplete="'+(type==='password'?'current-password':'one-time-code')+'"></div>';
async function mfaManage(){
 try{
  const r=await hubApi('/api/security/mfa');
  if(r.enabled){
   hubOpen('Nonaktifkan MFA','<p class="hint">Masukkan password dan kode autentikasi atau pemulihan yang belum dipakai.</p>'+mfaField('Password','mfaPw')+mfaField('Kode','mfaOtp','text'),'Nonaktifkan',async()=>{await hubApi('/api/security/mfa',{method:'POST',body:{action:'disable',password:hubVal('mfaPw'),otp:hubVal('mfaOtp')}})},()=>{document.getElementById('securityStatus').textContent='MFA dinonaktifkan.'});
   return;
  }
  hubOpen('Aktifkan MFA','<p class="hint">Siapkan aplikasi authenticator. Kode hanya berlaku 30 detik.</p>'+mfaField('Password saat ini','mfaPw'),'Buat kunci',async()=>{
   const q=await hubApi('/api/security/mfa',{method:'POST',body:{action:'start',password:hubVal('mfaPw')}});
   // Open the next modal after the current one closes.
   setTimeout(()=>mfaConfirm(q.secret),0);
  });
 }catch(e){alert(e.message)}
}
function mfaConfirm(secret){
 hubOpen('Verifikasi authenticator','<p>Tambahkan akun berbasis waktu (TOTP) dengan nama Erly’s Hub dan kunci ini. Jangan bagikan kunci.</p><div class="card" style="overflow-wrap:anywhere;font-family:monospace;user-select:all">'+esc(secret)+'</div>'+mfaField('Password','mfaPw')+mfaField('Kode 6 digit','mfaOtp','text'),'Aktifkan',async()=>{
  const r=await hubApi('/api/security/mfa',{method:'POST',body:{action:'confirm',password:hubVal('mfaPw'),otp:hubVal('mfaOtp')}});
  document.getElementById('securityStatus').textContent='MFA aktif.';
  setTimeout(()=>hubOpen('Simpan kode pemulihan','<p>Kode hanya ditampilkan sekali, satu kode berlaku satu kali. Simpan secara privat.</p><pre style="white-space:pre-wrap;user-select:all">'+esc(r.recoveryCodes.join('\n'))+'</pre>','',null),0);
 });
}
document.getElementById('securityMfa').onclick=mfaManage;
document.getElementById('securityAudit').onclick=async()=>{
 try{const r=await hubApi('/api/security/audit');hubOpen('Riwayat aktivitas (200 terakhir)', '<p class="hint">Metadata permintaan mutasi dan login berhasil. Tidak menyimpan password, isi formulir, atau token.</p><div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Akun</th><th>Modul</th><th>Aksi</th><th>Status HTTP</th></tr></thead><tbody>'+r.entries.map(x=>'<tr><td>'+esc(new Date(x.at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'}))+'</td><td>'+esc(x.actor)+'</td><td>'+esc(x.module)+'</td><td>'+esc(x.method)+'</td><td>'+esc(x.status)+'</td></tr>').join('')+'</tbody></table></div>','',null)}catch(e){alert(e.message)}
};
document.getElementById('securityDelegates').onclick=async function openDelegates(){
 try{const d=await hubApi('/api/security/delegates');
 const rows=d.users.map(u=>'<div class="biz-record"><div><b>'+esc(u.name)+'</b><div class="hint">'+esc(u.email)+' · '+esc(u.role)+' · '+(u.enabled?'Aktif':'Nonaktif')+'</div></div><button type="button" class="btn secondary small" data-delegate="'+esc(u.id)+'">Kelola</button></div>').join('');
 hubOpen('Akun manajemen terbatas','<p class="hint">Akun ini hanya bisa membaca ringkasan sesuai peran; tidak bisa mengubah data, membuka data individual, atau memakai sesi Owner.</p>'+rows+'<button type="button" class="btn" id="delegateAdd">Tambah akun</button>','',null);
 const form=u=>{
  hubOpen(u?'Kelola akun':'Tambah akun','<div class="field"><label>Nama</label><input id="dName" value="'+esc(u?.name||'')+'"></div><div class="field"><label>Email</label><input id="dEmail" type="email" value="'+esc(u?.email||'')+'"></div><div class="field"><label>Peran</label><select id="dRole">'+d.roles.map(r=>'<option '+(r===u?.role?'selected':'')+'>'+esc(r)+'</option>').join('')+'</select></div>'+mfaField(u?'Password baru (opsional)':'Password baru (minimal 12 karakter)','dPw')+mfaField('Password Owner','dOwner')+mfaField('Kode MFA Owner (jika aktif)','dOtp','text')+(u?'<label><input type="checkbox" id="dDisable"> Nonaktifkan akun</label>':''),'Simpan',async()=>{await hubApi('/api/security/delegates',{method:'POST',body:{id:u?.id,action:document.getElementById('dDisable')?.checked?'disable':'save',name:hubVal('dName'),email:hubVal('dEmail'),role:hubVal('dRole'),password:hubVal('dPw'),ownerPassword:hubVal('dOwner'),otp:hubVal('dOtp')}})},openDelegates);
 };
 document.getElementById('delegateAdd').onclick=()=>form();
 document.querySelectorAll('[data-delegate]').forEach(b=>b.onclick=()=>form(d.users.find(u=>u.id===b.dataset.delegate)));
 }catch(e){alert(e.message)}
};
