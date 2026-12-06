# Dokumentasi Alur Sistem — PTFI Mine Operations Dashboard

Dokumen ini disusun dari pembacaan langsung kode di dalam `PT_Freeport_Indonesia.zip` (`server.js`, `lib/db.js`, `lib/seed.js`, `lib/ops-extensions.js`, `lib/webauthn.js`, `index.html`, `features.js`, `test/app.test.js`). Semua nama proses, fungsi, endpoint, dan tabel merujuk ke kode tersebut.

## 0. Gambaran Teknis (hasil analisis kode)

| Aspek | Temuan di kode |
|---|---|
| Runtime | Node.js >= 22.5 dengan modul bawaan `node:http` dan `node:sqlite` (tanpa Express, tanpa ORM) |
| Routing | Manual: `http.createServer` -> `/api/*` ke `handleApi(req, res, url)`, selain itu ke `serveStatic` |
| "Controller" | Tidak ada file controller terpisah. Logika berada di blok `if (pathname === ... && method === ...)` di dalam `handleApi`, ditambah helper di `lib/ops-extensions.js` |
| Database | SQLite (`data/ptfi.db`), 16 tabel dibuat oleh `openDatabase()` di `lib/db.js` |
| Frontend | Satu halaman: `index.html` (login, dashboard, peta) + `features.js` (API, SSE, auto-lock, WebAuthn, panel ROC) |
| Realtime | Server-Sent Events di `GET /api/telemetry/stream`, tick tiap 3 detik oleh `buildTelemetrySnapshot` |
| Autentikasi | Password scrypt, sesi token (hash SHA-256 di tabel `sessions`, TTL 12 jam), WebAuthn/passkey |
| Registrasi mandiri | **Tidak ada.** Akun hanya dibuat oleh `mine.director` lewat `POST /api/users` |
| Role Guest | **Tidak ada.** Tanpa login hanya bisa mengakses: file statis, `/api/health`, login, login WebAuthn, dan `POST /api/telemetry/ingest` dengan `X-API-Key` |

---

## 1. Ringkasan Sistem dan Aktor

Sistem adalah dashboard kendali operasi tambang bawah tanah (area **GBC**, **DMLZ**, **BGS**) dengan 4 modul halaman: `production`, `personnel`, `safety`, `ecology`.

### 1.1 Aktor

| Aktor (username) | Role | Modul (`pages`) | Izin server (`PERM` di `server.js`) | Fitur utama |
|---|---|---|---|---|
| `mine.director` | Mine Operations Director | production, personnel, safety, ecology | `*` (semua) | Manajemen pengguna, reset status (`resetdb`), jadwal laporan, rotasi API key telemetri, backup SQLite, seluruh aksi operasi |
| `ops.prod` | Production Superintendent | production | wet, unit, notes, wo, blast, incident, broadcast | Flag drawpoint, status/penugasan unit, Work Order CMMS, jadwal peledakan, lapor insiden, siaran |
| `hr.workforce` | HR & Workforce Lead | personnel | notes, personnel, broadcast | Ubah status/penempatan personel (fit-to-work), siaran |
| `ug.safety` | Underground Safety Officer | safety | wet, restr, ack, notes, thresholds, blast, incident, broadcast | Batasi akses blok (restr), acknowledge alarm, ubah ambang alarm, peledakan, insiden TARP, konfigurasi CCTV dan notifikasi |
| `env.tailings` | Environmental & Tailings Lead | ecology | ack, notes, incident, broadcast | Acknowledge alarm ekologi, catatan, lapor insiden, siaran |
| Sensor / SCADA eksternal | Sistem eksternal | - | Header `X-API-Key` | Kirim paket telemetri RFID, ekologi, gas/ventilasi ke `POST /api/telemetry/ingest` |
| Kanal notifikasi | Sistem eksternal | - | - | Menerima webhook dan pesan Telegram dari `dispatchExternalNotification` |

Catatan perilaku `hasPerm(user, perm)`: jika username tidak ada di `PERM`, pengguna dengan `pages.length >= 4` otomatis mendapat `*`, selain itu tidak punya izin tulis.

### 1.2 Peta Routing (`handleApi`)

| Kelompok | Endpoint | Syarat akses |
|---|---|---|
| Publik | `GET /api/health`, `POST /api/auth/login`, `POST /api/auth/webauthn/login-options`, `POST /api/auth/webauthn/login-verify` | Tanpa sesi (login dibatasi 10 percobaan / 5 menit) |
| Ingest sensor | `POST /api/telemetry/ingest` | `X-API-Key` valid **atau** sesi login |
| Sesi | `GET /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/unlock`, `POST /api/auth/change-password` | Sesi login |
| Passkey | `POST /api/auth/webauthn/register-options`, `.../register-verify`, `GET .../credentials`, `DELETE .../credentials/:id` | Sesi login |
| Pengguna | `GET/POST /api/users`, `PATCH /api/users/:username` | Hanya `mine.director` |
| Operasi | `GET /api/ops/bootstrap`, `POST /api/ops/action`, `GET /api/telemetry/stream` (SSE) | Sesi login; `ops/action` cek izin per `kind` |
| Audit | `GET/POST /api/audit` | Sesi login |
| Personel | `GET /api/personnel`, `PATCH /api/personnel/:empId` | PATCH butuh `personnel` atau Director |
| Work Order | `GET/POST /api/work-orders`, `PATCH /api/work-orders/:id` | `wo` atau `unit` |
| Peledakan | `GET/POST /api/blasts`, `PATCH /api/blasts/:id` | `blast` |
| Insiden | `GET/POST /api/incidents`, `PATCH /api/incidents/:id` | POST: `incident`; PATCH: `incident` atau `ack` |
| Siaran | `GET/POST /api/broadcasts` | POST: `broadcast` |
| CCTV | `GET /api/cctv/feeds`, `POST /api/cctv/config` | POST: `unit`, Director, atau `ug.safety` |
| Laporan | `GET/POST /api/reports/schedule` (POST Director), `POST /api/reports`, `GET /api/reports/handover.csv` | Sesi login |
| Telemetri admin | `GET /api/telemetry/ingest`, `POST /api/telemetry/key/rotate` | Rotasi: Director / `it.sec` / `*` |
| Lampiran | `GET/POST /api/attachments`, `GET .../:id/download`, `DELETE /api/attachments/:id` | Sesi login |
| Notifikasi | `GET/POST /api/notifications/config`, `POST /api/notifications/test`, `GET /api/notifications/deliveries` | POST config: Director / `it.sec` / `ug.safety` / `*` |
| Backup | `GET/POST /api/backups`, `GET /api/backups/:file` | POST dan unduh: Director / `it.sec` / `*` |

