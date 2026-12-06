"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { BACKUPS_DIR, DB_PATH, getKV, setKV } = require("./db");

/* ---------- 1. Rate Limiting & Security Headers ---------- */
const rateBuckets = new Map();

/**
 * Check sliding-window rate limit for an arbitrary key.
 * @param {string} key
 * @param {number} maxHits
 * @param {number} windowMs
 * @returns {{ allowed: boolean, remaining: number, retryAfterSec: number }}
 */
function checkRateLimit(key, maxHits = 12, windowMs = 5 * 60 * 1000) {
  const now = Date.now();
  const cutoff = now - windowMs;
  const arr = (rateBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (arr.length >= maxHits) {
    const oldest = arr[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    rateBuckets.set(key, arr);
    return { allowed: false, remaining: 0, retryAfterSec };
  }
  arr.push(now);
  rateBuckets.set(key, arr);
  if (rateBuckets.size > 4000) {
    for (const [k, list] of rateBuckets) {
      if (!list.length || list[list.length - 1] <= cutoff) rateBuckets.delete(k);
    }
  }
  return {
    allowed: true,
    remaining: Math.max(0, maxHits - arr.length),
    retryAfterSec: 0,
  };
}

function resetRateLimit(key) {
  rateBuckets.delete(key);
}

function getClientIp(req) {
  const xf = String(req.headers["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  return xf || req.socket?.remoteAddress || "unknown";
}

function applySecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(self)",
  );
}

/* ---------- 2. External Notifications ---------- */
const DEFAULT_NOTIFY_CFG = {
  enabled: false,
  webhookUrl: "",
  telegramBotToken: "",
  telegramChatId: "",
  emailTo: "",
  minSeverity: "warn",
  events: {
    fatigue: true,
    tarp: true,
    broadcast: true,
    ecology: true,
  },
};

function getNotifyConfig(db) {
  const saved = getKV(db, "notify_config", {});
  return {
    ...DEFAULT_NOTIFY_CFG,
    ...saved,
    events: { ...DEFAULT_NOTIFY_CFG.events, ...(saved.events || {}) },
  };
}

function saveNotifyConfig(db, input) {
  const cur = getNotifyConfig(db);
  const next = {
    enabled: Boolean(input.enabled),
    webhookUrl: String(input.webhookUrl || "").trim().slice(0, 400),
    telegramBotToken: String(input.telegramBotToken || "").trim().slice(0, 200),
    telegramChatId: String(input.telegramChatId || "").trim().slice(0, 80),
    emailTo: String(input.emailTo || "").trim().slice(0, 200),
    minSeverity: input.minSeverity === "urgent" ? "urgent" : "warn",
    events: {
      fatigue: input.events?.fatigue !== undefined ? Boolean(input.events.fatigue) : cur.events.fatigue,
      tarp: input.events?.tarp !== undefined ? Boolean(input.events.tarp) : cur.events.tarp,
      broadcast: input.events?.broadcast !== undefined ? Boolean(input.events.broadcast) : cur.events.broadcast,
      ecology: input.events?.ecology !== undefined ? Boolean(input.events.ecology) : cur.events.ecology,
    },
  };
  setKV(db, "notify_config", next);
  return next;
}

function publicNotifyConfig(cfg) {
  return {
    ...cfg,
    telegramBotToken: cfg.telegramBotToken
      ? `${cfg.telegramBotToken.slice(0, 6)}••••${cfg.telegramBotToken.slice(-4)}`
      : "",
    hasTelegramToken: Boolean(cfg.telegramBotToken),
  };
}

async function dispatchExternalNotification(db, event) {
  const cfg = getNotifyConfig(db);
  const sev = event.severity === "urgent" ? "urgent" : event.severity === "warn" ? "warn" : "info";
  const ts = Date.now();
  const title = String(event.title || "PTFI Ops Alert").slice(0, 140);
  const message = String(event.message || "").slice(0, 600);
  const eventType = String(event.eventType || "general");

  if (!event.force) {
    if (!cfg.enabled) return { skipped: true, reason: "disabled" };
    if (cfg.minSeverity === "urgent" && sev !== "urgent") {
      return { skipped: true, reason: "below_threshold" };
    }
    if (cfg.events && cfg.events[eventType] === false) {
      return { skipped: true, reason: "event_muted" };
    }
  }

  const results = [];
  const logDelivery = (channel, ok, detail) => {
    db.prepare(
      "INSERT INTO notification_deliveries (ts, channel, event_type, severity, title, message, ok, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(ts, channel, eventType, sev, title, message, ok ? 1 : 0, String(detail || "").slice(0, 240));
    results.push({ channel, ok, detail });
  };

  // Internal audit / alert log channel always records active dispatches
  logDelivery("roc-internal", true, "Recorded in ROC dispatch log");

  if (cfg.webhookUrl && /^https?:\/\//i.test(cfg.webhookUrl)) {
    try {
      const resp = await fetch(cfg.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "PTFI Mine Operations",
          eventType,
          severity: sev,
          title,
          message,
          ts,
        }),
        signal: AbortSignal.timeout(4000),
      });
      logDelivery("webhook", resp.ok, `HTTP ${resp.status}`);
    } catch (err) {
      logDelivery("webhook", false, err.message || "Webhook error");
    }
  }

  if (cfg.telegramBotToken && cfg.telegramChatId) {
    try {
      const tgUrl = `https://api.telegram.org/bot${cfg.telegramBotToken}/sendMessage`;
      const resp = await fetch(tgUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: cfg.telegramChatId,
          text: `[PTFI · ${sev.toUpperCase()}] ${title}\n${message}`,
        }),
        signal: AbortSignal.timeout(4000),
      });
      logDelivery("telegram", resp.ok, `HTTP ${resp.status}`);
    } catch (err) {
      logDelivery("telegram", false, err.message || "Telegram error");
    }
  }

  return { skipped: false, results };
}

