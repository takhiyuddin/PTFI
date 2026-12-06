"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const {
  REPORTS_DIR,
  openDatabase,
  hashPassword,
  verifyPassword,
  hashToken,
  publicUser,
  getKV,
  setKV,
} = require("./lib/db");
const { jakartaNowInfo, AREA_BASELINES, seedDatabase } = require("./lib/seed");
const {
  toB64Url,
  verifyRegistrationResponse,
  verifyAssertionResponse,
} = require("./lib/webauthn");
const {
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
} = require("./lib/ops-extensions");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || (process.env.PORT ? "0.0.0.0" : "127.0.0.1");
const ROOT_DIR = __dirname;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const PERM = {
  "mine.director": ["*"],
  "ops.prod": ["wet", "unit", "notes", "wo", "blast", "incident", "broadcast"],
  "hr.workforce": ["notes", "personnel", "broadcast"],
  "ug.safety": [
    "wet",
    "restr",
    "ack",
    "notes",
    "thresholds",
    "blast",
    "incident",
    "broadcast",
  ],
  "env.tailings": ["ack", "notes", "incident", "broadcast"],
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const db = openDatabase();
seedDatabase(db);

/** Live SSE client registry */
const sseClients = new Set();

/** Simulated live telemetry offsets refreshed every 3s */
let liveTelemetry = buildTelemetrySnapshot(0);

function buildTelemetrySnapshot(tickCount) {
  const wave = (amp, phase) => Math.sin(tickCount * 0.45 + phase) * amp;
  const integrationHealth = [
    {
      id: "minestar",
      n: "Cat MineStar Fleet Mgmt",
      tag: "v4.2",
      ic: "wheel",
      loc: "Remote Ops Center · Tembagapura",
      ms: Math.round(112 + Math.abs(wave(18, 0.2))),
      cov: "LHD · MineGem · AD60",
      status: "Connected",
    },
    {
      id: "wincc",
      n: "Siemens WinCC SCADA",
      tag: "OPC-UA",
      ic: "factory",
      loc: "Mill · Mile 74",
      ms: Math.round(78 + Math.abs(wave(14, 1.1))),
      cov: "Crusher · Conveyor · Mill",
      status: "Connected",
    },
    {
      id: "aeroscout",
      n: "AeroScout UG RFID & Wi-Fi",
      tag: "RFID",
      ic: "scan",
      loc: "Underground · seluruh area",
      ms: Math.round(196 + Math.abs(wave(26, 2.3))),
      cov: "Personel · Lampu kepala",
      status: "Connected",
    },
    {
      id: "geomos",
      n: "GeoMoS Microseismic",
      tag: "Extensometer",
      ic: "drill",
      loc: "Grasberg · Geoteknik",
      ms: Math.round(315 + Math.abs(wave(35, 3.0))),
      cov: "Seismik · Wet muck",
      status: "Connected",
    },
  ];

  const areaLive = {};
  for (const [k, base] of Object.entries(AREA_BASELINES)) {
    const pIdx = k === "GBC" ? 0 : k === "DMLZ" ? 1 : 2;
    areaLive[k] = {
      safetyMetrics: base.safetyMetrics.map((m, i) => ({
        airflow: Math.max(
          20,
          Math.round(m.airflow + wave(m.airflow * 0.012, i + pIdx)),
        ),
        req: m.req,
        gas: m.gas,
        seismic: m.seismic,
      })),
      ecologyMetrics: base.ecologyMetrics.map((m, i) => ({
        val: Math.round(m.val + wave(m.val * 0.015, i + pIdx)),
        cap: m.cap,
        ph: Number((m.ph + wave(0.06, i + pIdx)).toFixed(2)),
        tss: Math.max(8, Math.round(m.tss + wave(2, i + pIdx))),
      })),
      millMetrics: {
        ...base.millMetrics,
        sagThroughputTph: Math.round(
          base.millMetrics.sagThroughputTph + wave(42, pIdx),
        ),
        ballThroughputTph: Math.round(
          base.millMetrics.ballThroughputTph + wave(38, pIdx + 0.5),
        ),
        cuRecoveryPct: Number(
          (base.millMetrics.cuRecoveryPct + wave(0.35, pIdx)).toFixed(1),
        ),
        auRecoveryPct: Number(
          (base.millMetrics.auRecoveryPct + wave(0.4, pIdx + 1)).toFixed(1),
        ),
        concMoisturePct: Number(
          (base.millMetrics.concMoisturePct + wave(0.15, pIdx)).toFixed(1),
        ),
      },
      portsiteMetrics: {
        ...base.portsiteMetrics,
        pipelinePressureBar: Number(
          (base.portsiteMetrics.pipelinePressureBar + wave(1.1, pIdx)).toFixed(
            1,
          ),
        ),
        dewateringRateTph: Math.round(
          base.portsiteMetrics.dewateringRateTph + wave(4, pIdx),
        ),
      },
      refugeChambers: base.refugeChambers.map((rc, i) => ({
        ...rc,
        o2: Number((rc.o2 + wave(0.05, i)).toFixed(2)),
        co2: Number((rc.co2 + Math.abs(wave(0.01, i))).toFixed(2)),
      })),
    };
  }

  return {
    tick: tickCount,
    ts: Date.now(),
    jakarta: jakartaNowInfo(),
    integrationHealth,
    areaLive,
  };
}

function broadcastSSE(eventName, payload) {
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization",
    );
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PATCH, DELETE, OPTIONS",
    );
  }
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON payload"));
      }
    });
    req.on("error", reject);
  });
}

function authenticate(req) {
  const auth = req.headers.authorization || "";
  let rawToken = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!rawToken) {
    rawToken = parseCookies(req).ptfi_sid || "";
  }
  if (!rawToken) return null;

  const tHash = hashToken(rawToken);
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT s.token_hash, s.expires_at, u.*
       FROM sessions s
       JOIN users u ON u.username = s.username
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
    )
    .get(tHash, now);

  if (!row) return null;
  db.prepare("UPDATE sessions SET last_active_at = ? WHERE token_hash = ?").run(
    now,
    tHash,
  );
  return { user: publicUser(row), rawUser: row, tokenHash: tHash };
}