---

## 2. Flowchart

### 2.1 Flowchart A1 — Autentikasi: Login Password dan Pemulihan Sesi

```mermaid
flowchart TD
    A([Mulai: pengguna membuka aplikasi]) --> B["serveStatic melayani index.html, features.js, sw.js"]
    B --> C["Frontend memanggil GET /api/auth/me"]
    C --> D{"authenticate: token valid?"}
    D -->|Ya| E["enterDashboard dengan isRestore = true"]
    D -->|Tidak| F["Tampil loginView"]
    F --> G["Submit loginForm: POST /api/auth/login"]
    G --> H{"checkRateLimit login:ip:username tidak lebih dari 10 per 5 menit?"}
    H -->|Tidak| H1["429 Terlalu banyak percobaan login"]
    H1 --> F
    H -->|Ya| I["SELECT users WHERE LOWER username atau LOWER emp_id"]
    I --> J{"User ada, active = 1, dan verifyPassword scrypt cocok?"}
    J -->|Tidak| J1["appendAudit denied = 1: Autentikasi locked ke failed"]
    J1 --> J2["401 Username atau kata sandi tidak valid"]
    J2 --> F
    J -->|Ya| K["resetRateLimit"]
    K --> L["createSession: INSERT sessions token_hash SHA-256, TTL 12 jam, cookie ptfi_sid HttpOnly"]
    L --> M["appendAudit: Sesi Login offline ke online"]
    M --> N["200 user dan token, header Set-Cookie"]
    N --> O["Frontend simpan token di localStorage, jalankan ptfiPreload"]
    O --> E
    E --> P["Halaman awal = pages pertama milik user, ptfiOnEnter"]
    P --> Q([Dashboard aktif])
```

### 2.2 Flowchart A2 — Autentikasi: Login WebAuthn (Biometrik) dan Pendaftaran Passkey

```mermaid
flowchart TD
    subgraph LOGIN["Login biometrik"]
        A([Klik tombol biometrik fidBtn]) --> B["serverBioLogin: POST /api/auth/webauthn/login-options"]
        B --> C{"webauthn_credentials tersedia?"}
        C -->|Tidak| C1["400 Belum ada perangkat biometrik terdaftar"]
        C -->|Ya| D["Buat challenge acak, INSERT webauthn_challenges kind = login, TTL 5 menit"]
        D --> E["Browser meminta authenticator menandatangani challenge"]
        E --> F["POST /api/auth/webauthn/login-verify"]
        F --> G{"Challenge valid dan belum kedaluwarsa?"}
        G -->|Tidak| G1["400 Tantangan WebAuthn kedaluwarsa"]
        G -->|Ya| H["DELETE webauthn_challenges"]
        H --> I{"Kredensial ada dan users.active = 1?"}
        I -->|Tidak| I1["401 Kredensial biometrik tidak dikenali"]
        I -->|Ya| J["verifyAssertionResponse: challenge, host, signature, counter"]
        J --> K{"Verifikasi lolos?"}
        K -->|Tidak| K1["401 pesan kesalahan verifikasi"]
        K -->|Ya| L["UPDATE webauthn_credentials counter"]
        L --> M["createSession dan appendAudit Sesi Login"]
        M --> N([200 user dan token, enterDashboard])
    end

    subgraph REG["Pendaftaran passkey, sesi sudah login"]
        R1([Pengguna mendaftarkan perangkat]) --> R2["POST /api/auth/webauthn/register-options"]
        R2 --> R3["INSERT webauthn_challenges kind = register"]
        R3 --> R4["Browser membuat kredensial"]
        R4 --> R5["POST /api/auth/webauthn/register-verify"]
        R5 --> R6{"Challenge register valid untuk user ini?"}
        R6 -->|Tidak| R7["400 Tantangan pendaftaran tidak valid"]
        R6 -->|Ya| R8["verifyRegistrationResponse"]
        R8 --> R9["INSERT OR REPLACE webauthn_credentials"]
        R9 --> R10(["appendAudit Passkey terdaftar, 200 ok"])
    end
```

### 2.3 Flowchart A3 — Sesi Berjalan: Auto-lock, Unlock, dan Logout