function listNotificationDeliveries(db, limit = 30) {
  return db
    .prepare("SELECT * FROM notification_deliveries ORDER BY ts DESC, id DESC LIMIT ?")
    .all(Math.min(100, Math.max(1, Number(limit) || 30)));
}

/* ---------- 3. External Telemetry Ingestion ---------- */
function getOrCreateIngestKey(db) {
  let key = getKV(db, "telemetry_api_key", "");
  if (!key) {
    key = "ptfi_ing_" + crypto.randomBytes(18).toString("hex");
    setKV(db, "telemetry_api_key", key);
  }
  return key;
}

function rotateIngestKey(db) {
  const key = "ptfi_ing_" + crypto.randomBytes(18).toString("hex");
  setKV(db, "telemetry_api_key", key);
  return key;
}

async function ingestTelemetryPacket(db, body, sourceLabel = "external-sensor") {
  const sensorType = String(body.sensorType || body.sensor_type || "generic")
    .trim()
    .toLowerCase();
  const area = String(body.area || "GBC").trim().toUpperCase();
  const targetId = String(body.targetId || body.target_id || body.empId || body.unitId || "").trim();
  const ts = Date.now();
  const alerts = [];
  let summary = "";

  if (sensorType === "rfid" && targetId) {
    const row = db
      .prepare("SELECT * FROM personnel_roster WHERE emp_id = ?")
      .get(targetId);
    if (!row) {
      throw new Error(`Personel ${targetId} tidak ditemukan`);
    }
    const zone = String(body.zone || body.rfidZone || row.rfid_zone).slice(0, 80);
    const fatigue =
      body.fatigueScore !== undefined
        ? Math.max(0, Math.min(100, Math.round(Number(body.fatigueScore))))
        : row.fatigue_score;
    const status = fatigue >= 60 ? "fatigue-alert" : String(body.status || row.status);
    db.prepare(
      "UPDATE personnel_roster SET rfid_zone = ?, fatigue_score = ?, status = ?, last_seen = ? WHERE emp_id = ?",
    ).run(zone, fatigue, status, ts, targetId);
    summary = `RFID ${row.emp_id} (${row.name}) → ${zone} · Fatigue ${fatigue}%`;
    if (fatigue >= 60) {
      alerts.push({
        eventType: "fatigue",
        severity: "urgent",
        title: `Fatigue Alert: ${row.name} (${row.emp_id})`,
        message: `Skor kelelahan mencapai ${fatigue}% di ${zone} (${row.area}). Segera jadwalkan istirahat.`,
      });
    }
  } else if (sensorType === "ecology") {
    const ph = Number(body.ph);
    const tss = Number(body.tss);
    summary = `Ekologi ${area}${targetId ? ` (${targetId})` : ""}: pH ${Number.isFinite(ph) ? ph.toFixed(2) : "-"}, TSS ${Number.isFinite(tss) ? tss : "-"} mg/L`;
    if ((Number.isFinite(ph) && (ph < 6.6 || ph > 8.5)) || (Number.isFinite(tss) && tss > 40)) {
      alerts.push({
        eventType: "ecology",
        severity: "warn",
        title: `Deviasi Baku Mutu Air (${area})`,
        message: `${summary} melewati ambang aman (pH 6.6–8.5, TSS ≤ 40 mg/L).`,
      });
    }
  } else if (sensorType === "gas" || sensorType === "ventilation") {
    const airflow = Number(body.airflow);
    const co = Number(body.co || 0);
    summary = `Ventilasi ${area}${targetId ? ` · ${targetId}` : ""}: Airflow ${Number.isFinite(airflow) ? airflow + " m³/s" : "-"}, CO ${co} ppm`;
    if (co >= 25 || (Number.isFinite(airflow) && airflow < 35)) {
      alerts.push({
        eventType: "tarp",
        severity: "urgent",
        title: `Peringatan Gas / Ventilasi (${area})`,
        message: summary,
      });
    }
  } else {
    summary = `${sensorType.toUpperCase()} ${area}${targetId ? ` · ${targetId}` : ""}`;
  }

  const info = db
    .prepare(
      "INSERT INTO telemetry_ingest_log (ts, source, sensor_type, area, target_id, payload_json, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      ts,
      String(sourceLabel).slice(0, 60),
      sensorType.slice(0, 40),
      area.slice(0, 16),
      targetId.slice(0, 48),
      JSON.stringify({ ...body, summary }).slice(0, 4000),
      "accepted",
    );

  for (const al of alerts) {
    await dispatchExternalNotification(db, al);
  }

  return {
    id: info.lastInsertRowid,
    ts,
    source: sourceLabel,
    sensorType,
    area,
    targetId,
    summary,
    alertsTriggered: alerts.length,
  };
}

