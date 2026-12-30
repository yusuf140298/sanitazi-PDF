# SanitizerPDF 2.0
Aplikasi independen untuk persiapan file PDF sebelum diunggah ke JKN Drive BPJS. Bukan aplikasi resmi BPJS dan tidak menjamin penerimaan pada sistem JKN.

## Cara pakai
1. Unduh atau deploy berkas produksi. Jalankan melalui HTTP/HTTPS (jangan membuka index.html menggunakan file://).
2. Masukkan PDF melalui **Pilih file PDF**, atau gunakan **Pilih folder** untuk membaca PDF di dalam folder beserta subfoldernya. File selain PDF diabaikan; batas antrean tetap 25 PDF (kelebihan tidak dimasukkan dan diberi pemberitahuan). Anda dapat menambahkan folder lain dengan memilihnya kembali. Pilih mode Hybrid untuk teks sumber yang sudah terbaca dan OCR pada halaman yang tidak punya teks; pilih OCR visual untuk ekstraksi ulang dari tampilan, atau Gambar saja untuk salinan tanpa teks.
3. Pilih kualitas dan target ukuran dalam MiB sesuai batas upload yang berlaku (0 berarti tanpa target). Target bersifat best effort, bukan jaminan.
4. Klik Mulai sanitasi. Buka laporan per halaman. Periksa seluruh tampilan dan teks terhadap sumber.
5. Unduh PDF jika validasi lokal memungkinkan. Untuk input folder, tombol **Unduh folder ZIP** mengunduh hasil per folder pilihan dengan struktur subfolder dan nama PDF dipertahankan. Nama yang bertabrakan setelah penyesuaian karakter diberi nomor. ZIP hanya memuat PDF yang boleh diunduh; hasil gagal, diblokir, dibatalkan, dan belum selesai tidak disertakan. Jumlah PDF siap diunduh ditampilkan; tombol ZIP tersedia setelah pemrosesan berhenti. Ekstrak ZIP untuk mendapatkan folder hasil. Laporan JSON dapat diunduh secara terpisah. Laporan memuat nama file dan jalur relatif folder, bukan isi teks.
6. Upload secara manual melalui JKN Drive. Simpan PDF asli secara terpisah.

## Deploy Cloudflare Pages
Paket ZIP deploy berisi output build siap pakai dengan index.html di root. Untuk project Direct Upload, unggah ZIP tersebut atau ekstrak ke folder dan upload folder assets ke deployment preview terlebih dahulu. Untuk project Git, gunakan folder dist hasil build dengan command build `npm ci && npm run build`, atau deploy lewat Wrangler `npx wrangler pages deploy dist --project-name NAMA_PROJECT` setelah autentikasi. Jangan mengganti produksi sebelum meninjau hasil di preview.

Build memuat model Bahasa Indonesia/Inggris, worker, font dan WebAssembly dari origin sendiri; tidak perlu CDN, server OCR, API key, backend PHP, database, atau login. File _headers berisi CSP dan header dasar Cloudflare Pages. Semua file produksi di bawah batas 25 MiB per aset Cloudflare Pages pada saat pengujian. Jangan menyalin folder node_modules ke hosting.

## Pengembangan source
Gunakan Node.js 24 (direkomendasikan), npm dan browser Chromium terkini.
```sh
npm ci
npm run dev
```
Akses URL lokal yang ditampilkan Vite. Untuk membuat aset produksi:
```sh
npm run build
npm run preview
```
Folder dist siap dideploy. Script scripts/assets.mjs menyalin dependensi runtime dengan versi yang dikunci. Tidak perlu unduh model pada saat aplikasi menerima dokumen pengguna. Untuk menjalankan paket produksi secara lokal tanpa Node, ekstrak ZIP lalu jalankan `python -m http.server 8080` pada folder yang berisi index.html. Buka http://localhost:8080. Header CSP Cloudflare tidak otomatis diterapkan oleh server Python.

## Mesin dan desain
- PDF.js untuk parsing, rendering dan ekstraksi teks.
- pdf-lib + fontkit dan Inter untuk membangun PDF baru, lapisan teks tak terlihat, dan pemeriksaan objek.
- Tesseract.js (ind/eng) dengan worker dan traineddata lokal; AUTO lalu SPARSE_TEXT jika skor OCR rendah. OCR memakai hingga 250 dpi ketika preset lebih rendah (batas dimensi dan piksel diterapkan).
- Hybrid adalah kombinasi text layer sumber dan OCR visual, bukan gabungan PaddleOCR–Tesseract. PaddleOCR tidak disertakan dalam versi ini untuk menghindari masalah worker CDN pada versi lama.
- Tidak ada penyalinan objek PDF sumber ke output. Setiap halaman digambar dari canvas lalu disimpan sebagai JPEG dan disusun ke dokumen baru. Form, annotation interaktif, link, JavaScript, embedded files, XMP sumber, layer interaktif, bookmark, tanda tangan digital, dan metadata lama tidak dipertahankan. Metadata teknis generik baru masih ada.
- Coba ulang ukuran dengan DPI dan kualitas JPEG lebih rendah, maksimal empat kali, dengan batas bawah 120 DPI preset dan kualitas JPEG 0.62. Batas dimensi/piksel dapat membuat DPI aktual lebih rendah. Rebuild dapat meningkatkan ukuran file kecil yang semula berbasis vektor.
- PDF output dibuka kembali oleh dua parser, jumlah halaman dibandingkan, objek yang tidak diharapkan diperiksa, text layer dibandingkan dengan teks yang ditanam, dan setiap halaman output dirender kembali.
- Hybrid menggunakan teks asli bila ada, tetapi tidak dapat menjamin seluruh teks pada halaman campuran scan dan teks asli ikut terekstrak. Mode OCR visual menghindari penyalinan text layer tersembunyi sumber. Teks OCR dapat salah; tidak ada koreksi angka/nama dengan AI atau penambahan teks dummy.
- Halaman yang tampak putih dianggap kosong secara heuristik; halaman minim konten visual tetap perlu tinjauan. Mode strict memblokir unduhan bila halaman nonkosong tidak memiliki teks terverifikasi, atau karakter teks tidak dapat ditanam. Pengguna dapat memilih mode Gambar saja secara eksplisit bila dokumen memang tidak memerlukan text layer.
- Dokumen enkripsi atau sumber yang tidak dapat dibaca oleh parser ditolak, bukan dibuka paksa. Formulir XFA ditolak; tanda tangan digital dicek dari objek PDF secara lokal (bukan verifikasi kriptografis), dan salinan hanya dibuat jika pengguna memberi izin.
- Batas sumber 100 MiB dan 150 halaman/file, maksimal 25 file antrean. Proses satu file sekaligus, tetapi hasil sementara tetap di RAM hingga dibersihkan. Dokumen besar bisa menghabiskan memori; gunakan desktop dan antrean kecil. Batalkan atau muat ulang bila browser tidak responsif.
- Pemrosesan lokal tanpa upload file atau telemetri aplikasi. Host tetap melayani asset aplikasi; jangan menambahkan script analytics/CDN. Lingkungan browser dan origin hosting harus tepercaya. Hasil unduhan tersimpan di perangkat sesuai pengaturan pengguna.
- Validasi lokal bukan pemindaian malware/antivirus menyeluruh, verifikasi PDF/A atau verifikasi aturan resmi BPJS. Rasterisasi dapat mengubah teks vektor, kualitas, warna, transparansi, stempel, QR dan form; periksa seluruh halaman asli dan keluaran. Jangan gunakan hasil sebagai pengganti dokumen bertanda tangan digital yang diwajibkan.

## Uji
Jalankan `npm run build`, lalu `npx playwright install chromium` dan `npm test`.
Jika Chromium sistem tersedia, set variabel lingkungan CHROMIUM ke executable browser. Tes menjalankan server loopback sementara dengan CSP seperti konfigurasi deployment, menggunakan dokumen sintetis tanpa data pasien:
- native text, scan gambar, halaman kosong, JavaScript dan lampiran;
- mode gambar;
- mode strict tanpa text layer;
- penolakan marker tanda tangan;
- penolakan berkas bukan PDF dan pemeriksaan permintaan origin.
Tes juga mencakup pemilihan folder, subfolder, unduhan ZIP terpisah, duplikasi input, penolakan file, unduhan PDF satuan, dan batas antrean. Jalankan `npm run test:folders` untuk tes fitur folder saja setelah build. Screenshot uji tersimpan di tests/artifacts (dihasilkan ulang saat menjalankan tes). Jika lingkungan tidak mendukung pengambilan screenshot, set `SKIP_SCREENSHOTS=1` untuk menjalankan seluruh pemeriksaan fungsional tanpa screenshot.

## Lisensi dependensi
Paket npm versi terkunci dari package-lock.json; lisensi upstream ada pada vendor/licenses dan direktori masing-masing aset. Tesseract.js dan PDF.js memakai Apache-2.0, pdf-lib dan fontkit MIT, Inter SIL OFL 1.1; model Tesseract berasal dari paket @tesseract.js-data dan repo tessdata (data OCR asli proyek Tesseract). Lihat THIRD_PARTY.md.
