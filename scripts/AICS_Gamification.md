# AICS • Campaign Gamification

Panduan produk dan spesifikasi editor mandiri untuk tim marketing, desain, dan pengembangan.

## 1. Pilih permainan berdasarkan tujuan

| Tujuan | Permainan | Cara bermain dan hadiah | Aset yang bisa diganti | Ukuran keberhasilan |
| --- | --- | --- | --- | --- |
| Pembelian ulang | Paspor Rasa | Kumpulkan tiga stempel di hari berbeda untuk membuka voucher kunjungan berikutnya. | Sampul, ilustrasi stempel, kartu voucher | Tingkat pembelian ulang 14 hari |
| Rekomendasi produk | Temukan Favoritmu | Jawab tiga pertanyaan tentang selera. Buka kartu profil dan dua rekomendasi produk. | Foto pilihan, ikon profil, kartu hasil | Klik produk per kuis selesai |
| Pengenalan katalog | Pasangan Serasi | Cocokkan enam pasang kartu produk dalam 12 percobaan. Buka paket bundel saat berhasil. | Sisi depan dan belakang kartu, bingkai, ikon percobaan | Pembelian bundel per pemain |
| Peluncuran produk | Buka Koleksi | Temukan tiga petunjuk di katalog chatbot untuk membuka akses awal. | Objek tersembunyi, siluet, sampul koleksi | Pendaftaran akses awal |
| Kunjungan outlet | Jelajah Kota | Pindai QR di dua lokasi berbeda untuk memperoleh akses menu khusus. | Peta, penanda lokasi, lencana | Pemain yang mengunjungi dua outlet |
| Edukasi pelanggan | Susun Urutan | Urutkan empat langkah penggunaan produk. Peserta mendapat penjelasan dan kesempatan mencoba lagi. | Ilustrasi langkah, nomor, kartu petunjuk | Jawaban benar pada percobaan kedua |
| Aktivasi pelanggan lama | Pilih Hadiahmu | Selesaikan satu misi pembelian lalu pilih satu dari tiga manfaat yang tersedia. | Foto hadiah, latar etalase, tanda pilihan | Pelanggan aktif kembali dalam 30 hari |
| Referral | Misi Berdua | Undang teman lewat tautan pribadi. Keduanya mendapat manfaat setelah pesanan pertama teman terverifikasi. | Kartu undangan, avatar, emblem duo | Pembeli baru terverifikasi per pengundang |

**Prioritas MVP** — Mulai dengan Paspor Rasa untuk merchant yang punya data transaksi. Jika data belum terhubung, gunakan Temukan Favoritmu. Kuis dapat berjalan dengan katalog dan aturan rekomendasi yang diisi merchant.

## 2. Editor mandiri untuk merchant

Dari dashboard AICS, pilih **Campaign → Gamification → Buat campaign**. Merchant dapat menerbitkan permainan tanpa mengubah kode.

1. **Pilih template.** Tampilkan pratinjau singkat, tujuan, kebutuhan data, dan contoh hadiah. Beri opsi menyalin campaign lama.
2. **Pasang identitas brand.** Pilih brand tersimpan atau unggah logo. Sistem menyarankan palet dari logo dan menampilkan alternatif yang mudah dibaca. Pengguna menyetujui warna sebelum diterapkan.
3. **Edit tampilan.** Klik objek di dalam pratinjau untuk mengganti gambar, warna, teks, ukuran, posisi, atau visibilitas. Tampilkan batas area aman ketika objek digeser.
4. **Atur permainan.** Tentukan misi, batas percobaan, durasi, syarat transaksi, kuota, masa berlaku hadiah, serta tindakan setelah selesai.
5. **Coba sebagai pelanggan.** Simulasikan pemain baru, progres parsial, berhasil, kalah, hadiah habis, dan masa berlaku berakhir. Mode uji tidak mengurangi stok.
6. **Terbitkan.** Periksa ringkasan perubahan, jadwalkan waktu aktif, lalu salin tautan atau unduh QR. Simpan versi aktif agar bisa dipulihkan.

### Tata letak editor