function listTelemetryIngest(db, limit = 25) {
  return db
    .prepare("SELECT * FROM telemetry_ingest_log ORDER BY ts DESC, id DESC LIMIT ?")
    .all(Math.min(100, Math.max(1, Number(limit) || 25)))
    .map((r) => {
      let parsed = {};
      try {
        parsed = JSON.parse(r.payload_json);
      } catch {
        parsed = {};
      }
      return {
        id: r.id,
        ts: r.ts,
        source: r.source,
        sensorType: r.sensor_type,
        area: r.area,
        targetId: r.target_id,
        summary: parsed.summary || "",
        payload: parsed,
        status: r.status,
      };
    });
}

/* ---------- 4. Field Photo & Document Attachments ---------- */
const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
  "text/plain",
]);
const ALLOWED_ENTITIES = new Set(["incident", "work_order", "blast"]);

function saveAttachment(db, { entityType, entityId, filename, mimeType, dataBase64, uploadedBy }) {
  const et = String(entityType || "").trim();
  const eid = String(entityId || "").trim();
  if (!ALLOWED_ENTITIES.has(et) || !eid) {
    throw new Error("Tipe atau ID entitas lampiran tidak valid");
  }
  const cleanMime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_MIME.has(cleanMime)) {
    throw new Error("Format file tidak didukung (gunakan JPG, PNG, WebP, PDF, atau TXT)");
  }
  const b64 = String(dataBase64 || "").replace(/^data:[^;]+;base64,/, "").trim();
  if (!b64) throw new Error("Data file kosong");
  const buf = Buffer.from(b64, "base64");
  if (buf.length > 2 * 1024 * 1024) {
    throw new Error("Ukuran file maksimal 2 MB");
  }
  const safeName = path.basename(String(filename || "lampiran")).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "lampiran";
  const id = "ATT-" + crypto.randomBytes(6).toString("hex").toUpperCase();
  const ts = Date.now();
  db.prepare(
    "INSERT INTO attachments (id, entity_type, entity_id, filename, mime_type, size_bytes, data_b64, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(id, et, eid, safeName, cleanMime, buf.length, buf.toString("base64"), String(uploadedBy || "Operator"), ts);
  return {
    id,
    entityType: et,
    entityId: eid,
    filename: safeName,
    mimeType: cleanMime,
    sizeBytes: buf.length,
    uploadedBy: String(uploadedBy || "Operator"),
    createdAt: ts,
  };
}

function listAttachments(db, entityType, entityId) {
  if (entityType && entityId) {
    return db
      .prepare(
        "SELECT id, entity_type AS entityType, entity_id AS entityId, filename, mime_type AS mimeType, size_bytes AS sizeBytes, uploaded_by AS uploadedBy, created_at AS createdAt FROM attachments WHERE entity_type = ? AND entity_id = ? ORDER BY created_at DESC",
      )
      .all(entityType, entityId);
  }
  return db
    .prepare(
      "SELECT id, entity_type AS entityType, entity_id AS entityId, filename, mime_type AS mimeType, size_bytes AS sizeBytes, uploaded_by AS uploadedBy, created_at AS createdAt FROM attachments ORDER BY created_at DESC LIMIT 80",
    )
    .all();
}

function getAttachmentById(db, id) {
  return db.prepare("SELECT * FROM attachments WHERE id = ?").get(id);
}

function deleteAttachmentById(db, id) {
  return db.prepare("DELETE FROM attachments WHERE id = ?").run(id);
}

