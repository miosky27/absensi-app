# Erly's Hub

Aplikasi internal Erly's Cake & Bakery: absensi (foto + lokasi GPS), jadwal, izin/cuti, gaji, kasbon, dan keuangan (kas, pemasukan, pengeluaran, laporan laba rugi).

## Kenapa bukan "link Claude" langsung?

Fitur kamera & GPS **tidak bisa** diakses dari halaman yang dihosting di dalam Claude (dibatasi
oleh browser untuk keamanan). Supaya karyawan bisa absen beneran dengan GPS asli, aplikasi ini
harus di-hosting sebagai website biasa (butuh HTTPS). Setelah online, siapa pun — tanpa akun
Claude — bisa buka link itu dari Android/iOS seperti website biasa, dan bisa di-"Add to Home
Screen" supaya terasa seperti aplikasi.

## Cara deploy (gratis, ~5 menit, tanpa kartu kredit) — Render.com

1. Buat akun di https://render.com (bisa pakai akun Google).
2. Upload folder ini ke GitHub (atau saya bisa bantu buatkan repo-nya).
3. Di Render: **New +** → **Web Service** → hubungkan repo GitHub tadi.
4. Build Command: (kosongkan)
5. Start Command: `node server.js`
6. Klik **Create Web Service**. Tunggu ~2 menit sampai status "Live".
7. Anda akan dapat link seperti `https://absensi-xxxx.onrender.com` — itulah link siap pakai untuk
   karyawan Anda.

Alternatif: Railway.app, Fly.io, atau VPS apa pun yang Anda punya — tinggal `node server.js`.

## Setelah online

1. Buka `https://<link-anda>/admin.html`, login dengan password default **admin123** (segera
   ganti di tab Pengaturan).
2. Di tab **Pengaturan**: masukkan koordinat kantor (ambil dari Google Maps), radius absen
   (default 10 meter — lihat catatan akurasi GPS di bawah), dan daftar nomor telepon karyawan +
   nama.
3. Bagikan link utama (`https://<link-anda>/`) ke karyawan.

## Catatan penting soal radius 10 meter

GPS ponsel biasanya punya akurasi 5–20 meter, bisa lebih buruk di dalam gedung/dekat gedung
tinggi. Dengan radius 10 meter, absen yang sebenarnya valid bisa saja tetap tercatat "di luar
radius" karena galat GPS, bukan karena karyawan benar-benar di luar kantor. Aplikasi ini tidak
menolak absen tersebut — tetap tercatat beserta jarak sebenarnya (misal "35m") supaya Anda bisa
menilai sendiri di laporan. Kalau terlalu banyak false alarm, radius bisa diperbesar (misalnya ke
30–50 meter) di tab Pengaturan.

## Soal laporan otomatis ke email

Server ini punya endpoint `/api/records` dan `/api/summary` (butuh password admin) yang bisa
dipanggil otomatis setiap hari/bulan untuk membuat ringkasan. Setelah aplikasi online, saya bisa
bantu menjadwalkan pengiriman ringkasannya ke email Anda secara otomatis.

## Struktur data

- `data/config.json` — konfigurasi (lokasi kantor, radius, daftar karyawan, password admin)
- `data/records.json` — semua catatan absen
- `data/photos/` — foto-foto absen (nama file = ID record)

Backup berkala folder `data/` disarankan kalau hosting tidak punya disk persisten (beberapa free
tier hosting menghapus disk saat restart — kalau mau data permanen, pastikan pilih plan dengan
"persistent disk", atau beri tahu saya untuk saya ganti ke penyimpanan cloud).

## Erly's Hub terpadu
- Node.js >=22.13 (SQLite bawaan Node); portal `/hub.html`, admin `/admin.html`, POS `/pos/`, absensi `/`.
- Set `HUB_STORAGE=sqlite`, `HUB_POS_ENABLED=1`, `HUB_POS_DATA_DIR` sama persis dengan
  `DATA_DIR`. Pada instalasi produksi, DATA_DIR harus berada di disk persisten; staging boleh
  sementara. Pakai satu proses server. SQLite menyimpan dokumen Hub dan state POS di
  satu file `erlys-hub.sqlite` dengan mode WAL; foto HR dan tanda tangan tetap di folder lama.
  Ini penyimpanan dokumen, bukan skema SQL relasional yang dinormalisasi.
- Jangan isi `POS_DATABASE_URL` ketika mode SQLite diaktifkan. PostgreSQL lama
  tidak dimigrasikan otomatis; hanya berlaku bila Kasirku lama memang kosong seperti
  dikonfirmasi pengelola. Jika ada data penting, ekspor dan migrasikan terlebih dulu.
- Saat pertama mulai, semua JSON lama yang dikenal diimpor secara transaksional.
  File lama tetap utuh; setelah migrasi jangan mematikan HUB_STORAGE karena akan membaca
  salinan kedaluwarsa. Server menolak startup JSON bila file SQLite sudah ada.
- Backup admin menghasilkan ZIP logical snapshot dokumen lengkap termasuk akun POS,
  stok, master, riwayat, foto dan tanda tangan. Simpan privat karena mengandung kredensial/hash
  dan informasi HR. Restore: hentikan server, ekstrak ZIP ke direktori baru yang kosong,
  jalankan mode SQLite di direktori tersebut, verifikasi data sebelum menunjuk layanan.
  Jangan menimpa database aktif atau melakukan rollback ke JSON lama.
