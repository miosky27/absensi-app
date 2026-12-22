let BUSINESS={from:'',to:'',seq:0};
const bizEsc=x=>esc(String(x??''));
const bizRp=x=>keuRp(Number(x)||0);
const bizNum=x=>Number(x||0).toLocaleString('id-ID');
const bizCard=(label,value,note='')=>'<div class="card"><div class="hint">'+bizEsc(label)+'</div><div class="biz-value">'+bizEsc(value)+'</div>'+(note?'<div class="hint">'+bizEsc(note)+'</div>':'')+'</div>';
const bizEmpty=x=>'<div class="empty">'+bizEsc(x)+'</div>';
function bizToday(){const p=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());return ['year','month','day'].map(k=>p.find(x=>x.type===k).value).join('-')}
async function loadBusinessDashboard(){
  const seq=++BUSINESS.seq,el=document.getElementById('businessBody');if(!BUSINESS.to){BUSINESS.to=bizToday();BUSINESS.from=BUSINESS.to.slice(0,7)+'-01'}
  const controls='<div class="card biz-filter"><div class="field"><label for="bizFrom">Dari</label><input type="date" id="bizFrom" value="'+bizEsc(BUSINESS.from)+'"></div><div class="field"><label for="bizTo">Sampai</label><input type="date" id="bizTo" value="'+bizEsc(BUSINESS.to)+'"></div><button class="btn" id="bizApply">Terapkan</button></div>';
  const paint=html=>{el.innerHTML=controls+html;document.getElementById('bizApply').onclick=()=>{BUSINESS.from=document.getElementById('bizFrom').value;BUSINESS.to=document.getElementById('bizTo').value;loadBusinessDashboard()}};
  paint(bizEmpty('Memuat dashboard…'));
  try{
    const d=await hubApi('/api/business?from='+encodeURIComponent(BUSINESS.from)+'&to='+encodeURIComponent(BUSINESS.to));if(seq!==BUSINESS.seq)return;
    const f=d.finance,r=d.receivables,p=d.pos;
    const reconcile=d.reconciliation?'<div class="card"><h3 class="card-title">Rekonsiliasi POS ke keuangan</h3><div class="biz-grid">'+bizCard('Hari belum dicatat',bizNum(d.reconciliation.unposted))+bizCard('Hari perlu koreksi',bizNum(d.reconciliation.conflicts))+bizCard('Hari sudah sesuai',bizNum(d.reconciliation.posted))+'</div><button class="btn secondary" data-goto="penjualan">Tinjau & catat penjualan</button></div>':'';
    const targetProgress=d.target>0?Math.round(f.income/d.target*100):null;
    const goal='<div class="card"><div class="card-head"><h3 class="card-title">Target pendapatan tercatat</h3><button type="button" class="btn secondary small" id="bizTarget">Atur target</button></div>'+ (targetProgress===null?bizEmpty('Target periode belum ditetapkan.'): '<div class="biz-record"><b>'+bizRp(f.income)+' / '+bizRp(d.target)+'</b><b>'+targetProgress+'%</b></div><div class="biz-bar"><i style="width:'+Math.max(0,Math.min(100,targetProgress))+'%"></i></div>')+'</div>';
    const cards=[bizCard('Pendapatan tercatat',bizRp(f.income)),bizCard('Beban tercatat',bizRp(f.expense)),bizCard('Selisih pembukuan',bizRp(f.result),'Bukan laba final jika data belum lengkap'),bizCard('Saldo kas saat ini',bizRp(f.balance)),bizCard('Arus kas periode',bizRp(f.cashIn-f.cashOut)),bizCard('Piutang invoice saat ini',bizRp(r.total),r.count+' invoice terbuka'),bizCard('Beban gaji tercatat',bizRp(f.labor||0))].join('');
    const q=d.dataQuality||{},warnings=[];
    if(!q.bookStart)warnings.push('Tanggal mulai pembukuan belum ditetapkan.');
    if(q.zeroExpenses)warnings.push('Pendapatan ada, tetapi beban tercatat nol. Tinjau sebelum menafsirkan laba.');
    if(q.unpostedPayroll)warnings.push(q.unpostedPayroll+' periode gaji terkunci belum dicatat ('+bizRp(q.unpostedPayrollAmount)+').');
    if(q.unpostedKasbon)warnings.push(q.unpostedKasbon+' kasbon disetujui belum dicatat.');
    if(d.reconciliation?.unposted||d.reconciliation?.conflicts)warnings.push('Ada hari penjualan belum direkonsiliasi atau berbeda.');
    const quality=warnings.length?'<div class="card"><h3 class="card-title">Kelengkapan pembukuan</h3><ul>'+warnings.map(w=>'<li>'+bizEsc(w)+'</li>').join('')+'</ul><button class="btn secondary" data-goto="keuangan">Tinjau keuangan</button></div>':'';
    const expenses='<div class="card"><h3 class="card-title">Rincian beban tercatat</h3>'+((f.expenseCategories||[]).map(x=>'<div class="biz-record"><b>'+bizEsc(x.kategori)+'</b><b>'+bizRp(x.total)+'</b></div>').join('')||bizEmpty('Belum ada beban tercatat.'))+'</div>';
    let posHtml='';
    if(p){
      const shopRows=p.shops.map(s=>'<div class="biz-record"><div><b>'+bizEsc(s.nama)+'</b><div class="hint">'+bizNum(s.receipts)+' struk · PO '+bizRp(s.po)+' · refund '+bizRp(s.refund)+'</div><div class="hint">'+(s.missingCostQty?'HPP belum lengkap':s.grossItems?'Selisih bruto retail sebelum diskon/pajak: '+bizRp(s.grossItems-s.estimatedCost):'Belum ada item retail')+'</div></div><b>'+bizRp(s.sales+s.po-s.refund)+'</b></div>').join('');
      const max=Math.max(1,...p.products.map(x=>x.grossItems));
      const productRows=p.products.slice(0,12).map(x=>'<div style="padding:10px 0"><div class="biz-record" style="border:0;padding:0"><div><b>'+bizEsc(x.nama)+'</b><div class="hint">'+bizNum(x.qty)+' unit · HPP estimasi '+(x.missingCostQty?'belum lengkap':bizRp(x.estimatedCost))+'</div><div class="hint">'+(x.missingCostQty?'Margin belum dapat dihitung':'Selisih bruto estimasi: '+bizRp(x.grossItems-x.estimatedCost))+'</div></div><b>'+bizRp(x.grossItems)+'</b></div><div class="biz-bar"><i style="width:'+Math.max(0,Math.min(100,x.grossItems/max*100))+'%"></i></div></div>').join('');
      posHtml='<div class="card"><h3 class="card-title">POS · Penjualan dan operasional</h3><p class="hint">Angka kasir terpisah dari Keuangan: jangan dijumlahkan kembali dengan pendapatan tercatat.</p><div class="biz-grid">'+bizCard('Penjualan retail',bizRp(p.sales),bizNum(p.receipts)+' struk')+bizCard('Pembayaran PO',bizRp(p.poCash))+bizCard('Refund',bizRp(p.refund))+bizCard('Waste & retur (nilai HPP)',bizRp(p.wasteCost+p.returnCost))+bizCard('Produk aktif',bizNum(p.productCount))+bizCard('Posisi stok tercatat',bizNum(p.stockPositions))+'</div>'+(p.receipts===0?'<p class="hint">Tidak ada struk non-demo pada periode ini. Jika toko sebenarnya bertransaksi, periksa status sinkronisasi dari perangkat kasir.</p>':'')+'</div><div class="card"><h3 class="card-title">Performa cabang</h3>'+ (shopRows||bizEmpty('Belum ada data cabang.'))+'</div><div class="card"><h3 class="card-title">Produk terjual (retail)</h3><p class="hint">Nilai item bruto sebelum diskon/pajak; HPP estimasi memakai data produk saat ini jika tidak tersedia pada struk. Tidak mewakili laba bersih.</p>'+(productRows||bizEmpty('Belum ada penjualan produk.'))+'</div><div class="card"><h3 class="card-title">Waste &amp; retur per produk</h3>'+((p.losses||[]).map(x=>'<div class="biz-record"><div><b>'+bizEsc(x.name)+'</b><div class="hint">Waste '+bizNum(x.wasteQty)+' · Retur '+bizNum(x.returnQty)+'</div></div><b>'+(x.returnCostUnknown?'Nilai retur belum teralokasi':bizRp(x.wasteCost+x.returnCost))+'</b></div>').join('')||bizEmpty('Belum ada catatan per produk.'))+'</div>';
    } else posHtml='<div class="card"><h3 class="card-title">Data POS</h3><p class="hint">'+bizEsc(d.posError||'POS terintegrasi belum diaktifkan pada lingkungan ini.')+'</p></div>';
    const cash=f.accounts.filter(a=>a.saldo<0).map(a=>bizEsc(a.nama)+': '+bizRp(a.saldo)).join(' · ');
    paint('<div class="biz-stack"><div class="biz-grid">'+cards+'</div>'+goal+quality+expenses+(cash?'<div class="card"><b>Perlu rekonsiliasi akun</b><div class="hint">'+cash+'</div><button class="btn secondary" data-goto="keuangan">Tinjau saldo dan transaksi</button></div>':'')+(r.late?'<div class="card"><b>Piutang lewat jatuh tempo '+bizRp(r.late)+'</b> <button class="btn secondary small" data-goto="invoice">Tinjau invoice</button></div>':'')+reconcile+posHtml+'</div>');
    document.getElementById('bizTarget').onclick=()=>hubOpen('Target pendapatan', '<p class="hint">Periode '+bizEsc(d.from)+' – '+bizEsc(d.to)+'; target dibandingkan terhadap pendapatan yang sudah tercatat di Keuangan.</p><div class="field"><label>Target (Rp)</label><input type="number" min="0" step="1" inputmode="numeric" id="bizGoal" value="'+(d.target??'')+'"></div>', 'Simpan',async()=>{const amount=Number(hubVal('bizGoal'));await hubApi('/api/business/target',{method:'POST',body:{from:d.from,to:d.to,amount}})},loadBusinessDashboard);
  }catch(e){if(seq===BUSINESS.seq)paint('<div class="card">'+bizEsc(e.message)+'</div>')}
}
document.addEventListener('click',e=>{if(e.target.closest('#bizPeople')){openPeopleMaster();return}if(e.target.closest('#bizRecipeLinks,[data-recipe-links]')){openRecipeMaster();return}});
fetch('/api/pos-status').then(r=>r.json()).then(d=>{if(d.enabled)document.querySelectorAll('[data-pos-open][hidden],[data-pos-native][hidden],[data-pos-dependent][hidden]').forEach(e=>e.hidden=false)}).catch(()=>{});