```mermaid
flowchart TD
    A([Dashboard aktif]) --> B["resetIdleTimer pada pointerdown, keydown, touchstart"]
    B --> C{"Idle melebihi batas menit? default 15"}
    C -->|Tidak| B
    C -->|Ya| D["showLockOverlay: Terminal Terkunci"]
    D --> E{"Pilihan pengguna"}
    E -->|Kata sandi| F["POST /api/auth/unlock"]
    F --> G{"verifyPassword cocok dengan akun sesi?"}
    G -->|Ya| H["hideLockOverlay dan resetIdleTimer"]
    H --> A
    G -->|Tidak| I["401 Kata sandi salah"]
    I --> D
    E -->|Biometrik| J["__ptfiBioLogin"]
    J --> H
    E -->|Keluar Akun| K["logoutDashboard: POST /api/auth/logout"]
    K --> L["DELETE sessions, appendAudit Sesi Logout, hapus cookie dan localStorage"]
    L --> M([Kembali ke loginView])
```

### 2.4 Flowchart B — Alur Request Umum, Autentikasi, dan RBAC

```mermaid
flowchart TD
    A([Request HTTP masuk]) --> B["applySecurityHeaders dan applyCors"]
    B --> C{"Method OPTIONS?"}
    C -->|Ya| C1["204 No Content"]
    C -->|Tidak| D{"Path diawali /api/?"}
    D -->|Tidak| S["serveStatic"]
    S --> S1{"Path keluar dari ROOT_DIR?"}
    S1 -->|Ya| S2["403 Forbidden"]
    S1 -->|Tidak| S3["200 file atau 404 Not found"]
    D -->|Ya| E{"Bukan stream SSE dan checkRateLimit api:ip lebih dari 240 per menit?"}
    E -->|Ya| E1["429 Batas permintaan API tercapai"]
    E -->|Tidak| F["handleApi"]
    F --> G{"Endpoint publik? health, auth/login, webauthn login, telemetry/ingest POST"}
    G -->|Ya| G1["Proses endpoint publik"]
    G -->|Tidak| H["authenticate: token Bearer atau cookie ptfi_sid"]
    H --> I{"sessions JOIN users: belum kedaluwarsa dan active = 1?"}
    I -->|Tidak| I1["401 Sesi tidak valid atau telah berakhir"]
    I -->|Ya| J["UPDATE sessions last_active_at"]
    J --> K{"Endpoint butuh izin? hasPerm atau cek mine.director"}
    K -->|Tidak lolos| K1["403 Akses ditolak, appendAudit denied pada ops/action"]
    K -->|Lolos| L["Jalankan logika handler dan query SQLite"]
    L --> M["appendAudit: INSERT audit_log"]
    M --> N["broadcastSSE ke seluruh sseClients"]
    N --> O["sendJson 200 atau 201"]
    F -.->|Error tak tertangani| P["catch: 500 Kesalahan internal server"]
```

### 2.5 Flowchart C — Aksi Operasi `POST /api/ops/action`

Pemetaan izin (`permMap`): `setflag` -> `restr` jika `value = restr`, selain itu `wet`; `unitst`, `assign`, `lock`, `route` -> `unit`; `mute`, `alarm_ack`, `alarm_assign` -> `ack`; `thresholds` -> `thresholds`; `handover`, `approval` -> `notes`; `resetdb` -> `admin` (hanya Director); `readall` -> tanpa izin.

```mermaid
flowchart TD
    A([POST /api/ops/action]) --> B["Baca kind, area, reason dari body"]
    B --> C["Tentukan izin dari permMap"]
    C --> D{"kind = resetdb dan user bukan mine.director?"}
    D -->|Ya| D1["appendAudit denied, 403 hanya Director"]
    D -->|Tidak| E{"Izin dibutuhkan dan hasPerm gagal?"}
    E -->|Ya| E1["appendAudit denied, 403 Akses ditolak"]
    E -->|Tidak| F{"Nilai kind"}
    F -->|setflag| G1["kv_state ops_flags, ops_notes, appendAudit"]
    F -->|unitst| G2["kv_state ops_unit_st, ops_notes, appendAudit"]
    F -->|assign| G3{"ops_locked target = true?"}
    G3 -->|Ya| G3a["409 Target unit sedang dikunci"]
    G3 -->|Tidak| G3b["kv_state ops_assign, appendAudit"]
    F -->|lock atau route| G4["kv_state ops_locked atau ops_route_alt, appendAudit"]
    F -->|mute atau readall| G5["kv_state ops_mute atau ops_notes, tanpa audit"]
    F -->|thresholds| G6["kv_state ops_thresholds, appendAudit"]
    F -->|alarm_ack atau alarm_assign| G7["kv_state ops_alarms, appendAudit"]
    F -->|handover atau approval| G8["kv_state ops_handover atau ops_approval, approval diaudit"]
    F -->|resetdb| G9["Reset ops_flags dan kv lain ke baseline, appendAudit"]
    G1 --> H["buildBootstrapPayload"]
    G2 --> H
    G3b --> H
    G4 --> H
    G5 --> H
    G6 --> H
    G7 --> H
    G8 --> H
    G9 --> H
    H --> I["broadcastSSE: state_update"]
    I --> J([200 ok, ops, audit])
```

### 2.6 Flowchart D — Proses Inti: Work Order CMMS