- Master outlet & karyawan: hubungkan lokasi absensi yang berfungsi sebagai toko; id outlet
  lama dipertahankan. Pegawai aktif HR dipilih admin, peran Kasir/SPV/Produksi/Gudang
  ditetapkan eksplisit dan password POS terpisah. Pegawai nonaktif HR ditolak saat login
  maupun penggunaan sesi lama. Admin Hub memakai token yang sama di POS.
- Master resep & produk: resep Hub merupakan sumber HPP. SKU baru membutuhkan harga
  jual, kategori, dapur, dan pilihan pre-order. Harga jual tidak berubah otomatis.
  Struk baru menyimpan snapshot HPP; transaksi lama memakai estimasi.
- Bahan & Distribusi: penerimaan bahan, waste, produksi retail atau PO dari resep HPP,
  saldo barang jadi CK, pengiriman, konfirmasi outlet, pembatalan pengiriman (sebelum
  penerimaan). PO produksi dikonsumsi dari bahan, bukan ditambahkan stok retail.
  Pemakaian bahan default dihitung dari resep, yield/buffer dan qty hasil; API mendukung
  takaran aktual per bahan, UI awal memakai takaran rencana. Semua gerakan memiliki ID
  idempoten; stok negatif/receiving dua kali ditolak. Barang pemasok/titip jual tetap mengikuti
  modul supplier lama. Kasir mengajukan retur; SPV menyetujui dengan login sendiri.
- Dashboard penjualan menunjukkan hari belum direkonsiliasi dan konflik. Pencatatan
  ke Keuangan dilakukan setelah admin memilih akun/metode dan menerapkan rekonsiliasi;
  hindari posting otomatis ganda, terutama transaksi lama yang pernah dicatat manual.
- Mode SQLite menolak sinkron tanpa ID batch, membatasi data kasir menurut outlet dan
  produksi menurut kitchen, membatasi perubahan stok yang tidak memiliki catatan,
  serta menonaktifkan akun demo/reset. POS tetap perlu koneksi untuk konfirmasi pembayaran;
  batch tertunda dapat dikirim ulang tanpa menambah/mengurangi stok dua kali.
- Webhook WhatsApp tetap butuh secret/provider valid; printer fisik, QRIS, jaringan tiap counter,
  kepatuhan pajak dan rekonsiliasi aktual wajib diuji operator sebelum go-live. Jangan gunakan
  staging untuk produksi: disk sementara bisa hilang saat restart.
- Cutover: pastikan cadangan Hub terbaru dapat dipulihkan; cek disk persisten/ruang dan
  Node runtime di layanan produksi, hentikan penulisan sebentar, aktifkan flag pada
  direktori produksi yang sama, deploy hanya commit yang lolos staging, cocokkan jumlah
  karyawan/absensi/invoice/keuangan/HPP, verifikasi login dan backup baru. Jangan hapus
  Kasirku lama atau JSON lama selama masa verifikasi. Setelah operasi berjalan, rollback
  membutuhkan ekspor state SQLite terbaru, bukan merujuk salinan JSON sebelum migrasi.

### Peningkatan audit: navigasi, keamanan, operasional, laporan

- Navigasi manajemen berkelompok, dengan drawer yang bisa ditutup di desktop dan mobile.
- Password admin lama dimigrasikan ke hash scrypt di konfigurasi aktif tanpa mengganti password.
  Backup/JSON lama mungkin masih menyimpan password lama: simpan privat, rotasi password
  setelah verifikasi login dan buat backup baru. Jangan hapus backup pra-deploy.
- MFA owner opsional: Pengaturan > Keamanan, masukkan password, daftarkan secret pada
  authenticator, konfirmasi kode. Simpan delapan recovery code secara privat; masing-masing
  hanya sekali pakai. Login langsung POS owner juga meminta OTP apabila MFA aktif.
- Akun delegasi Keuangan, SDM dan Operasional memiliki ringkasan read-only terpisah, bukan
  akses penuh owner. Audit mencatat metadata aksi owner/POS, maksimum 10.000 entri;
  bukan log antitamper dan tidak memuat riwayat sebelum fitur aktif.
- Target penjualan tersimpan untuk rentang tanggal yang tepat; nilai laba retail adalah
  estimasi HPP sebelum diskon/pajak, bukan laba akuntansi final. Peringatan kualitas
  pembukuan memerlukan tindak lanjut manusia dan rekonsiliasi.
- Rencana produksi per dapur/hari, takaran aktual per bahan, minimum stok bahan,
  opname dengan alasan dan jejak selisih untuk Gudang/Owner. Uji semua operasi di
  database sementara, tidak pada transaksi nyata.

### Navigasi operasional manajemen
Manajemen menggunakan satu shell dan satu workspace POS tertanam (origin yang sama).
Produksi (target dan pesanan dapur), persediaan (bahan, hasil jadi, stok outlet,
waste, retur), distribusi (kirim/terima), penjualan (produk, promo, terminal, laporan),
pesanan POS dan pengaturan POS tetap menggunakan API dan hak akses yang sudah ada.
POS mandiri untuk petugas tidak berubah. Data barang dalam proses (WIP) dan
kedaluwarsa per batch belum memiliki ledger terpisah; tidak ditampilkan sebagai
angka persediaan fiktif.