async function openRecipeMaster(){
  try{
    const m=await hubApi('/api/business/recipe-links');
    const option=(id,label)=>'<option value="'+bizEsc(id)+'">'+bizEsc(label)+'</option>';
    const recipes=m.recipes.filter(r=>r.active&&r.cost>0&&!m.links.some(l=>l.recipeId===r.id));
    const opts=recipes.map(r=>option(r.id,r.name+' · '+bizRp(r.cost))).join('');
    const products=m.products.filter(p=>p.active&&p.source==='sendiri'&&!m.links.some(l=>l.productId===p.id));
    const rows=m.links.map(l=>{
      const p=m.products.find(x=>x.id===l.productId),r=m.recipes.find(x=>x.id===l.recipeId),c=m.costs[l.productId];
      return '<div class="biz-record"><div><b>'+bizEsc(p?.name||l.productId)+'</b><div class="hint">'+bizEsc(r?.name||'Resep tidak ditemukan')+' · '+(c?.cost?bizRp(c.cost):'HPP belum valid')+'</div></div><button class="btn secondary small" data-recipe-unlink="'+bizEsc(l.productId)+'">Lepas</button></div>';
    }).join('');
    hubOpen('Hubungkan resep ke produk','<p class="hint">Tambahkan produk melalui Persediaan → Master produk jadi. Pilih resep dan produk yang sudah ada. HPP mengikuti perubahan resep; harga jual tidak berubah otomatis.</p><div class="card"><h3 class="card-title">Produk yang sudah terhubung</h3>'+(rows||bizEmpty('Belum ada hubungan resep.'))+'</div><div class="field"><label for="bizRecipe">Resep aktif</label><select id="bizRecipe"><option value="">Pilih resep</option>'+opts+'</select></div><div class="field"><label for="bizSku">Produk jadi</label><select id="bizSku"><option value="">Pilih produk</option>'+products.map(p=>option(p.id,p.name+' · '+bizRp(p.price))).join('')+'</select></div>'+(!recipes.length?'<p class="hint">Buat resep aktif dengan HPP positif di menu HPP terlebih dahulu.</p>':'')+(!products.length?'<p class="hint">Tidak ada produk aktif produksi sendiri yang belum terhubung. Kelola master produk di Persediaan.</p>':''),'Simpan hubungan',recipes.length&&products.length?async()=>{
      const recipeId=hubVal('bizRecipe'),productId=hubVal('bizSku');
      if(!recipeId||!productId)throw Error('Pilih resep dan produk terlebih dahulu.');
      await hubApi('/api/business/recipe-links',{method:'POST',body:{productId,recipeId}});
    }:null,openRecipeMaster);
    document.querySelectorAll('[data-recipe-unlink]').forEach(b=>b.onclick=async()=>{
      if(!confirm('Lepas hubungan resep? HPP POS akan kembali memakai angka manual; struk lama tetap tersimpan.'))return;
      b.disabled=true;try{await hubApi('/api/business/recipe-links',{method:'POST',body:{productId:b.dataset.recipeUnlink,recipeId:null}});await openRecipeMaster()}catch(e){document.getElementById('hubModalMsg').textContent=e.message;b.disabled=false}
    });
  }catch(e){alert(e.message)}
}