```mermaid
flowchart TD
    A([Pengguna membuka panel Work Order]) --> B{"Aksi"}
    B -->|Buat WO| C["POST /api/work-orders"]
    C --> D{"hasPerm wo atau unit?"}
    D -->|Tidak| D1["403 Tidak berizin membuat Work Order"]
    D -->|Ya| E["Buat id WO-tahun-angka acak"]
    E --> F["INSERT work_orders status = open, created_by"]
    F --> G["appendAudit: Work Order - ke open"]
    G --> H["broadcastSSE: work_orders_update"]
    H --> I([201 ok, id, workOrders])
    B -->|Perbarui status| J["PATCH /api/work-orders/:id"]
    J --> K{"hasPerm wo atau unit?"}
    K -->|Tidak| K1["403 Tidak berizin memperbarui Work Order"]
    K -->|Ya| L{"Work Order ditemukan?"}
    L -->|Tidak| L1["404 Work Order tidak ditemukan"]
    L -->|Ya| M["UPDATE work_orders: status, technician, eta_hours, updated_at"]
    M --> N{"status = completed?"}
    N -->|Ya| O["kv_state ops_unit_st untuk unit_id = ok"]
    N -->|Tidak| P["appendAudit: status lama ke status baru"]
    O --> P
    P --> Q["buildBootstrapPayload dan broadcastSSE work_orders_update"]
    Q --> R([200 ok, workOrders, ops])
```

### 2.7 Flowchart E — Proses Inti: Drilling dan Blasting

```mermaid
flowchart TD
    A([Panel Drilling dan Blasting]) --> B{"Aksi"}
    B -->|Jadwalkan| C["POST /api/blasts"]
    C --> D{"hasPerm blast?"}
    D -->|Tidak| D1["403 Tidak berizin menjadwalkan peledakan"]
    D -->|Ya| E["Buat id BL-area-angka, INSERT blasts status = planned"]
    B -->|Ubah tahap| F["PATCH /api/blasts/:id"]
    F --> G{"hasPerm blast?"}
    G -->|Tidak| G1["403 Tidak berizin mengubah status peledakan"]
    G -->|Ya| H{"Jadwal ditemukan?"}
    H -->|Tidak| H1["404 Jadwal peledakan tidak ditemukan"]
    H -->|Ya| I["UPDATE blasts: status, updated_by, updated_at"]
    E --> J["appendAudit: Blasting id"]
    I --> J
    J --> K["SELECT blasts lalu broadcastSSE blasts_update"]
    K --> L([200 atau 201 ok, blasts])
```

### 2.8 Flowchart F — Proses Inti: Insiden dan TARP

```mermaid
flowchart TD
    A([Laporan insiden lapangan]) --> B{"Aksi"}
    B -->|Lapor baru| C["POST /api/incidents"]
    C --> D{"hasPerm incident?"}
    D -->|Tidak| D1["403 Tidak berizin melaporkan insiden"]
    D -->|Ya| E["jakartaNowInfo: day_num dan shift_type default"]
    E --> F["Buat id INC-area-angka, INSERT incidents status = open"]
    F --> G["kv_state ops_notes: tambah catatan, maksimal 60"]
    G --> H["appendAudit: Insiden id"]
    H --> I["broadcastSSE: incidents_update"]
    I --> J{"tarpLevel 3 atau lebih, atau severity = crit?"}
    J -->|Ya| K["dispatchExternalNotification eventType tarp, severity urgent"]
    J -->|Tidak| L([201 ok, id, incidents])
    K --> L
    B -->|Tindak lanjut| M["PATCH /api/incidents/:id"]
    M --> N{"hasPerm incident atau ack?"}
    N -->|Tidak| N1["403 Tidak berizin memperbarui insiden"]
    N -->|Ya| O{"Insiden ditemukan?"}
    O -->|Tidak| O1["404 Insiden tidak ditemukan"]
    O -->|Ya| P["UPDATE incidents status, appendAudit, broadcastSSE incidents_update"]
    P --> Q([200 ok, incidents])
```

### 2.9 Flowchart G — Ingest Telemetri Sensor Eksternal

```mermaid
flowchart TD
    A([Sensor atau SCADA kirim POST /api/telemetry/ingest]) --> B{"Header X-API-Key ada?"}
    B -->|Ya| C{"Sama dengan getOrCreateIngestKey, kv_state telemetry_api_key?"}
    B -->|Tidak| D{"authenticate: sesi login valid?"}
    C -->|Tidak| X["401 X-API-Key atau sesi tidak valid"]
    D -->|Tidak| X
    C -->|Ya| E["source = body.source atau external-sensor"]
    D -->|Ya| E2["source = operator:username"]
    E --> F["ingestTelemetryPacket"]
    E2 --> F
    F --> G{"sensorType"}
    G -->|rfid| H{"personnel_roster emp_id ditemukan?"}
    H -->|Tidak| ERR["Error: 400 Personel tidak ditemukan"]
    H -->|Ya| I["UPDATE personnel_roster: rfid_zone, fatigue_score, status, last_seen"]
    I --> J{"fatigue_score 60 atau lebih?"}
    J -->|Ya| J1["status = fatigue-alert, alert fatigue urgent"]
    G -->|ecology| K{"pH di luar 6,6 sampai 8,5 atau TSS lebih dari 40?"}
    K -->|Ya| K1["alert ecology warn"]
    G -->|gas atau ventilation| L{"CO 25 ppm atau lebih, atau airflow di bawah 35?"}
    L -->|Ya| L1["alert tarp urgent"]
    G -->|lainnya| M["Ringkasan generik"]
    J -->|Tidak| LOG
    J1 --> LOG
    K -->|Tidak| LOG
    K1 --> LOG
    L -->|Tidak| LOG
    L1 --> LOG
    M --> LOG
    LOG["INSERT telemetry_ingest_log status = accepted"] --> N{"Ada alert?"}
    N -->|Ya| O["dispatchExternalNotification untuk tiap alert"]
    N -->|Tidak| P
    O --> P["SELECT personnel_roster lalu broadcastSSE telemetry_ingest"]
    P --> Q([201 ok, result])
```

