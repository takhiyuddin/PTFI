# PT Freeport Indonesia — Mine Operations Control Dashboard

Dashboard operasional tambang bawah tanah (_Underground Mine Operations Control Dashboard & Telemetry Backend_) untuk pemantauan produksi, armada, ventilasi, keselamatan/TARP, lingkungan (ModADA & ARD), serta pelacakan personel secara _real-time_.

---

## Fitur Utama

- **12 Mode Lensa Peta (_Lensa Peta_)** — Navigasi cepat antar mode operasional (_Crew & Shift Overview_, _Equipment Health_, _Ventilation & Airflow_, _Remote Ops & CCTV_, _Spatial Block Map_, _Drilling & Blasting_, _Geothermal & Temp_, _Camp & Logistics_, _Access Control_, _PPE / APD Compliance_, _Haulage & Rail Routing_, _Ecology & Tailings_).
- **Timeline Operasional 30 Hari × 2 Shift** — Pemantauan shift Siang/Malam, _highlight_ aktivitas, dan histori operasional.
- **Live Telemetry (SSE)** — Pembaruan status dan metrik secara _real-time_ melalui Server-Sent Events.
- **Keamanan & Autentikasi** — Hash password `scrypt`, RBAC (_Role-Based Access Control_), WebAuthn (_Face ID_), auto-lock terminal, dan audit log.
- **PWA Ready** — Mendukung _Service Worker_ (`sw.js`) dan `manifest.webmanifest`.

---

## Persyaratan Sistem

- **Node.js** `>= 22.5.0` (menggunakan modul bawaan `node:sqlite`)
- **Docker** _(opsional, untuk deployment container)_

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

Project ini menggunakan _long-running Node.js server_ dan database SQLite lokal di folder `data/`, sehingga **tidak** cocok untuk platform _serverless_ seperti Vercel. Gunakan **Railway**, **Render**, atau **Docker**:

- **Environment Variables:**
  - `NODE_ENV=production`
  - `HOST=0.0.0.0` _(otomatis aktif jika `PORT` diset)_
  - `PORT=3000` _(atau sesuai port yang diberikan platform, misalnya `8080` di Railway)_
- **Persistent Storage:**
  - Mount volume/disk ke `/app/data` agar data SQLite tidak hilang saat redeploy.
