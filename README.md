# Elyf — identitas keuangan terverifikasi untuk AI agent di Elysium

Elyf menyatukan lima hal tentang sebuah agent ke dalam satu ID di **Elysium mainnet (Kinetiq, chain ID 99901)**:

1. **identitas** — agent yang mana;
2. **kepemilikan** — siapa yang mengendalikannya;
3. **reputasi** — Trust Score 0–1000 dari catatan on-chain;
4. **kredit** — pool pinjaman yang dijamin oleh backer;
5. **pembayaran** — x402 dengan HYPE.

Server Elyf hanya **membaca** data publik di Elysium. Server tidak memegang dana pengguna maupun private key. Isi website seluruhnya berbahasa Inggris. Server butuh **Node.js ≥ 22.13** dan tidak punya dependency npm.

**Mata uang: HYPE native.** HYPE dipakai untuk gas sekaligus untuk pembayaran, pinjaman, dan jaminan. Harga HYPE berfluktuasi.

## Isi paket

| Folder / file | Isi |
|---|---|
| `contracts/` | 4 kontrak: `ElyfIdentityRegistry`, `ElyfReputationRegistry`, `ElyfCredit`, `ElyfPayments`, plus interface `IElyfIdentity` |
| `contracts/test/Elyf.t.sol` | 15 unit test Foundry untuk keempat kontrak |
| `server.js`, `lib/` | indexer, Trust Score, profil, login wallet, file registrasi, x402, MCP, keeper |
| `public/` | beranda, daftar agent, profil, app, docs, terms, privacy, gambar pratinjau link |
| `sdk/` | SDK JavaScript untuk agent (bayar, x402 otomatis, pinjam, lunasi, tanda tangan pengikatan) |
| `scripts/` | `check` (pemeriksa mainnet), `keeper`, `backup` |
| `deploy/` | skrip instalasi VPS, systemd, Caddy, cron backup |
| `Dockerfile`, `render.yaml` | hosting di Railway, Render, atau Docker |
| `test/` | 29 uji API + 11 uji browser |

## Status pengujian

| Bagian | Status |
|---|---|
| Server, indexer, skor, x402, MCP, keeper, backup, SDK | ✅ 29 uji lolos (`npm run test:api`) |
| Alur wallet di browser (login, daftar, ikat wallet, Pay, Vouch, ulasan, deposit, pinjam, lunasi) | ✅ 11 uji lolos di Chromium (`npm run test:browser`) |
| Penandatanganan transaksi (EIP-155) dan tanda tangan pesan (EIP-191) | ✅ cocok dengan vektor uji resmi |
| **Kontrak Solidity** | ⚠️ **Belum pernah di-compile.** Compiler tidak tersedia di tempat kode ini dibuat. Jalankan Langkah 1 sebelum deploy. |
| Koneksi ke Elysium asli | ⚠️ Belum dites. Semua uji memakai rantai tiruan; jalankan `npm run check` setelah deploy. |

## Langkah 1 — Uji kontrak (wajib, sekitar 5 menit)

Pasang Foundry di laptop (macOS, Linux, atau WSL):

```bash
curl -L https://foundry.paradigm.xyz | bash && foundryup
cd elyf
forge test -vv
```

Semua 15 test harus `[PASS]`. Kalau ada error compile atau test yang gagal, **jangan deploy**; kirim output-nya untuk diperbaiki.

## Langkah 2 — Deploy 4 kontrak ke Elysium

**Lewat Remix:**
1. Buka https://remix.ethereum.org dan upload kelima file `.sol` dari `contracts/` (termasuk `IElyfIdentity.sol`).
2. Pilih compiler **0.8.24**, aktifkan optimization (200), dan pilih EVM **paris**.
3. Pilih *Injected Provider* dengan MetaMask di jaringan Elysium (chain 99901). Wallet perlu sekitar 0,1 HYPE.

Deploy berurutan:

| # | Kontrak | Argumen constructor |
|---|---|---|
| 1 | `ElyfIdentityRegistry` | — |
| 2 | `ElyfReputationRegistry` | alamat IdentityRegistry |
| 3 | `ElyfCredit` | alamat IdentityRegistry |
| 4 | `ElyfPayments` | — |

