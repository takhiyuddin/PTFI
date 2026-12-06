# PT Freeport Indonesia — Mine Operations Control Dashboard

Dashboard operasional tambang bawah tanah (*Underground Mine Operations Control Dashboard & Telemetry Backend*) untuk pemantauan produksi, armada, ventilasi, keselamatan/TARP, lingkungan (ModADA & ARD), serta pelacakan personel secara *real-time*.

---

## Fitur Utama

- **12 Mode Lensa Peta (*Lensa Peta*)** — Navigasi cepat antar mode operasional (*Crew & Shift Overview*, *Equipment Health*, *Ventilation & Airflow*, *Remote Ops & CCTV*, *Spatial Block Map*, *Drilling & Blasting*, *Geothermal & Temp*, *Camp & Logistics*, *Access Control*, *PPE / APD Compliance*, *Haulage & Rail Routing*, *Ecology & Tailings*).
- **Timeline Operasional 30 Hari × 2 Shift** — Pemantauan shift Siang/Malam, *highlight* aktivitas, dan histori operasional.
- **Live Telemetry (SSE)** — Pembaruan status dan metrik secara *real-time* melalui Server-Sent Events.
- **Keamanan & Autentikasi** — Hash password `scrypt`, RBAC (*Role-Based Access Control*), WebAuthn (*Face ID*), auto-lock terminal, dan audit log.
- **PWA Ready** — Mendukung *Service Worker* (`sw.js`) dan `manifest.webmanifest`.

---

## Persyaratan Sistem

- **Node.js** `>= 22.5.0` (menggunakan modul bawaan `node:sqlite`)
- **Docker** *(opsional, untuk deployment container)*

---

## Struktur Project

```text
├── server.js             # Backend HTTP server, SQLite, SSE, & API
├── index.html            # Antarmuka utama dashboard
├── features.js           # Logika fitur UI & koneksi SSE
├── features.css          # Styling komponen & panel kontrol
├── sw.js                 # Service Worker (PWA)
├── manifest.webmanifest  # Web App Manifest
├── lib/                  # Modul pendukung backend
├── data/                 # Penyimpanan database SQLite lokal
├── test/                 # Automated test suite
├── Dockerfile            # Konfigurasi container Node.js 22
├── railway.json          # Konfigurasi deploy Railway
└── render.yaml           # Blueprint deploy Render
```

---

## Menjalankan Secara Lokal

1. Pastikan Node.js versi `>= 22.5.0` sudah terpasang:
   ```bash
   node -v
   ```
2. Jalankan server:
   ```bash
   npm start
   ```
3. Buka browser dan akses:
   `http://127.0.0.1:3000`

### Menjalankan Pengujian

```bash
npm test
```

---

## Deployment (Railway / Render / Docker)

Project ini menggunakan *long-running Node.js server* dan database SQLite lokal di folder `data/`, sehingga **tidak** cocok untuk platform *serverless* seperti Vercel. Gunakan **Railway**, **Render**, atau **Docker**:

- **Environment Variables:**
  - `NODE_ENV=production`
  - `HOST=0.0.0.0` *(otomatis aktif jika `PORT` diset)*
  - `PORT=3000` *(atau sesuai port yang diberikan platform, misalnya `8080` di Railway)*
- **Persistent Storage:**
  - Mount volume/disk ke `/app/data` agar data SQLite tidak hilang saat redeploy.
