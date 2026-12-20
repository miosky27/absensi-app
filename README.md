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

## Pratinjau penggabungan Kasirku
- Portal: `/hub.html`; admin: `/admin.html`; POS: `/pos/`; absensi: `/`.
- POS terintegrasi belum aktif secara default. Untuk sandbox baru, set `HUB_POS_ENABLED=1`,
  `HUB_POS_DATA_DIR` sama persis dengan `DATA_DIR`, dan gunakan direktori data kosong.
  POS menyimpan JSON sendiri di `pos-data.json`. Jangan menunjuk direktori produksi untuk uji coba.
- `POS_DATABASE_URL` tersedia untuk PostgreSQL POS setelah backup dan uji migrasi. Nilai `DATABASE_URL`
  lama tidak diwarisi. Hub masih menggunakan storage JSON; belum ada migrasi ke database tunggal.
- Admin Hub masuk pada `/admin.html` lalu menu POS tanpa password kedua. Token Hub divalidasi
  melalui sesi Hub di setiap request. POS staf tidak mendapatkan akses ke HR/Keuangan Hub.
- Restore / migrasi produksi: amankan export POS dan snapshot PostgreSQL beserta gambar, akun,
  master produk, stok, nomor transaksi, dan pesanan; cek transaksi belum tersinkron pada perangkat.
  Lakukan restore ke salinan database, verifikasi jumlah transaksi dan saldo/qty per cabang,
  matikan penulisan ganda sebelum alih layanan, lalu konfirmasi dengan operator.
- Dashboard bisnis memisahkan penjualan POS dari pembukuan kas untuk menghindari penghitungan dua kali.
  HPP per item merupakan perkiraan jika harga pokok historis tidak tersedia.
- Reset data POS dan webhook tanpa secret dinonaktifkan. Hak akses POS lama belum merupakan RBAC
  lengkap lintas seluruh dokumen; jangan lakukan cutover sebelum review peran, sinkronisasi,
  backup, dan uji penerimaan.
- Dashboard Bisnis → Hubungkan resep & produk: admin dapat memilih resep aktif dan
  menghubungkannya ke SKU produksi sendiri yang sudah ada, atau membuat SKU baru dengan
  harga jual, kategori, dapur, dan jenis pesanan yang diisi manual. Hub menjadi sumber HPP
  produk terhubung; POS mendapat biaya per unit (bukan detail resep atau data HR) saat pull.
  HPP yang tidak valid ditampilkan kosong; struk retail baru menyimpan snapshot HPP,
  struk lama tetap estimasi. Melepas hubungan mengembalikan HPP manual sebelumnya.
- Belum ada pemetaan persediaan bahan baku, outlet/akun pegawai, atau integrasi database
  fisik tunggal. Pencatatan keuangan tetap melalui rekonsiliasi penjualan eksplisit agar
  tidak tercatat ganda, bukan posting otomatis setiap struk.