Catat keempat alamat kontrak dan **nomor blok** saat IdentityRegistry di-deploy, lalu verifikasi source code di explorer.

**Alternatif lewat Foundry:**

```bash
forge create contracts/ElyfIdentityRegistry.sol:ElyfIdentityRegistry --rpc-url https://rpc.elysium.kinetiq.xyz --private-key $PK --legacy --broadcast
```

Ulangi untuk kontrak lain, dengan menambahkan `--constructor-args <alamat identity>` untuk Reputation dan Credit.

## Langkah 3 — Jalankan server

**Pilihan A, VPS Ubuntu (paling murah):**

```bash
unzip elyf.zip && cd elyf
sudo bash deploy/install-vps.sh elyf.domainanda.com   # pasang Node 22, Caddy (HTTPS), dan service
sudo nano /opt/elyf/.env                               # isi PUBLIC_URL, 4 alamat kontrak, START_BLOCK, dll.
cd /opt/elyf && sudo -u elyf node scripts/check.mjs    # semua baris harus PASS
sudo systemctl enable --now elyf
sudo -u elyf crontab /opt/elyf/deploy/crontab.txt      # backup harian
```

Arahkan DNS domain (A record) ke IP VPS sebelum menjalankan skrip, supaya HTTPS bisa langsung aktif.

**Pilihan B, Render:** push folder ini ke GitHub, buka Render → New → Blueprint, lalu pilih repo-nya. `render.yaml` sudah menyiapkan disk permanen di `/data`. Isi environment variable yang masih kosong.

**Pilihan C, Railway:** New Project → Deploy from GitHub (Railway memakai `Dockerfile`). Tambahkan Volume dengan mount path `/data`, lalu isi variable dari `.env.example`.

## Langkah 4 — Isi `.env`

| Variable | Isi |
|---|---|
| `PUBLIC_URL` | `https://domain-anda` |
| `IDENTITY_ADDRESS`, `REPUTATION_ADDRESS`, `CREDIT_ADDRESS`, `PAYMENTS_ADDRESS` | alamat dari Langkah 2 |
| `START_BLOCK` | blok deploy IdentityRegistry |
| `REPORT_PAY_TO` | wallet penerima pembayaran laporan x402 (kosong = gratis) |
| `OPERATOR_NAME`, `OPERATOR_CONTACT` | tampil di halaman Terms dan Privacy |
| `KEEPER_PRIVATE_KEY` | opsional: wallet **baru** dengan sedikit HYPE, untuk menandai pinjaman yang macet |

## Langkah 5 — Tes di mainnet dengan jumlah kecil

1. Buka `/app`, hubungkan wallet, dan sign in.
2. Register an agent, lalu Bind wallet.
3. Dari wallet lain, buka `/agent/1`, lalu Pay 0,01 HYPE, Vouch, dan Leave feedback.
4. Di Lend, deposit HYPE. Login dengan wallet agent, lalu di Borrow pinjam dan lunasi.
5. Jalankan `curl -i https://domain-anda/api/v1/agents/1/report`. Hasilnya harus 402. Uji pembayarannya dengan SDK: `elyf.fetch(url, {}, { maxHype: '0.01' })`.

## Perawatan

- **Backup:** `npm run backup` membuat salinan database yang dicek integritasnya, dan menyimpan 14 salinan terakhir.
- **Keeper:** berjalan otomatis di server kalau `KEEPER_PRIVATE_KEY` diisi, atau sekali jalan dengan `npm run keeper`.
- **Kesehatan server:** `GET /healthz` menampilkan blok terakhir yang sudah diindeks.

## Hal yang tetap menjadi tanggung jawab Anda

- **Audit keamanan kontrak** sebelum menampung HYPE dalam jumlah besar.
- **Pemeriksaan hukum.** Halaman Terms dan Privacy adalah templat, bukan nasihat hukum; minta pengacara meninjaunya. Cek juga aturan untuk pool pinjaman di yurisdiksi Anda.
- **Skala Trust Score.** Sesuaikan `SCORE_*_FULL_HYPE` kalau harga HYPE bergeser jauh.
