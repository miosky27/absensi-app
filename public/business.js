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
    const cards=[bizCard('Pendapatan tercatat',bizRp(f.income)),bizCard('Beban tercatat',bizRp(f.expense)),bizCard('Selisih pembukuan',bizRp(f.result),'Bukan laba final jika data belum lengkap'),bizCard('Saldo kas saat ini',bizRp(f.balance)),bizCard('Arus kas periode',bizRp(f.cashIn-f.cashOut)),bizCard('Piutang invoice saat ini',bizRp(r.total),r.count+' invoice terbuka')].join('');
    let posHtml='';
    if(p){
      const shopRows=p.shops.map(s=>'<div class="biz-record"><div><b>'+bizEsc(s.nama)+'</b><div class="hint">'+bizNum(s.receipts)+' struk · PO '+bizRp(s.po)+' · refund '+bizRp(s.refund)+'</div></div><b>'+bizRp(s.sales+s.po-s.refund)+'</b></div>').join('');
      const max=Math.max(1,...p.products.map(x=>x.grossItems));
      const productRows=p.products.slice(0,12).map(x=>'<div style="padding:10px 0"><div class="biz-record" style="border:0;padding:0"><div><b>'+bizEsc(x.nama)+'</b><div class="hint">'+bizNum(x.qty)+' unit · HPP estimasi '+(x.missingCostQty?'belum lengkap':bizRp(x.estimatedCost))+'</div></div><b>'+bizRp(x.grossItems)+'</b></div><div class="biz-bar"><i style="width:'+Math.max(0,Math.min(100,x.grossItems/max*100))+'%"></i></div></div>').join('');
      posHtml='<div class="card"><h3 class="card-title">POS · Penjualan dan operasional</h3><p class="hint">Angka kasir terpisah dari Keuangan: jangan dijumlahkan kembali dengan pendapatan tercatat.</p><div class="biz-grid">'+bizCard('Penjualan retail',bizRp(p.sales),bizNum(p.receipts)+' struk')+bizCard('Pembayaran PO',bizRp(p.poCash))+bizCard('Refund',bizRp(p.refund))+bizCard('Waste & retur (nilai HPP)',bizRp(p.wasteCost+p.returnCost))+bizCard('Produk aktif',bizNum(p.productCount))+bizCard('Posisi stok tercatat',bizNum(p.stockPositions))+'</div>'+(p.receipts===0?'<p class="hint">Tidak ada struk non-demo pada periode ini. Jika toko sebenarnya bertransaksi, periksa status sinkronisasi dari perangkat kasir.</p>':'')+'</div><div class="card"><h3 class="card-title">Performa cabang</h3>'+ (shopRows||bizEmpty('Belum ada data cabang.'))+'</div><div class="card"><h3 class="card-title">Produk terjual (retail)</h3><p class="hint">Nilai item bruto sebelum diskon/pajak; HPP estimasi memakai data produk saat ini jika tidak tersedia pada struk. Tidak mewakili laba bersih.</p>'+(productRows||bizEmpty('Belum ada penjualan produk.'))+'</div>';
    } else posHtml='<div class="card"><h3 class="card-title">Data POS</h3><p class="hint">'+bizEsc(d.posError||'POS terintegrasi belum diaktifkan pada lingkungan ini.')+'</p></div>';
    const link=(label,view)=>'<button class="btn secondary" data-pos-open="'+view+'">'+label+'</button>';
    const cash=f.accounts.filter(a=>a.saldo<0).map(a=>bizEsc(a.nama)+': '+bizRp(a.saldo)).join(' · ');
    paint('<div class="biz-stack"><div class="biz-grid">'+cards+'</div>'+(cash?'<div class="card"><b>Perlu rekonsiliasi akun</b><div class="hint">'+cash+'</div></div>':'')+(r.late?'<div class="card"><b>Piutang lewat jatuh tempo '+bizRp(r.late)+'</b> <button class="btn secondary small" data-goto="invoice">Tinjau invoice</button></div>':'')+(d.posEnabled?'<div class="card"><h3 class="card-title">Modul operasional</h3><div class="biz-links">'+link('Kasir','kasir')+link('Pesanan','pesanan')+link('Central Kitchen','dapur')+link('Stok & distribusi','stok')+link('Produk & HPP','produk')+link('Retur & waste','retur')+link('Promo','promo')+link('Laporan POS','laporan')+'</div></div>':'')+posHtml+'</div>');
  }catch(e){if(seq===BUSINESS.seq)paint('<div class="card">'+bizEsc(e.message)+'</div>')}
}
document.addEventListener('click',e=>{const el=e.target.closest('[data-pos-open]');if(el)location.assign('/pos/?hub=1&view='+encodeURIComponent(el.dataset.posOpen))});
fetch('/api/pos-status').then(r=>r.json()).then(d=>{if(d.enabled)document.querySelectorAll('[data-pos-open][hidden]').forEach(e=>e.hidden=false)}).catch(()=>{});
