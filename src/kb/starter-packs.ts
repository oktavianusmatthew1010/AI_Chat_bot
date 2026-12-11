// Starter knowledge per company type (owner 2026-11-17: "untuk chat bot jenis
// company lain, buatkan default AI-nya untuk knowledge base umum — misalnya
// restoran, maka sudah ada default AI-nya").
//
// Each pack = general FAQ (Bahasa Indonesia) grouped in categories. Applied to
// a market (src/kb/apply-starter.ts) it becomes:
//   • knowledge chunks (source "default:<type>") — the RAG pipeline answers from them;
//   • FAQ fast-path pairs (same source) — exact / near-exact questions answer in ~1 s;
//   • the Suggested Services menu — one card per category — ONLY when the
//     market has no menu saved yet (an admin's own menu is never overwritten).
//
// CONTENT RULE (CLAUDE.md "RAG: answer ONLY from retrieved chunks"): these
// answers are true for ANY business of that type. They NEVER state a price,
// opening hour, address, fee, number, promo or policy length — those differ per
// company. Where a fact is needed the answer asks the customer for the details
// the team needs. The owner replaces / extends them with the company's own FAQ
// upload (Knowledge Base); deleting source "default:<type>" removes the pack.
// Keys = admin/components/markets.tsx BUSINESS_TYPES ids ('casino' has none:
// the built-in PH menu and knowledge serve it).

export interface StarterItem { label: string; question: string; answer: string }
export interface StarterCategory { name: string; icon: string; items: StarterItem[] }
export interface StarterPack { title: string; categories: StarterCategory[] }

const i = (label: string, question: string, answer: string): StarterItem => ({ label, question, answer });