function createSession(username, ip = "") {
  const token = crypto.randomBytes(32).toString("hex");
  const tHash = hashToken(token);
  const now = Date.now();
  db.prepare(
    "INSERT INTO sessions (token_hash, username, created_at, expires_at, last_active_at, ip) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(tHash, username, now, now + SESSION_TTL_MS, now, ip);
  return {
    token,
    cookie: `ptfi_sid=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  };
}

function hasPerm(user, perm) {
  if (!perm) return true;
  if (!user) return false;
  const list = PERM[user.user] || (user.pages.length >= 4 ? ["*"] : []);
  return list.includes("*") || list.includes(perm);
}

function appendAudit({
  username,
  name,
  role,
  area,
  obj,
  from,
  to,
  reason = "",
  denied = 0,
}) {
  const ts = Date.now();
  db.prepare(
    "INSERT INTO audit_log (ts, username, name, role, area, obj, from_val, to_val, reason, denied) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    ts,
    username,
    name,
    role,
    area,
    obj,
    String(from),
    String(to),
    reason,
    denied ? 1 : 0,
  );
  broadcastSSE("audit_update", { ts });
}

function getAllAudit(limit = 300) {
  return db
    .prepare(
      "SELECT id, ts, username AS user, name, role, area, obj, from_val AS 'from', to_val AS 'to', reason, denied FROM audit_log ORDER BY ts DESC, id DESC LIMIT ?",
    )
    .all(limit);
}

function buildBootstrapPayload() {
  const info = jakartaNowInfo();
  const minDay = info.shiftDay - 29;
  const shifts = db
    .prepare(
      "SELECT * FROM shift_snapshots WHERE day_num >= ? ORDER BY day_num DESC, shift_type ASC",
    )
    .all(minDay)
    .map((r) => ({
      shiftKey: r.shift_key,
      area: r.area,
      dayNum: r.day_num,
      shiftType: r.shift_type,
      factor: r.factor,
      supervisor: r.supervisor,
      alert: r.alert_json ? JSON.parse(r.alert_json) : null,
      safetyMetrics: JSON.parse(r.safety_json),
      ecologyMetrics: JSON.parse(r.ecology_json),
      millMetrics: JSON.parse(r.mill_json),
      portsiteMetrics: JSON.parse(r.portsite_json),
      blockFlags: JSON.parse(r.block_flags_json),
    }));

  return {
    serverTime: Date.now(),
    jakarta: info,
    idleTimeoutMin: 15,
    officers: db
      .prepare("SELECT name, role FROM users WHERE active = 1 ORDER BY name")
      .all(),
    shifts,
    ops: {
      flags: getKV(db, "ops_flags", {}),
      assign: getKV(db, "ops_assign", {}),
      unitSt: getKV(db, "ops_unit_st", {}),
      locked: getKV(db, "ops_locked", {}),
      routeAlt: getKV(db, "ops_route_alt", {}),
      mute: getKV(db, "ops_mute", {}),
      thresholds: getKV(db, "ops_thresholds", {}),
      alarms: getKV(db, "ops_alarms", {}),
      handover: getKV(db, "ops_handover", {}),
      approval: getKV(db, "ops_approval", {}),
      notes: getKV(db, "ops_notes", []),
      sched: getKV(db, "ops_sched", {}),
      cctvUrls: getKV(db, "ops_cctv_urls", {}),
    },
    personnel: db
      .prepare("SELECT * FROM personnel_roster ORDER BY area, level_idx, name")
      .all(),
    workOrders: db
      .prepare("SELECT * FROM work_orders ORDER BY created_at DESC")
      .all(),
    blasts: db
      .prepare("SELECT * FROM blasts ORDER BY area, scheduled_time")
      .all(),
    incidents: db
      .prepare("SELECT * FROM incidents ORDER BY ts DESC LIMIT 100")
      .all(),
    broadcasts: db
      .prepare("SELECT * FROM broadcasts ORDER BY ts DESC LIMIT 50")
      .all(),
    audit: getAllAudit(200),
    telemetry: liveTelemetry,
  };
}

function getCctvFeeds(areaFilter) {
  const custom = getKV(db, "ops_cctv_urls", {});
  const all = [
    {
      id: "CAM-GBC-03",
      area: "GBC",
      name: "GBC Extraction Level · CAM-03",
      spec: "1080p60 · H.265 · 4.2 Mbps · Panel 1B",
      mode: "optical",
      target: "LHD-GBC-01",
    },
    {
      id: "CAM-GBC-07",
      area: "GBC",
      name: "GBC Haulage Drift · CAM-07",
      spec: "1080p60 · H.265 · 3.8 Mbps · North Loop",
      mode: "optical",
      target: "UGT-GBC-01",
    },
    {
      id: "CAM-GBC-01",
      area: "GBC",
      name: "Crusher Station #1 · CAM-01",
      spec: "4K30 · Thermal+Optical · Gyratory Feed",
      mode: "thermal",
      target: "Crusher #1",
    },
    {
      id: "CAM-DMLZ-11",
      area: "DMLZ",
      name: "DMLZ Drawbell AD · CAM-11",
      spec: "1080p60 · H.265 · 4.1 Mbps · Wet Muck Mon.",
      mode: "wetmuck",
      target: "MG-DMLZ-01",
    },
    {
      id: "CAM-DMLZ-04",
      area: "DMLZ",
      name: "Overland Belt #2 · CAM-04",
      spec: "1080p60 · H.265 · 3.9 Mbps · Conveyor Bay",
      mode: "optical",
      target: "Belt #2",
    },
    {
      id: "CAM-BGS-02",
      area: "BGS",
      name: "Big Gossan Stope BA · CAM-02",
      spec: "1080p60 · Low-Latency 45ms · ROC-10",
      mode: "optical",
      target: "MG-BG-01",
    },
  ];
  return all
    .filter((f) => !areaFilter || areaFilter === "ALL" || f.area === areaFilter)
    .map((f) => ({ ...f, streamUrl: custom[f.id] || "" }));
}

function serveStatic(req, res, urlPath) {
  let cleanPath = urlPath === "/" ? "/index.html" : urlPath;
  const resolved = path.resolve(ROOT_DIR, "." + cleanPath);
  if (!resolved.startsWith(ROOT_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": [".html", ".css", ".js", ".webmanifest"].includes(ext)
        ? "no-cache, must-revalidate"
        : "public, max-age=300",
    });
    res.end(content);
  });
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  if (pathname === "/api/health" && method === "GET") {
    return sendJson(res, 200, {
      ok: true,
      serverTime: Date.now(),
      jakarta: jakartaNowInfo(),
      integrationHealth: liveTelemetry.integrationHealth,
    });
  }

  // ---- AUTHENTICATION ----
  if (pathname === "/api/auth/login" && method === "POST") {
    const body = await readJsonBody(req);
    const uVal = String(body.username || "")
      .trim()
      .toLowerCase();
    const ip = getClientIp(req);
    const rlKey = `login:${ip}:${uVal || "any"}`;
    const rl = checkRateLimit(rlKey, 10, 5 * 60 * 1000);
    if (!rl.allowed) {
      return sendJson(
        res,
        429,
        {
          error: `Terlalu banyak percobaan login. Coba lagi dalam ${rl.retryAfterSec} detik.`,
        },
        { "Retry-After": String(rl.retryAfterSec) },
      );
    }
    const pVal = String(body.password || "");
    const row = db
      .prepare(
        "SELECT * FROM users WHERE LOWER(username) = ? OR LOWER(emp_id) = ?",
      )
      .get(uVal, uVal);

    if (!row || !row.active || !verifyPassword(pVal, row.password_hash)) {
      appendAudit({
        username: uVal || "unknown",
        name: row ? row.name : uVal || "Anonim",
        role: row ? row.role : "Login Attempt",
        area: "-",
        obj: "Autentikasi",
        from: "locked",
        to: "failed",
        reason: row && !row.active ? "akun nonaktif" : "kredensial tidak valid",
        denied: 1,
      });
      return sendJson(res, 401, {
        error: "Username atau kata sandi tidak valid.",
      });
    }

    resetRateLimit(rlKey);
    const sess = createSession(row.username, req.socket.remoteAddress || "");
    const user = publicUser(row);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "-",
      obj: "Sesi Login",
      from: "offline",
      to: "online",
      reason: "Login kata sandi",
    });
    return sendJson(
      res,
      200,
      { user, token: sess.token },
      { "Set-Cookie": sess.cookie },
    );
  }

  if (pathname === "/api/auth/webauthn/login-options" && method === "POST") {
    const body = await readJsonBody(req);
    const uname = String(body.username || "")
      .trim()
      .toLowerCase();
    const creds = uname
      ? db
          .prepare(
            "SELECT cred_id FROM webauthn_credentials WHERE LOWER(username) = ?",
          )
          .all(uname)
      : db.prepare("SELECT cred_id FROM webauthn_credentials").all();
    if (!creds.length) {
      return sendJson(res, 400, {
        error: "Belum ada perangkat biometrik terdaftar di server.",
      });
    }
    const challenge = toB64Url(crypto.randomBytes(32));
    const challengeId = crypto.randomBytes(16).toString("hex");
    db.prepare(
      "INSERT INTO webauthn_challenges (challenge_id, challenge, username, kind, expires_at) VALUES (?, ?, ?, 'login', ?)",
    ).run(challengeId, challenge, uname || null, Date.now() + CHALLENGE_TTL_MS);

    return sendJson(res, 200, {
      challengeId,
      challenge,
      rpId: (req.headers.host || "localhost").split(":")[0],
      allowCredentials: creds.map((c) => c.cred_id),
    });
  }

  if (pathname === "/api/auth/webauthn/login-verify" && method === "POST") {
    const body = await readJsonBody(req);
    const ch = db
      .prepare(
        "SELECT * FROM webauthn_challenges WHERE challenge_id = ? AND kind = 'login' AND expires_at > ?",
      )
      .get(String(body.challengeId || ""), Date.now());
    if (!ch)
      return sendJson(res, 400, { error: "Tantangan WebAuthn kedaluwarsa." });
    db.prepare("DELETE FROM webauthn_challenges WHERE challenge_id = ?").run(
      ch.challenge_id,
    );

    const cred = db
      .prepare(
        "SELECT c.*, u.* FROM webauthn_credentials c JOIN users u ON u.username = c.username WHERE c.cred_id = ? AND u.active = 1",
      )
      .get(String(body.credentialId || ""));
    if (!cred)
      return sendJson(res, 401, {
        error: "Kredensial biometrik tidak dikenali.",
      });

    try {
      const { nextCounter } = verifyAssertionResponse({
        authenticatorData: body.authenticatorData,
        clientDataJSON: body.clientDataJSON,
        signature: body.signature,
        expectedChallenge: ch.challenge,
        expectedHost: req.headers.host || "localhost",
        publicKeyPem: cred.public_key_pem,
        storedCounter: cred.counter,
      });
      db.prepare(
        "UPDATE webauthn_credentials SET counter = ? WHERE cred_id = ?",
      ).run(nextCounter, cred.cred_id);
      const sess = createSession(cred.username, req.socket.remoteAddress || "");
      const user = publicUser(cred);
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area: "-",
        obj: "Sesi Login",
        from: "offline",
        to: "online",
        reason: "Verifikasi kriptografis WebAuthn / Biometrik",
      });
      return sendJson(
        res,
        200,
        { user, token: sess.token },
        { "Set-Cookie": sess.cookie },
      );
    } catch (err) {
      return sendJson(res, 401, { error: err.message });
    }
  }

  // ---- EXTERNAL TELEMETRY INGESTION (API-KEY OR SESSION) ----
  if (pathname === "/api/telemetry/ingest" && method === "POST") {
    const apiKey = String(req.headers["x-api-key"] || "").trim();
    const expectedKey = getOrCreateIngestKey(db);
    const sessAuth = apiKey ? null : authenticate(req);
    if (!sessAuth && (!apiKey || apiKey !== expectedKey)) {
      return sendJson(res, 401, {
        error: "X-API-Key atau sesi login tidak valid untuk ingest telemetri.",
      });
    }
    const body = await readJsonBody(req);
    const src = sessAuth
      ? `operator:${sessAuth.user.user}`
      : String(body.source || "external-sensor");
    try {
      const result = await ingestTelemetryPacket(db, body, src);
      const personnel = db.prepare("SELECT * FROM personnel_roster ORDER BY area, name").all();
      broadcastSSE("telemetry_ingest", { result, personnel });
      return sendJson(res, 201, { ok: true, result });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // All endpoints below require authenticated session
  const auth = authenticate(req);
  if (!auth) {
    return sendJson(res, 401, {
      error: "Sesi tidak valid atau telah berakhir.",
    });
  }
  const { user, rawUser, tokenHash } = auth;

  if (pathname === "/api/auth/me" && method === "GET") {
    return sendJson(res, 200, {
      user,
      serverTime: Date.now(),
      jakarta: jakartaNowInfo(),
    });
  }

  if (pathname === "/api/auth/logout" && method === "POST") {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "-",
      obj: "Sesi Logout",
      from: "online",
      to: "offline",
      reason: "Keluar manual",
    });
    return sendJson(
      res,
      200,
      { ok: true },
      { "Set-Cookie": "ptfi_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" },
    );
  }

  if (pathname === "/api/auth/unlock" && method === "POST") {
    const body = await readJsonBody(req);
    if (!verifyPassword(String(body.password || ""), rawUser.password_hash)) {
      return sendJson(res, 401, { error: "Kata sandi salah." });
    }
    return sendJson(res, 200, { ok: true, user });
  }

  if (pathname === "/api/auth/change-password" && method === "POST") {
    const body = await readJsonBody(req);
    const cur = String(body.currentPassword || "");
    const nxt = String(body.newPassword || "");
    if (!verifyPassword(cur, rawUser.password_hash)) {
      return sendJson(res, 400, { error: "Kata sandi saat ini salah." });
    }
    if (nxt.length < 8) {
      return sendJson(res, 400, {
        error: "Kata sandi baru minimal 8 karakter.",
      });
    }
    db.prepare(
      "UPDATE users SET password_hash = ?, updated_at = ? WHERE username = ?",
    ).run(hashPassword(nxt), Date.now(), user.user);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "-",
      obj: "Kata Sandi",
      from: "***",
      to: "diperbarui",
      reason: "Pengguna mengganti kata sandi sendiri",
    });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === "/api/auth/webauthn/register-options" && method === "POST") {
    const challenge = toB64Url(crypto.randomBytes(32));
    const challengeId = crypto.randomBytes(16).toString("hex");
    db.prepare(
      "INSERT INTO webauthn_challenges (challenge_id, challenge, username, kind, expires_at) VALUES (?, ?, ?, 'register', ?)",
    ).run(challengeId, challenge, user.user, Date.now() + CHALLENGE_TTL_MS);

    const existing = db
      .prepare("SELECT cred_id FROM webauthn_credentials WHERE username = ?")
      .all(user.user)
      .map((c) => c.cred_id);

    return sendJson(res, 200, {
      challengeId,
      challenge,
      rp: {
        name: "PT Freeport Indonesia",
        id: (req.headers.host || "localhost").split(":")[0],
      },
      user: {
        id: toB64Url(Buffer.from(user.empId, "utf8")),
        name: user.user,
        displayName: user.name,
      },
      excludeCredentials: existing,
    });
  }

  if (pathname === "/api/auth/webauthn/register-verify" && method === "POST") {
    const body = await readJsonBody(req);
    const ch = db
      .prepare(
        "SELECT * FROM webauthn_challenges WHERE challenge_id = ? AND username = ? AND kind = 'register' AND expires_at > ?",
      )
      .get(String(body.challengeId || ""), user.user, Date.now());
    if (!ch)
      return sendJson(res, 400, {
        error: "Tantangan pendaftaran tidak valid / kedaluwarsa.",
      });
    db.prepare("DELETE FROM webauthn_challenges WHERE challenge_id = ?").run(
      ch.challenge_id,
    );

    try {
      const { credId, publicKeyPem, alg, counter } = verifyRegistrationResponse(
        {
          attestationObject: body.attestationObject,
          clientDataJSON: body.clientDataJSON,
          expectedChallenge: ch.challenge,
          expectedHost: req.headers.host || "localhost",
        },
      );
      db.prepare(
        "INSERT OR REPLACE INTO webauthn_credentials (cred_id, username, public_key_pem, alg, counter, device_label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(
        credId,
        user.user,
        publicKeyPem,
        alg,
        counter,
        String(body.deviceLabel || "Platform Biometric"),
        Date.now(),
      );
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area: "-",
        obj: "Passkey / Biometrik",
        from: "nonaktif",
        to: "terdaftar",
        reason: String(body.deviceLabel || "Registrasi perangkat WebAuthn"),
      });
      return sendJson(res, 200, { ok: true, credId });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === "/api/auth/webauthn/credentials" && method === "GET") {
    const rows = db
      .prepare(
        "SELECT cred_id, device_label, created_at FROM webauthn_credentials WHERE username = ? ORDER BY created_at DESC",
      )
      .all(user.user);
    return sendJson(res, 200, { credentials: rows });
  }

  if (
    pathname.startsWith("/api/auth/webauthn/credentials/") &&
    method === "DELETE"
  ) {
    const id = decodeURIComponent(
      pathname.slice("/api/auth/webauthn/credentials/".length),
    );
    db.prepare(
      "DELETE FROM webauthn_credentials WHERE cred_id = ? AND username = ?",
    ).run(id, user.user);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "-",
      obj: "Passkey / Biometrik",
      from: "terdaftar",
      to: "dihapus",
      reason: "Pencabutan kredensial perangkat",
    });
    return sendJson(res, 200, { ok: true });
  }

  // ---- USER MANAGEMENT (Director only) ----
  if (pathname === "/api/users" && method === "GET") {
    if (user.user !== "mine.director") {
      return sendJson(res, 403, {
        error: "Hanya Director yang dapat melihat manajemen pengguna.",
      });
    }
    const rows = db
      .prepare("SELECT * FROM users ORDER BY created_at ASC")
      .all()
      .map(publicUser);
    return sendJson(res, 200, { users: rows });
  }

  if (pathname === "/api/users" && method === "POST") {
    if (user.user !== "mine.director") {
      return sendJson(res, 403, {
        error: "Hanya Director yang dapat menambah pengguna.",
      });
    }
    const body = await readJsonBody(req);
    const uname = String(body.user || "")
      .trim()
      .toLowerCase();
    const empId = String(body.empId || "")
      .trim()
      .toUpperCase();
    const pass = String(body.password || "");
    const name = String(body.name || "").trim();
    const role = String(body.role || "Operations User").trim();
    const pages =
      Array.isArray(body.pages) && body.pages.length
        ? body.pages
        : ["production"];
    const areas =
      Array.isArray(body.areas) && body.areas.length ? body.areas : ["GBC"];

    if (!uname || !empId || pass.length < 8 || !name) {
      return sendJson(res, 400, {
        error:
          "Username, ID Karyawan, Nama, dan kata sandi (>=8 karakter) wajib diisi.",
      });
    }
    const exists = db
      .prepare("SELECT 1 FROM users WHERE LOWER(username)=? OR LOWER(emp_id)=?")
      .get(uname, empId.toLowerCase());
    if (exists)
      return sendJson(res, 409, {
        error: "Username atau ID Karyawan sudah digunakan.",
      });

    const initials =
      name
        .replace(/[^A-Za-z ]/g, "")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((s) => s[0].toUpperCase())
        .join("") || uname.slice(0, 2).toUpperCase();

    const now = Date.now();
    db.prepare(
      "INSERT INTO users (emp_id, username, password_hash, name, role, initials, pages_json, areas_json, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
    ).run(
      empId,
      uname,
      hashPassword(pass),
      name,
      role,
      initials,
      JSON.stringify(pages),
      JSON.stringify(areas),
      now,
      now,
    );

    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "-",
      obj: "Pengguna " + uname,
      from: "-",
      to: `dibuat (${role})`,
      reason: "Penambahan akun melalui Manajemen Pengguna",
    });
    return sendJson(res, 201, { ok: true });
  }

  if (pathname.startsWith("/api/users/") && method === "PATCH") {
    if (user.user !== "mine.director") {
      return sendJson(res, 403, {
        error: "Hanya Director yang dapat mengubah pengguna.",
      });
    }
    const targetU = decodeURIComponent(pathname.slice("/api/users/".length));
    const existing = db
      .prepare("SELECT * FROM users WHERE username = ?")
      .get(targetU);
    if (!existing)
      return sendJson(res, 404, { error: "Pengguna tidak ditemukan." });

    const body = await readJsonBody(req);
    const name = body.name ? String(body.name).trim() : existing.name;
    const role = body.role ? String(body.role).trim() : existing.role;
    const pages = Array.isArray(body.pages)
      ? JSON.stringify(body.pages)
      : existing.pages_json;
    const areas = Array.isArray(body.areas)
      ? JSON.stringify(body.areas)
      : existing.areas_json;
    const active =
      typeof body.active === "boolean"
        ? body.active
          ? 1
          : 0
        : existing.active;
    const passHash =
      body.password && String(body.password).length >= 8
        ? hashPassword(String(body.password))
        : existing.password_hash;

    if (targetU === user.user && active === 0) {
      return sendJson(res, 400, {
        error: "Tidak dapat menonaktifkan akun sendiri.",
      });
    }

    db.prepare(
      "UPDATE users SET name=?, role=?, pages_json=?, areas_json=?, active=?, password_hash=?, updated_at=? WHERE username=?",
    ).run(name, role, pages, areas, active, passHash, Date.now(), targetU);

    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "-",
      obj: "Pengguna " + targetU,
      from: existing.active ? "aktif" : "nonaktif",
      to: `${active ? "aktif" : "nonaktif"} · ${role}`,
      reason: body.password
        ? "Reset kata sandi / pembaruan RBAC"
        : "Pembaruan RBAC pengguna",
    });
    return sendJson(res, 200, { ok: true });
  }

  // ---- REAL-TIME TELEMETRY SSE ----
  if (pathname === "/api/telemetry/stream" && method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    res.write(
      `event: telemetry_tick\ndata: ${JSON.stringify(liveTelemetry)}\n\n`,
    );
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }

  // ---- OPERATIONAL BOOTSTRAP & MUTATIONS ----
  if (pathname === "/api/ops/bootstrap" && method === "GET") {
    return sendJson(res, 200, buildBootstrapPayload());
  }

  if (pathname === "/api/ops/action" && method === "POST") {
    const body = await readJsonBody(req);
    const kind = String(body.kind || "");
    const area = String(body.area || "GBC");
    const reason = String(body.reason || "").trim();

    const permMap = {
      setflag: body.value === "restr" ? "restr" : "wet",
      unitst: "unit",
      assign: "unit",
      lock: "unit",
      route: "unit",
      mute: "ack",
      alarm_ack: "ack",
      alarm_assign: "ack",
      thresholds: "thresholds",
      resetdb: "admin",
      handover: "notes",
      approval: "notes",
      readall: null,
    };
    const needP = permMap[kind];
    if (needP === "admin" && user.user !== "mine.director") {
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: kind,
        from: "-",
        to: "-",
        reason: "Ditolak (hanya Director)",
        denied: 1,
      });
      return sendJson(res, 403, { error: "Akses ditolak: hanya Director." });
    }
    if (needP && !hasPerm(user, needP)) {
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: kind,
        from: "-",
        to: "-",
        reason: "Ditolak: butuh izin " + needP,
        denied: 1,
      });
      return sendJson(res, 403, { error: "Akses ditolak untuk aksi ini." });
    }

    const notes = getKV(db, "ops_notes", []);
    if (kind === "setflag") {
      const flags = getKV(db, "ops_flags", {});
      flags[area] = flags[area] || {};
      const prev = flags[area][body.id] || "normal";
      if (body.value) flags[area][body.id] = body.value;
      else delete flags[area][body.id];
      setKV(db, "ops_flags", flags);
      notes.unshift({
        t: body.timeStr || "LIVE",
        sev:
          body.value === "restr"
            ? "crit"
            : body.value === "wet"
              ? "warn"
              : "ok",
        txt: `${area} · drawpoint ${body.id} ${body.value === "wet" ? "ditandai WET MUCK" : body.value === "restr" ? "dibatasi akses (geoteknik)" : "dinormalkan"}`,
        read: false,
      });
      setKV(db, "ops_notes", notes.slice(0, 60));
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: "Flag blok " + body.id,
        from: prev,
        to: body.value || "normal",
        reason,
      });
    } else if (kind === "unitst") {
      const unitSt = getKV(db, "ops_unit_st", {});
      const prev = unitSt[body.id] || "baseline";
      if (body.value) unitSt[body.id] = body.value;
      else delete unitSt[body.id];
      setKV(db, "ops_unit_st", unitSt);
      notes.unshift({
        t: body.timeStr || "LIVE",
        sev: body.value === "ok" ? "ok" : "warn",
        txt: `${body.id} → status diperbarui menjadi ${body.value || "baseline"}`,
        read: false,
      });
      setKV(db, "ops_notes", notes.slice(0, 60));
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: "Status unit " + body.id,
        from: prev,
        to: body.value || "baseline",
        reason,
      });
    } else if (kind === "assign") {
      const locked = getKV(db, "ops_locked", {});
      if (locked[body.id]) {
        return sendJson(res, 409, {
          error: `Target unit ${body.id} sedang dikunci.`,
        });
      }
      const assign = getKV(db, "ops_assign", {});
      const prev = assign[body.id] || body.prev || "-";
      assign[body.id] = body.value;
      setKV(db, "ops_assign", assign);
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: "Blok unit " + body.id,
        from: prev,
        to: body.value,
        reason,
      });
    } else if (kind === "lock") {
      const locked = getKV(db, "ops_locked", {});
      const prev = Boolean(locked[body.id]);
      locked[body.id] = Boolean(body.value);
      setKV(db, "ops_locked", locked);
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: "Kunci target " + body.id,
        from: String(prev),
        to: String(Boolean(body.value)),
        reason,
      });
    } else if (kind === "route") {
      const routeAlt = getKV(db, "ops_route_alt", {});
      const prev = routeAlt[body.id] || "utama";
      routeAlt[body.id] = body.value || false;
      setKV(db, "ops_route_alt", routeAlt);
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: "Rute " + body.id,
        from: String(prev),
        to: String(routeAlt[body.id]),
        reason,
      });
    } else if (kind === "mute") {
      const mute = getKV(db, "ops_mute", {});
      mute[body.key] = Boolean(body.value);
      setKV(db, "ops_mute", mute);
    } else if (kind === "readall") {
      const cur = getKV(db, "ops_notes", []);
      cur.forEach((n) => (n.read = true));
      setKV(db, "ops_notes", cur);
    } else if (kind === "thresholds") {
      const th = getKV(db, "ops_thresholds", {});
      const prev = th[body.key];
      th[body.key] = Number(body.value);
      setKV(db, "ops_thresholds", th);
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area: "-",
        obj: "Ambang " + body.key,
        from: String(prev),
        to: String(body.value),
        reason,
      });
    } else if (kind === "alarm_ack") {
      const als = getKV(db, "ops_alarms", {});
      als[body.id] = Object.assign(als[body.id] || { first: Date.now() }, {
        ack: { u: user.name, ts: Date.now() },
      });
      setKV(db, "ops_alarms", als);
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: "Alarm " + body.id,
        from: "aktif",
        to: "diakui",
        reason,
      });
    } else if (kind === "alarm_assign") {
      const als = getKV(db, "ops_alarms", {});
      als[body.id] = Object.assign(als[body.id] || { first: Date.now() }, {
        asg: String(body.value || ""),
      });
      setKV(db, "ops_alarms", als);
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: "Alarm " + body.id,
        from: "-",
        to: "ditugaskan " + body.value,
        reason,
      });
    } else if (kind === "handover") {
      const ho = getKV(db, "ops_handover", {});
      ho[body.key] = {
        note: body.note || "",
        chk: body.chk || {},
        by: user.name,
        ts: Date.now(),
      };
      setKV(db, "ops_handover", ho);
    } else if (kind === "approval") {
      const apr = getKV(db, "ops_approval", {});
      apr[body.key] = body.record;
      setKV(db, "ops_approval", apr);
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area,
        obj: "Approval " + body.key,
        from: "-",
        to: body.record.st,
        reason: body.reason || "",
      });
    } else if (kind === "resetdb") {
      setKV(db, "ops_flags", {
        GBC: { BB: "wet", DA: "restr" },
        DMLZ: { AD: "wet" },
        BGS: {},
      });
      setKV(db, "ops_assign", {});
      setKV(db, "ops_unit_st", {});
      setKV(db, "ops_locked", {});
      setKV(db, "ops_route_alt", {});
      setKV(db, "ops_mute", {});
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area: "ALL",
        obj: "Reset Status",
        from: "custom",
        to: "baseline",
        reason: reason || "Reset oleh Director",
      });
    }

    const payload = buildBootstrapPayload();
    broadcastSSE("state_update", {
      kind,
      area,
      by: user.name,
      ops: payload.ops,
      audit: payload.audit,
    });
    return sendJson(res, 200, {
      ok: true,
      ops: payload.ops,
      audit: payload.audit,
    });
  }

  // ---- AUDIT ----
  if (pathname === "/api/audit" && method === "GET") {
    return sendJson(res, 200, { audit: getAllAudit(400) });
  }
  if (pathname === "/api/audit" && method === "POST") {
    const body = await readJsonBody(req);
    const rows = Array.isArray(body) ? body : [body];
    for (const r of rows) {
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area: r.area || "-",
        obj: r.obj || "-",
        from: r.from || "-",
        to: r.to || "-",
        reason: r.reason || "",
        denied: r.denied ? 1 : 0,
      });
    }
    return sendJson(res, 200, { ok: true });
  }

  // ---- PERSONNEL ROSTER ----
  if (pathname === "/api/personnel" && method === "GET") {
    const area = url.searchParams.get("area");
    const rows = area
      ? db
          .prepare(
            "SELECT * FROM personnel_roster WHERE area = ? ORDER BY level_idx, name",
          )
          .all(area)
      : db
          .prepare(
            "SELECT * FROM personnel_roster ORDER BY area, level_idx, name",
          )
          .all();
    return sendJson(res, 200, { personnel: rows });
  }
  if (pathname.startsWith("/api/personnel/") && method === "PATCH") {
    if (!hasPerm(user, "personnel") && user.user !== "mine.director") {
      return sendJson(res, 403, {
        error:
          "Hanya HR & Workforce Lead atau Director yang dapat mengubah status personel.",
      });
    }
    const empId = decodeURIComponent(pathname.slice("/api/personnel/".length));
    const p = db
      .prepare("SELECT * FROM personnel_roster WHERE emp_id = ?")
      .get(empId);
    if (!p) return sendJson(res, 404, { error: "Personel tidak ditemukan." });
    const body = await readJsonBody(req);
    const nextStatus = body.status || p.status;
    const nextBlk = body.block_id || p.block_id;
    const nextZone = body.rfid_zone || p.rfid_zone;
    db.prepare(
      "UPDATE personnel_roster SET status=?, block_id=?, rfid_zone=?, last_seen=? WHERE emp_id=?",
    ).run(nextStatus, nextBlk, nextZone, Date.now(), empId);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: p.area,
      obj: `Personel ${p.name} (${empId})`,
      from: `${p.status} · ${p.block_id}`,
      to: `${nextStatus} · ${nextBlk}`,
      reason: body.reason || "Pembaruan penugasan / fit-to-work",
    });
    const list = db
      .prepare("SELECT * FROM personnel_roster ORDER BY area, level_idx, name")
      .all();
    broadcastSSE("personnel_update", { personnel: list });
    return sendJson(res, 200, { ok: true, personnel: list });
  }

  // ---- CMMS WORK ORDERS ----
  if (pathname === "/api/work-orders" && method === "GET") {
    return sendJson(res, 200, {
      workOrders: db
        .prepare("SELECT * FROM work_orders ORDER BY created_at DESC")
        .all(),
    });
  }
  if (pathname === "/api/work-orders" && method === "POST") {
    if (!hasPerm(user, "wo") && !hasPerm(user, "unit")) {
      return sendJson(res, 403, { error: "Tidak berizin membuat Work Order." });
    }
    const body = await readJsonBody(req);
    const id =
      "WO-" +
      new Date().getFullYear() +
      "-" +
      String(Math.floor(100 + Math.random() * 900));
    const now = Date.now();
    db.prepare(
      "INSERT INTO work_orders (id, unit_id, area, priority, wo_type, title, parts, technician, eta_hours, smu_hours, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)",
    ).run(
      id,
      String(body.unitId || ""),
      String(body.area || "GBC"),
      String(body.priority || "high"),
      String(body.woType || "Corrective"),
      String(body.title || "Inspeksi unit"),
      String(body.parts || "-"),
      String(body.technician || "Tim Mekanik UG"),
      Number(body.etaHours || 4),
      Number(body.smuHours || 10000),
      user.user,
      now,
      now,
    );
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: String(body.area || "GBC"),
      obj: `Work Order ${id} (${body.unitId})`,
      from: "-",
      to: "open",
      reason: String(body.title || ""),
    });
    const workOrders = db
      .prepare("SELECT * FROM work_orders ORDER BY created_at DESC")
      .all();
    broadcastSSE("work_orders_update", { workOrders });
    return sendJson(res, 201, { ok: true, id, workOrders });
  }
  if (pathname.startsWith("/api/work-orders/") && method === "PATCH") {
    if (!hasPerm(user, "wo") && !hasPerm(user, "unit")) {
      return sendJson(res, 403, {
        error: "Tidak berizin memperbarui Work Order.",
      });
    }
    const id = decodeURIComponent(pathname.slice("/api/work-orders/".length));
    const wo = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(id);
    if (!wo)
      return sendJson(res, 404, { error: "Work Order tidak ditemukan." });
    const body = await readJsonBody(req);
    const nextStatus = String(body.status || wo.status);
    db.prepare(
      "UPDATE work_orders SET status=?, technician=?, eta_hours=?, updated_at=? WHERE id=?",
    ).run(
      nextStatus,
      String(body.technician || wo.technician),
      Number(body.etaHours ?? wo.eta_hours),
      Date.now(),
      id,
    );
    if (nextStatus === "completed") {
      const unitSt = getKV(db, "ops_unit_st", {});
      unitSt[wo.unit_id] = "ok";
      setKV(db, "ops_unit_st", unitSt);
    }
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: wo.area,
      obj: `Work Order ${id} (${wo.unit_id})`,
      from: wo.status,
      to: nextStatus,
      reason: body.reason || "Pembaruan status perbaikan",
    });
    const payload = buildBootstrapPayload();
    broadcastSSE("work_orders_update", {
      workOrders: payload.workOrders,
      ops: payload.ops,
    });
    return sendJson(res, 200, {
      ok: true,
      workOrders: payload.workOrders,
      ops: payload.ops,
    });
  }

  // ---- DRILLING & BLASTING ----
  if (pathname === "/api/blasts" && method === "GET") {
    return sendJson(res, 200, {
      blasts: db
        .prepare("SELECT * FROM blasts ORDER BY area, scheduled_time")
        .all(),
    });
  }
  if (pathname === "/api/blasts" && method === "POST") {
    if (!hasPerm(user, "blast"))
      return sendJson(res, 403, {
        error: "Tidak berizin menjadwalkan peledakan.",
      });
    const body = await readJsonBody(req);
    const id =
      "BL-" +
      (body.area || "GBC") +
      "-" +
      String(Math.floor(10 + Math.random() * 89));
    db.prepare(
      "INSERT INTO blasts (id, area, block_id, scheduled_time, clearance_m, holes, charge_kg, status, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?)",
    ).run(
      id,
      String(body.area || "GBC"),
      String(body.blockId || "BA"),
      String(body.scheduledTime || "17:30 WIB"),
      Number(body.clearanceM || 180),
      Number(body.holes || 24),
      Number(body.chargeKg || 480),
      user.user,
      Date.now(),
    );
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: String(body.area || "GBC"),
      obj: `Blasting ${id} (Blok ${body.blockId})`,
      from: "-",
      to: "planned",
      reason: `Jadwal ${body.scheduledTime}`,
    });
    const blasts = db
      .prepare("SELECT * FROM blasts ORDER BY area, scheduled_time")
      .all();
    broadcastSSE("blasts_update", { blasts });
    return sendJson(res, 201, { ok: true, blasts });
  }
  if (pathname.startsWith("/api/blasts/") && method === "PATCH") {
    if (!hasPerm(user, "blast"))
      return sendJson(res, 403, {
        error: "Tidak berizin mengubah status peledakan.",
      });
    const id = decodeURIComponent(pathname.slice("/api/blasts/".length));
    const b = db.prepare("SELECT * FROM blasts WHERE id = ?").get(id);
    if (!b)
      return sendJson(res, 404, { error: "Jadwal peledakan tidak ditemukan." });
    const body = await readJsonBody(req);
    const nextStatus = String(body.status || b.status);
    db.prepare(
      "UPDATE blasts SET status=?, updated_by=?, updated_at=? WHERE id=?",
    ).run(nextStatus, user.user, Date.now(), id);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: b.area,
      obj: `Blasting ${id} (${b.block_id})`,
      from: b.status,
      to: nextStatus,
      reason: body.reason || "Pembaruan tahapan peledakan",
    });
    const blasts = db
      .prepare("SELECT * FROM blasts ORDER BY area, scheduled_time")
      .all();
    broadcastSSE("blasts_update", { blasts });
    return sendJson(res, 200, { ok: true, blasts });
  }

  // ---- MANUAL INCIDENTS & TARP ----
  if (pathname === "/api/incidents" && method === "GET") {
    return sendJson(res, 200, {
      incidents: db
        .prepare("SELECT * FROM incidents ORDER BY ts DESC LIMIT 100")
        .all(),
    });
  }
  if (pathname === "/api/incidents" && method === "POST") {
    if (!hasPerm(user, "incident"))
      return sendJson(res, 403, { error: "Tidak berizin melaporkan insiden." });
    const body = await readJsonBody(req);
    const info = jakartaNowInfo();
    const id =
      "INC-" +
      String(body.area || "GBC") +
      "-" +
      String(Math.floor(100 + Math.random() * 899));
    const ts = Date.now();
    db.prepare(
      "INSERT INTO incidents (id, area, day_num, shift_type, category, severity, title, description, block_id, tarp_level, status, reported_by, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)",
    ).run(
      id,
      String(body.area || "GBC"),
      Number(body.dayNum || info.shiftDay),
      String(body.shiftType || info.shiftType),
      String(body.category || "K3"),
      String(body.severity || "warn"),
      String(body.title || "Temuan Lapangan"),
      String(body.description || "-"),
      String(body.blockId || ""),
      Number(body.tarpLevel || (body.severity === "crit" ? 3 : 2)),
      user.user,
      ts,
    );
    const notes = getKV(db, "ops_notes", []);
    notes.unshift({
      t: new Date(ts).toLocaleTimeString("id-ID", {
        timeZone: "Asia/Jakarta",
        hour: "2-digit",
        minute: "2-digit",
      }),
      sev: String(body.severity || "warn"),
      txt: `[${body.area || "GBC"}] ${body.title} (${body.category || "K3"})`,
      read: false,
    });
    setKV(db, "ops_notes", notes.slice(0, 60));
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: String(body.area || "GBC"),
      obj: `Insiden ${id}`,
      from: "-",
      to: body.severity || "warn",
      reason: String(body.title || ""),
    });
    const incidents = db
      .prepare("SELECT * FROM incidents ORDER BY ts DESC LIMIT 100")
      .all();
    broadcastSSE("incidents_update", { incidents, notes: notes.slice(0, 60) });
    if (Number(body.tarpLevel || 1) >= 3 || String(body.severity || "") === "crit") {
      dispatchExternalNotification(db, {
        eventType: "tarp",
        severity: "urgent",
        title: `Insiden Kritis (${body.area || "GBC"}): ${body.title}`,
        message: `TARP ${body.tarpLevel || 1} · ${body.category || "K3"} — ${body.description || body.title}`,
      }).catch(() => {});
    }
    return sendJson(res, 201, { ok: true, id, incidents });
  }
  if (pathname.startsWith("/api/incidents/") && method === "PATCH") {
    if (!hasPerm(user, "incident") && !hasPerm(user, "ack")) {
      return sendJson(res, 403, {
        error: "Tidak berizin memperbarui insiden.",
      });
    }
    const id = decodeURIComponent(pathname.slice("/api/incidents/".length));
    const inc = db.prepare("SELECT * FROM incidents WHERE id = ?").get(id);
    if (!inc) return sendJson(res, 404, { error: "Insiden tidak ditemukan." });
    const body = await readJsonBody(req);
    const nextStatus = String(body.status || inc.status);
    db.prepare("UPDATE incidents SET status=? WHERE id=?").run(nextStatus, id);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: inc.area,
      obj: `Insiden ${id}`,
      from: inc.status,
      to: nextStatus,
      reason: body.reason || "Tindak lanjut insiden",
    });
    const incidents = db
      .prepare("SELECT * FROM incidents ORDER BY ts DESC LIMIT 100")
      .all();
    broadcastSSE("incidents_update", { incidents });
    return sendJson(res, 200, { ok: true, incidents });
  }

  // ---- TEAM BROADCAST ----
  if (pathname === "/api/broadcasts" && method === "GET") {
    return sendJson(res, 200, {
      broadcasts: db
        .prepare("SELECT * FROM broadcasts ORDER BY ts DESC LIMIT 50")
        .all(),
    });
  }
  if (pathname === "/api/broadcasts" && method === "POST") {
    if (!hasPerm(user, "broadcast"))
      return sendJson(res, 403, { error: "Tidak berizin mengirim siaran." });
    const body = await readJsonBody(req);
    const msg = String(body.message || "").trim();
    if (!msg)
      return sendJson(res, 400, { error: "Pesan siaran tidak boleh kosong." });
    const ts = Date.now();
    db.prepare(
      "INSERT INTO broadcasts (ts, sender, role, area, priority, message) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(
      ts,
      user.name,
      user.role,
      String(body.area || "ALL"),
      String(body.priority || "info"),
      msg,
    );
    const broadcasts = db
      .prepare("SELECT * FROM broadcasts ORDER BY ts DESC LIMIT 50")
      .all();
    broadcastSSE("broadcast_update", { broadcasts });
    const bPrio = String(body.priority || "info");
    if (bPrio === "urgent" || bPrio === "warn") {
      dispatchExternalNotification(db, {
        eventType: "broadcast",
        severity: bPrio === "urgent" ? "urgent" : "warn",
        title: `ROC Dispatch (${body.area || "ALL"}) — ${user.name}`,
        message: msg,
      }).catch(() => {});
    }
    return sendJson(res, 201, { ok: true, broadcasts });
  }

  // ---- CCTV FEEDS ----
  if (pathname === "/api/cctv/feeds" && method === "GET") {
    return sendJson(res, 200, {
      feeds: getCctvFeeds(url.searchParams.get("area")),
    });
  }
  if (pathname === "/api/cctv/config" && method === "POST") {
    if (
      !hasPerm(user, "unit") &&
      user.user !== "mine.director" &&
      user.user !== "ug.safety"
    ) {
      return sendJson(res, 403, {
        error: "Tidak berizin mengkonfigurasi CCTV.",
      });
    }
    const body = await readJsonBody(req);
    const urls = getKV(db, "ops_cctv_urls", {});
    if (body.camId) {
      urls[String(body.camId)] = String(body.streamUrl || "").trim();
      setKV(db, "ops_cctv_urls", urls);
    }
    return sendJson(res, 200, { ok: true, feeds: getCctvFeeds() });
  }

  // ---- REPORTS & SCHEDULE ----
  if (pathname === "/api/reports/schedule" && method === "GET") {
    return sendJson(res, 200, {
      schedule: getKV(db, "ops_sched", {}),
      log: db
        .prepare(
          "SELECT * FROM scheduled_reports_log ORDER BY ts DESC LIMIT 20",
        )
        .all(),
    });
  }
  if (pathname === "/api/reports/schedule" && method === "POST") {
    if (user.user !== "mine.director") {
      return sendJson(res, 403, {
        error: "Hanya Director yang dapat mengatur jadwal laporan.",
      });
    }
    const body = await readJsonBody(req);
    setKV(db, "ops_sched", body);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "-",
      obj: "Jadwal Laporan",
      from: "-",
      to: body.on ? `aktif ${body.time}` : "nonaktif",
      reason: "Konfigurasi backend scheduler",
    });
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === "/api/reports" && method === "POST") {
    const body = await readJsonBody(req, 10 * 1024 * 1024);
    const safeName = path.basename(
      String(body.name || `report-${Date.now()}.bin`),
    );
    if (body.data) {
      fs.writeFileSync(
        path.join(REPORTS_DIR, safeName),
        Buffer.from(String(body.data), "base64"),
      );
    }
    db.prepare(
      "INSERT INTO scheduled_reports_log (ts, ok, files_json, manual, err) VALUES (?, 1, ?, ?, '')",
    ).run(Date.now(), JSON.stringify([safeName]), body.manual ? 1 : 0);
    return sendJson(res, 200, { ok: true, savedAs: safeName });
  }

  // ---- TELEMETRY INGEST CONSOLE & KEY ROTATION ----
  if (pathname === "/api/telemetry/ingest" && method === "GET") {
    const isAdmin = ["mine.director", "it.sec"].includes(user.user) || hasPerm(user, "*");
    return sendJson(res, 200, {
      apiKey: isAdmin ? getOrCreateIngestKey(db) : null,
      logs: listTelemetryIngest(db, url.searchParams.get("limit") || 25),
    });
  }
  if (pathname === "/api/telemetry/key/rotate" && method === "POST") {
    if (!["mine.director", "it.sec"].includes(user.user) && !hasPerm(user, "*")) {
      return sendJson(res, 403, { error: "Hanya admin/direktur yang dapat merotasi API key." });
    }
    const apiKey = rotateIngestKey(db);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "ALL",
      obj: "Telemetry API Key",
      from: "active",
      to: "rotated",
      reason: "Rotasi kunci konektor sensor eksternal",
    });
    return sendJson(res, 200, { ok: true, apiKey });
  }

  // ---- FIELD PHOTO & DOCUMENT ATTACHMENTS ----
  if (pathname === "/api/attachments" && method === "GET") {
    const et = url.searchParams.get("entity_type") || "";
    const eid = url.searchParams.get("entity_id") || "";
    return sendJson(res, 200, { attachments: listAttachments(db, et, eid) });
  }
  if (pathname === "/api/attachments" && method === "POST") {
    const body = await readJsonBody(req, 4 * 1024 * 1024);
    try {
      const att = saveAttachment(db, {
        entityType: body.entityType,
        entityId: body.entityId,
        filename: body.filename,
        mimeType: body.mimeType,
        dataBase64: body.dataBase64,
        uploadedBy: user.name,
      });
      appendAudit({
        username: user.user,
        name: user.name,
        role: user.role,
        area: "ALL",
        obj: `Lampiran ${att.entityType}:${att.entityId}`,
        from: "-",
        to: att.filename,
        reason: `Unggah bukti (${Math.round(att.sizeBytes / 1024)} KB)`,
      });
      return sendJson(res, 201, { ok: true, attachment: att });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }
  if (pathname.startsWith("/api/attachments/") && pathname.endsWith("/download") && method === "GET") {
    const id = decodeURIComponent(
      pathname.slice("/api/attachments/".length, -"/download".length),
    );
    const row = getAttachmentById(db, id);
    if (!row) return sendJson(res, 404, { error: "Lampiran tidak ditemukan." });
    const buf = Buffer.from(row.data_b64, "base64");
    res.writeHead(200, {
      "Content-Type": row.mime_type,
      "Content-Disposition": `inline; filename="${row.filename}"`,
      "Content-Length": buf.length,
      "Cache-Control": "private, max-age=300",
    });
    res.end(buf);
    return;
  }
  if (pathname.startsWith("/api/attachments/") && method === "DELETE") {
    const id = decodeURIComponent(pathname.slice("/api/attachments/".length));
    deleteAttachmentById(db, id);
    return sendJson(res, 200, { ok: true });
  }

  // ---- EXTERNAL NOTIFICATIONS ----
  if (pathname === "/api/notifications/config" && method === "GET") {
    return sendJson(res, 200, {
      config: publicNotifyConfig(getNotifyConfig(db)),
      deliveries: listNotificationDeliveries(db, 25),
    });
  }
  if (pathname === "/api/notifications/config" && method === "POST") {
    if (!["mine.director", "it.sec", "ug.safety"].includes(user.user) && !hasPerm(user, "*")) {
      return sendJson(res, 403, { error: "Tidak berizin mengubah konfigurasi notifikasi." });
    }
    const body = await readJsonBody(req);
    const saved = saveNotifyConfig(db, body);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "ALL",
      obj: "Notifikasi Eksternal",
      from: "-",
      to: saved.enabled ? "aktif" : "nonaktif",
      reason: "Pembaruan kanal webhook/Telegram",
    });
    return sendJson(res, 200, { ok: true, config: publicNotifyConfig(saved) });
  }
  if (pathname === "/api/notifications/test" && method === "POST") {
    const resTest = await dispatchExternalNotification(db, {
      eventType: "broadcast",
      severity: "warn",
      title: `Uji Notifikasi PTFI (${user.name})`,
      message: "Koneksi kanal notifikasi eksternal PT Freeport Indonesia aktif dan terverifikasi.",
      force: true,
    });
    return sendJson(res, 200, {
      ok: true,
      result: resTest,
      deliveries: listNotificationDeliveries(db, 25),
    });
  }
  if (pathname === "/api/notifications/deliveries" && method === "GET") {
    return sendJson(res, 200, {
      deliveries: listNotificationDeliveries(db, url.searchParams.get("limit") || 25),
    });
  }

  // ---- SHIFT HANDOVER CSV EXPORT & SQLITE BACKUP ----
  if (pathname === "/api/reports/handover.csv" && method === "GET") {
    const area = String(url.searchParams.get("area") || "ALL").toUpperCase();
    const dayNum = Number(url.searchParams.get("day") || 1);
    const shiftType = String(url.searchParams.get("shift") || "day");
    const csv = buildShiftHandoverCsv(db, { area, dayNum, shiftType });
    const fname = `ptfi-handover-${area}-D${dayNum}-${shiftType}.csv`;
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fname}"`,
      "Cache-Control": "no-store",
    });
    res.end(csv);
    return;
  }
  if (pathname === "/api/backups" && method === "GET") {
    return sendJson(res, 200, { backups: listSqliteBackups() });
  }
  if (pathname === "/api/backups" && method === "POST") {
    if (!["mine.director", "it.sec"].includes(user.user) && !hasPerm(user, "*")) {
      return sendJson(res, 403, { error: "Hanya admin/direktur yang dapat membuat backup SQLite." });
    }
    const backup = createSqliteBackup(db);
    appendAudit({
      username: user.user,
      name: user.name,
      role: user.role,
      area: "ALL",
      obj: "Backup SQLite",
      from: "-",
      to: backup.filename,
      reason: `Snapshot database (${Math.round(backup.sizeBytes / 1024)} KB)`,
    });
    return sendJson(res, 201, { ok: true, backup, backups: listSqliteBackups() });
  }
  if (pathname.startsWith("/api/backups/") && method === "GET") {
    if (!["mine.director", "it.sec"].includes(user.user) && !hasPerm(user, "*")) {
      return sendJson(res, 403, { error: "Tidak berizin mengunduh backup database." });
    }
    const fname = decodeURIComponent(pathname.slice("/api/backups/".length));
    const full = resolveBackupPath(fname);
    if (!full) return sendJson(res, 404, { error: "File backup tidak ditemukan." });
    const buf = fs.readFileSync(full);
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${path.basename(full)}"`,
      "Content-Length": buf.length,
    });
    res.end(buf);
    return;
  }

  return sendJson(res, 404, { error: "Endpoint tidak ditemukan." });
}

const server = http.createServer(async (req, res) => {
  applySecurityHeaders(res);
  applyCors(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname.startsWith("/api/") && url.pathname !== "/api/telemetry/stream") {
    const apiRl = checkRateLimit(`api:${getClientIp(req)}`, 240, 60 * 1000);
    if (!apiRl.allowed) {
      return sendJson(
        res,
        429,
        { error: "Batas permintaan API tercapai. Coba beberapa saat lagi." },
        { "Retry-After": String(apiRl.retryAfterSec) },
      );
    }
  }
  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    console.error("Server error:", err);
    sendJson(res, 500, { error: err.message || "Kesalahan internal server" });
  }
});

let tick = 1;
const telemetryTimer = setInterval(() => {
  liveTelemetry = buildTelemetrySnapshot(tick++);
  if (sseClients.size > 0) {
    broadcastSSE("telemetry_tick", liveTelemetry);
  }
}, 3000);
telemetryTimer.unref();

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(
      `PTFI Mine Operations Server running at http://${HOST}:${PORT}`,
    );
  });
}

module.exports = { server, db };