### 2.10 Flowchart H — Notifikasi Eksternal `dispatchExternalNotification`

```mermaid
flowchart TD
    A([dispatchExternalNotification event]) --> B["getNotifyConfig dari kv_state notify_config"]
    B --> C{"event.force = true?"}
    C -->|Ya| G["INSERT notification_deliveries channel = roc-internal"]
    C -->|Tidak| D{"cfg.enabled?"}
    D -->|Tidak| D1([skipped: disabled])
    D -->|Ya| E{"minSeverity = urgent dan severity bukan urgent?"}
    E -->|Ya| E1([skipped: below_threshold])
    E -->|Tidak| F{"cfg.events untuk eventType = false?"}
    F -->|Ya| F1([skipped: event_muted])
    F -->|Tidak| G
    G --> H{"webhookUrl diawali http atau https?"}
    H -->|Ya| H1["fetch POST webhook, timeout 4 detik, catat notification_deliveries"]
    H -->|Tidak| I{"telegramBotToken dan telegramChatId ada?"}
    H1 --> I
    I -->|Ya| I1["fetch Telegram sendMessage, catat notification_deliveries"]
    I -->|Tidak| J([return skipped = false, results])
    I1 --> J
```

### 2.11 Flowchart I — Startup Server, Bootstrap Frontend, SSE, dan Antrean Offline

```mermaid
flowchart TD
    subgraph SERVER["Startup server"]
        A([node server.js]) --> B["openDatabase: CREATE TABLE IF NOT EXISTS 16 tabel, WAL, foreign_keys ON"]
        B --> C["seedDatabase: seed users, personnel_roster, work_orders, blasts, incidents, broadcasts bila kosong, shift_snapshots 30 hari x 2 shift x 3 area, kv_state default"]
        C --> D["server.listen HOST dan PORT"]
        D --> E["setInterval 3 detik: buildTelemetrySnapshot dari AREA_BASELINES"]
        E --> F{"sseClients.size lebih dari 0?"}
        F -->|Ya| G["broadcastSSE: telemetry_tick"]
        F -->|Tidak| E
        G --> E
    end

    subgraph CLIENT["Frontend setelah masuk dashboard"]
        H([ptfiOnEnter]) --> I["GET /api/ops/bootstrap dan GET /api/cctv/feeds"]
        I --> J["buildBootstrapPayload: users, shift_snapshots, kv_state ops_*, personnel_roster, work_orders, blasts, incidents, broadcasts, audit_log, liveTelemetry"]
        J --> K["applyBootstrap lalu render dashboard"]
        K --> L["connectSSE: EventSource /api/telemetry/stream"]
        L --> M{"Event SSE"}
        M -->|telemetry_tick| N["Perbarui __LIVE_TELEMETRY, checkAudioAlarms, safeRenderAll"]
        M -->|state_update, personnel_update, work_orders_update, blasts_update, incidents_update, broadcast_update| O["Perbarui PTFI_DOMAIN lalu safeRenderAll"]
        K --> P["Aksi operator: sendOpAction POST /api/ops/action"]
        P --> Q{"Jaringan gagal atau offline?"}
        Q -->|Ya| R["Simpan ke antrean localStorage QUEUE_KEY"]
        R --> S["Event online: flushOfflineQueue kirim ulang"]
        Q -->|Tidak| T["applyServerOps dari respons"]
    end
```

### 2.12 Flowchart J — Manajemen Pengguna dan Penggantian Kata Sandi

```mermaid
flowchart TD
    A([Director membuka Manajemen Pengguna]) --> B{"user.user = mine.director?"}
    B -->|Tidak| B1["403 Hanya Director"]
    B -->|Ya| C{"Aksi"}
    C -->|Lihat daftar| D["GET /api/users: SELECT users, publicUser"]
    C -->|Tambah| E["POST /api/users"]
    E --> F{"username, empId, nama terisi dan password minimal 8 karakter?"}
    F -->|Tidak| F1["400 Validasi gagal"]
    F -->|Ya| G{"username atau emp_id sudah ada?"}
    G -->|Ya| G1["409 Sudah digunakan"]
    G -->|Tidak| H["hashPassword scrypt, INSERT users aktif, pages default production, areas default GBC"]
    H --> I["appendAudit: Pengguna dibuat"]
    C -->|Ubah RBAC, reset sandi, nonaktifkan| J["PATCH /api/users/:username"]
    J --> K{"Pengguna ditemukan?"}
    K -->|Tidak| K1["404 Pengguna tidak ditemukan"]
    K -->|Ya| L{"Menonaktifkan akun sendiri?"}
    L -->|Ya| L1["400 Tidak dapat menonaktifkan akun sendiri"]
    L -->|Tidak| M["UPDATE users: name, role, pages_json, areas_json, active, password_hash"]
    M --> N["appendAudit: Pembaruan RBAC"]
    I --> Z([200 atau 201 ok])
    N --> Z
    D --> Z

    P([Pengguna ganti kata sandi sendiri]) --> Q["POST /api/auth/change-password"]
    Q --> R{"verifyPassword kata sandi saat ini cocok?"}
    R -->|Tidak| R1["400 Kata sandi saat ini salah"]
    R -->|Ya| S{"Kata sandi baru minimal 8 karakter?"}
    S -->|Tidak| S1["400 Kata sandi baru minimal 8 karakter"]
    S -->|Ya| T["UPDATE users password_hash, updated_at"]
    T --> U(["appendAudit: Kata Sandi diperbarui, 200 ok"])
```