export const STARTER_PACKS: Record<string, StarterPack> = {
  broker: {
    title: 'Forex & futures broker',
    categories: [
      { name: 'Akun', icon: '👤', items: [
        i('Buka Akun Demo', 'Bagaimana cara membuka akun demo?', 'Akun demo bisa dibuat lewat halaman pendaftaran di website atau aplikasi kami dengan mengisi nama, email, dan nomor HP. Akun demo memakai dana virtual sehingga Anda bisa berlatih trading tanpa risiko.'),
        i('Buka Akun Live', 'Bagaimana cara membuka akun live?', 'Pembukaan akun live dilakukan secara online: isi formulir pendaftaran, unggah dokumen identitas (KTP dan dokumen pendukung yang diminta), lalu ikuti proses verifikasi. Setelah akun disetujui, Anda akan menerima detail login akun trading.'),
        i('Dokumen Verifikasi', 'Dokumen apa saja yang dibutuhkan untuk verifikasi akun?', 'Umumnya dibutuhkan identitas resmi (KTP/paspor), foto diri, dan bukti rekening bank atas nama yang sama dengan pemilik akun. Pastikan foto dokumen jelas dan data sesuai dengan yang diisi saat pendaftaran.'),
      ] },
      { name: 'Dana', icon: '💰', items: [
        i('Cara Deposit', 'Bagaimana cara melakukan deposit?', 'Deposit dilakukan dengan transfer ke rekening resmi perusahaan yang tertera di area member, lalu konfirmasi deposit dengan melampirkan bukti transfer. Pastikan transfer berasal dari rekening atas nama Anda sendiri.'),
        i('Cara Withdrawal', 'Bagaimana cara melakukan withdrawal atau penarikan dana?', 'Penarikan dana diajukan melalui area member dengan memilih menu withdrawal dan mengisi jumlahnya. Dana dikirim ke rekening bank atas nama pemilik akun yang sudah terdaftar.'),
        i('Deposit Belum Masuk', 'Deposit saya belum masuk ke akun, apa yang harus dilakukan?', 'Mohon kirimkan nomor akun trading, jumlah, tanggal transfer, dan bukti transfer Anda. Tim kami akan mengecek dan membantu memprosesnya.'),
      ] },
      { name: 'Trading', icon: '📈', items: [
        i('Platform Trading', 'Platform trading apa yang digunakan?', 'Detail platform trading dan link unduhannya tersedia di website dan area member kami. Setelah akun aktif, login menggunakan nomor akun dan password yang dikirimkan ke email Anda.'),
        i('Risiko Trading', 'Apakah trading forex dan futures berisiko?', 'Ya. Trading produk derivatif seperti forex dan futures memiliki risiko tinggi dan dapat menyebabkan kerugian melebihi harapan Anda. Pastikan Anda memahami produk dan hanya menggunakan dana yang siap Anda risikokan.'),
        i('Lupa Password', 'Saya lupa password akun trading, bagaimana?', 'Gunakan fitur lupa password di halaman login, atau kirimkan nomor akun trading dan email terdaftar Anda agar tim kami bisa membantu reset password.'),
      ] },
    ],
  },

  securities: {
    title: 'Stock / crypto exchange & investment',
    categories: [
      { name: 'Akun', icon: '👤', items: [
        i('Cara Daftar', 'Bagaimana cara membuka akun investasi?', 'Pendaftaran dilakukan online melalui aplikasi atau website: isi data diri, unggah identitas resmi, lakukan verifikasi wajah, lalu tunggu proses persetujuan akun.'),
        i('Verifikasi Akun', 'Berapa lama proses verifikasi akun?', 'Lama verifikasi bergantung pada kelengkapan dan kejelasan dokumen. Status verifikasi bisa dipantau di aplikasi. Jika status tidak berubah, kirimkan email terdaftar Anda dan tim kami akan mengeceknya.'),
        i('Keamanan Akun', 'Bagaimana menjaga keamanan akun saya?', 'Aktifkan verifikasi dua langkah (2FA), jangan pernah membagikan password, PIN, atau kode OTP kepada siapa pun — termasuk yang mengaku dari tim kami — dan selalu login hanya melalui aplikasi atau website resmi.'),
      ] },
      { name: 'Dana', icon: '💰', items: [
        i('Cara Top Up', 'Bagaimana cara top up atau deposit dana?', 'Pilih menu deposit/top up di aplikasi, pilih metode pembayaran yang tersedia, lalu ikuti instruksi pembayarannya. Saldo akan tampil setelah pembayaran terkonfirmasi.'),
        i('Cara Tarik Dana', 'Bagaimana cara menarik dana?', 'Pilih menu tarik dana/withdraw di aplikasi, masukkan jumlah, lalu konfirmasi. Dana dikirim ke rekening atas nama Anda yang sudah terverifikasi.'),
        i('Dana Belum Masuk', 'Dana saya belum masuk, apa yang harus dilakukan?', 'Mohon kirimkan email akun, jumlah, waktu transaksi, dan bukti pembayaran. Tim kami akan menelusuri transaksi tersebut.'),
      ] },
      { name: 'Investasi', icon: '📊', items: [
        i('Cara Beli', 'Bagaimana cara membeli saham atau aset kripto?', 'Pilih aset di aplikasi, tentukan jumlah atau nominal, periksa ringkasan order termasuk biaya, lalu konfirmasi pembelian.'),
        i('Biaya Transaksi', 'Berapa biaya transaksinya?', 'Rincian biaya transaksi ditampilkan di aplikasi sebelum Anda mengonfirmasi order dan di halaman biaya pada website kami.'),
        i('Risiko Investasi', 'Apakah investasi ini berisiko?', 'Setiap investasi memiliki risiko dan harga aset bisa naik maupun turun. Kinerja masa lalu tidak menjamin hasil di masa depan. Investasikan dana yang siap Anda risikokan.'),
      ] },
    ],
  },

  bank: {
    title: 'Bank / fintech / e-wallet',
    categories: [
      { name: 'Akun', icon: '👤', items: [
        i('Buka Rekening', 'Bagaimana cara membuka rekening atau akun?', 'Unduh aplikasi resmi kami, pilih daftar, isi data diri, unggah identitas, dan lakukan verifikasi wajah. Akun dapat digunakan setelah verifikasi selesai.'),
        i('Lupa PIN', 'Saya lupa PIN atau password, bagaimana?', 'Gunakan fitur lupa PIN/password di halaman login aplikasi dan ikuti langkah verifikasinya. Jangan pernah memberikan PIN atau kode OTP kepada siapa pun.'),
        i('Akun Terblokir', 'Akun saya terblokir, apa yang harus dilakukan?', 'Mohon kirimkan nama lengkap dan nomor HP terdaftar (tanpa PIN/password). Tim kami akan memverifikasi dan membantu membuka blokir akun Anda.'),
      ] },
      { name: 'Transaksi', icon: '💳', items: [
        i('Cara Top Up', 'Bagaimana cara top up saldo?', 'Pilih menu top up di aplikasi, pilih metode (transfer bank, virtual account, atau gerai yang tersedia), lalu ikuti instruksi pembayarannya.'),
        i('Transfer Gagal', 'Transfer saya gagal tapi saldo terpotong, bagaimana?', 'Mohon kirimkan waktu transaksi, nominal, rekening tujuan, dan ID atau bukti transaksi. Tim kami akan menelusuri transaksi tersebut.'),
        i('Riwayat Transaksi', 'Bagaimana melihat riwayat transaksi?', 'Riwayat transaksi tersedia di menu riwayat/mutasi pada aplikasi, dan bisa difilter berdasarkan tanggal.'),
      ] },
      { name: 'Keamanan', icon: '🔒', items: [
        i('Transaksi Mencurigakan', 'Ada transaksi yang tidak saya lakukan, apa yang harus dilakukan?', 'Segera ganti PIN/password Anda dan kirimkan detail transaksi yang tidak dikenal (waktu, nominal). Tim kami akan memprioritaskan laporan Anda dan membantu mengamankan akun.'),
        i('Penipuan', 'Saya dihubungi orang yang mengaku dari perusahaan dan meminta OTP, apakah resmi?', 'Kami tidak pernah meminta PIN, password, atau kode OTP. Jangan berikan data tersebut kepada siapa pun dan hubungi kami hanya lewat kanal resmi.'),
      ] },
    ],
  },

  lending: {
    title: 'Loans / financing / leasing',
    categories: [
      { name: 'Pengajuan', icon: '📝', items: [
        i('Cara Mengajukan', 'Bagaimana cara mengajukan pinjaman atau pembiayaan?', 'Pengajuan dilakukan melalui aplikasi/website resmi atau kantor cabang: isi formulir, unggah dokumen yang diminta, lalu tunggu proses analisis. Hasil pengajuan akan diinformasikan kepada Anda.'),
        i('Syarat Dokumen', 'Apa saja syarat dan dokumen pengajuan?', 'Umumnya dibutuhkan identitas resmi (KTP), data penghasilan, dan dokumen pendukung sesuai jenis pembiayaan. Daftar lengkapnya ditampilkan saat proses pengajuan.'),
        i('Status Pengajuan', 'Bagaimana mengecek status pengajuan saya?', 'Status pengajuan bisa dilihat di aplikasi. Jika perlu bantuan, kirimkan nama lengkap dan nomor pengajuan Anda.'),
      ] },
      { name: 'Pembayaran', icon: '💳', items: [
        i('Cara Bayar Cicilan', 'Bagaimana cara membayar cicilan?', 'Cicilan bisa dibayar melalui metode yang tercantum di aplikasi atau tagihan Anda, misalnya virtual account atau gerai pembayaran. Simpan bukti pembayaran Anda.'),
        i('Sudah Bayar Belum Tercatat', 'Saya sudah bayar cicilan tapi belum tercatat, bagaimana?', 'Mohon kirimkan nomor kontrak, tanggal dan nominal pembayaran, serta bukti bayar. Tim kami akan memverifikasinya.'),
        i('Pelunasan', 'Bagaimana cara melunasi lebih cepat?', 'Kirimkan nomor kontrak Anda untuk mendapatkan rincian sisa kewajiban dan prosedur pelunasan dipercepat.'),
      ] },
      { name: 'Bantuan', icon: '🤝', items: [
        i('Kesulitan Bayar', 'Saya kesulitan membayar cicilan, apa yang bisa dilakukan?', 'Hubungi kami sebelum jatuh tempo dan kirimkan nomor kontrak Anda. Tim kami akan menjelaskan opsi yang tersedia sesuai ketentuan perusahaan.'),
      ] },
    ],
  },

  insurance: {
    title: 'Insurance',
    categories: [
      { name: 'Polis', icon: '📄', items: [
        i('Cara Beli Polis', 'Bagaimana cara membeli polis asuransi?', 'Pilih produk di website/aplikasi atau melalui agen resmi, isi data tertanggung, baca ringkasan manfaat dan ketentuan polis, lalu lakukan pembayaran premi.'),
        i('Cek Polis', 'Bagaimana mengecek polis saya?', 'Detail polis bisa dilihat di aplikasi atau e-polis yang dikirim ke email Anda. Jika butuh bantuan, kirimkan nomor polis dan nama pemegang polis.'),
        i('Ubah Data', 'Bagaimana mengubah data polis?', 'Kirimkan nomor polis dan data yang ingin diubah. Tim kami akan menginformasikan dokumen yang diperlukan.'),
      ] },
      { name: 'Klaim', icon: '🩺', items: [
        i('Cara Klaim', 'Bagaimana cara mengajukan klaim?', 'Klaim diajukan melalui aplikasi/website atau formulir klaim dengan melampirkan dokumen pendukung (misalnya kuitansi, laporan medis, atau bukti kejadian). Siapkan nomor polis Anda.'),
        i('Status Klaim', 'Bagaimana mengecek status klaim?', 'Status klaim dapat dipantau di aplikasi. Untuk bantuan, kirimkan nomor polis dan nomor klaim Anda.'),
        i('Dokumen Klaim', 'Dokumen apa yang diperlukan untuk klaim?', 'Dokumen bergantung pada jenis klaim. Umumnya: formulir klaim, identitas, nomor polis, dan bukti pendukung kejadian atau biaya. Daftar lengkap tercantum di ketentuan polis.'),
      ] },
      { name: 'Premi', icon: '💳', items: [
        i('Bayar Premi', 'Bagaimana cara membayar premi?', 'Premi bisa dibayar melalui metode yang tercantum di tagihan atau aplikasi, termasuk autodebet bila tersedia. Simpan bukti pembayaran Anda.'),
        i('Polis Lapse', 'Polis saya tidak aktif karena telat bayar, bagaimana?', 'Kirimkan nomor polis Anda. Tim kami akan menjelaskan apakah polis bisa dipulihkan dan langkah-langkahnya.'),
      ] },
    ],
  },

  ecommerce: {
    title: 'E-commerce / online shop',
    categories: [
      { name: 'Pesanan', icon: '🛒', items: [
        i('Cara Pesan', 'Bagaimana cara memesan?', 'Pilih produk, masukkan ke keranjang, isi alamat pengiriman, pilih metode pembayaran, lalu selesaikan pembayaran. Konfirmasi pesanan akan dikirimkan kepada Anda.'),
        i('Cek Status Pesanan', 'Bagaimana mengecek status pesanan saya?', 'Status pesanan dan nomor resi bisa dilihat di menu pesanan saya. Jika butuh bantuan, kirimkan nomor pesanan Anda.'),
        i('Batalkan Pesanan', 'Bagaimana cara membatalkan pesanan?', 'Pesanan yang belum dikirim bisa diajukan pembatalan. Kirimkan nomor pesanan Anda dan tim kami akan mengecek apakah pesanan masih bisa dibatalkan.'),
      ] },
      { name: 'Pembayaran', icon: '💳', items: [
        i('Metode Pembayaran', 'Metode pembayaran apa saja yang tersedia?', 'Metode pembayaran yang tersedia ditampilkan di halaman checkout, misalnya transfer bank, virtual account, e-wallet, atau kartu.'),
        i('Sudah Bayar Belum Terkonfirmasi', 'Saya sudah bayar tapi status belum berubah, bagaimana?', 'Mohon kirimkan nomor pesanan dan bukti pembayaran Anda. Tim kami akan mengecek pembayarannya.'),
      ] },
      { name: 'Pengiriman & Retur', icon: '📦', items: [
        i('Lama Pengiriman', 'Berapa lama pengiriman?', 'Estimasi pengiriman ditampilkan saat checkout dan bergantung pada lokasi serta kurir yang dipilih. Lacak paket dengan nomor resi di menu pesanan.'),
        i('Barang Rusak/Salah', 'Barang yang saya terima rusak atau tidak sesuai, bagaimana?', 'Mohon kirimkan nomor pesanan beserta foto atau video barang dan kemasannya. Tim kami akan membantu proses retur atau penukaran sesuai kebijakan toko.'),
        i('Cara Retur', 'Bagaimana cara mengembalikan barang?', 'Ajukan retur melalui menu pesanan atau kirimkan nomor pesanan dan alasan retur. Tim kami akan menginformasikan langkah dan syaratnya.'),
      ] },
    ],
  },

  retail: {
    title: 'Retail / store chain',
    categories: [
      { name: 'Toko', icon: '🏬', items: [
        i('Lokasi Toko', 'Di mana lokasi toko terdekat?', 'Mohon sebutkan kota atau area Anda, kami akan membantu mencarikan toko terdekat. Daftar toko juga tersedia di website kami.'),
        i('Jam Buka', 'Jam berapa toko buka?', 'Jam operasional bisa berbeda di setiap toko. Sebutkan lokasi toko yang Anda maksud agar kami bisa membantu.'),
        i('Cek Stok', 'Apakah produk ini tersedia?', 'Mohon kirimkan nama atau foto produk dan lokasi toko yang Anda tuju, kami akan membantu mengecek ketersediaannya.'),
      ] },
      { name: 'Belanja', icon: '🛍️', items: [
        i('Promo', 'Apa promo yang sedang berlaku?', 'Informasi promo terbaru tersedia di website, media sosial resmi, dan di toko. Syarat dan periode promo tercantum pada setiap materi promo.'),
        i('Member', 'Bagaimana cara menjadi member?', 'Pendaftaran member bisa dilakukan di kasir toko atau melalui aplikasi/website resmi bila tersedia. Siapkan nomor HP Anda.'),
        i('Tukar Barang', 'Bagaimana cara menukar atau mengembalikan barang?', 'Bawa barang beserta struk pembelian ke toko. Penukaran mengikuti kebijakan toko; kirimkan detail barang bila ingin kami bantu cek terlebih dahulu.'),
      ] },
    ],
  },

  fnb: {
    title: 'Restaurant / F&B / food delivery',
    categories: [
      { name: 'Menu', icon: '🍽️', items: [
        i('Lihat Menu', 'Apa saja menu yang tersedia?', 'Menu lengkap beserta harga tersedia di outlet, website, media sosial resmi, atau aplikasi pesan antar tempat kami terdaftar. Sebutkan menu yang Anda cari, kami bantu jelaskan.'),
        i('Info Alergi', 'Apakah menu mengandung bahan tertentu (alergi)?', 'Mohon sebutkan menu dan bahan yang Anda hindari. Untuk alergi berat, informasikan juga kepada staf saat memesan agar kami bisa memastikan bahan dan proses penyajiannya.'),
        i('Halal', 'Apakah makanannya halal?', 'Mohon sebutkan outlet yang Anda maksud, kami akan membantu mengecek informasi status halal untuk outlet tersebut.'),
      ] },
      { name: 'Reservasi', icon: '📅', items: [
        i('Cara Reservasi', 'Bagaimana cara reservasi meja?', 'Silakan kirimkan nama, tanggal dan jam kedatangan, jumlah orang, dan outlet yang dituju. Tim kami akan mengecek ketersediaan meja dan mengonfirmasi reservasi Anda.'),
        i('Acara / Rombongan', 'Apakah bisa untuk acara atau rombongan?', 'Bisa. Kirimkan tanggal, perkiraan jumlah tamu, jenis acara, dan outlet yang diinginkan, kami akan menginformasikan pilihan paket yang tersedia.'),
        i('Jam Buka & Lokasi', 'Jam berapa buka dan di mana lokasinya?', 'Jam operasional dan alamat bisa berbeda di setiap outlet. Sebutkan kota atau outlet yang Anda maksud agar kami bisa membantu.'),
      ] },
      { name: 'Pesan Antar', icon: '🛵', items: [
        i('Cara Pesan Antar', 'Bagaimana cara pesan antar (delivery)?', 'Pesan antar bisa dilakukan melalui aplikasi pesan antar tempat kami terdaftar atau kanal pemesanan resmi kami. Sebutkan alamat Anda agar kami bisa cek outlet terdekat.'),
        i('Pesanan Bermasalah', 'Pesanan saya salah atau kurang, bagaimana?', 'Mohon maaf atas ketidaknyamanannya. Kirimkan nomor pesanan, outlet, dan foto pesanan yang diterima. Tim kami akan menindaklanjutinya.'),
      ] },
    ],
  },

  travel: {
    title: 'Travel / airline / hotel',
    categories: [
      { name: 'Pemesanan', icon: '🧳', items: [
        i('Cara Pesan', 'Bagaimana cara memesan tiket atau hotel?', 'Pemesanan dilakukan melalui website/aplikasi resmi: pilih tujuan dan tanggal, isi data penumpang atau tamu, lalu selesaikan pembayaran. E-tiket atau voucher dikirim ke email Anda.'),
        i('Belum Terima E-Tiket', 'Saya belum menerima e-tiket atau voucher, bagaimana?', 'Periksa folder spam pada email Anda. Jika tetap tidak ada, kirimkan kode booking dan email pemesanan, kami akan membantu mengirim ulang.'),
        i('Ubah Jadwal', 'Bagaimana cara mengubah jadwal (reschedule)?', 'Kirimkan kode booking dan jadwal baru yang diinginkan. Ketersediaan dan biaya perubahan mengikuti ketentuan tarif yang Anda beli.'),
      ] },
      { name: 'Pembatalan', icon: '↩️', items: [
        i('Cara Refund', 'Bagaimana cara membatalkan dan refund?', 'Kirimkan kode booking Anda. Kelayakan dan besaran refund mengikuti ketentuan tarif atau kebijakan hotel yang berlaku saat pemesanan.'),
        i('Status Refund', 'Bagaimana mengecek status refund?', 'Kirimkan kode booking dan tanggal pengajuan refund, tim kami akan mengecek statusnya.'),
      ] },
      { name: 'Info Perjalanan', icon: '✈️', items: [
        i('Bagasi', 'Berapa jatah bagasi saya?', 'Jatah bagasi tercantum pada e-tiket sesuai tarif yang dibeli. Kirimkan kode booking bila ingin kami bantu cek.'),
        i('Check-in', 'Bagaimana cara check-in?', 'Ikuti petunjuk check-in pada e-tiket atau voucher Anda. Siapkan identitas resmi yang sesuai dengan data pemesanan.'),
      ] },
    ],
  },

  logistics: {
    title: 'Logistics / courier / delivery',
    categories: [
      { name: 'Lacak', icon: '📍', items: [
        i('Lacak Paket', 'Bagaimana cara melacak paket saya?', 'Masukkan nomor resi di fitur lacak pada website/aplikasi kami, atau kirimkan nomor resi di sini dan kami bantu cek statusnya.'),
        i('Paket Belum Sampai', 'Paket saya belum sampai, bagaimana?', 'Mohon kirimkan nomor resi Anda. Tim kami akan mengecek posisi terakhir paket dan menindaklanjutinya.'),
        i('Paket Rusak/Hilang', 'Paket saya rusak atau hilang, bagaimana?', 'Mohon kirimkan nomor resi dan foto paket (jika rusak). Tim kami akan memproses laporan Anda sesuai ketentuan pengiriman.'),
      ] },
      { name: 'Kirim Paket', icon: '📦', items: [
        i('Cara Kirim', 'Bagaimana cara mengirim paket?', 'Paket bisa dikirim melalui gerai/agen kami atau dengan layanan penjemputan bila tersedia. Siapkan alamat lengkap dan nomor HP penerima.'),
        i('Cek Ongkir', 'Berapa ongkos kirimnya?', 'Ongkos kirim bergantung pada asal, tujuan, berat, dan layanan. Gunakan fitur cek ongkir di website/aplikasi, atau kirimkan detail tersebut di sini.'),
        i('Barang Terlarang', 'Barang apa yang tidak boleh dikirim?', 'Barang berbahaya, mudah terbakar, ilegal, dan barang lain yang dilarang peraturan tidak dapat dikirim. Daftar lengkap tercantum di syarat dan ketentuan layanan kami.'),
      ] },
    ],
  },

  telco: {
    title: 'Telco / internet provider',
    categories: [
      { name: 'Layanan', icon: '📶', items: [
        i('Daftar Layanan', 'Bagaimana cara berlangganan layanan?', 'Pilih paket melalui website/aplikasi resmi atau gerai kami, isi data pelanggan, lalu ikuti proses pemasangan atau aktivasi.'),
        i('Cek Jangkauan', 'Apakah layanan tersedia di lokasi saya?', 'Kirimkan alamat lengkap atau titik lokasi Anda, kami akan membantu mengecek ketersediaan jaringan.'),
        i('Ganti Paket', 'Bagaimana cara ganti atau upgrade paket?', 'Perubahan paket bisa diajukan melalui aplikasi atau kirimkan nomor pelanggan Anda dan paket yang diinginkan.'),
      ] },
      { name: 'Gangguan', icon: '🛠️', items: [
        i('Internet Lambat/Mati', 'Internet saya mati atau lambat, bagaimana?', 'Coba matikan perangkat (modem/router) selama sekitar 1 menit lalu nyalakan kembali. Jika masih bermasalah, kirimkan nomor pelanggan dan jelaskan gangguannya, kami akan membuatkan laporan.'),
        i('Status Gangguan', 'Bagaimana mengecek laporan gangguan saya?', 'Kirimkan nomor pelanggan atau nomor laporan Anda, kami akan mengecek perkembangannya.'),
      ] },
      { name: 'Tagihan', icon: '🧾', items: [
        i('Cek Tagihan', 'Bagaimana cara mengecek tagihan?', 'Tagihan bisa dilihat di aplikasi atau email tagihan bulanan. Kirimkan nomor pelanggan bila butuh bantuan.'),
        i('Cara Bayar', 'Bagaimana cara membayar tagihan?', 'Tagihan bisa dibayar melalui metode yang tercantum di aplikasi atau tagihan, misalnya virtual account, e-wallet, atau gerai pembayaran.'),
      ] },
    ],
  },

  saas: {
    title: 'Software / SaaS / app',
    categories: [
      { name: 'Akun', icon: '👤', items: [
        i('Cara Daftar', 'Bagaimana cara mendaftar?', 'Daftar melalui halaman registrasi di website atau aplikasi kami menggunakan email Anda, lalu verifikasi email untuk mengaktifkan akun.'),
        i('Lupa Password', 'Saya lupa password, bagaimana?', 'Gunakan fitur lupa password di halaman login. Link reset akan dikirim ke email terdaftar; periksa juga folder spam.'),
        i('Hapus Akun', 'Bagaimana cara menghapus akun?', 'Kirimkan email akun Anda dan permintaan penghapusan. Tim kami akan menjelaskan prosesnya dan data apa yang akan dihapus.'),
      ] },
      { name: 'Langganan', icon: '💳', items: [
        i('Paket & Harga', 'Apa saja paket dan harganya?', 'Daftar paket dan harga terbaru tersedia di halaman harga (pricing) pada website kami.'),
        i('Batalkan Langganan', 'Bagaimana cara membatalkan langganan?', 'Pembatalan bisa dilakukan di menu pengaturan langganan/billing. Kirimkan email akun bila butuh bantuan.'),
        i('Invoice', 'Bagaimana mendapatkan invoice?', 'Invoice tersedia di menu billing pada akun Anda. Kirimkan email akun bila invoice tidak ditemukan.'),
      ] },
      { name: 'Bantuan Teknis', icon: '🛠️', items: [
        i('Lapor Bug', 'Aplikasi error, bagaimana melaporkannya?', 'Mohon kirimkan email akun, langkah yang Anda lakukan sebelum error, pesan error atau screenshot, serta perangkat/browser yang digunakan. Tim kami akan menindaklanjutinya.'),
        i('Panduan', 'Di mana panduan penggunaan?', 'Panduan dan pusat bantuan tersedia di website kami. Sebutkan fitur yang ingin Anda pelajari, kami bantu jelaskan.'),
      ] },
    ],
  },

  games: {
    title: 'Video games / top-up',
    categories: [
      { name: 'Top Up', icon: '💎', items: [
        i('Cara Top Up', 'Bagaimana cara top up?', 'Pilih game dan nominal, masukkan ID game (dan server bila diminta) dengan benar, pilih metode pembayaran, lalu selesaikan pembayaran.'),
        i('Top Up Belum Masuk', 'Top up saya belum masuk, bagaimana?', 'Mohon kirimkan nomor transaksi/invoice, ID game, nominal, dan bukti pembayaran. Tim kami akan mengecek transaksinya.'),
        i('Salah ID Game', 'Saya salah memasukkan ID game, bisa dibatalkan?', 'Kirimkan nomor transaksi dan ID yang benar. Tim kami akan mengecek apakah transaksi masih bisa ditindaklanjuti; top up yang sudah terkirim ke ID lain umumnya tidak dapat ditarik kembali.'),
      ] },
      { name: 'Akun', icon: '🎮', items: [
        i('Akun Hilang', 'Akun game saya hilang atau diretas, bagaimana?', 'Segera ganti password akun terkait dan kirimkan ID akun serta detail kejadian. Jangan pernah membagikan password atau kode OTP kepada siapa pun.'),
        i('Metode Pembayaran', 'Metode pembayaran apa saja yang tersedia?', 'Metode pembayaran yang tersedia ditampilkan di halaman pembayaran, misalnya e-wallet, virtual account, atau pulsa.'),
      ] },
    ],
  },

  education: {
    title: 'Education / courses',
    categories: [
      { name: 'Program', icon: '🎓', items: [
        i('Program Tersedia', 'Program atau kelas apa saja yang tersedia?', 'Daftar program, jadwal, dan biaya tersedia di website kami. Sebutkan bidang atau tujuan belajar Anda, kami bantu rekomendasikan.'),
        i('Cara Daftar', 'Bagaimana cara mendaftar?', 'Pendaftaran dilakukan melalui website atau formulir resmi: pilih program, isi data diri, lalu selesaikan pembayaran. Konfirmasi pendaftaran akan dikirim ke email Anda.'),
        i('Jadwal Kelas', 'Kapan jadwal kelasnya?', 'Jadwal berbeda di setiap program dan angkatan. Sebutkan program yang Anda minati, kami bantu cek jadwal terdekat.'),
      ] },
      { name: 'Belajar', icon: '📚', items: [
        i('Akses Kelas', 'Saya tidak bisa mengakses kelas online, bagaimana?', 'Pastikan login dengan email yang didaftarkan. Jika masih bermasalah, kirimkan email akun dan nama program Anda.'),
        i('Sertifikat', 'Apakah mendapat sertifikat?', 'Ketentuan sertifikat berbeda di setiap program dan tercantum pada halaman program. Sebutkan program Anda, kami bantu cek.'),
        i('Refund', 'Bagaimana kebijakan refund?', 'Ketentuan refund tercantum pada syarat pendaftaran. Kirimkan email akun dan nama program bila ingin mengajukan.'),
      ] },
    ],
  },

  healthcare: {
    title: 'Healthcare / clinic / pharmacy',
    categories: [
      { name: 'Janji Temu', icon: '🩺', items: [
        i('Buat Janji', 'Bagaimana cara membuat janji dengan dokter?', 'Kirimkan nama pasien, layanan atau dokter yang dituju, cabang, serta tanggal dan jam yang diinginkan. Tim kami akan mengecek ketersediaan jadwal.'),
        i('Jadwal Dokter', 'Bagaimana melihat jadwal dokter?', 'Jadwal dokter bisa berbeda di setiap cabang. Sebutkan dokter atau spesialis dan cabang yang Anda maksud.'),
        i('Batalkan Janji', 'Bagaimana membatalkan atau mengubah janji temu?', 'Kirimkan nama pasien serta tanggal dan jam janji temu Anda, kami bantu ubah atau batalkan.'),
      ] },
      { name: 'Layanan', icon: '💊', items: [
        i('Kondisi Darurat', 'Bagaimana jika kondisi darurat?', 'Untuk kondisi darurat medis, segera hubungi 119 atau datang ke IGD rumah sakit terdekat. Layanan chat ini tidak untuk penanganan darurat.'),
        i('Konsultasi', 'Apakah bisa konsultasi kesehatan lewat chat?', 'Chat ini untuk informasi layanan dan jadwal. Diagnosis dan saran pengobatan hanya diberikan oleh tenaga medis saat konsultasi.'),
        i('Asuransi', 'Apakah menerima asuransi atau BPJS?', 'Sebutkan nama asuransi dan cabang yang Anda tuju, kami akan membantu mengecek apakah dapat digunakan.'),
      ] },
    ],
  },

  beauty: {
    title: 'Beauty / salon / spa',
    categories: [
      { name: 'Booking', icon: '📅', items: [
        i('Cara Booking', 'Bagaimana cara booking treatment?', 'Kirimkan nama, treatment yang diinginkan, cabang, serta tanggal dan jam. Tim kami akan mengecek ketersediaan dan mengonfirmasi booking Anda.'),
        i('Ubah Booking', 'Bagaimana mengubah atau membatalkan booking?', 'Kirimkan nama serta tanggal dan jam booking Anda, kami bantu ubah atau batalkan.'),
      ] },
      { name: 'Layanan', icon: '💆', items: [
        i('Daftar Treatment', 'Treatment apa saja yang tersedia?', 'Daftar treatment dan harga tersedia di cabang, website, atau media sosial resmi kami. Sebutkan kebutuhan Anda, kami bantu rekomendasikan.'),
        i('Lokasi & Jam', 'Di mana lokasi dan jam bukanya?', 'Alamat dan jam operasional bisa berbeda di setiap cabang. Sebutkan kota atau cabang yang Anda maksud.'),
        i('Kulit Sensitif', 'Saya punya kulit sensitif atau alergi, apakah aman?', 'Informasikan kondisi kulit atau alergi Anda saat booking dan kepada terapis sebelum treatment, agar produk dan prosedur disesuaikan.'),
      ] },
    ],
  },

  property: {
    title: 'Property / real estate',
    categories: [
      { name: 'Properti', icon: '🏠', items: [
        i('Unit Tersedia', 'Unit apa saja yang tersedia?', 'Sebutkan lokasi, tipe properti, dan kisaran budget Anda, tim kami akan mengirimkan pilihan unit yang tersedia beserta detailnya.'),
        i('Jadwal Survei', 'Bagaimana cara menjadwalkan survei lokasi?', 'Kirimkan nama, nomor HP, properti yang diminati, serta tanggal dan jam yang diinginkan. Tim kami akan mengonfirmasi jadwal survei.'),
        i('Brosur', 'Bisa minta brosur dan daftar harga?', 'Bisa. Sebutkan proyek atau properti yang Anda minati, tim kami akan mengirimkan brosur dan informasi harga terbaru.'),
      ] },
      { name: 'Pembelian', icon: '📝', items: [
        i('Cara Pembayaran', 'Apa saja cara pembayarannya?', 'Pilihan pembayaran (tunai, tunai bertahap, atau KPR) berbeda di setiap proyek. Sebutkan properti yang diminati, kami bantu jelaskan.'),
        i('Syarat KPR', 'Apa syarat pengajuan KPR?', 'Umumnya dibutuhkan identitas, KK, NPWP, dan bukti penghasilan; syarat akhir mengikuti ketentuan bank. Tim kami bisa membantu proses pengajuannya.'),
      ] },
    ],
  },

  automotive: {
    title: 'Automotive / dealer / workshop',
    categories: [
      { name: 'Pembelian', icon: '🚗', items: [
        i('Harga & Tipe', 'Berapa harga dan tipe kendaraan yang tersedia?', 'Sebutkan model yang Anda minati dan kota Anda, tim kami akan mengirimkan daftar tipe, harga, dan promo terbaru.'),
        i('Test Drive', 'Bagaimana cara jadwalkan test drive?', 'Kirimkan nama, nomor HP, model kendaraan, dealer, serta tanggal dan jam yang diinginkan. Tim kami akan mengonfirmasi jadwalnya.'),
        i('Kredit', 'Bagaimana simulasi kredit kendaraan?', 'Sebutkan model, uang muka, dan tenor yang diinginkan, tim kami akan menghitungkan simulasi cicilan sesuai ketentuan leasing.'),
      ] },
      { name: 'Servis', icon: '🔧', items: [
        i('Booking Servis', 'Bagaimana cara booking servis?', 'Kirimkan nama, nomor polisi, model kendaraan, jenis servis atau keluhan, bengkel, serta tanggal dan jam yang diinginkan.'),
        i('Estimasi Biaya', 'Berapa biaya servisnya?', 'Biaya bergantung pada model kendaraan dan jenis pekerjaan. Kirimkan detail kendaraan dan keluhan, kami bantu berikan estimasi.'),
        i('Garansi', 'Apakah kendaraan saya masih garansi?', 'Kirimkan nomor rangka atau nomor polisi dan tanggal pembelian, kami bantu cek status garansinya.'),
      ] },
    ],
  },

  government: {
    title: 'Government / public service',
    categories: [
      { name: 'Layanan', icon: '🏛️', items: [
        i('Persyaratan', 'Apa persyaratan untuk mengurus layanan ini?', 'Sebutkan layanan yang ingin Anda urus, kami akan membantu menjelaskan persyaratan dan alurnya sesuai informasi resmi.'),
        i('Jam Layanan', 'Kapan jam layanan kantor?', 'Jam layanan bisa berbeda di setiap kantor. Sebutkan kantor yang Anda maksud agar kami bisa membantu.'),
        i('Cek Status', 'Bagaimana mengecek status permohonan saya?', 'Kirimkan nomor permohonan atau nomor registrasi Anda, kami bantu cek statusnya.'),
      ] },
      { name: 'Pengaduan', icon: '📣', items: [
        i('Sampaikan Pengaduan', 'Bagaimana cara menyampaikan pengaduan?', 'Silakan tuliskan pengaduan Anda beserta waktu, lokasi, dan kronologi singkat. Pengaduan akan diteruskan kepada petugas yang berwenang.'),
        i('Biaya Layanan', 'Apakah layanan ini dipungut biaya?', 'Sebutkan layanan yang Anda maksud, kami bantu jelaskan biaya resmi bila ada. Selalu gunakan kanal pembayaran resmi dan minta bukti pembayaran.'),
      ] },
    ],
  },

  nonprofit: {
    title: 'Non-profit / community',
    categories: [
      { name: 'Donasi', icon: '💝', items: [
        i('Cara Donasi', 'Bagaimana cara berdonasi?', 'Donasi dapat disalurkan melalui kanal resmi yang tercantum di website atau media sosial kami. Pastikan rekening atau tautan donasi atas nama organisasi kami.'),
        i('Bukti Donasi', 'Apakah saya mendapat bukti donasi?', 'Kirimkan nama, nominal, dan tanggal donasi, kami bantu kirimkan konfirmasi atau bukti donasi.'),
        i('Laporan', 'Bagaimana penyaluran donasi dilaporkan?', 'Laporan kegiatan dan penyaluran dipublikasikan melalui kanal resmi kami. Sebutkan program yang Anda dukung untuk informasi lebih lanjut.'),
      ] },
      { name: 'Relawan', icon: '🙌', items: [
        i('Jadi Relawan', 'Bagaimana cara menjadi relawan?', 'Kirimkan nama, kota, dan bidang yang Anda minati, tim kami akan menginformasikan kegiatan relawan yang tersedia.'),
        i('Kerja Sama', 'Bagaimana mengajukan kerja sama?', 'Kirimkan nama instansi, kontak, dan ringkasan usulan kerja sama, tim kami akan menghubungi Anda.'),
      ] },
    ],
  },

  other: {
    title: 'General business',
    categories: [
      { name: 'Informasi', icon: 'ℹ️', items: [
        i('Produk & Layanan', 'Apa saja produk dan layanan yang tersedia?', 'Informasi produk dan layanan tersedia di website dan media sosial resmi kami. Sebutkan kebutuhan Anda, kami bantu jelaskan.'),
        i('Jam Operasional', 'Kapan jam operasional?', 'Sebutkan lokasi atau layanan yang Anda maksud, kami bantu informasikan jam operasionalnya.'),
        i('Lokasi', 'Di mana lokasinya?', 'Sebutkan kota atau area Anda, kami bantu informasikan lokasi terdekat.'),
      ] },
      { name: 'Pesanan', icon: '🛒', items: [
        i('Cara Pesan', 'Bagaimana cara memesan?', 'Sebutkan produk atau layanan yang diinginkan beserta jumlah dan kontak Anda, tim kami akan memandu proses pemesanan.'),
        i('Cek Pesanan', 'Bagaimana mengecek status pesanan saya?', 'Kirimkan nomor pesanan atau nama dan nomor HP yang digunakan saat memesan, kami bantu cek statusnya.'),
        i('Keluhan', 'Saya ingin menyampaikan keluhan.', 'Mohon maaf atas ketidaknyamanannya. Silakan jelaskan masalahnya beserta nomor pesanan (bila ada) dan foto pendukung, kami akan menindaklanjutinya.'),
      ] },
    ],
  },
};

export function starterPack(type: string): StarterPack | null {
  if (type === 'marketplace') type = 'ecommerce'; // same shopper FAQ (owner 2026-12-08)
  return Object.prototype.hasOwnProperty.call(STARTER_PACKS, type) ? STARTER_PACKS[type]! : null;
}

/** Suggested Services tree for a pack: one card per category. */
export function starterMenu(pack: StarterPack): Array<{ label: string; icon: string; subs: Array<{ label: string; text: string }> }> {
  return pack.categories.map((c) => ({ label: c.name, icon: c.icon, subs: c.items.map((it) => ({ label: it.label, text: it.question })) }));
}
