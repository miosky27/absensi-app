// One embedded operational workspace, with the admin shell and navigation kept intact.
const HUB_POS_ROUTES=Object.freeze({
 'operasi:production':'produksi',dapur:'produksi','operasi:inventory':'persediaan','operasi:raw':'persediaan','operasi:finished':'persediaan',stok:'persediaan',retur:'persediaan',
 'operasi:distribution':'distribusi',operasi:'distribusi',kasir:'penjualan',produk:'persediaan',promo:'penjualan',laporan:'penjualan',
 pesanan:'invoice',wa:'invoice',setelan:'setting'
});
const HUB_POS_DEFAULT={produksi:'operasi:production',persediaan:'operasi:raw',distribusi:'operasi:distribution'};
let hubPosPage='dashboard',hubPosRoute='',hubPosReady=false;
const hubPosFrame=document.getElementById('hubPosFrame'),hubPosWorkspace=document.getElementById('hubPosWorkspace'),hubPosLoading=document.getElementById('hubPosLoading');
function setNativeVisibility(page,embedded){
 const master=document.getElementById('inventoryMasterBody');if(master)master.hidden=true;
 for(const id of ['pjBody','invBody','invTabs','hubNativeSettings']){
   const el=document.getElementById(id); if(el)el.hidden=embedded&&(id==='pjBody'?page==='penjualan':id==='hubNativeSettings'?page==='setting':page==='invoice');
 }
 for(const p of ['penjualan','invoice','setting']){const actions=document.querySelector('#page-'+p+' .page-head-actions');if(actions)actions.hidden=embedded&&page===p;}
 document.querySelectorAll('[data-pos-native]').forEach(el=>el.setAttribute('aria-pressed',String(!embedded&&el.dataset.posNative===page)));
 document.querySelectorAll('[data-pos-open]').forEach(el=>el.setAttribute('aria-pressed',String(embedded&&el.dataset.posOpen===hubPosRoute)));
}
function displayHubPos(route){
 if(!Object.hasOwn(HUB_POS_ROUTES,route))return;
 hubPosRoute=route;setNativeVisibility(hubPosPage,true);hubPosWorkspace.hidden=false;
 const [view,scope='']=route.split(':');
 if(!hubPosFrame.hasAttribute('src')){
   hubPosReady=false;hubPosLoading.hidden=false;hubPosLoading.textContent='Memuat modul…';hubPosFrame.hidden=true;
   hubPosFrame.src='/pos/?hub=1&embed=1&view='+encodeURIComponent(view)+'&scope='+encodeURIComponent(scope);
 }else if(hubPosReady){
   hubPosFrame.hidden=false;hubPosLoading.hidden=true;
   hubPosFrame.contentWindow.postMessage({type:'erlys-hub:view',view,scope},location.origin);
 }
}
function hubPosPageChanged(page){
 hubPosPage=page;hubPosRoute='';hubPosWorkspace.hidden=true;setNativeVisibility(page,false);
 if(HUB_POS_DEFAULT[page])displayHubPos(HUB_POS_DEFAULT[page]);
}
function resetHubPos(){hubPosFrame.removeAttribute('src');hubPosFrame.hidden=true;hubPosReady=false;hubPosRoute='';hubPosWorkspace.hidden=true;setNativeVisibility(hubPosPage,false);}
window.addEventListener('message',e=>{
 if(e.origin!==location.origin||e.source!==hubPosFrame.contentWindow||!e.data)return;
 if(e.data.type==='erlys-hub:ready'){
  hubPosReady=true;hubPosLoading.hidden=true;hubPosFrame.hidden=!hubPosRoute;
  if(hubPosRoute)displayHubPos(hubPosRoute);
 }else if(e.data.type==='erlys-hub:navigate'&&Object.hasOwn(HUB_POS_ROUTES,e.data.view)){
  const route=e.data.view;if(hubPosPage!==HUB_POS_ROUTES[route])goPage(HUB_POS_ROUTES[route]);displayHubPos(route);
 }else if(e.data.type==='erlys-hub:expired'){
  hubPosReady=false;hubPosLoading.hidden=false;hubPosLoading.textContent='Sesi operasional berakhir. Masuk kembali melalui Manajemen.';hubPosFrame.hidden=true;
 }else if(e.data.type==='erlys-hub:error'){
  hubPosLoading.hidden=false;hubPosLoading.textContent='Modul belum dapat dimuat. Muat ulang halaman untuk mencoba lagi.';hubPosFrame.hidden=true;
 }
});
document.addEventListener('click',e=>{
 const native=e.target.closest('[data-pos-native]');if(native){
  if(native.dataset.posNative==='master-bahan'){
   if(hubPosPage!=='persediaan')goPage('persediaan');
   hubPosRoute='';hubPosWorkspace.hidden=true;setNativeVisibility('persediaan',false);
   document.getElementById('inventoryMasterBody').hidden=false;
   document.querySelectorAll('[data-pos-native="master-bahan"]').forEach(el=>el.setAttribute('aria-pressed','true'));
   loadHpp();return;
  }
  goPage(native.dataset.posNative);return;
 }
 const el=e.target.closest('[data-pos-open]');if(!el)return;
 const route=el.dataset.posOpen,page=HUB_POS_ROUTES[route];if(!page)return;
 if(hubPosPage!==page)goPage(page);
 displayHubPos(route);
});