### 2.13 Flowchart K — Lampiran, Laporan, dan Backup

```mermaid
flowchart TD
    A([Pengguna terautentikasi]) --> B{"Fitur"}
    B -->|Unggah lampiran| C["POST /api/attachments"]
    C --> D["saveAttachment: validasi entityType incident, work_order, blast"]
    D --> E{"MIME diizinkan dan ukuran maksimal 2 MB?"}
    E -->|Tidak| E1["400 Format atau ukuran tidak valid"]
    E -->|Ya| F["INSERT attachments data_b64, appendAudit Lampiran"]
    B -->|Ekspor CSV serah-terima| G["GET /api/reports/handover.csv"]
    G --> H["buildShiftHandoverCsv: baca incidents, work_orders, personnel_roster"]
    H --> I([Unduh ptfi-handover-AREA-Dn-shift.csv])
    B -->|Backup SQLite| J["POST /api/backups"]
    J --> K{"Director, it.sec, atau izin wildcard?"}
    K -->|Tidak| K1["403 Hanya admin atau direktur"]
    K -->|Ya| L["createSqliteBackup: VACUUM INTO data/backups, appendAudit"]
    B -->|Simpan file laporan| M["POST /api/reports"]
    M --> N["Tulis ke data/reports, INSERT scheduled_reports_log"]
    B -->|Atur jadwal laporan| O["POST /api/reports/schedule"]
    O --> P{"user = mine.director?"}
    P -->|Tidak| P1["403 Hanya Director"]
    P -->|Ya| Q["kv_state ops_sched, appendAudit"]
```

---

## 3. Data Flow Diagram (DFD)

### 3.1 DFD Level 0 — Diagram Konteks

```mermaid
flowchart LR
    E1["Mine Operations Director<br/>mine.director"]
    E2["Production Superintendent<br/>ops.prod"]
    E3["HR dan Workforce Lead<br/>hr.workforce"]
    E4["Underground Safety Officer<br/>ug.safety"]
    E5["Environmental dan Tailings Lead<br/>env.tailings"]
    E6["Sensor dan SCADA Eksternal<br/>autentikasi X-API-Key"]
    E7["Kanal Notifikasi Eksternal<br/>Webhook dan Telegram"]

    P0(("0<br/>Sistem PTFI Mine Operations<br/>Dashboard dan Telemetry Backend"))

    E1 -->|"kredensial atau passkey, data akun dan RBAC, jadwal laporan, perintah reset dan backup, aksi operasi"| P0
    P0 -->|"sesi, dashboard operasional, daftar pengguna, audit, file backup dan CSV"| E1

    E2 -->|"kredensial, flag drawpoint, status unit, work order, jadwal peledakan, laporan insiden, siaran"| P0
    P0 -->|"sesi, peta dan status unit, daftar WO, blast, insiden, telemetri live"| E2

    E3 -->|"kredensial, status dan penempatan personel, siaran"| P0
    P0 -->|"sesi, roster personel, fatigue, siaran"| E3

    E4 -->|"kredensial, flag restr, acknowledge alarm, ambang alarm, peledakan, insiden, config CCTV dan notifikasi"| P0
    P0 -->|"sesi, metrik ventilasi dan seismik, alarm, insiden TARP"| E4

    E5 -->|"kredensial, acknowledge alarm, catatan, laporan insiden, siaran"| P0
    P0 -->|"sesi, metrik ekologi dan tailings, alarm, insiden"| E5

    E6 -->|"paket telemetri: rfid, ecology, gas, ventilation"| P0
    P0 -->|"hasil ingest: id, ringkasan, jumlah alert"| E6

    P0 -->|"payload webhook, pesan Telegram"| E7

    classDef ext fill:#ffffff,stroke:#333,stroke-width:2px
    classDef proc fill:#e8f1ff,stroke:#1f4e9c,stroke-width:2px
    class E1,E2,E3,E4,E5,E6,E7 ext
    class P0 proc
```

### 3.2 DFD Level 1

Aktor operasional (`ops.prod`, `hr.workforce`, `ug.safety`, `env.tailings`) digabung menjadi satu entitas **Pengguna Operasional** agar diagram terbaca; pembatasan izin per role mengikuti tabel pada bagian 1.1.

