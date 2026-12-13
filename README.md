# TOKO ACIL Discord Bot — Agent Pack

Paket ini berisi PRD, aturan kerja agent, dan skill modular agar coding agent tidak perlu menebak kebutuhan toko.

## Isi paket

- `PRD.md` — kebutuhan produk, alur, database, keamanan, acceptance criteria, dan roadmap.
- `AGENTS.md` — aturan kerja wajib untuk agent.
- `skills/toko-acil-store-domain/SKILL.md` — domain dan aturan bisnis TOKO ACIL.
- `skills/discordjs-bot-engineering/SKILL.md` — arsitektur Discord.js dan interaction handling.
- `skills/sqlite-order-integrity/SKILL.md` — SQLite, transaksi, migrations, dan konsistensi order.
- `skills/roblox-account-age-check/SKILL.md` — pemeriksaan umur akun Roblox 14 hari.
- `skills/discord-bot-security/SKILL.md` — security, permission, secrets, dan privacy.
- `references/official-docs.md` — tautan dokumentasi yang harus diperiksa agent.

## Cara pakai

1. Ekstrak folder `toko-acil-discord-bot-agent-pack` ke root repository proyek bot.
2. Gabungkan isi `AGENTS.md` dengan aturan agent yang sudah ada. Jangan menimpa aturan khusus repository yang masih valid.
3. Pastikan agent mendukung Agent Skills (`SKILL.md`). Daftarkan folder `skills/` sebagai skill/capability directory sesuai dokumentasi agent yang dipakai.
4. Minta agent membaca `PRD.md` dan `AGENTS.md` sebelum implementasi.
5. Mulai dari Phase 0, jangan meminta agent membangun semua fase dalam satu prompt.

## Prompt awal untuk agent

```text
Baca AGENTS.md, PRD.md, dan semua skill yang relevan. Audit repository dan environment terlebih dahulu. Jangan langsung menulis fitur. Laporkan kondisi codebase, dependency/runtime, risiko kompatibilitas, komponen yang bisa digunakan ulang, dan implementation plan berurutan sesuai fase PRD. Jangan mengubah keputusan produk. Setelah audit, implementasikan hanya Phase 0 dan verifikasi dengan formatter, typecheck, test, dan build. Jangan mengklaim test berhasil jika belum dijalankan.
```

## Catatan

Skill komunitas yang ditemukan secara online hanya referensi tambahan. Baca isinya dan audit sebelum dipasang. Paket skill di sini dibuat khusus untuk kebutuhan TOKO ACIL dan menjadi baseline yang lebih spesifik.

## Pengembangan Lokal (Phase 0 – Phase 4 / Store MVP Lengkap)

Prasyarat: **Node.js >= 24.17.0** (menggunakan modul bawaan `node:sqlite`, tanpa perlu kompilasi native addon).

1. Salin `.env.example` menjadi `.env` dan isi nilai konfigurasi lokal (`DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`, opsional `INVENTORY_ENCRYPTION_KEY` untuk stok `AUTO`, serta opsional `ROBLOX_OPEN_CLOUD_API_KEY` untuk `/cek-roblox` via Open Cloud v2) — jangan pernah commit `.env`:
   ```bash
   cp .env.example .env
   ```
2. Pasang dependencies:
   ```bash
   npm install
   ```
3. Jalankan migrasi SQLite dan cek status:
   ```bash
   npm run db:migrate
   npm run db:status
   ```
4. Daftarkan slash commands ke guild Discord secara eksplisit (tidak dilakukan otomatis di setiap startup):
   ```bash
   npm run commands:deploy
   ```
5. Jalankan bot:
   ```bash
   # Mode development
   npm run dev

   # Mode production (setelah npm run build)
   npm run build
   npm start
   ```
6. Command yang tersedia (17 command — Store MVP + PRD v2.1 Lengkap):
   - **Store Operations**:
     - `/setup`, `/config`, `/status` — Setup awal, konfigurasi aktif, dan status kesehatan bot & SQLite.
     - `/produk`, `/shop`, `/order`, `/pesanan` — Katalog produk/varian, single checkout, bukti bayar, dan ticket privat.
     - `/payment-method`, `/stok`, `/order-admin`, `/report` — Pembayaran manual, stok AUTO terenkripsi, pengiriman hybrid, dan laporan omzet IDR.
     - `/cek-roblox` — Cek umur akun Roblox minimum 14 hari UTC.
     - `/refund` — Alur refund manual dengan konfirmasi off-platform.
   - **Roblox Creator Tools (PRD v2.1)**:
     - `/accounts` — Daftar akun Roblox tertaut milik Anda (tanpa membocorkan token OAuth).
     - `/configure rblx-usn|unlink|view|add|remove`, `/configure category create|groups|rename|order|delete`, serta `/configure layout|layout-view|help` — Penautan OAuth 2.0 + PKCE, manajemen grup & kategori (`Uncategorized` default), dan kustomisasi layout respons aman (allowlist `{variables}`, preview, versi, rollback).
     - `/check asset` & `/check payout` — Cek detail asset/game pass (tanpa mengarang harga regional) dan laporan read-only kesiapan payout grup (pagination 15 grup/halaman, urutan kategori, hitung mundur UTC, fallback `UNKNOWN`/`NEEDS_MANUAL_REVIEW`, nol mutasi payout).
     - `/market index|browse|group|ideas|lookalike` — Indeks pasar terpisah dari toko, browse terfilter, analitik grup berlabel metrik jujur, ide heuristik Owner-only, dan lookalike dengan status jujur `FEATURE_NOT_CONFIGURED` bila model visual belum dikonfigurasi.
7. Verifikasi kualitas kode dan build:
   ```bash
   npm run format:check
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```

Lihat detail skema dan prosedur migrasi di [docs/MIGRATIONS.md](docs/MIGRATIONS.md), serta panduan produksi, _least-privilege permissions_, backup/restore (`npm run db:backup` / `npm run db:verify-backup`), dan rotasi token di [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