async function openPeopleMaster(tab='outlet'){
  try{
    const m=await hubApi('/api/business/people'),opt=(v,n)=>'<option value="'+bizEsc(v)+'">'+bizEsc(n)+'</option>';
    const locations=m.locations.filter(l=>!m.outlets.some(o=>o.hubLocation===l.name)&&!/^(central kitchen( kue basah)?|dapur pusat( kue basah)?|dapur kue basah)$/i.test(l.name.trim()));
    const outlets=m.outlets.filter(o=>o.hubLocation);
    const outRows=m.outlets.map(o=>'<div class="biz-record"><div><b>'+bizEsc(o.n)+'</b><div class="hint">'+bizEsc(o.hubLocation?'Terhubung':'Belum terhubung')+'</div></div>'+(o.hubLocation?'<button type="button" class="btn secondary" data-stock-policy="'+bizEsc(o.id)+'" data-enabled="'+(o.allowNegativeStock===true?'1':'0')+'">Stok minus: '+(o.allowNegativeStock===true?'Aktif':'Nonaktif')+'</button>':'')+'</div>').join('');
    const users=m.accounts.map(a=>'<div class="biz-record"><div><b>'+bizEsc(a.name)+'</b><div class="hint">'+bizEsc(a.role)+' · '+bizEsc(m.outlets.find(o=>o.id===a.out)?.n||a.kk||'')+'</div></div><span class="hint">'+(a.hubPhone?(a.enabled?'Aktif':'Nonaktif di HR'):'Belum terkait HR')+'</span></div>').join('');
    const locFields='<div class="field"><label for="bizLoc">Lokasi Hub (absensi)</label><select id="bizLoc"><option value="">Pilih lokasi</option>'+locations.map(x=>opt(x.name,x.name)).join('')+'</select></div><div class="field"><label for="bizOut">Outlet POS</label><select id="bizOut"><option value="">Buat outlet baru</option>'+m.outlets.filter(o=>!o.hubLocation).map(o=>opt(o.id,o.n)).join('')+'</select></div>';
    const employeeFields='<div class="field"><label for="bizEmp">Karyawan aktif di HR</label><select id="bizEmp"><option value="">Pilih karyawan</option>'+m.employees.map(e=>opt(e.phone,e.name+' · '+(e.position||'')+' '+(e.location||''))).join('')+'</select></div><div class="field"><label for="bizRole">Hak akses</label><select id="bizRole">'+['Kasir','SPV','Produksi','Gudang'].map(x=>opt(x,x)).join('')+'</select></div><div class="field" id="bizOutField"><label for="bizEmpOut">Outlet</label><select id="bizEmpOut"><option value="">Pilih outlet</option>'+outlets.map(o=>opt(o.id,o.n)).join('')+'</select></div><div class="field" id="bizKitField" hidden><label for="bizEmpKit">Dapur</label><select id="bizEmpKit">'+opt('KB','Kue basah')+opt('RT','Roti & cake')+'</select></div><div class="field"><label for="bizEmpPw">Password POS (minimal 8 karakter, kosong jika akun lama)</label><input type="password" id="bizEmpPw" autocomplete="new-password"></div>';
    const toggle='<div class="biz-links"><button class="btn '+(tab==='outlet'?'':'secondary')+'" id="bizTabOutlet">Outlet</button><button class="btn '+(tab==='employee'?'':'secondary')+'" id="bizTabEmployee">Karyawan</button></div>';
    const centralButton=m.outlets.some(o=>o.stockKitchen==='KB')?'<p class="hint">Central Kitchen aktif. Stok jual KB langsung memakai stok produk jadi dapur.</p>':'<div class="card" style="margin:8px 0"><b>Central Kitchen Kue Basah</b><p class="hint">Aktifkan lokasi penjualan langsung dan pesanan memakai stok produk jadi dapur, tanpa pengiriman internal.</p><button class="btn secondary" type="button" id="bizActivateCK">Aktifkan POS Central Kitchen</button></div>';
    const html=toggle+(tab==='outlet'?centralButton+'<p class="hint">Pilih hanya lokasi yang benar-benar menjual produk. Identitas outlet lama dipertahankan saat nama absensi dihubungkan.</p><p class="hint">Stok minus mengizinkan penjualan meskipun stok sistem kurang. Koreksi stok di Persediaan. Tidak berlaku untuk pengiriman atau waste.</p><div class="card">'+(outRows||bizEmpty('Belum ada outlet'))+'</div>'+locFields+(!locations.length?'<p class="hint">Tambahkan lokasi pada Pengaturan Hub terlebih dahulu.</p>':''):'<p class="hint">Karyawan diambil dari HR. Pilih hak akses dan lokasi secara eksplisit. Akun POS dinonaktifkan otomatis ketika karyawan nonaktif di HR. Password POS terpisah dari absensi.</p><div class="card">'+(users||bizEmpty('Belum ada akun POS karyawan'))+'</div>'+employeeFields);
    hubOpen('Master outlet & karyawan',html,'Simpan',tab==='outlet'&&!locations.length||tab==='employee'&&!m.employees.length?null:async()=>{
      const body=tab==='outlet'?{action:'outlet',location:hubVal('bizLoc'),outletId:hubVal('bizOut')}:{action:'employee',phone:hubVal('bizEmp'),role:hubVal('bizRole'),outlet:hubVal('bizEmpOut'),kitchen:hubVal('bizEmpKit'),password:hubVal('bizEmpPw')};
      await hubApi('/api/business/people',{method:'POST',body});
    },()=>openPeopleMaster(tab));
    if(tab==='outlet')document.querySelectorAll('[data-stock-policy]').forEach(b=>b.onclick=async()=>{const enabled=b.dataset.enabled!=='1';if(enabled&&!confirm('Izinkan penjualan saat stok sistem kurang di lokasi ini? Stok bisa menjadi minus dan wajib dikoreksi.'))return;b.disabled=true;try{await hubApi('/api/business/people',{method:'POST',body:{action:'stock-policy',outletId:b.dataset.stockPolicy,enabled}});await openPeopleMaster('outlet')}catch(e){alert(e.message);b.disabled=false}});
    const ckBtn=document.getElementById('bizActivateCK');if(ckBtn)ckBtn.onclick=async()=>{ckBtn.disabled=true;try{await hubApi('/api/business/people',{method:'POST',body:{action:'central-kitchen'}});await openPeopleMaster('outlet');}catch(e){alert(e.message);ckBtn.disabled=false;}};
    document.getElementById('bizTabOutlet').onclick=()=>openPeopleMaster('outlet');document.getElementById('bizTabEmployee').onclick=()=>openPeopleMaster('employee');
    if(tab==='employee')document.getElementById('bizRole').onchange=e=>{const k=['Produksi','Gudang'].includes(e.target.value);document.getElementById('bizKitField').hidden=!k;document.getElementById('bizOutField').hidden=k};
  }catch(e){alert(e.message)}
}

async function loadBusinessSummary(){
 const el=document.getElementById('dashBusinessSummary');if(!el)return;
 try{const to=bizToday(),from=to.slice(0,7)+'-01',d=await hubApi('/api/business?from='+from+'&to='+to);const f=d.finance;el.innerHTML=[bizCard('Pendapatan tercatat',bizRp(f.income)),bizCard('Beban tercatat',bizRp(f.expense)),bizCard('Saldo kas',bizRp(f.balance)),bizCard('Piutang saat ini',bizRp(d.receivables.total)),bizCard('Selisih pembukuan',bizRp(f.result),'Belum tentu laba final'),bizCard('Rekonsiliasi POS',d.reconciliation?bizNum(d.reconciliation.unposted+d.reconciliation.conflicts)+' hari':'Tidak tersedia','Perlu ditinjau')].join('');}catch(e){el.textContent='Ringkasan bisnis belum tersedia: '+e.message;}
}

if(document.getElementById('appArea').style.display!=='none')loadBusinessSummary();