| Area | Isi dan perilaku |
| --- | --- |
| Kiri | Daftar layar Pembuka, Panduan, Bermain, Hasil, Voucher. Di bawahnya tersedia koleksi aset brand dan aset bawaan. |
| Tengah | Pratinjau langsung dengan pilihan lebar 360, 390, 430 piksel dan desktop. Tombol Mainkan mengaktifkan interaksi. |
| Kanan | Properti objek terpilih, tombol Unggah, Ganti, Potong, Atur ulang, dan Gunakan tema brand. |
| Atas | Nama campaign, status penyimpanan, undo, redo, bagikan pratinjau, terbitkan. |

Di ponsel, properti muncul sebagai panel bawah. Sediakan kontrol angka dan tombol geser untuk pengguna yang tidak menggunakan drag-and-drop.

### Contoh alur unggah logo

1. Pilih **Identitas brand → Logo → Unggah**. Pilih file atau ambil dari koleksi merchant.
2. Tampilkan logo di atas latar terang dan gelap. Pengguna dapat menambahkan varian putih atau berwarna.
3. Pertahankan rasio asli. Pilih posisi kiri, tengah, atau kanan, lebar 64–160 px pada layar 390 px, dan jarak tepi minimal 16 px. Logo memakai mode *contain* agar seluruh bentuk terlihat.
4. Pilih **Hanya layar ini**, **Semua layar campaign**, atau **Simpan sebagai default brand**. Default baru berlaku untuk draft baru. Campaign aktif mempertahankan versi sebelumnya.
5. Simpan dan tampilkan hasil pada layar pembuka, area bermain, kartu hadiah, serta kartu berbagi. Tombol **Kembali ke logo brand** menghapus pengaturan lokal.

## 3. Sistem aset yang dapat diganti

Setiap objek memiliki slot sendiri. Pisahkan gambar, teks, tombol, dan angka progres agar merchant bisa mengganti bahasa atau nominal tanpa mendesain ulang gambar. Ukuran berikut merupakan rekomendasi awal.

| Slot | Ukuran sumber | Format | Kontrol |
| --- | --- | --- | --- |
| Logo terang dan gelap | 800 × 240 px | PNG transparan, WebP, SVG tersanitasi | Posisi, lebar, jarak, varian |
| Sampul | 1536 × 1024 px | JPG, WebP, PNG | Titik fokus, crop desktop dan mobile, lapisan warna |
| Latar permainan | 1080 × 1920 px | WebP, JPG | Intensitas, warna pengganti, titik fokus |
| Kartu permainan | 720 × 960 px | PNG, WebP | Depan, belakang, bingkai, radius |
| Stempel dan ikon | 512 × 512 px | PNG, SVG tersanitasi | Kosong, terkumpul, terkunci, warna ikon bawaan |
| Maskot opsional | 800 × 800 px | PNG transparan, WebP | Ekspresi awal, berhasil, coba lagi |
| Hadiah | 1200 × 800 px | JPG, PNG, WebP | Foto, nama, syarat, label stok |
| Kartu berbagi | 1200 × 630 px | JPG, WebP | Logo, gambar, judul, ajakan bermain |

**Urutan pengaturan** — Nilai khusus layar mengalahkan pengaturan campaign, lalu default brand, lalu bawaan template. Tampilkan asal setiap nilai. Saat aset dihapus dari sebuah slot, pulihkan nilai dari tingkat di bawahnya.

**Koleksi aset** — Sediakan pencarian, folder, tag, duplikasi, riwayat versi, dan daftar campaign yang memakai file. Jika aset sedang digunakan, tawarkan arsip atau penggantian pada draft terpilih. Setiap merchant hanya dapat melihat aset miliknya dan aset bawaan bersama.

**Validasi unggahan** — Usulan batas 2 MB untuk logo dan ikon, 5 MB untuk gambar besar. Periksa isi dan dimensi file di server. Tolak SVG dengan skrip atau referensi eksternal. Buat turunan WebP untuk mobile dan simpan sumber asli untuk penyuntingan. Jika gagal, pertahankan aset lama dan tampilkan cara memperbaiki file.

## 4. Arah visual premium

| Tema | Latar | Teks | Aksen | Penggunaan |
| --- | --- | --- | --- | --- |
| Heritage | #103B39 | #FCFAF3 | #DCC18E | Kopi, hotel, loyalitas |
| Atelier | #F6F1E9 | #302822 | #884B39 | Fashion, kecantikan, retail |
| Midnight | #101827 | #F3F6FA | #87C9C3 | Teknologi, membership |