/* ---------- 5. Shift Handover CSV Export & SQLite Hot Backup ---------- */
function csvCell(v) {
  const s = String(v ?? "").replace(/"/g, '""');
  return `"${s}"`;
}

function buildShiftHandoverCsv(db, { area = "ALL", dayNum = 1, shiftType = "day" }) {
  const lines = [
    ["PT FREEPORT INDONESIA - SHIFT HANDOVER REPORT"].map(csvCell).join(","),
    ["Area", area, "Day", dayNum, "Shift", shiftType === "night" ? "Malam" : "Pagi", "Generated (WIB)", new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })].map(csvCell).join(","),
    "",
    ["=== INSIDEN TERBUKA ==="].map(csvCell).join(","),
    ["ID", "Area", "Kategori", "Severity", "TARP", "Blok", "Judul", "Status", "Pelapor"].map(csvCell).join(","),
  ];

  const incRows = area === "ALL"
    ? db.prepare("SELECT * FROM incidents ORDER BY ts DESC LIMIT 50").all()
    : db.prepare("SELECT * FROM incidents WHERE area = ? ORDER BY ts DESC LIMIT 50").all(area);
  for (const r of incRows) {
    lines.push([r.id, r.area, r.category, r.severity, `TARP ${r.tarp_level}`, r.block_id || "-", r.title, r.status, r.reported_by].map(csvCell).join(","));
  }

  lines.push("", ["=== WORK ORDER CMMS ==="].map(csvCell).join(","));
  lines.push(["WO ID", "Area", "Unit", "Prioritas", "Tipe", "Judul", "Teknisi", "Status"].map(csvCell).join(","));
  const woRows = area === "ALL"
    ? db.prepare("SELECT * FROM work_orders ORDER BY updated_at DESC LIMIT 50").all()
    : db.prepare("SELECT * FROM work_orders WHERE area = ? ORDER BY updated_at DESC LIMIT 50").all(area);
  for (const r of woRows) {
    lines.push([r.id, r.area, r.unit_id, r.priority, r.wo_type, r.title, r.technician || "-", r.status].map(csvCell).join(","));
  }

  lines.push("", ["=== ROSTER PERSONEL & FATIGUE ==="].map(csvCell).join(","));
  lines.push(["Emp ID", "Nama", "Peran", "Area", "Blok", "Zona RFID", "Fatigue %", "Status"].map(csvCell).join(","));
  const pRows = area === "ALL"
    ? db.prepare("SELECT * FROM personnel_roster ORDER BY area, name").all()
    : db.prepare("SELECT * FROM personnel_roster WHERE area = ? ORDER BY name").all(area);
  for (const r of pRows) {
    lines.push([r.emp_id, r.name, r.role, r.area, r.block_id, `${r.rfid_tag} (${r.rfid_zone})`, r.fatigue_score, r.status].map(csvCell).join(","));
  }

  return "\uFEFF" + lines.join("\r\n");
}

function createSqliteBackup(db) {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `ptfi-backup-${stamp}.db`;
  const target = path.join(BACKUPS_DIR, filename);
  if (DB_PATH === ":memory:") {
    // Fallback for in-memory test DB: create valid SQLite snapshot using DatabaseSync
    const { DatabaseSync } = require("node:sqlite");
    const tmp = new DatabaseSync(target);
    tmp.exec("CREATE TABLE IF NOT EXISTS backup_meta (created_at INTEGER, note TEXT);");
    tmp.prepare("INSERT INTO backup_meta (created_at, note) VALUES (?, ?)").run(Date.now(), "In-memory test snapshot");
    tmp.close();
  } else {
    const escaped = target.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  }
  const st = fs.statSync(target);
  return {
    filename,
    sizeBytes: st.size,
    createdAt: st.mtimeMs,
  };
}

function listSqliteBackups() {
  if (!fs.existsSync(BACKUPS_DIR)) return [];
  return fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => f.endsWith(".db"))
    .map((f) => {
      const st = fs.statSync(path.join(BACKUPS_DIR, f));
      return { filename: f, sizeBytes: st.size, createdAt: st.mtimeMs };
    })
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 20);
}

function resolveBackupPath(filename) {
  const safe = path.basename(String(filename || ""));
  if (!/^ptfi-backup-[a-zA-Z0-9._-]+\.db$/.test(safe)) return null;
  const full = path.join(BACKUPS_DIR, safe);
  if (!fs.existsSync(full)) return null;
  return full;
}

module.exports = {
  checkRateLimit,
  resetRateLimit,
  getClientIp,
  applySecurityHeaders,
  getNotifyConfig,
  saveNotifyConfig,
  publicNotifyConfig,
  dispatchExternalNotification,
  listNotificationDeliveries,
  getOrCreateIngestKey,
  rotateIngestKey,
  ingestTelemetryPacket,
  listTelemetryIngest,
  saveAttachment,
  listAttachments,
  getAttachmentById,
  deleteAttachmentById,
  buildShiftHandoverCsv,
  createSqliteBackup,
  listSqliteBackups,
  resolveBackupPath,
};