```mermaid
flowchart LR
    U1["Mine Operations Director<br/>mine.director"]
    U2["Pengguna Operasional<br/>ops.prod, hr.workforce,<br/>ug.safety, env.tailings"]
    S["Sensor dan SCADA Eksternal"]
    N["Kanal Notifikasi Eksternal<br/>Webhook dan Telegram"]

    P1("1.0 Autentikasi dan Sesi<br/>/api/auth/*")
    P2("2.0 Manajemen Pengguna<br/>/api/users")
    P3("3.0 Kontrol Operasi dan Bootstrap<br/>/api/ops/action, /api/ops/bootstrap")
    P4("4.0 Manajemen Personel<br/>/api/personnel")
    P5("5.0 Work Order CMMS<br/>/api/work-orders")
    P6("6.0 Drilling dan Blasting<br/>/api/blasts")
    P7("7.0 Insiden dan TARP<br/>/api/incidents")
    P8("8.0 Siaran Tim<br/>/api/broadcasts")
    P9("9.0 Ingest Telemetri<br/>/api/telemetry/ingest, key/rotate")
    P10("10.0 Notifikasi Eksternal<br/>dispatchExternalNotification")
    P11("11.0 Telemetri Live SSE<br/>buildTelemetrySnapshot, broadcastSSE")
    P12("12.0 Lampiran, Laporan, CCTV dan Backup<br/>/api/attachments, /api/reports, /api/cctv, /api/backups")
    P13("13.0 Pencatatan Audit<br/>appendAudit, /api/audit")

    subgraph STORES["Data Store (SQLite data/ptfi.db)"]
        D1[("D1 users")]
        D2[("D2 sessions")]
        D3[("D3 webauthn_credentials")]
        D4[("D4 webauthn_challenges")]
        D5[("D5 kv_state")]
        D6[("D6 shift_snapshots")]
        D7[("D7 personnel_roster")]
        D8[("D8 work_orders")]
        D9[("D9 blasts")]
        D10[("D10 incidents")]
        D11[("D11 audit_log")]
        D12[("D12 broadcasts")]
        D13[("D13 scheduled_reports_log")]
        D14[("D14 telemetry_ingest_log")]
        D15[("D15 attachments")]
        D16[("D16 notification_deliveries")]
    end
    F1[("F1 Berkas: data/reports dan data/backups")]

    %% 1.0 Autentikasi
    U1 & U2 -->|"username dan password, kredensial passkey, kata sandi baru"| P1
    P1 -->|"token sesi, cookie ptfi_sid, profil user"| U1 & U2
    P1 <-->|"akun, password_hash"| D1
    P1 <-->|"token_hash, masa berlaku"| D2
    P1 <-->|"public key, counter"| D3
    P1 <-->|"challenge login dan register"| D4

    %% 2.0 Manajemen Pengguna
    U1 -->|"data akun baru, peran, pages, areas, status aktif"| P2
    P2 -->|"daftar pengguna"| U1
    P2 <-->|"tambah dan ubah akun"| D1

    %% 3.0 Kontrol Operasi
    U1 & U2 -->|"aksi: setflag, unitst, assign, lock, route, thresholds, alarm, handover, approval"| P3
    P3 -->|"ops state, shift, personel, WO, blast, insiden, siaran, audit"| U1 & U2
    P3 <-->|"kunci ops_flags, ops_assign, ops_unit_st, ops_locked, ops_thresholds, ops_alarms, ops_notes"| D5
    D6 -->|"snapshot 30 hari x 2 shift"| P3
    D7 & D8 & D9 & D10 & D12 -->|"data bootstrap"| P3
    D11 -->|"riwayat audit"| P3
    D1 -->|"daftar officers aktif"| P3

    %% 4.0 Personel
    U1 & U2 -->|"status, blok, zona RFID personel"| P4
    P4 -->|"roster personel"| U1 & U2
    P4 <-->|"baca dan ubah roster"| D7

    %% 5.0 Work Order
    U1 & U2 -->|"data WO baru, perubahan status"| P5
    P5 -->|"daftar work order"| U1 & U2
    P5 <-->|"simpan dan baca WO"| D8
    P5 -->|"status unit = ok saat completed"| D5

    %% 6.0 Blasting
    U1 & U2 -->|"jadwal dan tahap peledakan"| P6
    P6 -->|"daftar jadwal blast"| U1 & U2
    P6 <-->|"simpan dan baca blast"| D9

    %% 7.0 Insiden
    U1 & U2 -->|"laporan insiden, tindak lanjut"| P7
    P7 -->|"daftar insiden"| U1 & U2
    P7 <-->|"simpan dan baca insiden"| D10
    P7 -->|"catatan ops_notes"| D5
    P7 -->|"event tarp urgent"| P10

    %% 8.0 Siaran
    U1 & U2 -->|"pesan siaran, prioritas"| P8
    P8 -->|"daftar siaran"| U1 & U2
    P8 <-->|"simpan dan baca siaran"| D12
    P8 -->|"event broadcast warn atau urgent"| P10

    %% 9.0 Ingest telemetri
    S -->|"paket sensor rfid, ecology, gas, ventilation dan X-API-Key"| P9
    P9 -->|"hasil ingest"| S
    D5 -->|"telemetry_api_key"| P9
    P9 -->|"rotasi API key"| D5
    P9 <-->|"update zona, fatigue, status"| D7
    P9 -->|"catatan paket diterima"| D14
    P9 -->|"alert fatigue, ecology, tarp"| P10

    %% 10.0 Notifikasi
    D5 -->|"notify_config"| P10
    P10 -->|"log pengiriman"| D16
    P10 -->|"payload webhook dan pesan Telegram"| N

    %% 11.0 SSE
    P3 & P4 & P5 & P6 & P7 & P8 & P9 -->|"event perubahan data"| P11
    P13 -->|"audit_update"| P11
    P11 -->|"telemetry_tick, state_update, personnel_update, work_orders_update, blasts_update, incidents_update, broadcast_update"| U1 & U2

    %% 12.0 Lampiran, laporan, backup
    U1 & U2 -->|"file lampiran, config CCTV, permintaan CSV"| P12
    U1 -->|"jadwal laporan, permintaan backup, notif config"| P12
    P12 -->|"CSV handover, daftar lampiran, file backup, feed CCTV"| U1 & U2
    P12 <-->|"simpan dan baca lampiran"| D15
    P12 <-->|"log laporan terjadwal"| D13
    P12 <-->|"ops_sched, ops_cctv_urls, notify_config"| D5
    P12 <-->|"tulis dan unduh berkas"| F1
    D7 & D8 & D10 -->|"bahan CSV handover"| P12

    %% 13.0 Audit
    P1 & P2 & P3 & P4 & P5 & P6 & P7 & P9 & P12 -->|"data aktivitas"| P13
    P13 <-->|"tulis dan baca log"| D11

    classDef ext fill:#ffffff,stroke:#333,stroke-width:2px
    classDef proc fill:#e8f1ff,stroke:#1f4e9c,stroke-width:1.5px
    classDef store fill:#fff7e0,stroke:#9a7b00,stroke-width:1.5px
    class U1,U2,S,N ext
    class P1,P2,P3,P4,P5,P6,P7,P8,P9,P10,P11,P12,P13 proc
    class D1,D2,D3,D4,D5,D6,D7,D8,D9,D10,D11,D12,D13,D14,D15,D16,F1 store
```

