# Plan — Campaign → Gamification, Fase 1 (Paspor Stempel + editor tema)

Sumber: `scripts/AICS_Gamification.md`. Keputusan owner 2026-12-13:
stempel dari **kode stempel harian**; cakupan **Paspor + editor tema**.

## Dibangun di atas yang sudah ada
- `campaigns` (status, periode, kuota, reward_mode, voucher pool/auto-code),
  `campaign_vouchers` + `redeemVoucher` (sudah anti tukar-ganda), identitas
  pemain (`campaign_players`, link akun), RG guard, `campaignTurn` di chat,
  pola token halaman `/play/:token`.

## 1. Data (migration 131)
- `campaigns.type` += `passport`. Config draft mengikuti JSON di spec §6
  (template, theme, logo, screens, rules {target, dailyLimit=1,
  durationDays, participantLimit}, reward {validDays, …}, teks per layar).
- `campaign_assets` — per market (+company opsional), kind (logo_light,
  logo_dark, cover, background, stamp, reward, share), mime, ukuran, dimensi,
  sha256, file di `data/campaign-assets/<market>/<sha>.<ext>`, archived_at.
- `campaign_versions` — snapshot config + daftar aset saat **Terbitkan**;
  peserta terkunci ke versi saat bergabung; tombol "Pulihkan versi".
- `campaign_stamp_codes` — satu kode acak per campaign per hari lokal.
- `campaign_passports` (campaign, versi, customer_key, joined_at,
  expires_at, completed_at, voucher_id, is_test) + `campaign_stamps`
  (UNIQUE passport+hari lokal → maks 1 stempel/hari, idempotent).
- `campaign_events` — welcome_viewed, joined, stamp_earned,
  mission_completed, voucher_issued, voucher_redeemed (+versi, is_test).

## 2. Chat
- **MAIN** → kirim tautan halaman paspor (token, 30 menit) untuk paspor
  aktif di brand itu. **PROGRES** → "2 dari 3 stempel, batas {tanggal}".
- **Kode stempel** (mis. `STEMPEL K7Q2M` atau kode saja) → stempel hari ini.
  Salah kode dibatasi 5×/hari per customer (anti tebak). Transaksi kedua
  hari yang sama → "Stempel hari ini sudah masuk".
- **HADIAH** tetap daftar campaign, ditambah voucher aktif milik customer.
- Stempel ke-N → voucher terbit (pool atau auto-code, masa berlaku dari
  config). Kuota peserta penuh → pendaftaran ditutup, peserta lama tetap
  dapat durasi penuh. RG guard berlaku sama seperti game lain.

## 3. Halaman main mobile (ber-brand)
- `/g/:token` server-rendered dari **versi terbit**: layar Pembuka,
  Persetujuan/Panduan, Bermain (paspor + stempel), Hasil, Voucher, Sudah
  ditukar, Misi berakhir. Teks dari config (variabel {batas_misi},
  {batas_voucher}, {jumlah}…). Hormati reduced-motion, status pakai teks +
  simbol, tombol ≥48 px. Kode voucher tidak pernah ada di kartu berbagi.

## 4. Editor di dashboard (tab baru **Gamification**)
- Daftar campaign + **Buat campaign** → pilih template (Paspor aktif; 7
  game lain tampil "segera") atau salin campaign lama.
- Tata letak 3 panel: kiri = daftar layar + koleksi aset; tengah =
  pratinjau langsung (iframe halaman yang sama, mode draft) lebar
  360/390/430/desktop; kanan = properti objek terpilih (klik objek di
  pratinjau → terpilih). Atas = nama, status simpan, undo/redo, terbitkan.
- Kontrol angka/slider (posisi kiri/tengah/kanan, lebar logo 64–160 px,
  titik fokus sampul, visibilitas) — **bukan** drag-drop bebas di Fase 1.
- 3 tema premium (Heritage, Atelier, Midnight) + saran palet dari logo;
  peringatan kontras < 4,5:1.
- Urutan nilai: layar → campaign → default brand → template, dengan label
  asal nilai dan "Kembali ke bawaan".
- Mode uji: pilih keadaan (baru, sebagian, berhasil, hari sama, kuota
  habis, berakhir) — tidak menyentuh stok, voucher, atau statistik.
- Kode stempel hari ini tampil besar + tombol cetak/salin untuk kasir.

## 5. Upload aset (aman)
- Batas 2 MB logo/ikon, 5 MB gambar besar; cek isi file + dimensi di
  server (bukan dari nama file). SVG ditolak bila ada script/referensi
  eksternal/event handler. Aset hanya terlihat & terpasang oleh market
  pemiliknya (dicek juga saat dipasang via ID). Gagal → aset lama tetap.
- **Perlu persetujuan: install paket `sharp`** untuk turunan WebP mobile,
  crop, dan saran palet dari logo. Tanpa `sharp`: file asli disimpan apa
  adanya dan saran palet dilewati.

## 6. Laporan
- Funnel per versi: dilihat → bergabung → stempel 1/2/3 → selesai →
  voucher terbit → ditukar; partisipasi, penyelesaian, penukaran sesuai
  definisi spec §7. Ekspor CSV.

## Di luar Fase 1
7 game lain, QR outlet, referral, verifikasi POS/e-commerce otomatis,
drag-drop bebas, pengingat otomatis (pakai fitur Broadcast yang ada).

## Verifikasi (QA rule 4a/4b)
- Unit: aturan stempel (hari lokal Jakarta, batas 1/hari, durasi, kuota),
  kontras, validasi SVG/PNG/JPEG/WebP, urutan nilai.
- E2E: gabung → stempel hari 1, hari sama ditolak, hari 2, hari 3 →
  voucher; kuota penuh; misi berakhir; versi terkunci setelah terbit
  ulang; aset market lain tidak bisa dipasang; mode uji tidak mengubah stok.
- Bukti live: simulasi chat MAIN/kode/PROGRES di sandbox + baris DB +
  screenshot halaman pratinjau.
- Versi: patch bump per fungsi; minor bump saat Fase 1 selesai.