- Gunakan satu objek utama dengan pencahayaan lembut. Sisakan sekitar 40% bidang untuk judul. Pada layar sempit, pindahkan teks ke bawah jika menutupi produk.
- Padukan judul Georgia 32–44 px dengan isi sans-serif 16 px. Gunakan satu tombol utama setinggi minimal 48 px. Jadikan aksen emas sebagai detail garis atau stempel.
- Saat stempel diperoleh, gunakan transisi singkat 200–300 ms. Hormati preferensi pengurangan gerakan. Tampilkan status dengan teks dan simbol agar tetap jelas tanpa warna.
- Periksa kontras teks biasa minimal 4,5:1. Jika foto terlalu ramai, tawarkan panel solid di belakang teks. Hindari kilatan berulang, efek koin berlebihan, dan hitung mundur palsu.

## 5. Contoh campaign lengkap • Paspor Rasa

Contoh berikut memakai kedai kopi fiktif. Semua nilai dapat diedit sebelum publikasi.

**Penawaran** — Belanja minimal Rp35.000 setelah diskon pada tiga hari berbeda dalam 14 hari sejak bergabung. Maksimal satu stempel per hari menurut waktu Jakarta. Setelah stempel ketiga, pelanggan menerima voucher Rp15.000 untuk transaksi berikutnya minimal Rp35.000. Voucher berlaku tujuh hari sejak terbit, sekali pakai, dan tidak dapat digabung.

**Kuota** — Batasi pendaftaran pada 200 peserta dan cadangkan satu voucher per peserta. Nilai nominal maksimum Rp3.000.000. Tutup pendaftaran saat kuota penuh. Peserta yang sudah terdaftar tetap memperoleh durasi penuh.

| Layar | Pesan pelanggan | Tombol |
| --- | --- | --- |
| Pembuka | Tiga kunjungan, satu hadiah. Kumpulkan tiga stempel untuk mendapat voucher Rp15.000. | Lihat syarat |
| Persetujuan | Belanja mulai Rp35.000 pada tiga hari berbeda dalam 14 hari. Satu stempel setiap hari. | Mulai paspor |
| Stempel pertama | Lereng sudah tersimpan. Kembali besok untuk mengoleksi Biji. | Lihat paspor |
| Stempel kedua | Dua dari tiga stempel terkumpul. Lengkapi Seduh sebelum {batas_misi}. | Cari kedai |
| Transaksi kedua hari ini | Stempel hari ini sudah masuk. Kamu bisa lanjut besok. | Lihat progres |
| Berhasil | Voucher Rp15.000 sudah tersedia. Gunakan sebelum {batas_voucher} untuk belanja mulai Rp35.000. | Buka voucher |
| Sudah ditukar | Voucher dipakai pada {waktu_tukar} di {outlet}. | Lihat riwayat |
| Misi berakhir | Periode paspor ini sudah selesai. Kamu mengumpulkan {jumlah} dari tiga stempel. | Lihat koleksi |

### Adaptasi untuk merchant lain

Untuk car wash, ganti sampul dengan foto detailing, ubah stempel menjadi Busa, Bilas, Kilap, dan tawarkan upgrade layanan. Sesuaikan periode menjadi 60 hari agar pelanggan punya waktu untuk kembali. Untuk toko online, hitung pesanan selesai dan gunakan voucher ongkir. Aktifkan verifikasi otomatis hanya jika sumber data pesanan sudah tersedia.

## 6. Integrasi AICS

Pelanggan mengetik **MAIN** di chatbot, membuka tautan sesi, lalu bermain di halaman mobile. Kata **PROGRES** menampilkan status terbaru. Kata **HADIAH** membuka daftar voucher. Kirim pengingat promosi hanya kepada pelanggan yang memilih menerimanya.

| Komponen | Tanggung jawab |
| --- | --- |
| Dashboard merchant | Mengelola template, aset, aturan, jadwal, dan laporan |
| WebView | Menampilkan konfigurasi versi aktif dan progres pelanggan |
| Backend AICS | Memverifikasi identitas, transaksi, masa berlaku, kuota, dan penukaran |
| Chatbot | Menjelaskan aturan dan membaca status dari backend. Nominal serta kelayakan ditentukan oleh aturan campaign. |
| POS atau e-commerce | Mengirim ID transaksi unik, status, waktu, nilai bersih, dan pembatalan |

