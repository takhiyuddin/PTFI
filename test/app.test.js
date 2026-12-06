"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const vm = require("node:vm");

// Isolate test database in memory before requiring server
process.env.PTFI_DB_PATH = ":memory:";

const { server } = require("../server");
const { toB64Url } = require("../lib/webauthn");

let baseUrl = "";

/** Minimal CBOR encoder for test WebAuthn attestationObject & COSE key */
function cborEncode(val) {
  if (typeof val === "number") {
    if (val >= 0) {
      if (val < 24) return Buffer.from([val]);
      if (val < 256) return Buffer.from([24, val]);
      const b = Buffer.alloc(3);
      b[0] = 25;
      b.writeUInt16BE(val, 1);
      return b;
    }
    const n = -1 - val;
    if (n < 24) return Buffer.from([0x20 | n]);
    return Buffer.from([0x38, n]);
  }
  if (Buffer.isBuffer(val)) {
    const h =
      val.length < 24
        ? Buffer.from([0x40 | val.length])
        : Buffer.from([0x58, val.length]);
    return Buffer.concat([h, val]);
  }
  if (typeof val === "string") {
    const s = Buffer.from(val, "utf8");
    const h =
      s.length < 24
        ? Buffer.from([0x60 | s.length])
        : Buffer.from([0x78, s.length]);
    return Buffer.concat([h, s]);
  }
  if (val instanceof Map) {
    const parts = [Buffer.from([0xa0 | val.size])];
    for (const [k, v] of val.entries()) {
      parts.push(cborEncode(k), cborEncode(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error("Unsupported test CBOR type: " + typeof val);
}

async function reqJson(route, opts = {}) {
  const res = await fetch(baseUrl + route, opts);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

describe("PTFI Mine Operations Backend & Frontend Audit", () => {
  before(async () => {
    await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("removes plaintext passwords and fixes all 4 reported frontend issues in index.html", () => {
    const html = fs.readFileSync(
      path.join(__dirname, "..", "index.html"),
      "utf8",
    );
    const feat = fs.readFileSync(
      path.join(__dirname, "..", "features.js"),
      "utf8",
    );

    // 1. No plaintext credentials in frontend
    for (const secret of [
      "Tz4#vR8mQ",
      "Kp9$wX3nB",
      "Mv6&jT2cY",
      "Qd3!sL8xN",
      "Hf8@rB5kV",
    ]) {
      assert.equal(
        html.includes(secret),
        false,
        "Plaintext password found in index.html",
      );
      assert.equal(
        feat.includes(secret),
        false,
        "Plaintext password found in features.js",
      );
    }

    // 2. streamSVG no duplicate DA
    const streamSection = html.slice(
      html.indexOf("function streamSVG()"),
      html.indexOf("function renderRight()"),
    );
    const daLabels = streamSection.match(/\["DA",/g) || [];
    assert.equal(
      daLabels.length,
      1,
      "Expected DA label exactly once in streamSVG",
    );

    // 3. computeAlarms checks S.mute[k + i] for ecologyMetrics
    const ecoStart = html.indexOf("lm.ecologyMetrics.forEach");
    const ecoEnd = html.indexOf("a.blocks", ecoStart);
    const ecoAlarmBlock = html.slice(ecoStart, ecoEnd);
    assert.ok(
      ecoAlarmBlock.includes("if (S.mute[k + i]) return;"),
      "Ecology alarm mute check missing",
    );

    // 4. qfData respects S.rstat filter
    const qfBlock = html.slice(
      html.indexOf("function qfData()"),
      html.indexOf("function qfChart("),
    );
    assert.ok(qfBlock.includes("S.rstat"), "qfData must filter by S.rstat");

    // 5. renderSide omits .sch search button as requested
    const sideBlock = html.slice(
      html.indexOf("function renderSide()"),
      html.indexOf("function renderMobDock()"),
    );
    assert.ok(
      !sideBlock.includes('class="sch"'),
      "renderSide must not render .sch button",
    );

    // 6. JS syntax checks on features.js & inline scripts in index.html
    new vm.Script(feat, { filename: "features.js" });
    const scripts = [
      ...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/g),
    ];
    scripts.forEach((m, i) => {
      if (m[1].trim())
        new vm.Script(m[1], { filename: `index-inline-${i}.js` });
    });

    // 7. Dark mode removed, flex header & icon alignment, ROC Command Center UI
    const fcss = fs.readFileSync(
      path.join(__dirname, "..", "features.css"),
      "utf8",
    );
    assert.equal(
      fcss.includes("html.dark"),
      false,
      "html.dark CSS should be removed",
    );
    assert.equal(
      feat.includes("applyTheme"),
      false,
      "Dark mode applyTheme should be removed",
    );
    assert.equal(
      feat.includes('data-a="theme"'),
      false,
      "Dark mode toggle button should be removed",
    );
    assert.ok(
      feat.includes('classList.remove("dark")'),
      "Should clear any stored dark class",
    );
    assert.ok(
      html.includes("flex: 1 1 0;"),
      "Header title track must flex-shrink cleanly",
    );
    assert.ok(
      html.includes("display: inline-flex;"),
      ".btn must align icons with flex",
    );
    assert.ok(
      html.includes("pt-hrmore-dd"),
      "Header overflow menu container missing",
    );
    assert.ok(
      html.includes('class="cf-name"'),
      "Card footer label ellipsis wrapper missing",
    );
    assert.ok(
      html.includes("max-width: 100%;") &&
        (html.includes(">Live<") || html.includes('"Ke Live"')),
      "Daypill must constrain width cleanly",
    );
    assert.ok(
      html.includes("cubic-bezier(0.22, 1, 0.36, 1)") &&
        html.includes("pt-settled") &&
        html.includes("pt-booting"),
      "Fluid reload entrance & barrier missing",
    );
    assert.ok(
      html.includes("bottom: 35px;") &&
        html.includes("bottom: 53px;") &&
        html.includes("tlTag"),
      "Timeline lane separation & seamless entrance missing",
    );
    assert.ok(
      fcss.includes("pt-sec-wrap") && feat.includes("syncLivePillDom"),
      "Security grid wrapper & flicker-free live pill update missing",
    );
    assert.ok(
      fcss.includes(".frame.eco-frame") && feat.includes("eco-frame"),
      "Ecology spatial map eco-frame layout missing",
    );
    assert.ok(
      feat.includes("dmRingSVG") && html.includes("ki-grid"),
      "Modernized domain ring & Lensa Peta grid UI missing",
    );
    assert.ok(
      feat.includes("roc-wrap") && feat.includes("pt-sec-grid"),
      "Redesigned ROC & security grid missing",
    );
  });

  it("authenticates users via scrypt, enforces RBAC, supports change-password & user management", async () => {
    // Reject wrong password
    const bad = await reqJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "mine.director", password: "wrong" }),
    });
    assert.equal(bad.status, 401);

    // Valid Director login
    const dirLogin = await reqJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "mine.director",
        password: "Tz4#vR8mQ!2kLp",
      }),
    });
    assert.equal(dirLogin.status, 200);
    assert.equal(dirLogin.data.user.user, "mine.director");
    const dirAuth = {
      Authorization: `Bearer ${dirLogin.data.token}`,
      "Content-Type": "application/json",
    };

    // Valid Production Superintendent login by EmpID
    const opsLogin = await reqJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "FI-240283",
        password: "Kp9$wX3nB@7dHe",
      }),
    });
    assert.equal(opsLogin.status, 200);
    const opsAuth = {
      Authorization: `Bearer ${opsLogin.data.token}`,
      "Content-Type": "application/json",
    };

    // Non-director blocked from /api/users
    const opsUsers = await reqJson("/api/users", { headers: opsAuth });
    assert.equal(opsUsers.status, 403);

    // Director creates a new shift user
    const created = await reqJson("/api/users", {
      method: "POST",
      headers: dirAuth,
      body: JSON.stringify({
        empId: "FI-240999",
        user: "shift.malam",
        name: "R. Pratama",
        role: "Night Shift Supervisor",
        password: "NightPass#2026",
        pages: ["production", "safety"],
        areas: ["GBC"],
      }),
    });
    assert.equal(created.status, 201);

    // New user can login, unlock, and change password
    const nightLogin = await reqJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "shift.malam",
        password: "NightPass#2026",
      }),
    });
    assert.equal(nightLogin.status, 200);
    const nightAuth = {
      Authorization: `Bearer ${nightLogin.data.token}`,
      "Content-Type": "application/json",
    };

    const unlockOk = await reqJson("/api/auth/unlock", {
      method: "POST",
      headers: nightAuth,
      body: JSON.stringify({ password: "NightPass#2026" }),
    });
    assert.equal(unlockOk.status, 200);

    const chg = await reqJson("/api/auth/change-password", {
      method: "POST",
      headers: nightAuth,
      body: JSON.stringify({
        currentPassword: "NightPass#2026",
        newPassword: "NewNightPass#2026",
      }),
    });
    assert.equal(chg.status, 200);
  });

  it("verifies WebAuthn registration and assertion signatures cryptographically on the server", async () => {
    const login = await reqJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "ug.safety",
        password: "Qd3!sL8xN$4gWb",
      }),
    });
    const authHdr = {
      Authorization: `Bearer ${login.data.token}`,
      "Content-Type": "application/json",
    };

    // Request registration challenge
    const regOpts = await reqJson("/api/auth/webauthn/register-options", {
      method: "POST",
      headers: authHdr,
      body: "{}",
    });
    assert.equal(regOpts.status, 200);

    // Simulate platform EC P-256 authenticator keypair
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "P-256",
    });
    const jwk = publicKey.export({ format: "jwk" });
    const coseMap = new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x, "base64url")],
      [-3, Buffer.from(jwk.y, "base64url")],
    ]);
    const coseBuf = cborEncode(coseMap);
    const credId = crypto.randomBytes(16);
    const rpIdHash = crypto
      .createHash("sha256")
      .update(regOpts.data.rp.id)
      .digest();
    const lenBuf = Buffer.alloc(2);
    lenBuf.writeUInt16BE(credId.length, 0);
    const authData = Buffer.concat([
      rpIdHash,
      Buffer.from([0x45]), // UP + UV + AT
      Buffer.from([0, 0, 0, 1]), // counter = 1
      Buffer.alloc(16), // aaguid
      lenBuf,
      credId,
      coseBuf,
    ]);
    const attObj = cborEncode(
      new Map([
        ["fmt", "none"],
        ["authData", authData],
      ]),
    );
    const clientDataReg = Buffer.from(
      JSON.stringify({
        type: "webauthn.create",
        challenge: regOpts.data.challenge,
        origin: `http://${regOpts.data.rp.id}`,
      }),
    );

    const regVerify = await reqJson("/api/auth/webauthn/register-verify", {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify({
        challengeId: regOpts.data.challengeId,
        attestationObject: toB64Url(attObj),
        clientDataJSON: toB64Url(clientDataReg),
        deviceLabel: "Test Biometric Key",
      }),
    });
    assert.equal(regVerify.status, 200);

    // Now test login assertion verification
    const logOpts = await reqJson("/api/auth/webauthn/login-options", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "ug.safety" }),
    });
    assert.equal(logOpts.status, 200);

    const assertAuthData = Buffer.concat([
      rpIdHash,
      Buffer.from([0x05]), // UP + UV
      Buffer.from([0, 0, 0, 2]), // counter = 2
    ]);
    const clientDataGet = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: logOpts.data.challenge,
        origin: `http://${logOpts.data.rpId}`,
      }),
    );
    const signedPayload = Buffer.concat([
      assertAuthData,
      crypto.createHash("sha256").update(clientDataGet).digest(),
    ]);
    const sig = crypto.sign("sha256", signedPayload, privateKey);

    const logVerify = await reqJson("/api/auth/webauthn/login-verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: logOpts.data.challengeId,
        credentialId: toB64Url(credId),
        authenticatorData: toB64Url(assertAuthData),
        clientDataJSON: toB64Url(clientDataGet),
        signature: toB64Url(sig),
      }),
    });
    assert.equal(logVerify.status, 200);
    assert.equal(logVerify.data.user.user, "ug.safety");
  });

  it("supports 30-day x 2-shift bootstrap, locked unit guard, CMMS WO, blasts, incidents, and broadcasts", async () => {
    const login = await reqJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "mine.director",
        password: "Tz4#vR8mQ!2kLp",
      }),
    });
    const hdr = {
      Authorization: `Bearer ${login.data.token}`,
      "Content-Type": "application/json",
    };

    const boot = await reqJson("/api/ops/bootstrap", { headers: hdr });
    assert.equal(boot.status, 200);
    assert.equal(boot.data.shifts.length, 180); // 30 days * 2 shifts * 3 areas
    assert.ok(boot.data.personnel.length >= 20);
    assert.ok(boot.data.telemetry.integrationHealth.length === 4);

    // Lock unit then verify assign is blocked with 409
    const lockRes = await reqJson("/api/ops/action", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        kind: "lock",
        area: "GBC",
        id: "LHD-GBC-01",
        value: true,
      }),
    });
    assert.equal(lockRes.status, 200);

    const assignBlocked = await reqJson("/api/ops/action", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        kind: "assign",
        area: "GBC",
        id: "LHD-GBC-01",
        value: "BB",
        reason: "test",
      }),
    });
    assert.equal(assignBlocked.status, 409);

    // Create & complete Work Order
    const wo = await reqJson("/api/work-orders", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        unitId: "UGT-GBC-04",
        area: "GBC",
        title: "Ganti sensor",
        etaHours: 2,
      }),
    });
    assert.equal(wo.status, 201);

    const woDone = await reqJson(
      `/api/work-orders/${encodeURIComponent(wo.data.id)}`,
      {
        method: "PATCH",
        headers: hdr,
        body: JSON.stringify({ status: "completed" }),
      },
    );
    assert.equal(woDone.status, 200);
    assert.equal(woDone.data.ops.unitSt["UGT-GBC-04"], "ok");

    // Incident + Broadcast
    const inc = await reqJson("/api/incidents", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        area: "GBC",
        category: "K3",
        severity: "warn",
        title: "Debu Panel AD",
        description: "Water spray dinyalakan",
      }),
    });
    assert.equal(inc.status, 201);

    const bc = await reqJson("/api/broadcasts", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        area: "ALL",
        priority: "info",
        message: "Koordinasi shift malam lancar",
      }),
    });
    assert.equal(bc.status, 201);

    // Health, CCTV, Blasts, Personnel
    const health = await reqJson("/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const cctv = await reqJson("/api/cctv/feeds?area=GBC", { headers: hdr });
    assert.equal(cctv.status, 200);
    assert.ok(cctv.data.feeds.length >= 2);

    const bl = await reqJson("/api/blasts", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        area: "GBC",
        blockId: "BA",
        scheduledTime: "23:00 WIB",
      }),
    });
    assert.equal(bl.status, 201);

    const pers = await reqJson("/api/personnel?area=GBC", { headers: hdr });
    assert.equal(pers.status, 200);
    assert.ok(pers.data.personnel.length >= 5);

    // Static assets & SSE real-time stream check
    for (const staticPath of [
      "/",
      "/features.css",
      "/features.js",
      "/manifest.webmanifest",
      "/sw.js",
    ]) {
      const r = await fetch(baseUrl + staticPath);
      assert.equal(r.status, 200, "Failed static path " + staticPath);
      await r.text();
    }

    const ac = new AbortController();
    const sseRes = await fetch(baseUrl + "/api/telemetry/stream", {
      headers: { Authorization: `Bearer ${login.data.token}` },
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get("content-type").includes("text/event-stream"));
    const reader = sseRes.body.getReader();
    const { value } = await reader.read();
    const chunk = Buffer.from(value).toString("utf8");
    assert.ok(chunk.includes("event: telemetry_tick"));
    ac.abort();
  });

  it("supports telemetry ingestion, attachments, external notifications, handover CSV, SQLite backups, and rate limiting", async () => {
    const login = await reqJson("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: "mine.director",
        password: "Tz4#vR8mQ!2kLp",
      }),
    });
    assert.equal(login.status, 200);
    const token = login.data.token;
    const authHdr = { Authorization: `Bearer ${token}` };

    // 1. Security headers & Telemetry ingestion via X-API-Key
    const ingCfg = await reqJson("/api/telemetry/ingest", { headers: authHdr });
    assert.equal(ingCfg.status, 200);
    assert.ok(ingCfg.data.apiKey && ingCfg.data.apiKey.startsWith("ptfi_ing_"));

    const ingPost = await reqJson("/api/telemetry/ingest", {
      method: "POST",
      headers: { "X-API-Key": ingCfg.data.apiKey },
      body: JSON.stringify({
        sensorType: "rfid",
        area: "GBC",
        targetId: "FI-30124",
        zone: "GBC · Panel AD",
        fatigueScore: 22,
      }),
    });
    assert.equal(ingPost.status, 201);
    assert.ok(ingPost.data.result.summary.includes("FI-30124"));

    // 2. Attachments upload, list, download, delete
    const attUp = await reqJson("/api/attachments", {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify({
        entityType: "incident",
        entityId: "INC-TEST-01",
        filename: "inspeksi.txt",
        mimeType: "text/plain",
        dataBase64: Buffer.from("Bukti inspeksi drawpoint").toString("base64"),
      }),
    });
    assert.equal(attUp.status, 201);
    const attId = attUp.data.attachment.id;

    const dlRes = await fetch(
      `${baseUrl}/api/attachments/${encodeURIComponent(attId)}/download`,
      { headers: authHdr },
    );
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(await dlRes.text(), "Bukti inspeksi drawpoint");

    const delRes = await reqJson(`/api/attachments/${encodeURIComponent(attId)}`, {
      method: "DELETE",
      headers: authHdr,
    });
    assert.equal(delRes.status, 200);

    // 3. External notification config & test dispatch
    const ntfSave = await reqJson("/api/notifications/config", {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify({
        enabled: true,
        minSeverity: "warn",
        events: { fatigue: true, tarp: true, broadcast: true, ecology: true },
      }),
    });
    assert.equal(ntfSave.status, 200);
    const ntfTest = await reqJson("/api/notifications/test", {
      method: "POST",
      headers: authHdr,
    });
    assert.equal(ntfTest.status, 200);
    assert.ok(ntfTest.data.deliveries.length >= 1);

    // 4. Shift Handover CSV export & SQLite backup
    const csvRes = await fetch(
      `${baseUrl}/api/reports/handover.csv?area=GBC&day=1&shift=day`,
      { headers: authHdr },
    );
    assert.equal(csvRes.status, 200);
    const csvTxt = await csvRes.text();
    assert.ok(csvTxt.includes("PT FREEPORT INDONESIA - SHIFT HANDOVER REPORT"));

    const bkPost = await reqJson("/api/backups", {
      method: "POST",
      headers: authHdr,
    });
    assert.equal(bkPost.status, 201);
    assert.ok(bkPost.data.backup.filename.endsWith(".db"));

    // 5. Login rate limiting (429 after 10 attempts for same IP+username)
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await reqJson("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: "ratelimit.test", password: "bad" }),
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);
  });
});
