// Customer workspace: the same master IDs are shared by invoices and POS receipts.
const CUSTOMER={data:null,selected:null,q:'',active:'all',seq:0};
const cEsc=x=>esc(String(x??''));
const cDate=x=>{if(!x)return '—';const d=new Date(x);return Number.isFinite(d.getTime())?d.toLocaleDateString('id-ID',{timeZone:'Asia/Jakarta',day:'numeric',month:'short',year:'numeric'}):'—'};
const cNum=x=>Number(x||0).toLocaleString('id-ID');
const cStat=(name,value)=>`<div class="card"><div class="hint">${cEsc(name)}</div><div class="biz-value">${cEsc(value)}</div></div>`;
async function loadCustomers(id=null){
 const seq=++CUSTOMER.seq;CUSTOMER.selected=id;
 const root=document.getElementById('customerBody');root.innerHTML='<div class="empty">Memuat pelanggan…</div>';
 try{
  const d=await hubApi('/api/customers'+(id?'/'+encodeURIComponent(id):''));if(seq!==CUSTOMER.seq)return;
  CUSTOMER.data=d;if(id)customerDetail(d);else customerList();
 }catch(e){if(seq===CUSTOMER.seq)root.innerHTML='<div class="card empty">'+cEsc(e.message)+' <button class="btn secondary" data-cust-act="reload">Coba lagi</button></div>'}
}
function customerList(){
 const root=document.getElementById('customerBody'),d=CUSTOMER.data;if(!d)return;
 root.innerHTML=`<div class="biz-grid" style="margin-bottom:12px">${cStat('Pelanggan aktif',cNum(d.customers.filter(x=>x.customer.aktif!==false).length))}${cStat('Total pelanggan',cNum(d.customers.length))}${cStat('Poin tercatat',cNum(d.customers.reduce((n,x)=>n+x.summary.points,0)))}</div>
 <div class="card"><div class="toolbar"><div class="field" style="flex:2"><label for="customerQ">Cari pelanggan</label><input id="customerQ" type="search" value="${cEsc(CUSTOMER.q)}" placeholder="Nama, kontak, HP, email"></div><div class="field"><label for="customerFilter">Status</label><select id="customerFilter"><option value="all">Semua</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option></select></div></div>
 <div id="customerRows"></div></div><p class="hint">1 poin per ${keuRp(d.pointValue)} pada setiap nota lunas. Tukar minimal ${cNum(d.minRedeem)} poin (Rp10/poin) sebagai potongan harga di POS, tanpa diskon atau promo.</p>`;
 document.getElementById('customerFilter').value=CUSTOMER.active;
 document.getElementById('customerQ').oninput=e=>{CUSTOMER.q=e.target.value;customerRows()};
 document.getElementById('customerFilter').onchange=e=>{CUSTOMER.active=e.target.value;customerRows()};
 customerRows();
}
function customerRows(){
 const q=CUSTOMER.q.trim().toLowerCase(),d=CUSTOMER.data;
 const list=d.customers.filter(({customer:p})=>(CUSTOMER.active==='all'||(CUSTOMER.active==='active')===(p.aktif!==false))&&(!q||[p.nama,p.kontak,p.telp,p.email].some(x=>String(x||'').toLowerCase().includes(q)))).sort((a,b)=>a.customer.nama.localeCompare(b.customer.nama,'id'));
 const rows=list.map(({customer:p,summary:s})=>`<tr><td class="strong">${cEsc(p.nama)} ${p.aktif===false?'<span class="badge muted">Nonaktif</span>':''}</td><td>${cEsc(p.telp||p.kontak||'—')}</td><td>${cDate(p.dibuat)}</td><td class="num">${keuRp(s.paid)}</td><td class="num">${cNum(s.points)}</td><td class="num"><button class="btn secondary small" data-cust-act="detail" data-id="${cEsc(p.id)}">Detail</button></td>
 <td class="m-card"><div class="rcard"><div class="rcard-top"><b>${cEsc(p.nama)}</b><b>${cNum(s.points)} poin</b></div><div class="rcard-line">${cEsc(p.telp||p.kontak||'—')} · Terdaftar ${cDate(p.dibuat)}${p.aktif===false?' · Nonaktif':''}</div><div class="rcard-line">Belanja diterima ${keuRp(s.paid)}</div><div class="rcard-actions"><button class="btn secondary" data-cust-act="detail" data-id="${cEsc(p.id)}">Detail</button></div></div></td></tr>`).join('');
 document.getElementById('customerRows').innerHTML=`<div class="table-wrap"><table class="rtable"><thead><tr><th>Nama</th><th>Kontak</th><th>Terdaftar</th><th class="num">Belanja dibayar</th><th class="num">Poin</th><th></th></tr></thead><tbody>${rows||'<tr><td colspan="6" class="muted">Tidak ada pelanggan.</td><td class="m-card muted">Tidak ada pelanggan.</td></tr>'}</tbody></table></div>`;
}
function customerDetail(d){
 const p=d.customer,s=d.summary,kind={retail:'Penjualan langsung',order:'Pesanan (PO)',invoice:'Invoice'};
 const field=(label,value)=>`<div class="detail-row"><span>${cEsc(label)}</span><b style="overflow-wrap:anywhere;text-align:right">${cEsc(value||'—')}</b></div>`;
 const history=d.history.map(h=>`<details class="card" style="margin:8px 0"><summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap"><span><b>${cEsc(h.number||'—')}</b><span class="hint" style="display:block">${cEsc(kind[h.kind])} · ${cDate(h.at)}${h.location?' · '+cEsc(h.location):''}</span><span class="hint">${cEsc(h.status)}</span></span><span style="text-align:right"><b>${keuRp(h.total)}</b><span class="hint" style="display:block">${cNum(h.points)} poin diperoleh${h.pointsUsed?' · −'+cNum(h.pointsUsed)+' ditukar':''}${h.due?' · Sisa '+keuRp(h.due):''}</span></span></summary><div style="margin-top:12px">${h.items.map(i=>field((i.qty||0)+' × '+i.name,i.price!=null?keuRp(i.price):'—')).join('')}${h.pointsUsed?field('Potongan penukaran poin',keuRp(h.pointDiscount)):''}${field('Dibayar',keuRp(h.paid))}${h.refund?field('Refund',keuRp(h.refund)):''}${field('Sisa tagihan',keuRp(h.due))}</div></details>`).join('');
 document.getElementById('customerBody').innerHTML=`<div class="toolbar" style="margin-bottom:12px"><button class="btn secondary" data-cust-act="back">← Semua pelanggan</button><button class="btn secondary" data-cust-act="edit" data-id="${cEsc(p.id)}">Ubah profil</button><button class="btn secondary" data-cust-act="toggle" data-id="${cEsc(p.id)}">${p.aktif===false?'Aktifkan':'Nonaktifkan'}</button></div>
 <div class="card" style="margin-bottom:12px"><div class="card-head"><h3 class="card-title">${cEsc(p.nama)}</h3><span class="badge ${p.aktif===false?'muted':'hadir'}">${p.aktif===false?'Nonaktif':'Aktif'}</span></div>
 ${field('Jenis',p.jenis==='korporat'?'Korporat / instansi':'Perorangan')}${field('Nama kontak',p.kontak)}${field('No. HP / WhatsApp',p.telp)}${field('Email',p.email)}${field('Alamat',p.alamat)}${field('Awal terdaftar',cDate(p.dibuat))}${field('Terakhir belanja',cDate(s.last))}${field('Catatan',p.catatan)}</div>
 <div class="biz-grid" style="margin-bottom:12px">${cStat('Belanja dibayar (neto)',keuRp(s.paid))}${cStat('Sisa tagihan',keuRp(s.due))}${cStat('Jumlah transaksi',cNum(s.count))}${cStat('Saldo poin',cNum(s.points))}${cStat('Poin diperoleh',cNum(s.pointsEarned))}${cStat('Poin ditukar',cNum(s.pointsUsed))}${cStat('Nilai saldo poin',keuRp(Math.max(0,s.points)*d.redeemValue))}</div>
 <div class="card"><h3 class="card-title">Riwayat belanja</h3><p class="hint">1 poin per ${keuRp(d.pointValue)} per transaksi lunas; pesanan POS harus selesai. Refund yang terkait nota mengurangi poin. Penukaran minimal ${cNum(d.minRedeem)} poin, Rp10/poin dan tidak dapat digabung dengan diskon atau promo. Pembatalan PO mengembalikan poin yang dipakai; refund mengurangi perolehan poin.</p>${!d.posAvailable?'<p class="hint">Data POS belum tersedia; hanya invoice yang ditampilkan.</p>':''}${d.unmatchedRefunds?'<p class="hint">Ada retur POS yang belum memiliki referensi nota yang dapat dicocokkan. Retur tersebut belum masuk perhitungan pelanggan.</p>':''}${history||'<div class="empty">Belum ada transaksi yang terhubung ke pelanggan ini.</div>'}</div>`;
}
function customerEdit(p=null){
 const id=p?.id;hubOpen(id?'Ubah pelanggan':'Tambah pelanggan',invPelangganFields(p,'mc')+
 `<div class="toolbar"><div class="field"><label for="mcKontak">Nama kontak</label><input id="mcKontak" value="${cEsc(p?.kontak)}"></div><div class="field"><label for="mcEmail">Email</label><input id="mcEmail" type="email" value="${cEsc(p?.email)}"></div></div><div class="field"><label for="mcAlamat">Alamat</label><textarea id="mcAlamat" rows="2">${cEsc(p?.alamat)}</textarea></div><div class="field"><label for="mcCatatan">Catatan</label><textarea id="mcCatatan" rows="2">${cEsc(p?.catatan)}</textarea></div>`,
 'Simpan',async()=>{const r=await hubApi('/api/customers',{method:'POST',body:{id,nama:hubVal('mcNama'),jenis:hubVal('mcJenis'),telp:hubVal('mcTelp'),kontak:hubVal('mcKontak'),email:hubVal('mcEmail'),alamat:hubVal('mcAlamat'),catatan:hubVal('mcCatatan')}});CUSTOMER.selected=r.pelanggan.id;},()=>loadCustomers(CUSTOMER.selected));
}
document.getElementById('page-pelanggan').addEventListener('click',async e=>{
 const b=e.target.closest('[data-cust-act]');if(!b)return;const a=b.dataset.custAct,id=b.dataset.id;
 if(a==='add')return customerEdit();if(a==='edit')return customerEdit(CUSTOMER.data.customer);
 if(a==='detail')return loadCustomers(id);if(a==='back')return loadCustomers();if(a==='reload')return loadCustomers(CUSTOMER.selected);
 if(a==='toggle'){if(!confirm(CUSTOMER.data.customer.aktif===false?'Aktifkan pelanggan ini?':'Nonaktifkan pelanggan? Riwayat dan poin tetap tersimpan.'))return;
  try{await hubApi('/api/customers/'+encodeURIComponent(id)+'/aktif',{method:'POST',body:{aktif:CUSTOMER.data.customer.aktif===false}});await loadCustomers(id)}catch(e){alert(e.message)}
 }
});