### Contoh konfigurasi draft

ID aset berikut adalah contoh referensi ke koleksi merchant. Nilai null berarti gunakan aset bawaan.

```json
{
  "template": "stamp_passport",
  "name": "Paspor Rasa",
  "version": 1,
  "timezone": "Asia/Jakarta",
  "theme": {
    "background": "#103B39",
    "text": "#FCFAF3",
    "accent": "#DCC18E",
    "logo": {
      "assetId": "brand_logo_light_v2",
      "alignment": "left",
      "widthPx": 112,
      "fit": "contain"
    }
  },
  "screens": {
    "welcome": {
      "heroAssetId": "coffee_cover_v1",
      "focus": [0.72, 0.5],
      "cta": "Lihat syarat"
    },
    "play": {
      "stamps": [
        {"label": "Lereng", "assetId": "mountain_v1"},
        {"label": "Biji", "assetId": "bean_v1"},
        {"label": "Seduh", "assetId": "cup_v1"}
      ]
    },
    "reward": {"imageAssetId": null}
  },
  "rules": {
    "target": 3,
    "dailyLimit": 1,
    "minimumNetIDR": 35000,
    "durationDays": 14,
    "participantLimit": 200
  },
  "reward": {
    "valueIDR": 15000,
    "minimumSpendIDR": 35000,
    "validDays": 7,
    "stackable": false,
    "maxUses": 1
  }
}
```

### Aturan operasional

- Simpan versi aset dan aturan pada saat publikasi. Perubahan aturan berlaku untuk peserta baru. Peserta lama menyelesaikan versi saat mereka bergabung.
- Proses transaksi yang sama satu kali. Jika transaksi dibatalkan, hitung ulang progres dan batalkan voucher terkait yang belum digunakan. Tandai penukaran yang sudah terjadi untuk ditinjau staf.
- Pastikan dua kasir yang memindai voucher bersamaan hanya menghasilkan satu penukaran sukses. Jangan sertakan identitas pelanggan atau kode voucher aktif pada kartu berbagi.
- Pisahkan hak akses desainer, penerbit, dan kasir. Catat siapa yang mengubah aset, menerbitkan campaign, serta menukar hadiah.

## 7. Pengukuran dan uji penerimaan

Catat peristiwa welcome_viewed, joined, stamp_earned, mission_completed, voucher_issued, dan voucher_redeemed bersama ID campaign dan versinya.

| Metrik | Cara menghitung |
| --- | --- |
| Partisipasi | Peserta unik dibagi pengunjung unik halaman pembuka |
| Penyelesaian | Peserta berhasil dibagi peserta yang periode misinya sudah selesai, dari kelompok pendaftaran yang sama |
| Penukaran | Voucher terpakai dibagi voucher terbit untuk kelompok yang masa penukarannya sudah selesai |
| Pembelian ulang 14 hari | Pelanggan dengan minimal dua transaksi dalam 14 hari dibagi pelanggan dengan transaksi pertama dan periode observasi penuh |
| Biaya per penukaran | Total subsidi aktual dan biaya operasional dibagi jumlah penukaran berhasil |

Bandingkan pembelian ulang dengan kelompok pelanggan serupa yang tidak menerima campaign. Periksa juga margin setelah subsidi sebelum memperbesar kuota.

### Checklist sebelum terbit

- [ ] Merchant dapat mengganti logo, sampul, stempel, teks, dan hadiah tanpa bantuan developer.
- [ ] Logo memanjang dan persegi tampil utuh pada lebar 360 px. Judul panjang tidak menimpa tombol.
- [ ] Mengganti satu ikon di satu campaign tidak memengaruhi campaign lain.
- [ ] Aset merchant lain tidak muncul dalam pencarian dan tidak bisa dipasang melalui ID.
- [ ] Pratinjau bisa diulang tanpa menambah transaksi, voucher, atau statistik produksi.
- [ ] Transaksi duplikat, hari berganti, refund, kuota penuh, dan penukaran ganda sudah diuji.
- [ ] Pelanggan dapat melihat syarat, batas waktu, dan status hadiah dari chatbot.
- [ ] Versi sebelumnya dapat dipulihkan lengkap dengan asetnya.