### 3.3 Daftar Data Store dan Proses Pengguna Utamanya

| Data store | Isi | Diakses oleh proses |
|---|---|---|
| `users` | Akun, hash scrypt, role, `pages_json`, `areas_json`, status aktif | 1.0, 2.0, 3.0 (officers) |
| `sessions` | `token_hash`, masa berlaku, IP; FK ke `users` (ON DELETE CASCADE) | 1.0 |
| `webauthn_credentials` | Public key, counter, label perangkat; FK ke `users` | 1.0 |
| `webauthn_challenges` | Challenge login/register (TTL 5 menit) | 1.0 |
| `kv_state` | Penyimpanan JSON kunci-nilai: `ops_flags`, `ops_assign`, `ops_unit_st`, `ops_locked`, `ops_route_alt`, `ops_mute`, `ops_thresholds`, `ops_alarms`, `ops_handover`, `ops_approval`, `ops_notes`, `ops_sched`, `ops_cctv_urls`, `notify_config`, `telemetry_api_key` | 3.0, 5.0, 7.0, 9.0, 10.0, 12.0 |
| `shift_snapshots` | Snapshot 30 hari x 2 shift x 3 area (metrik keselamatan, ekologi, mill, portsite) | 3.0 |
| `personnel_roster` | Roster, RFID, fatigue, status | 3.0, 4.0, 9.0, 12.0 |
| `work_orders` | Work order CMMS | 3.0, 5.0, 12.0 |
| `blasts` | Jadwal peledakan | 3.0, 6.0 |
| `incidents` | Insiden dan level TARP | 3.0, 7.0, 12.0 |
| `broadcasts` | Siaran tim ROC | 3.0, 8.0 |
| `audit_log` | Jejak audit (termasuk aksi yang ditolak, `denied = 1`) | 13.0, 3.0 |
| `telemetry_ingest_log` | Log paket sensor yang diterima | 9.0 |
| `notification_deliveries` | Log pengiriman notifikasi per kanal | 10.0 |
| `attachments` | Lampiran foto/dokumen (base64) untuk incident, work_order, blast | 12.0 |
| `scheduled_reports_log` | Log penyimpanan laporan | 12.0 |
| Berkas `data/reports`, `data/backups` | File laporan dan hasil `VACUUM INTO` | 12.0 |

---

## 4. Temuan dari Kode yang Perlu Diperhatikan

1. **Kata sandi awal tertulis jelas di `lib/seed.js`** (`INITIAL_USERS` memuat field `pass` untuk kelima akun). Hash scrypt hanya dibuat saat seeding, tetapi file sumber tetap membuka kata sandi awal. Sebaiknya diganti ke variabel lingkungan atau dipaksa ganti sandi saat login pertama.
2. **Beberapa endpoint hanya butuh login, tanpa cek role:** `POST /api/audit`, `POST /api/reports`, seluruh `/api/attachments` (termasuk `DELETE`), dan `POST /api/notifications/test`.
3. **Pemeriksaan admin memakai username `it.sec`**, tetapi akun itu tidak ada di seed. Karena `hasPerm` memberi `*` pada user mana pun dengan 4 halaman atau lebih, akun baru yang diberi 4 modul otomatis menjadi super-user di sisi server.
4. **Dua definisi `PERM`:** di `server.js` (otoritatif) dan di `index.html` (lebih sempit, misalnya `ops.prod` hanya `wet, unit, notes`). Perbedaannya hanya memengaruhi tampilan tombol; server tetap yang memutuskan.
5. **Pengaturan `emailTo` disimpan** di `notify_config`, tetapi `dispatchExternalNotification` hanya mengirim ke kanal internal (`roc-internal`), webhook, dan Telegram. Tidak ada kode pengiriman email.
6. **Tidak ada scheduler laporan di backend.** `ops_sched` hanya menyimpan konfigurasi, dan `scheduled_reports_log` diisi saat klien memanggil `POST /api/reports`.
7. **Data telemetri live bersifat simulasi:** `buildTelemetrySnapshot` membuat gelombang sinus dari `AREA_BASELINES` di `seed.js`, sehingga proses 11.0 tidak membaca tabel apa pun. Data sensor nyata hanya masuk lewat proses 9.0 dan tersimpan di `telemetry_ingest_log` / `personnel_roster`.