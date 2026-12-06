/* ===== PTFI Mine Operations Dashboard — Deep Domain Modules, SSE, Security & ROC ===== */
(function () {
  "use strict";

  const TOKEN_KEY = "ptfi_auth_token_v1";
  const IDLE_MIN_KEY = "ptfi_idle_min_v1";
  const QUEUE_KEY = "ptfi_offline_queue_v1";
  const SOUND_KEY = "ptfi_siren_on_v1";

  /* Ensure legacy dark mode state is always cleared (Light UI only) */
  document.documentElement.classList.remove("dark");
  try {
    localStorage.removeItem("ptfi_theme_v1");
  } catch {}

  const E = (s) =>
    String(s ?? "").replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );

  const LS = (k, d) => {
    try {
      return JSON.parse(localStorage.getItem(k)) ?? d;
    } catch {
      return d;
    }
  };
  const SV = (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  };

  /* ---------- Extra SVG icons ---------- */
  Object.assign(PS, {
    chat: '<path d="M4 5h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8l-5 3V7a2 2 0 0 1 2-2z"/>',
    radio:
      '<circle cx="12" cy="12" r="2"/><path d="M16.2 7.8a6 6 0 0 1 0 8.4M7.8 16.2a6 6 0 0 1 0-8.4M19.1 4.9a10 10 0 0 1 0 14.2M4.9 19.1a10 10 0 0 1 0-14.2"/>',
    send: '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    wrench:
      '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4l-6 6a1.5 1.5 0 0 0 2.1 2.1l6-6a4 4 0 0 0 5.4-5.4l-2.3 2.3-2.1-2.1z"/>',
    vol: '<path d="M11 5L6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
    volx: '<path d="M11 5L6 9H2v6h4l5 4z"/><path d="M22 9l-6 6M16 9l6 6"/>',
    users:
      '<circle cx="9" cy="8" r="3.5"/><path d="M2 19c1-3 3.5-4.5 7-4.5s6 1.5 7 4.5"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.5c2.5.4 4.5 1.8 5.5 4.5"/>',
  });

  /* ---------- Global Domain Store ---------- */
  window.PTFI_DOMAIN = window.PTFI_DOMAIN || {
    personnel: [],
    workOrders: [],
    blasts: [],
    incidents: [],
    broadcasts: [],
    cctvFeeds: [],
    unreadBroadcasts: 0,
    sseConnected: false,
    lastSyncTs: 0,
  };
  let sseSource = null;
  let pollTimer = null;
  let camAnimTimer = null;
  let camAreaFilter = "ALL";
  let personnelFilter = { blk: "ALL", st: "ALL", q: "" };
  let rocFilter = { prio: "ALL", area: "ALL" };
  let rocDraft = { area: "ALL", prio: "info", msg: "" };
  let umState = { q: "", st: "ALL", create: false, view: "cards", users: [] };
  let sirenEnabled = LS(SOUND_KEY, false);
  let audioCtx = null;
  let lastCritAlarmSet = new Set();

  /* ---------- Service Worker Registration (PWA / Offline) ---------- */
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  /* ---------- Web Audio Siren for Critical Alarms ---------- */
  function playCritChime() {
    if (!sirenEnabled) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      [880, 660, 880].forEach((freq, idx) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now + idx * 0.16);
        gain.gain.setValueAtTime(0.08, now + idx * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.14);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.16);
        osc.stop(now + idx * 0.16 + 0.15);
      });
    } catch {}
  }

  /* ---------- Offline Queue + API Sync Helpers ---------- */
  async function sendOpAction(payload) {
    try {
      const res = await window.ptfiApiFetch("/api/ops/action", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (res && res.ops) applyServerOps(res.ops, res.audit);
      return res;
    } catch (err) {
      if (!navigator.onLine || !err.status) {
        const q = LS(QUEUE_KEY, []);
        q.push({ payload, ts: Date.now() });
        SV(QUEUE_KEY, q);
        window.PTFI_DOMAIN.sseConnected = false;
        toast("Offline: aksi disimpan dalam antrean sinkronisasi");
        return null;
      }
      throw err;
    }
  }

  async function flushOfflineQueue() {
    const q = LS(QUEUE_KEY, []);
    if (!q.length || !CURRENT_USER) return;
    const rem = [];
    for (const item of q) {
      try {
        await window.ptfiApiFetch("/api/ops/action", {
          method: "POST",
          body: JSON.stringify(item.payload),
        });
      } catch {
        rem.push(item);
      }
    }
    SV(QUEUE_KEY, rem);
    if (!rem.length) {
      toast("Antrean offline tersinkronisasi ke server");
      bootstrapFromServer();
    }
  }
  window.addEventListener("online", flushOfflineQueue);

  function applyServerOps(ops, auditRows) {
    if (!ops) return;
    if (ops.flags) Object.assign(S.flags, ops.flags);
    if (ops.assign) S.assign = ops.assign;
    if (ops.unitSt) S.unitSt = ops.unitSt;
    if (ops.locked) S.locked = ops.locked;
    if (ops.routeAlt) S.routeAlt = ops.routeAlt;
    if (ops.mute) S.mute = ops.mute;
    if (ops.notes) S.notes = ops.notes;
    if (ops.thresholds) SV("ptfi_thresholds_v1", ops.thresholds);
    if (ops.alarms) SV("ptfi_alarms_v1", ops.alarms);
    if (ops.handover) SV("ptfi_handover_v1", ops.handover);
    if (ops.approval) SV("ptfi_approval_v1", ops.approval);
    if (ops.sched) SV("ptfi_sched_v1", ops.sched);
    if (Array.isArray(auditRows)) SV("ptfi_audit_v1", auditRows);
    saveOpsState();
  }

  function applyBootstrap(data) {
    if (!data) return;
    if (Array.isArray(data.officers)) {
      USERS = data.officers.map((o) => ({ name: o.name, role: o.role }));
    }
    if (Array.isArray(data.shifts)) {
      const map = {};
      data.shifts.forEach((s) => {
        map[s.shiftKey] = s;
      });
      window.SHIFT_SNAPSHOTS = map;
    }
    if (data.telemetry) {
      window.__LIVE_TELEMETRY = data.telemetry;
    }
    if (data.ops) applyServerOps(data.ops, data.audit);
    window.PTFI_DOMAIN.personnel = data.personnel || [];
    window.PTFI_DOMAIN.workOrders = data.workOrders || [];
    window.PTFI_DOMAIN.blasts = data.blasts || [];
    window.PTFI_DOMAIN.incidents = data.incidents || [];
    window.PTFI_DOMAIN.broadcasts = data.broadcasts || [];
    window.PTFI_DOMAIN.lastSyncTs = Date.now();
  }

  let lastDomainKey = "";
  let bootstrapReadyCalled = false;

  async function bootstrapFromServer() {
    if (!CURRENT_USER) return;
    try {
      const data = await window.ptfiApiFetch("/api/ops/bootstrap");
      applyBootstrap(data);
      const feeds = await window
        .ptfiApiFetch("/api/cctv/feeds")
        .catch(() => ({ feeds: [] }));
      window.PTFI_DOMAIN.cctvFeeds = feeds.feeds || [];
      if (!document.documentElement.classList.contains("pt-booting")) {
        safeRenderAll();
      }
    } catch {
      window.PTFI_DOMAIN.sseConnected = false;
    } finally {
      if (!bootstrapReadyCalled) {
        bootstrapReadyCalled = true;
        window.__ptRevealReady?.();
      }
    }
  }

  function safeRenderAll() {
    if (
      !CURRENT_USER ||
      S.pd ||
      S.intro ||
      document.documentElement.classList.contains("pt-booting")
    )
      return;
    const active = document.activeElement;
    const isTyping =
      active &&
      /INPUT|TEXTAREA|SELECT/.test(active.tagName) &&
      active.closest("#modalroot, #rp");
    if (isTyping) {
      renderTop();
      dayPill();
      renderLeft();
      renderMap();
      return;
    }
    renderAll();
  }

  function syncLivePillDom() {
    if (document.documentElement.classList.contains("pt-booting")) return;
    const pill = $("hr")?.querySelector(".pt-live-pill");
    if (!pill) {
      renderTop();
      return;
    }
    const online = window.PTFI_DOMAIN.sseConnected;
    const queued = LS(QUEUE_KEY, []).length;
    const pillHtml = `<i></i><span class="pt-live-txt">${online ? "LIVE · SSE" : queued ? `OFFLINE (${queued})` : "POLLING"}</span>`;
    pill.className = `pt-live-pill ${online ? "" : "off"}`;
    if (pill.innerHTML !== pillHtml) pill.innerHTML = pillHtml;
  }

  function connectSSE() {
    disconnectSSE();
    if (!CURRENT_USER || typeof EventSource === "undefined") return;
    const ep =
      (window.PTFI_API_CONFIG && window.PTFI_API_CONFIG.endpoint) || "";
    const url = ep.replace(/\/$/, "") + "/api/telemetry/stream";
    try {
      sseSource = new EventSource(url, { withCredentials: true });
      sseSource.onopen = () => {
        window.PTFI_DOMAIN.sseConnected = true;
        syncLivePillDom();
      };
      sseSource.addEventListener("telemetry_tick", (ev) => {
        window.PTFI_DOMAIN.sseConnected = true;
        window.PTFI_DOMAIN.lastSyncTs = Date.now();
        try {
          window.__LIVE_TELEMETRY = JSON.parse(ev.data);
          checkAudioAlarms();
          safeRenderAll();
        } catch {}
      });
      sseSource.addEventListener("state_update", (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          applyServerOps(msg.ops, msg.audit);
          safeRenderAll();
        } catch {}
      });
      sseSource.addEventListener("personnel_update", (ev) => {
        try {
          window.PTFI_DOMAIN.personnel = JSON.parse(ev.data).personnel || [];
          safeRenderAll();
        } catch {}
      });
      sseSource.addEventListener("work_orders_update", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          window.PTFI_DOMAIN.workOrders = d.workOrders || [];
          if (d.ops) applyServerOps(d.ops);
          safeRenderAll();
        } catch {}
      });
      sseSource.addEventListener("blasts_update", (ev) => {
        try {
          window.PTFI_DOMAIN.blasts = JSON.parse(ev.data).blasts || [];
          safeRenderAll();
        } catch {}
      });
      sseSource.addEventListener("incidents_update", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          window.PTFI_DOMAIN.incidents = d.incidents || [];
          if (d.notes) S.notes = d.notes;
          safeRenderAll();
        } catch {}
      });
      sseSource.addEventListener("broadcast_update", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          window.PTFI_DOMAIN.broadcasts = d.broadcasts || [];
          window.PTFI_DOMAIN.unreadBroadcasts += 1;
          const topMsg = d.broadcasts && d.broadcasts[0];
          if (topMsg && topMsg.sender !== CURRENT_USER?.name) {
            toast(`Siaran ${topMsg.sender}: ${topMsg.message.slice(0, 60)}`);
          }
          renderTop();
        } catch {}
      });
      sseSource.onerror = () => {
        window.PTFI_DOMAIN.sseConnected = false;
        syncLivePillDom();
      };
    } catch {
      window.PTFI_DOMAIN.sseConnected = false;
    }

    pollTimer = setInterval(() => {
      if (!CURRENT_USER || document.hidden || window.PTFI_DOMAIN.sseConnected)
        return;
      bootstrapFromServer();
    }, 8000);
  }

  function disconnectSSE() {
    if (sseSource) {
      sseSource.close();
      sseSource = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    window.PTFI_DOMAIN.sseConnected = false;
  }

  function checkAudioAlarms() {
    if (typeof window.__ptUnacked !== "function") return;
    const th = LS("ptfi_thresholds_v1", { airC: 0.9, gasC: 3 });
    const live = window.__LIVE_TELEMETRY?.areaLive || {};
    const curCrit = new Set();
    Object.entries(live).forEach(([k, v]) => {
      (v.safetyMetrics || []).forEach((m, idx) => {
        if (m.airflow / m.req < th.airC || m.gas >= th.gasC) {
          curCrit.add(`${k}:${idx}`);
        }
      });
    });
    for (const id of curCrit) {
      if (!lastCritAlarmSet.has(id)) {
        playCritChime();
        break;
      }
    }
    lastCritAlarmSet = curCrit;
  }

  let preloaded = false;
  window.ptfiPreload = async function () {
    preloaded = false;
    try {
      const data = await window.ptfiApiFetch("/api/ops/bootstrap");
      applyBootstrap(data);
      const feeds = await window
        .ptfiApiFetch("/api/cctv/feeds")
        .catch(() => ({ feeds: [] }));
      window.PTFI_DOMAIN.cctvFeeds = feeds.feeds || [];
      preloaded = true;
    } catch {
      preloaded = false;
    }
  };

  window.ptfiOnEnter = function (acc, isRestore) {
    bootstrapReadyCalled = false;
    lastDomainKey = "";
    if (!isRestore && preloaded) {
      /* data sudah dimuat sebelum dashboard tampil: jangan ambil & render ulang */
      preloaded = false;
      bootstrapReadyCalled = true;
    } else {
      bootstrapFromServer();
    }
    connectSSE();
    resetIdleTimer();
  };
  window.ptfiOnLogout = function () {
    bootstrapReadyCalled = false;
    lastDomainKey = "";
    disconnectSSE();
    hideLockOverlay();
    closeUserMgmt();
  };

  /* ---------- Server-Verified WebAuthn (Face ID / Biometrik) ---------- */
  const SUP = !!window.PublicKeyCredential && window.isSecureContext;
  const isApple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
  const BIO_LABEL = isApple ? "Face ID" : "Biometrik";
  const FACE_SVG =
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16v-4a6 6 0 0 1 6-6h4M32 6h4a6 6 0 0 1 6 6v4M42 32v4a6 6 0 0 1-6 6h-4M16 42h-4a6 6 0 0 1-6-6v-4"/><path d="M17 19v3M31 19v3M24 19v8c0 1-1 2-2 2M17 33c4 4 10 4 14 0"/></svg>';

  const b64uToBuf = (b64u) => {
    const s = String(b64u).replace(/-/g, "+").replace(/_/g, "/");
    const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
    return Uint8Array.from(atob(s + pad), (c) => c.charCodeAt(0));
  };
  const bufToB64u = (buf) =>
    btoa(String.fromCharCode(...new Uint8Array(buf)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");

  (function mountWebAuthnUI() {
    const form = document.getElementById("loginForm");
    if (!form) return;
    form.insertAdjacentHTML(
      "afterend",
      `<div class="fid-or">atau</div>
       <button type="button" class="fid-btn" id="fidBtn">${FACE_SVG}<span>Masuk dengan ${BIO_LABEL}</span></button>
       <div class="fid-hint" id="fidHint"></div>`,
    );
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div class="fid-ov" id="fidOv" role="status" aria-live="polite"><div class="fid-card"><div class="fid-ic">${FACE_SVG}</div><b id="fidT"></b><small id="fidS"></small></div></div>`,
    );

    const ov = (st, t, s) => {
      const o = $("fidOv");
      o.className = "fid-ov show " + st;
      $("fidT").textContent = t;
      $("fidS").textContent = s || "";
    };
    const ovHide = () => $("fidOv").classList.remove("show");

    (async () => {
      let ok = false;
      try {
        ok =
          SUP &&
          (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
      } catch {}
      if (!ok) {
        $("fidBtn").disabled = true;
        $("fidHint").textContent = !window.isSecureContext
          ? "Butuh HTTPS/localhost untuk " + BIO_LABEL
          : BIO_LABEL + " tidak tersedia di perangkat ini";
      }
    })();

    async function serverBioLogin(onUnlockedUser) {
      $("loginErr")?.classList.remove("show");
      ov("scan", "Memindai…", "Meminta tantangan kriptografis server");
      try {
        const uVal =
          ($("loginUser") && $("loginUser").value.trim()) ||
          CURRENT_USER?.user ||
          "";
        const opts = await window.ptfiApiFetch(
          "/api/auth/webauthn/login-options",
          {
            method: "POST",
            body: JSON.stringify({ username: uVal }),
          },
        );
        ov("scan", "Memindai…", "Verifikasi " + BIO_LABEL);
        const cred = await navigator.credentials.get({
          publicKey: {
            challenge: b64uToBuf(opts.challenge),
            rpId: opts.rpId,
            timeout: 60000,
            userVerification: "required",
            allowCredentials: (opts.allowCredentials || []).map((id) => ({
              type: "public-key",
              id: b64uToBuf(id),
              transports: ["internal"],
            })),
          },
        });
        const verified = await window.ptfiApiFetch(
          "/api/auth/webauthn/login-verify",
          {
            method: "POST",
            body: JSON.stringify({
              challengeId: opts.challengeId,
              credentialId: bufToB64u(cred.rawId),
              authenticatorData: bufToB64u(cred.response.authenticatorData),
              clientDataJSON: bufToB64u(cred.response.clientDataJSON),
              signature: bufToB64u(cred.response.signature),
            }),
          },
        );
        if (verified.token) {
          try {
            localStorage.setItem(TOKEN_KEY, verified.token);
          } catch {}
        }
        ov("ok", "Terverifikasi", verified.user.name);
        setTimeout(async () => {
          ovHide();
          if (onUnlockedUser) {
            onUnlockedUser(verified.user);
            return;
          }
          if (window.ptfiPreload) await window.ptfiPreload(); // sama seperti login password
          enterDashboard(verified.user, false);
        }, 700);
      } catch (err) {
        ov("fail", "Gagal", err.message || "Verifikasi biometrik gagal");
        setTimeout(ovHide, 1300);
      }
    }

    $("fidBtn").addEventListener("click", () => serverBioLogin());
    window.__ptfiBioLogin = serverBioLogin;
  })();

  async function registerServerPasskey() {
    if (!SUP || !CURRENT_USER) {
      toast(BIO_LABEL + " memerlukan HTTPS / localhost");
      return;
    }
    try {
      const opts = await window.ptfiApiFetch(
        "/api/auth/webauthn/register-options",
        {
          method: "POST",
          body: "{}",
        },
      );
      const cred = await navigator.credentials.create({
        publicKey: {
          challenge: b64uToBuf(opts.challenge),
          rp: opts.rp,
          user: {
            id: b64uToBuf(opts.user.id),
            name: opts.user.name,
            displayName: opts.user.displayName,
          },
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 },
          ],
          excludeCredentials: (opts.excludeCredentials || []).map((id) => ({
            type: "public-key",
            id: b64uToBuf(id),
          })),
          authenticatorSelection: {
            authenticatorAttachment: "platform",
            userVerification: "required",
            residentKey: "preferred",
          },
          timeout: 60000,
          attestation: "none",
        },
      });
      await window.ptfiApiFetch("/api/auth/webauthn/register-verify", {
        method: "POST",
        body: JSON.stringify({
          challengeId: opts.challengeId,
          attestationObject: bufToB64u(cred.response.attestationObject),
          clientDataJSON: bufToB64u(cred.response.clientDataJSON),
          deviceLabel: navigator.platform || BIO_LABEL,
        }),
      });
      toast(BIO_LABEL + " terdaftar dan terverifikasi di server");
      if (S.modal && /sys/.test(S.modal.k)) {
        S.modal = null;
        act("sys", {});
      }
    } catch (err) {
      toast(err.message || "Pendaftaran biometrik dibatalkan");
    }
  }

  /* ---------- Idle Auto-Lock Screen ---------- */
  let idleTimer = null;
  let isScreenLocked = false;
  (function mountLockOverlay() {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div class="pt-lock-ov" id="idleLockOv" role="dialog" aria-modal="true" aria-label="Terminal Terkunci">
        <div class="pt-lock-card">
          <div class="ava-lg" id="lockAva">PT</div>
          <h3 id="lockName">Terminal Terkunci</h3>
          <p id="lockRole">Masukkan kata sandi untuk membuka sesi kontrol</p>
          <form id="lockForm">
            <input type="password" id="lockPass" placeholder="Kata sandi akun aktif" required autocomplete="current-password" />
            <div id="lockErr" style="color:var(--red2);font-size:12.5px;min-height:18px;margin-bottom:6px"></div>
            <button type="submit" class="btn" style="width:100%">Buka Kunci Terminal</button>
          </form>
          <div class="pt-lock-acts">
            <button type="button" class="btn l" id="lockBioBtn">${BIO_LABEL}</button>
            <button type="button" class="btn l" id="lockLogoutBtn">Keluar Akun</button>
          </div>
        </div>
      </div>`,
    );
    $("lockForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await window.ptfiApiFetch("/api/auth/unlock", {
          method: "POST",
          body: JSON.stringify({ password: $("lockPass").value }),
        });
        hideLockOverlay();
        toast("Sesi kontrol dibuka kembali");
      } catch (err) {
        $("lockErr").textContent = err.message || "Kata sandi salah";
      }
    });
    $("lockBioBtn").addEventListener("click", () => {
      if (window.__ptfiBioLogin) {
        window.__ptfiBioLogin(() => {
          hideLockOverlay();
          toast("Sesi dibuka dengan " + BIO_LABEL);
        });
      }
    });
    $("lockLogoutBtn").addEventListener("click", () => {
      hideLockOverlay();
      logoutDashboard();
    });
  })();

  function showLockOverlay() {
    if (!CURRENT_USER) return;
    isScreenLocked = true;
    $("lockAva").textContent = CURRENT_USER.initials || "PT";
    $("lockName").textContent = `${CURRENT_USER.name} · Terminal Terkunci`;
    $("lockRole").textContent = `${CURRENT_USER.role} · Auto-lock keamanan ROC`;
    $("lockPass").value = "";
    $("lockErr").textContent = "";
    $("idleLockOv").classList.add("show");
    setTimeout(() => $("lockPass")?.focus(), 60);
  }
  function hideLockOverlay() {
    isScreenLocked = false;
    $("idleLockOv")?.classList.remove("show");
    resetIdleTimer();
  }
  function resetIdleTimer() {
    clearTimeout(idleTimer);
    if (!CURRENT_USER || isScreenLocked) return;
    const mins = Math.max(1, Number(LS(IDLE_MIN_KEY, 15)));
    idleTimer = setTimeout(showLockOverlay, mins * 60 * 1000);
  }
  ["pointerdown", "keydown", "touchstart"].forEach((ev) =>
    document.addEventListener(ev, resetIdleTimer, { passive: true }),
  );

  /* ---------- Streamlined Header Controls (SSE Pill, ROC Broadcast, Overflow Menu) ---------- */
  const _patchKeepHr = patch;
  patch = function (el, html) {
    if (el && el.id === "hr") {
      const bc =
        el.querySelector('.acts [data-a="broadcast"]')?.outerHTML || "";
      if (bc) {
        html = html.replace(
          /(<div class="acts">[\s\S]*?)(<\/div>)/,
          "$1" + bc + "$2",
        );
      }
      const pill = el.querySelector(".pt-live-pill");
      if (pill) html = pill.outerHTML + html;
    }
    return _patchKeepHr(el, html);
  };

  const _fleetBypass = fleet;
  fleet = function () {
    return _fleetBypass().map((u) => {
      if (S.routeAlt && S.routeAlt[u.id] === "bypass") {
        // Undo 1.08 from Patch v3 if applied, apply +4% bypass
        const baseCy = Math.round((u.cy / 1.08) * 1.04);
        return { ...u, cy: baseCy };
      }
      return u;
    });
  };

  const _renderLeftMP = renderLeft;
  renderLeft = function () {
    _renderLeftMP();
    if (S.page !== "production") return;
    $("left")
      ?.querySelectorAll(".cd[data-v='2'], .cd[data-v='3']")
      .forEach((cd) => {
        const ic = cd.querySelector(".cfoot .ic");
        if (ic && !ic.querySelector('[data-a="millport"]')) {
          ic.insertAdjacentHTML(
            "afterbegin",
            `<button data-a="millport" title="Detail Mill / Portsite" aria-label="Detail Mill / Portsite">${I("ext")}</button>`,
          );
        }
      });
  };

  const _rt = renderTop;
  renderTop = function () {
    _rt();
    const hr = $("hr");
    if (!hr) return;
    const acts = hr.querySelector(".acts");
    const online = window.PTFI_DOMAIN.sseConnected;
    const queued = LS(QUEUE_KEY, []).length;
    const unreadB = window.PTFI_DOMAIN.unreadBroadcasts || 0;

    if (acts && !acts.querySelector('[data-a="broadcast"]')) {
      const alBtn = acts.querySelector('[data-a="alarms"]');
      const bcHtml = `<button data-a="broadcast" title="Siaran Ruang Kendali (ROC)" aria-label="Siaran Ruang Kendali">${I("radio")}<span class="t">ROC</span>${unreadB ? `<b>${unreadB}</b>` : ""}</button>`;
      if (alBtn) alBtn.insertAdjacentHTML("beforebegin", bcHtml);
      else acts.insertAdjacentHTML("beforeend", bcHtml);
    } else if (acts) {
      const bb = acts.querySelector('[data-a="broadcast"]');
      if (bb) {
        const want = `${I("radio")}<span class="t">ROC</span>${unreadB ? `<b>${unreadB}</b>` : ""}`;
        if (bb.innerHTML !== want) bb.innerHTML = want;
      }
    }

    let pill = hr.querySelector(".pt-live-pill");
    const pillHtml = `<i></i><span class="pt-live-txt">${online ? "LIVE · SSE" : queued ? `OFFLINE (${queued})` : "POLLING"}</span>`;
    if (!pill) {
      hr.insertAdjacentHTML(
        "afterbegin",
        `<span class="pt-live-pill ${online ? "" : "off"}" title="Status telemetri backend">${pillHtml}</span>`,
      );
    } else {
      pill.className = `pt-live-pill ${online ? "" : "off"}`;
      if (pill.innerHTML !== pillHtml) pill.innerHTML = pillHtml;
    }

    const moreDd = hr.querySelector(".pt-hrmore-dd");
    if (moreDd) {
      const moreBtn = moreDd.querySelector(".pt-more-btn");
      if (moreBtn) moreBtn.classList.toggle("on", S.menu === "hrmore");
      const curPop = moreDd.querySelector(".pop");
      if (S.menu === "hrmore") {
        const openWo = (window.PTFI_DOMAIN.workOrders || []).filter(
          (w) => w.status !== "completed",
        ).length;
        const popHtml = `<div class="pop r pt-hrmore-pop">
          <h6>Operasional &amp; Keselamatan</h6>
          <button data-a="wo"><span class="pt-mi-l">${I("wrench")}Work Orders (CMMS)</span>${openWo ? `<span class="pt-mi-tag">${openWo}</span>` : ""}</button>
          <button data-a="newinc"><span class="pt-mi-l">${I("alert")}Lapor Insiden / TARP</span></button>
          <button data-a="newblast"><span class="pt-mi-l">${I("drill")}Jadwalkan Peledakan</span></button>
          <button data-a="sound"><span class="pt-mi-l">${I(sirenEnabled ? "vol" : "volx")}Sirene Alarm Kritis</span><span class="pt-mi-tag ${sirenEnabled ? "on" : ""}">${sirenEnabled ? "AKTIF" : "BISU"}</span></button>
          <div class="pt-mi-div"></div>
          <h6>Laporan &amp; Terminal</h6>
          <button data-a="report"><span class="pt-mi-l">${I("doc")}Laporan Shift</span></button>
          <button data-a="handovercsv"><span class="pt-mi-l">${I("doc")}Ekspor Handover (CSV)</span></button>
          <button data-a="opshub"><span class="pt-mi-l">${I("radio")}Integrasi, Backup &amp; Sync</span></button>
          <button data-a="share"><span class="pt-mi-l">${I("share")}Bagikan Ringkasan</span></button>
          <button data-a="print"><span class="pt-mi-l">${I("print")}Cetak Laporan</span></button>
          <button data-a="audit"><span class="pt-mi-l">${I("log")}Audit Log Aktivitas</span></button>
          <button data-a="search"><span class="pt-mi-l">${I("search")}Pencarian Cepat</span><span class="pt-mi-tag">⌘K</span></button>
          <button data-a="lockscreen"><span class="pt-mi-l">${I("lock")}Kunci Terminal</span></button>
        </div>`;
        if (curPop) curPop.outerHTML = popHtml;
        else moreDd.insertAdjacentHTML("beforeend", popHtml);
      } else if (curPop) {
        curPop.remove();
      }
    }
  };

  /* ---------- System Modal Override (Real Latency, Clean Profile Actions & Security Grid) ---------- */
  const _sysBase = sysHTML;
  sysHTML = function () {
    let html = _sysBase();
    const health = window.__LIVE_TELEMETRY?.integrationHealth;
    if (Array.isArray(health) && health.length) {
      const grad = (ms) =>
        ms < 150
          ? ["#f7e03a", "#f7b32b"]
          : ms < 250
            ? ["#f9b52c", "#f2762a"]
            : ["#f58a2a", "#e5484d"];
      const realCards = health
        .map((s, i) => {
          const g = grad(s.ms);
          const pct = clamp((s.ms / 400) * 100, 8, 100);
          return `<div class="sx-card sx-fac" style="--d:${i + 4}">
            <div class="sx-row"><span class="sx-ic">${I(s.ic)}</span><div class="sx-tt"><div><b>${E(s.n)}</b><span class="sx-tag">${E(s.tag)}</span></div><div class="sx-loc">${I("pin")}${E(s.loc)}</div></div></div>
            <div class="sx-dash"></div>
            <div class="sx-3"><div><small>Latensi Real-Time</small><b>${s.ms} ms</b></div><div><small>Cakupan</small><b>${E(s.cov)}</b></div><div class="r"><small>Status</small><b>${window.PTFI_DOMAIN.sseConnected ? "SSE Live" : E(s.status)}</b></div></div>
            <div class="sx-seg"><i style="width:${pct}%;--a:${g[0]};--b:${g[1]}"></i></div></div>`;
        })
        .join("");
      html = html.replace(
        /<div class="sx-list">[\s\S]*?<\/div>\s*<div style="height:22px"><\/div>/,
        `<div class="sx-list">${realCards}</div><div style="height:22px"></div>`,
      );
    }

    const isDir = CURRENT_USER && CURRENT_USER.user === "mine.director";
    const curIdle = Number(LS(IDLE_MIN_KEY, 15));

    const cleanActs3 = `<div class="acts3">
      <button class="btn l" data-a="chgpass">${I("lock")}Ganti Sandi</button>
      <button class="btn l" data-a="resetdb">${I("undo")}Reset Status</button>
      <button class="btn danger" data-a="logout">${I("logout")}Keluar Sesi</button>
    </div>`;
    html = html.replace(/<div class="acts3">[\s\S]*?<\/div>/, cleanActs3);

    const secSection = `<h5 class="sx-h">Kontrol Keamanan &amp; Administrasi</h5>
      <div class="pt-sec-wrap">
        <div class="pt-sec-bar">
          <span class="pt-sec-bar-l">${I("shield")}Auto-lock terminal saat idle</span>
          <select id="idleMinSel">
            <option value="5" ${curIdle === 5 ? "selected" : ""}>5 menit</option>
            <option value="15" ${curIdle === 15 ? "selected" : ""}>15 menit</option>
            <option value="30" ${curIdle === 30 ? "selected" : ""}>30 menit</option>
          </select>
        </div>
        <div class="pt-sec-grid">
          <button class="pt-sec-tile" data-a="regbio"><span class="sx-ic b">${I("scan")}</span><span><b>Daftar ${E(BIO_LABEL)}</b><small>Autentikasi WebAuthn server</small></span></button>
          <button class="pt-sec-tile" data-a="lockscreen"><span class="sx-ic o">${I("lock")}</span><span><b>Kunci Terminal</b><small>Aktifkan layar kunci sesi</small></span></button>
          <button class="pt-sec-tile" data-a="alarms"><span class="sx-ic">${I("alert")}</span><span><b>Pusat Alarm</b><small>Kelola &amp; akui peringatan</small></span></button>
          <button class="pt-sec-tile" data-a="audit"><span class="sx-ic gr">${I("log")}</span><span><b>Audit Log</b><small>Rekam jejak operator</small></span></button>
          <button class="pt-sec-tile" data-a="opshub"><span class="sx-ic b">${I("radio")}</span><span><b>Integrasi, Notifikasi &amp; Backup</b><small>Telemetri sensor, webhook, CSV &amp; SQLite</small></span></button>
          ${isDir ? `<button class="pt-sec-tile" data-a="usermgmt"><span class="sx-ic p">${I("users")}</span><span><b>Manajemen User &amp; RBAC</b><small>Kelola akun operator &amp; hak akses area</small></span></button>` : ""}
        </div>
      </div>`;

    return html.replace(
      '<h5 class="sx-h">Matriks akses</h5>',
      secSection + '<h5 class="sx-h">Matriks akses</h5>',
    );
  };

  /* ---------- Adaptive Spatial Map (Ecology Zones + BGS Stope labels) ---------- */
  const _renderMap = renderMap;
  renderMap = function () {
    if (S.page === "ecology" || S.lens === "eco") {
      lockMapIntroOnce();
      const a = A();
      const em = areaLiveMetrics(S.area).ecologyMetrics || a.ecologyMetrics;
      const avgPh = (em.reduce((s, x) => s + x.ph, 0) / em.length).toFixed(2);
      const maxTss = Math.max(...em.map((x) => x.tss));
      const totalHa = em[0].val + em[2].val + em[3].val;
      patch(
        $("mh"),
        `<span class="pill">Ecology & Tailings · ${a.short}</span><div class="pills"><span class="pill">${I("drop")}Avg pH ${avgPh}</span><span class="pill">${I("layers")}Max TSS ${maxTss} mg/L</span><span class="pill">${I("leaf")}${totalHa} ha terkelola</span></div>`,
      );
      const coords = [
        [1, 1],
        [2, 1],
        [1, 2],
        [2, 2],
      ];
      const fr = $("frame");
      if (fr) fr.classList.add("eco-frame");
      let h = em
        .map((m, idx) => {
          const ok = m.ph >= 6.6 && m.tss <= 40;
          const [c, r] = coords[idx];
          const unit = idx === 1 ? "L/s" : "ha";
          const pct = clamp(Math.round((m.val / m.cap) * 100), 0, 100);
          return `<div class="blk act eco-blk ${S.level === idx ? "sel" : ""} ${!ok ? "wet" : ""}" data-a="level" data-v="${idx}" style="grid-column:${c};grid-row:${r};--d:${idx}">
            <div class="bt"><span title="${E(ECO[idx])}">${E(ECO[idx])}</span><span class="fl ${ok ? "gy" : ""}">${ok ? "PATUH" : "PANTAU"}</span></div>
            <div class="m">
              <div><span>${I("drop")}pH ${m.ph.toFixed(1)} · TSS ${m.tss} mg/L</span></div>
              <div><span>${I("leaf")}${m.val} / ${m.cap} ${unit} (${pct}%)</span></div>
              <div class="eco-bar"><i style="width:${pct}%"></i></div>
            </div></div>`;
        })
        .join("");
      const mill = areaLiveMetrics(S.area).millMetrics || {};
      const compliantN = em.filter((m) => m.ph >= 6.6 && m.tss <= 40).length;
      h += `<div class="blk idle eco-wtp" style="grid-column:3;grid-row:1/3"><div class="bt"><span>WTP &amp; TAILINGS</span><span class="fl gy">ONLINE</span></div><div class="infra">
        <div class="ir">${I("drop")}<span><small>Baku Mutu pH</small><b>6.6 – 8.5</b></span></div>
        <div class="ir">${I("layers")}<span><small>Batas TSS</small><b>≤ 40 mg/L</b></span></div>
        <div class="ir">${I("factory")}<span><small>Slurry Density</small><b>${mill.slurryDensityPct || 64.0}%</b></span></div>
        <div class="ir">${I("leaf")}<span><small>Lime Dosing ARD</small><b>${em[1].ph < 6.7 ? "+12% Aktif" : "Nominal"}</b></span></div>
      </div><div class="eco-wtp-foot"><span>Kepatuhan Zona</span><b>${compliantN}/${em.length} Patuh</b></div></div>`;
      patch(fr, h);
      return;
    }
    $("frame")?.classList.remove("eco-frame");
    _renderMap();
    if (S.area === "BGS") {
      const pill = $("mh")?.querySelector(".pill");
      if (pill && S.lens === "map")
        pill.textContent = "Big Gossan · Open Stope Zone";
    }
  };

  /* ---------- Adaptive Right Panel per Domain Page ---------- */
  const _renderRight = renderRight;
  renderRight = function () {
    const viewKey = `${S.page}:${S.area}:${S.day}:${S.shift}`;
    const shouldAnim = viewKey !== lastDomainKey;
    if (shouldAnim && S.page !== "production") lastDomainKey = viewKey;
    if (S.page === "production") {
      lastDomainKey = viewKey;
      _renderRight();
      decorateProductionRight();
      return;
    }
    if (S.page === "personnel") {
      renderPersonnelRight(shouldAnim);
      return;
    }
    if (S.page === "safety") {
      renderSafetyRight(shouldAnim);
      return;
    }
    if (S.page === "ecology") {
      renderEcologyRight(shouldAnim);
      return;
    }
    _renderRight();
  };

  function decorateProductionRight() {
    const rp = $("rp");
    if (!rp) return;
    const wos = window.PTFI_DOMAIN.workOrders || [];
    rp.querySelectorAll(".unit[data-k]").forEach((el) => {
      const uid = el.dataset.k;
      const locked = Boolean(S.locked[uid]);
      const openWo = wos.find(
        (w) => w.unit_id === uid && w.status !== "completed",
      );
      const titleEl = el.querySelector(".ur > div b");
      if (titleEl && (locked || openWo)) {
        const badges =
          (locked ? ' <span class="dm-tag b">KUNCI</span>' : "") +
          (openWo ? ` <span class="dm-tag y">${E(openWo.id)}</span>` : "");
        if (!titleEl.querySelector(".dm-tag"))
          titleEl.insertAdjacentHTML("beforeend", badges);
      }
      const ua = el.querySelector(".ua");
      if (ua && !ua.querySelector('[data-a="wo"]')) {
        ua.insertAdjacentHTML(
          "beforeend",
          `<button data-a="wo" data-id="${E(uid)}" aria-label="Work Order CMMS" title="Work Order CMMS">${I("wrench")}</button>`,
        );
      }
    });

    const lm = areaLiveMetrics(S.area);
    const mill = lm.millMetrics;
    const port = lm.portsiteMetrics;
    if (mill && port) {
      let mp = rp.querySelector("#ptMillPortBox");
      const openWoN = wos.filter((w) => w.status !== "completed").length;
      const html = `<div class="dm-card" id="ptMillPortBox" style="margin-top:12px">
        <div class="dm-card-h"><span class="dm-card-hl"><span class="sx-ic b">${I("factory")}</span><b>Mill (Mile 74) &amp; Portsite</b></span><button class="dm-btn" data-a="millport">Detail ${I("chev")}</button></div>
        <div class="dm-kpis">
          <div class="dm-kpi"><div class="dm-kpi-top"><small>SAG Mill</small><span class="sx-ic gr">${I("factory")}</span></div><b>${fmt(mill.sagThroughputTph)} <em>tph</em></b><em>Cu Rec ${mill.cuRecoveryPct}% · Au ${mill.auRecoveryPct}%</em></div>
          <div class="dm-kpi"><div class="dm-kpi-top"><small>Portsite</small><span class="sx-ic o">${I("cube")}</span></div><b>${fmt(port.stockpileDmt)} <em>dmt</em></b><em>${E(port.vesselName)} (${port.vesselProgressPct}%)</em></div>
        </div>
        <div class="dm-actions" style="margin-top:10px">
          <button class="dm-btn" data-a="wo">${I("wrench")}Work Orders (${openWoN})</button>
          <button class="dm-btn" data-a="newinc">${I("alert")}Lapor Insiden</button>
        </div>
      </div>`;
      if (mp) mp.outerHTML = html;
      else rp.insertAdjacentHTML("beforeend", html);
    }
  }

  function dmRingSVG(pct, color, label) {
    const r = 16;
    const c = 2 * Math.PI * r;
    const p = clamp(Number(pct) || 0, 0, 100);
    const off = (c * (1 - p / 100)).toFixed(1);
    return `<div class="dm-ring" style="width:40px;height:40px">
      <svg width="40" height="40" viewBox="0 0 40 40" style="transform:rotate(-90deg)">
        <circle cx="20" cy="20" r="${r}" fill="none" stroke="#ecefeb" stroke-width="3.5"/>
        <circle cx="20" cy="20" r="${r}" fill="none" stroke="${color}" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off}"/>
      </svg>
      <span>${E(label)}</span>
    </div>`;
  }

  function renderPersonnelRight(anim = false) {
    const all = (window.PTFI_DOMAIN.personnel || []).filter(
      (p) => p.area === S.area,
    );
    const blks = [...new Set(all.map((p) => p.block_id))].sort();
    const list = all.filter((p) => {
      if (S.sel.size && !S.sel.has(p.block_id)) return false;
      if (personnelFilter.blk !== "ALL" && p.block_id !== personnelFilter.blk)
        return false;
      if (personnelFilter.st !== "ALL" && p.status !== personnelFilter.st)
        return false;
      if (
        personnelFilter.q &&
        !(p.name + p.emp_id + p.role + p.rfid_zone)
          .toLowerCase()
          .includes(personnelFilter.q.toLowerCase())
      )
        return false;
      return true;
    });
    const fatigueCnt = all.filter(
      (p) => p.fatigue_score >= 60 || p.status === "fatigue-alert",
    ).length;
    const onSite = all.filter((p) => p.status === "on-site").length;
    const activePct = all.length ? Math.round((onSite / all.length) * 100) : 0;
    const canEdit =
      CURRENT_USER &&
      ["mine.director", "hr.workforce"].includes(CURRENT_USER.user);

    patch(
      $("rp"),
      `<div class="dm-wrap ${anim ? "dm-anim" : ""}">
        <div class="dm-head">
          <div><span class="dm-eyebrow"><i class="dot"></i>${E(A().name)} · AeroScout Tracking</span><h3>Personel &amp; RFID UG</h3></div>
          <span class="dm-tag g"><i class="dot"></i>${onSite} Aktif</span>
        </div>
        <div class="dm-kpis">
          <div class="dm-kpi" style="--d:0">
            <div class="dm-kpi-top"><small>Tagged On-Site</small><span class="sx-ic gr">${I("users")}</span></div>
            <div class="dm-kpi-main">
              <b>${onSite}<em>/${all.length}</em></b>
              ${dmRingSVG(activePct, "var(--green)", activePct + "%")}
            </div>
            <div class="dm-kpi-sub"><span>Roster aktif di tambang</span></div>
          </div>
          <div class="dm-kpi ${fatigueCnt ? "t-warn" : ""}" style="--d:1">
            <div class="dm-kpi-top"><small>Alert Kelelahan</small><span class="sx-ic ${fatigueCnt ? "o" : "gr"}">${I("heart")}</span></div>
            <div class="dm-kpi-main">
              <b style="color:${fatigueCnt ? "var(--red2)" : "var(--green)"}">${fatigueCnt}</b>
              <span class="dm-tag ${fatigueCnt ? "r" : "g"}">${fatigueCnt ? "PERLU CEK" : "AMAN"}</span>
            </div>
            <div class="dm-kpi-sub"><span>Ambang fatigue ≥ 60%</span></div>
          </div>
        </div>
        <div class="dm-search-card" style="--d:2">
          <div class="dm-search">${I("search")}<input id="pFiltQ" placeholder="Cari nama, ID karyawan, atau zona RFID…" value="${E(personnelFilter.q)}" /></div>
          <div class="dm-sel-row">
            <select id="pFiltBlk" aria-label="Filter Blok"><option value="ALL">Semua Blok</option>${blks.map((b) => `<option value="${b}" ${personnelFilter.blk === b ? "selected" : ""}>Blok ${b}</option>`).join("")}</select>
            <select id="pFiltSt" aria-label="Filter Status"><option value="ALL">Semua Status</option><option value="on-site" ${personnelFilter.st === "on-site" ? "selected" : ""}>On-Site</option><option value="fatigue-alert" ${personnelFilter.st === "fatigue-alert" ? "selected" : ""}>Fatigue Alert</option><option value="standby" ${personnelFilter.st === "standby" ? "selected" : ""}>Standby / Rest</option></select>
          </div>
        </div>
        <div class="dm-sec-h" style="--d:2"><span class="dm-sec-ht">${I("users")}Daftar Roster Lapangan</span><span class="ro-count">${list.length} personel</span></div>
        <div class="ro-sheet">${
          list
            .map((p, idx) => {
              const isAlert =
                p.status === "fatigue-alert" || p.fatigue_score >= 60;
              const stCls = isAlert
                ? "is-alert"
                : p.status === "on-site"
                  ? "is-on"
                  : "is-rest";
              const stLbl = isAlert
                ? "Fatigue Alert"
                : p.status === "on-site"
                  ? "On-Site"
                  : "Istirahat";
              const fatCol =
                p.fatigue_score >= 60
                  ? "var(--red2)"
                  : p.fatigue_score >= 35
                    ? "var(--or)"
                    : "var(--green)";
              return `<div class="ro-item ${stCls}" style="--d:${Math.min(idx, 12)}">
                <div class="ro-top">
                  <div class="ro-id">
                    <span class="ro-av">${E(senderInitials(p.name))}<i class="ro-av-dot"></i></span>
                    <div class="ro-who">
                      <div class="ro-name-row">
                        <span class="ro-name">${E(p.name)}</span>
                        <span class="ro-emp">${E(p.emp_id)}</span>
                      </div>
                      <div class="ro-role">${E(p.role)}</div>
                    </div>
                  </div>
                  <div class="ro-right">
                    <span class="ro-state ${stCls}"><i></i>${stLbl}</span>
                  </div>
                </div>
                <div class="ro-meta">
                  <span class="ro-loc">${I("scan")}${E(p.rfid_tag)} · ${E(p.rfid_zone)}</span>
                  <span class="ro-blk">Blok ${E(p.block_id)}</span>
                </div>
                <div class="ro-foot">
                  <div class="ro-metrics">
                    <span class="ro-kimper">KIMPER ${E(p.kimper_valid)}</span>
                    <div class="ro-fat" title="Fatigue ${p.fatigue_score}%">
                      <span class="ro-fat-bar"><i style="width:${clamp(p.fatigue_score, 0, 100)}%;background:${fatCol}"></i></span>
                      <span class="ro-fat-val" style="color:${isAlert ? "var(--red2)" : "var(--ink)"}">${p.fatigue_score}%</span>
                    </div>
                  </div>
                  ${
                    canEdit
                      ? `<div class="ro-seg">
                          <button class="${p.status === "on-site" ? "on" : ""}" data-a="pstat" data-id="${E(p.emp_id)}" data-v="on-site">On-Site</button>
                          <button class="${p.status === "standby" ? "on" : ""}" data-a="pstat" data-id="${E(p.emp_id)}" data-v="standby">Istirahat</button>
                        </div>`
                      : ""
                  }
                </div>
              </div>`;
            })
            .join("") ||
          '<div class="ro-empty">Tidak ada personel sesuai filter saat ini.</div>'
        }</div>
      </div>`,
    );
  }

  /* ---------- Interactive Modals (Assign Picker, Route Picker, CMMS WO, Mill/Portsite, Broadcast, Incident, Blast, User Mgmt, Change Password) ---------- */
  function openBlockAssignModal(uid) {
    const u = fleet().find((x) => x.id === uid);
    if (!u) return;
    if (S.locked[uid]) {
      toast(`Target ${uid} dikunci — buka kunci unit terlebih dahulu`);
      return;
    }
    const blks = blocks().filter((b) => b.act);
    openModal(
      "assign",
      `Alihkan Blok — ${uid}`,
      `<p style="margin-bottom:12px">Pilih blok tujuan untuk <b>${E(u.n)}</b> (saat ini di blok <b>${E(u.blk)}</b>):</p>
       <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px;margin-bottom:14px">${blks
         .map((b) => {
           const dis =
             b.flag === "restr" &&
             !["mine.director", "ug.safety"].includes(CURRENT_USER?.user);
           return `<button class="pt-pick-btn ${b.id === u.blk ? "on" : ""}" data-a="pickblk" data-id="${E(uid)}" data-v="${E(b.id)}" ${dis ? "disabled" : ""}>
             <b>Blok ${E(b.id)}</b><small>${b.flag ? FLAGTXT[b.flag] : "Normal"} · ${b.u} unit</small></button>`;
         })
         .join("")}</div>
       <label style="font-size:12.5px;display:block">Alasan pengalihan (wajib untuk audit):<input id="assignReason" class="sinput" placeholder="Mis. optimasi antrean drawpoint" style="margin-top:6px" /></label>`,
    );
  }

  /* ---------- CMMS Work Orders — Full Screen ---------- */
  Object.assign(PS, {
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    box: '<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  });

  let woState = { st: "ALL", q: "", create: false };

  const WO_PRIO = {
    critical: ["Kritis", "r"],
    high: ["Tinggi", "y"],
    medium: ["Sedang", "b"],
  };
  const WO_ST = {
    open: "Menunggu",
    in_progress: "Dikerjakan",
    completed: "Selesai",
  };
  const WO_STEPS = ["open", "in_progress", "completed"];

  function woCanEdit() {
    return (
      CURRENT_USER && ["mine.director", "ops.prod"].includes(CURRENT_USER.user)
    );
  }

  function woFiltered() {
    const q = woState.q.trim().toLowerCase();
    const rank = { open: 1, in_progress: 0, completed: 2 };
    const pr = { critical: 0, high: 1, medium: 2 };
    return (window.PTFI_DOMAIN.workOrders || [])
      .filter((w) => {
        if (woState.st !== "ALL" && w.status !== woState.st) return false;
        if (!q) return true;
        return `${w.id} ${w.unit_id} ${w.title} ${w.technician} ${w.wo_type} ${w.parts}`
          .toLowerCase()
          .includes(q);
      })
      .sort(
        (a, b) =>
          (rank[a.status] ?? 3) - (rank[b.status] ?? 3) ||
          (pr[a.priority] ?? 3) - (pr[b.priority] ?? 3),
      );
  }

  function woCardHTML(w, idx, canWo) {
    const [pLbl, pTone] = WO_PRIO[w.priority] || ["Normal", "b"];
    const cur = Math.max(0, WO_STEPS.indexOf(w.status));
    const done = w.status === "completed";
    const stTone = done ? "g" : w.status === "in_progress" ? "y" : "";
    const acts =
      !canWo || done
        ? ""
        : `<div class="wo-acts">
          ${w.status === "open" ? `<button type="button" class="wo-btn" data-wo="st" data-id="${E(w.id)}" data-v="in_progress">${I("wrench")}Mulai Kerjakan</button>` : ""}
          <button type="button" class="wo-btn pri" data-wo="st" data-id="${E(w.id)}" data-v="completed">${I("check")}Tandai Selesai</button>
        </div>`;
    return `<article class="wo-card p-${pTone} ${done ? "done" : ""}" style="--d:${Math.min(idx, 9)}">
      <div class="wo-c-top">
        <div class="wo-c-id">
          <span class="wo-unit">${I("wrench")}</span>
          <div><b>${E(w.unit_id)}</b><small>${E(w.id)} · ${E(w.area)}</small></div>
        </div>
        <div class="wo-c-tags">
          <span class="dm-tag ${pTone}">${pLbl}</span>
          <span class="dm-tag ${stTone}"><i class="dot"></i>${WO_ST[w.status] || E(w.status)}</span>
        </div>
      </div>
      <h4 class="wo-c-title">${E(w.title)}</h4>
      <div class="wo-c-info">
        <span>${I("log")}<em>Tipe</em><b>${E(w.wo_type)}</b></span>
        <span>${I("users")}<em>Teknisi</em><b>${E(w.technician)}</b></span>
        <span>${I("clock")}<em>ETR</em><b>${E(w.eta_hours)} jam</b></span>
        <span>${I("box")}<em>Suku cadang</em><b>${E(w.parts || "-")}</b></span>
      </div>
      <div class="wo-flow">${WO_STEPS.map(
        (s, i) =>
          `<div class="wo-step ${i < cur || (done && i === cur) ? "done" : i === cur ? "cur" : ""}"><i></i><span>${WO_ST[s]}</span></div>`,
      ).join("")}</div>
      ${acts}
    </article>`;
  }

  function woListHTML() {
    const rows = woFiltered();
    const canWo = woCanEdit();
    if (!rows.length) {
      return `<div class="wo-empty"><span>${I("wrench")}</span><b>Tidak ada work order</b><p>Belum ada pekerjaan yang cocok dengan filter atau kata kunci ini.</p></div>`;
    }
    return rows.map((w, i) => woCardHTML(w, i, canWo)).join("");
  }

  function renderWoList() {
    const box = $("woBody");
    if (box) box.innerHTML = woListHTML();
  }

  function woSetDrawer(open) {
    woState.create = !!open && !!woCanEdit();
    $("woDrawer")?.classList.toggle("open", woState.create);
    $("woScrim")?.classList.toggle("open", woState.create);
    $("woAddBtn")?.classList.toggle("on", woState.create);
    if (woState.create) setTimeout(() => $("woTitle")?.focus(), 380);
  }

  function closeWorkOrders() {
    woState.create = false;
    const ov = $("woFs");
    if (!ov) return;
    ov.remove();
    document.body.style.overflow = "";
  }

  function openWorkOrdersModal(filterUnitId = "") {
    const wos = window.PTFI_DOMAIN.workOrders || [];
    const areaUnits = fleet();
    const canWo = woCanEdit();
    let ov = $("woFs");
    if (!ov) woState.create = false;
    if (filterUnitId) woState.create = true;
    if (!canWo) woState.create = false;

    /* tutup modal / menu lain agar tidak tertinggal di belakang */
    if (S.modal) {
      S.modal = null;
      renderModal();
    }

    const cnt = (f) => wos.filter(f).length;
    const nOpen = cnt((w) => w.status === "open");
    const nProg = cnt((w) => w.status === "in_progress");
    const nDone = cnt((w) => w.status === "completed");
    const nCrit = cnt(
      (w) => w.priority === "critical" && w.status !== "completed",
    );
    const donePct = Math.round((nDone / (wos.length || 1)) * 100);

    const kpi = [
      ["Menunggu", nOpen, "b", "clock"],
      ["Dikerjakan", nProg, "wo-or", "wrench"],
      ["Kritis Aktif", nCrit, "r", "alert"],
      ["Selesai", nDone, "g", "check"],
    ]
      .map(
        (k, i) =>
          `<div class="wo-kpi" style="--d:${i}"><span class="um-ic ${k[2]}">${I(k[3])}</span><div><b>${k[1]}</b><small>${k[0]}</small></div></div>`,
      )
      .join("");

    const seg = [
      ["ALL", "Semua", wos.length],
      ["open", "Menunggu", nOpen],
      ["in_progress", "Dikerjakan", nProg],
      ["completed", "Selesai", nDone],
    ]
      .map(
        ([k, l, n]) =>
          `<button type="button" class="${woState.st === k ? "on" : ""}" data-wo="filt" data-v="${k}">${l}<em>${n}</em></button>`,
      )
      .join("");

    const open = woState.create ? "open" : "";
    const drawer = canWo
      ? `<div class="umfs-scrim ${open}" id="woScrim" data-wo="closedrawer"></div>
        <aside class="umfs-drawer wofs-drawer ${open}" id="woDrawer" aria-label="Buat work order baru">
          <form id="woForm" class="umfs-form">
            <div class="umfs-dh">
              <div><b>Work Order Baru</b><small>Catat pekerjaan perawatan atau perbaikan unit armada.</small></div>
              <button type="button" class="umfs-x ic" data-wo="closedrawer" aria-label="Tutup panel">×</button>
            </div>
            <div class="umfs-db">
              <div class="wo-fields">
                <label class="full">Unit Armada<select id="woUnit">${areaUnits.map((u) => `<option value="${E(u.id)}" ${u.id === filterUnitId ? "selected" : ""}>${E(u.id)} · ${E(u.n)}</option>`).join("")}</select></label>
                <label>Jenis Pekerjaan<select id="woType"><option>Corrective</option><option>Breakdown</option><option>PM-250</option><option>PM-500</option></select></label>
                <label>Prioritas<select id="woPrio"><option value="critical">Kritis</option><option value="high">Tinggi</option><option value="medium">Sedang</option></select></label>
                <label class="full">Deskripsi Pekerjaan<input id="woTitle" required placeholder="Mis. penggantian selang hidrolik boom" autocomplete="off" /></label>
                <label>Estimasi (jam)<input id="woEta" type="number" step="0.5" min="0" value="3.5" /></label>
                <label>Suku Cadang<input id="woParts" placeholder="Filter / Seal Kit" autocomplete="off" /></label>
                <label class="full">Teknisi<input id="woTech" value="Tim Mekanik UG" autocomplete="off" /></label>
              </div>
            </div>
            <div class="umfs-df">
              <button type="button" class="btn l" data-wo="closedrawer">Batal</button>
              <button type="submit" class="btn">Buat Work Order</button>
            </div>
          </form>
        </aside>`
      : "";

    const html = `
      <header class="umfs-head"><div class="umfs-hin">
        <div class="umfs-title">
          <span class="um-ic wo-or">${I("wrench")}</span>
          <div><small>Perawatan Armada · CMMS</small><h2>CMMS Maintenance &amp; Work Orders</h2></div>
        </div>
        <div class="umfs-hact">
          ${canWo ? `<button type="button" class="um-add ${open ? "on" : ""}" id="woAddBtn" data-wo="new"><i>+</i>Work Order</button>` : ""}
          <button type="button" class="umfs-x" data-wo="close" aria-label="Tutup layar penuh">Tutup<kbd>Esc</kbd></button>
        </div>
      </div></header>

      <main class="umfs-main"><div class="umfs-inner">
        <div class="wo-hero">
          <div class="wo-kpis">${kpi}</div>
          <div class="wo-prog">
            <div><span>Penyelesaian keseluruhan</span><b>${donePct}%</b></div>
            <div class="dm-bar"><i style="width:${donePct}%;background:linear-gradient(90deg,var(--gp),var(--green))"></i></div>
          </div>
        </div>
        <div class="umfs-toolbar">
          <label class="um-search">${I("search")}<input id="woSearch" type="search" autocomplete="off" placeholder="Cari unit, ID, teknisi, atau pekerjaan…" value="${E(woState.q)}" /></label>
          <div class="um-seg wo-seg">${seg}</div>
        </div>
        <div class="wo-list" id="woBody">${woListHTML()}</div>
      </div></main>
      ${drawer}`;

    const isNew = !ov;
    if (isNew) {
      ov = document.createElement("div");
      ov.id = "woFs";
      ov.className = "umfs wofs enter";
      ov.setAttribute("role", "dialog");
      ov.setAttribute("aria-modal", "true");
      ov.setAttribute("aria-label", "CMMS Maintenance & Work Orders");
      document.body.appendChild(ov);
      document.body.style.overflow = "hidden";
      setTimeout(() => ov.classList.remove("enter"), 500);
    } else {
      ov.classList.add("static"); /* render ulang tanpa animasi kartu */
    }
    const keepScroll = ov.querySelector(".umfs-main")?.scrollTop || 0;
    ov.innerHTML = html;
    const mainEl = ov.querySelector(".umfs-main");
    if (mainEl) mainEl.scrollTop = keepScroll;
    if (isNew && woState.create) setTimeout(() => $("woTitle")?.focus(), 380);
  }

  document.addEventListener("click", (e) => {
    const el = e.target.closest && e.target.closest("[data-wo]");
    if (!el) return;
    const k = el.dataset.wo;
    if (k === "close") {
      closeWorkOrders();
    } else if (k === "new") {
      woSetDrawer(!woState.create);
    } else if (k === "closedrawer") {
      woSetDrawer(false);
    } else if (k === "st") {
      act("wost", { id: el.dataset.id, v: el.dataset.v }, e);
    } else if (k === "filt") {
      woState.st = el.dataset.v || "ALL";
      document
        .querySelectorAll('#woFs [data-wo="filt"]')
        .forEach((b) => b.classList.toggle("on", b.dataset.v === woState.st));
      renderWoList();
    }
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "woSearch") {
      woState.q = e.target.value;
      renderWoList();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !$("woFs")) return;
    if ($("woDrawer")?.classList.contains("open")) woSetDrawer(false);
    else closeWorkOrders();
  });
  /* tutup panel form setelah WO berhasil dikirim */
  document.addEventListener("submit", (e) => {
    if (e.target.id === "woForm") woState.create = false;
  });

  /* tutup layar penuh saat logout */
  const _woPrevLogout = window.ptfiOnLogout;
  window.ptfiOnLogout = function () {
    _woPrevLogout?.();
    closeWorkOrders();
  };

  function openRoutePickerModal(uid) {
    const cur = (S.routeAlt && S.routeAlt[uid]) || false;
    const opts = [
      {
        v: "",
        title: "Rute Utama · Crusher #1",
        desc: "Jalur standar prioritas (0% penalti cycle time)",
      },
      {
        v: "alt",
        title: "Rute Alternatif · Crusher #2",
        desc: "Menghindari antrean north loop (+8% cycle time)",
      },
      {
        v: "bypass",
        title: "Ore Pass Selatan · Bypass",
        desc: "Pengalihan sementara selama inspeksi belt (+4% cycle time)",
      },
    ];
    openModal(
      "route",
      `Pengaturan Rute — ${uid}`,
      `<p style="margin-bottom:12px">Pilih jalur haulage / rail untuk <b>${E(uid)}</b>:</p>
       <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px">${opts
         .map((o) => {
           const active =
             (o.v === "" && !cur) ||
             cur === o.v ||
             (o.v === "alt" && cur === true);
           return `<button class="pt-pick-btn ${active ? "on" : ""}" data-a="pickroute" data-id="${E(uid)}" data-v="${o.v}">
             <b>${o.title}</b><small>${o.desc}</small></button>`;
         })
         .join("")}</div>
       <label style="font-size:12.5px;display:block">Catatan / Alasan:<input id="routeReason" class="sinput" placeholder="Mis. kepadatan crusher #1" style="margin-top:6px" /></label>`,
    );
  }

  /* ===== PTFI — Redesign v2: fungsi pengganti =====
   CARA PAKAI: di file JS modul domain, HAPUS fungsi lama berikut lalu
   tempel isi file ini di tempatnya (masih di dalam IIFE yang sama):
     renderSafetyRight, renderEcologyRight, openNewIncidentModal,
     openNewBlastModal, openMillPortModal
   ID form (incCat, incSev, incBlk, incTarp, incTitle, incDesc, blBlk, blTime,
   blRad, blHoles, blKg) dan data-a (newinc, blastnext, incclose, newblast,
   millport) TIDAK berubah, jadi handler submit & act() lama tetap jalan. */

  /* ---------- Ekologi, ModADA & ARD ---------- */
  function renderEcologyRight(anim = false) {
    const lm = areaLiveMetrics(S.area);
    const em = lm.ecologyMetrics || A().ecologyMetrics;
    const okOf = (m) => m.ph >= 6.6 && m.tss <= 40;
    const okN = em.filter(okOf).length;
    const minPh = Math.min(...em.map((x) => x.ph));
    const maxTss = Math.max(...em.map((x) => x.tss));
    const bad = em.length - okN;
    const tone = bad === 0 ? "" : maxTss > 40 ? "crit" : "warn";
    const incs = (window.PTFI_DOMAIN.incidents || []).filter(
      (i) => i.area === S.area && i.category === "Lingkungan",
    );

    patch(
      $("rp"),
      `<div class="nx ${anim ? "nx-anim" : ""}">
      <header class="nx-hd">
        <div><p class="nx-ey">${E(A().name)} · Baku mutu air</p><h3>Ekologi &amp; ARD</h3></div>
        <button class="nx-btn dark" data-a="newinc">${I("plus")}Catat sampel</button>
      </header>

      <section class="nx-sum ${tone}">
        <div class="nx-sum-main">
          <span class="nx-pulse"></span>
          <div>
            <b>${bad === 0 ? "Seluruh titik sesuai baku mutu" : `${bad} titik perlu dipantau`}</b>
            <small>${okN} dari ${em.length} titik memenuhi pH ≥ 6,6 dan TSS ≤ 40 mg/L.</small>
          </div>
        </div>
        <div class="nx-sum-stats">
          <div><small>pH terendah</small><b class="${minPh < 6.6 ? "mid" : ""}">${minPh.toFixed(2)}</b></div>
          <div><small>TSS tertinggi</small><b class="${maxTss > 40 ? "bad" : ""}">${maxTss}<i>mg/L</i></b></div>
        </div>
      </section>

      <h4 class="nx-sh">Titik pemantauan<span>${okN} dari ${em.length} patuh</span></h4>
      <ul class="nx-rows">${em
        .map((m, i) => {
          const ok = okOf(m);
          const util = clamp(Math.round((m.val / m.cap) * 100), 0, 100);
          return `<li class="nx-row">
            <div class="nx-row-top">
              <b>${E(ECO[i])}</b>
              <span class="nx-st ${ok ? "" : "warn"}">${ok ? "Patuh" : "Dosing aktif"}</span>
            </div>
            <div class="nx-vals">
              <div><small>pH air</small><b class="${m.ph < 6.6 ? "mid" : ""}">${m.ph.toFixed(2)}</b></div>
              <div><small>TSS</small><b class="${m.tss > 40 ? "bad" : ""}">${m.tss}<i>mg/L</i></b></div>
              <div><small>Utilisasi</small><b>${util}<i>%</i></b></div>
            </div>
            <div class="nx-meter ${ok ? "" : "warn"}"><i style="width:${util}%"></i></div>
          </li>`;
        })
        .join("")}</ul>

      <h4 class="nx-sh">Log lingkungan<span>${incs.length} catatan</span></h4>
      ${
        incs.length
          ? `<ol class="nx-tl">${incs
              .map(
                (
                  inc,
                ) => `<li class="nx-tl-i ${inc.status === "closed" ? "done" : "warn"}">
                  <div class="nx-tl-h"><span class="nx-tl-t">${E(inc.title)}</span><span class="nx-st ${inc.status === "closed" ? "mute" : "warn"}">${inc.status === "closed" ? "Selesai" : "Ditinjau"}</span></div>
                  <p class="nx-note">${E(inc.description)}</p>
                </li>`,
              )
              .join("")}</ol>`
          : `<div class="nx-rows"><div class="nx-empty"><b>Tidak ada deviasi</b>Kualitas air dan sedimentasi di area ini sesuai baku mutu.</div></div>`
      }
    </div>`,
    );
  }

  /* ---------- Keselamatan & Blasting ---------- */
  function renderSafetyRight(anim = false) {
    const lm = areaLiveMetrics(S.area);
    const rcs = lm.refugeChambers || [];
    const blasts = (window.PTFI_DOMAIN.blasts || []).filter(
      (b) => b.area === S.area,
    );
    const incs = (window.PTFI_DOMAIN.incidents || []).filter(
      (i) => i.area === S.area,
    );
    const openIncs = incs.filter((i) => i.status !== "closed");
    const openCrits =
      openIncs.filter((i) => i.severity === "crit").length +
      Object.values(flagsOf()).filter((v) => v === "restr").length;
    const tarp = openCrits > 0 ? 3 : openIncs.length ? 2 : 1;
    const tarpTxt = {
      1: ["Operasi normal", "Tidak ada pembatasan zona."],
      2: ["Waspada lapangan", `${openIncs.length} laporan masih terbuka.`],
      3: [
        "Pembatasan zona kritis",
        `${openCrits} zona kritis memerlukan tindakan.`,
      ],
    }[tarp];
    const canBlast =
      CURRENT_USER &&
      ["mine.director", "ug.safety", "ops.prod"].includes(CURRENT_USER.user);
    const stages = ["planned", "cleared", "blasted", "ventilated"];
    const stLbl = {
      planned: "Terjadwal",
      cleared: "Area steril",
      blasted: "Diledakkan",
      ventilated: "Ventilasi",
    };

    patch(
      $("rp"),
      `<div class="nx ${anim ? "nx-anim" : ""}">
      <header class="nx-hd">
        <div><p class="nx-ey">${E(A().name)} · Protokol K3</p><h3>Keselamatan &amp; Blasting</h3></div>
        <button class="nx-btn dark" data-a="newinc">${I("alert")}Lapor insiden</button>
      </header>

      <section class="nx-tarp l${tarp}">
        <span class="nx-tarp-n">${tarp}</span>
        <div><b>${tarpTxt[0]}</b><small>TARP level ${tarp} · ${tarpTxt[1]}</small></div>
      </section>

      <h4 class="nx-sh">Refuge chamber<span>${rcs.length} unit siaga</span></h4>
      <ul class="nx-rows">${
        rcs
          .map((r) => {
            const pct = Math.round((r.occ / Math.max(1, r.cap)) * 100);
            return `<li class="nx-row"><div class="nx-rc">
              <div><b>${E(r.id)}</b><small>${E(r.loc)}</small></div>
              <div class="n"><small>O₂</small>${r.o2}%</div>
              <div class="n"><small>CO₂</small>${r.co2}%</div>
              <div class="cap n"><small>Terisi</small>${r.occ}/${r.cap}</div>
            </div><div class="nx-meter"><i style="width:${Math.max(3, pct)}%"></i></div></li>`;
          })
          .join("") ||
        `<li class="nx-empty">Belum ada data refuge chamber.</li>`
      }</ul>

      <h4 class="nx-sh">Jadwal drilling &amp; blasting${canBlast ? `<button class="nx-btn sm" data-a="newblast">${I("plus")}Jadwal</button>` : `<span>${blasts.length} jadwal</span>`}</h4>
      <ul class="nx-rows">${
        blasts
          .map((b) => {
            const cur = stages.indexOf(b.status);
            const next = stages[cur + 1];
            const tone =
              b.status === "ventilated"
                ? ""
                : b.status === "planned"
                  ? "info"
                  : "warn";
            return `<li class="nx-row">
              <div class="nx-row-top">
                <b>Blok ${E(b.block_id)}<small>${E(b.id)} · ${E(b.scheduled_time)}</small></b>
                <span class="nx-st ${tone}">${stLbl[b.status] || E(b.status)}</span>
              </div>
              <div class="nx-vals">
                <div><small>Radius aman</small><b>${b.clearance_m}<i>m</i></b></div>
                <div><small>Lubang</small><b>${b.holes}</b></div>
                <div><small>Bahan peledak</small><b>${b.charge_kg}<i>kg</i></b></div>
              </div>
              <div class="nx-seg4">${stages
                .map(
                  (s, si) =>
                    `<div class="${si < cur ? "done" : si === cur ? "cur" : ""}"><i></i><span>${stLbl[s]}</span></div>`,
                )
                .join("")}</div>
              ${canBlast && next ? `<button class="nx-btn go sm" style="align-self:flex-start" data-a="blastnext" data-id="${E(b.id)}" data-v="${next}">Lanjut ke ${stLbl[next].toLowerCase()}</button>` : ""}
            </li>`;
          })
          .join("") ||
        `<li class="nx-empty"><b>Belum ada jadwal</b>Peledakan yang dijadwalkan akan tampil di sini.</li>`
      }</ul>

      <h4 class="nx-sh">Insiden terbuka<span>${openIncs.length} aktif</span></h4>
      ${
        incs.length
          ? `<ol class="nx-tl">${incs
              .slice(0, 6)
              .map((inc) => {
                const cls =
                  inc.status === "closed"
                    ? "done"
                    : inc.severity === "crit"
                      ? "crit"
                      : "warn";
                return `<li class="nx-tl-i ${cls}">
                  <div class="nx-tl-h"><span class="nx-tl-t">${E(inc.title)}</span><span class="nx-st ${inc.status === "closed" ? "mute" : inc.severity === "crit" ? "crit" : "warn"}">${inc.status === "closed" ? "Selesai" : inc.severity === "crit" ? "Kritis" : "Terbuka"}</span></div>
                  <div class="nx-meta"><span>${E(inc.category)}</span><span>Blok <b>${E(inc.block_id || "-")}</b></span><span>TARP <b>${inc.tarp_level}</b></span></div>
                  <p class="nx-note" style="margin-top:6px">${E(inc.description)}</p>
                  ${inc.status !== "closed" ? `<button class="nx-btn sm" data-a="incclose" data-id="${E(inc.id)}">${I("check")}Tandai selesai</button>` : ""}
                </li>`;
              })
              .join("")}</ol>`
          : `<div class="nx-rows"><div class="nx-empty"><b>Tidak ada insiden aktif</b>Seluruh zona kerja dalam kondisi aman.</div></div>`
      }
    </div>`,
    );
  }

  /* ---------- Modal: Lapor Insiden / Observasi ---------- */
  function openNewIncidentModal() {
    const blks = blocks().filter((b) => b.act);
    const opts = (id, items, def) =>
      `<div class="nx-opts" data-for="${id}">${items
        .map(
          ([v, l, tone]) =>
            `<button type="button" class="nx-opt ${v === def ? "on" : ""}" data-nxseg data-v="${v}" ${tone ? `data-tone="${tone}"` : ""}>${l}</button>`,
        )
        .join("")}</div><input type="hidden" id="${id}" value="${def}" />`;
    openModal(
      "newinc",
      `Lapor Insiden / Observasi — ${A().short}`,
      `<form id="incForm" class="nx-form">
      <p class="nx-lead">Catat temuan lapangan selengkap mungkin. Laporan langsung masuk ke ROC dan audit log.</p>
      <div class="nx-f"><span>Kategori</span>${opts(
        "incCat",
        [
          ["K3", "K3"],
          ["Geoteknik", "Geoteknik"],
          ["Lingkungan", "Lingkungan"],
          ["Armada", "Armada"],
        ],
        "K3",
      )}</div>
      <div class="nx-f"><span>Tingkat keparahan</span>${opts(
        "incSev",
        [
          ["ok", "Near-miss"],
          ["warn", "Peringatan", "warn"],
          ["crit", "Kritis", "crit"],
        ],
        "warn",
      )}</div>
      <div class="nx-grid2">
        <label class="nx-f">Blok / lokasi
          <select id="incBlk"><option value="">Umum / seluruh area</option>${blks.map((b) => `<option value="${E(b.id)}">Blok ${E(b.id)}</option>`).join("")}</select>
        </label>
        <div class="nx-f"><span>Level TARP</span>${opts(
          "incTarp",
          [
            ["1", "1"],
            ["2", "2"],
            ["3", "3"],
          ],
          "2",
        )}</div>
      </div>
      <label class="nx-f">Judul kejadian
        <input id="incTitle" required placeholder="Ringkasan singkat temuan" autocomplete="off" />
      </label>
      <label class="nx-f">Kronologi &amp; tindakan awal
        <textarea id="incDesc" required placeholder="Apa yang terjadi, di mana, dan langkah pengamanan yang sudah diambil…"></textarea>
      </label>
      <label class="nx-f">Lampiran Foto / Dokumen Lapangan <small style="font-weight:400;color:var(--mut)">(opsional, maks 2 MB · JPG/PNG/PDF)</small>
        <input id="incFile" type="file" accept="image/jpeg,image/png,image/webp,application/pdf,.txt" class="hub-file" />
      </label>
      <div class="nx-foot">
        <small>Pelapor: <b>${E(CURRENT_USER?.name || "-")}</b></small>
        <button type="submit" class="nx-btn dark">Kirim laporan</button>
      </div>
    </form>`,
    );
  }

  /* ---------- Modal: Jadwalkan Peledakan ---------- */
  function openNewBlastModal() {
    const blks = blocks().filter((b) => b.act);
    openModal(
      "newblast",
      `Jadwalkan Peledakan — ${A().short}`,
      `<form id="blastForm" class="nx-form">
      <p class="nx-lead">Jadwal baru dimulai dari tahap <b>Terjadwal</b>. Pastikan radius aman sudah dikomunikasikan ke ROC.</p>
      <div class="nx-grid2">
        <label class="nx-f">Blok<select id="blBlk">${blks.map((b) => `<option value="${E(b.id)}">Blok ${E(b.id)}</option>`).join("")}</select></label>
        <label class="nx-f">Jam target<input id="blTime" value="17:30 WIB" required autocomplete="off" /></label>
      </div>
      <div class="nx-grid3">
        <label class="nx-f">Radius aman <small>meter</small><input id="blRad" type="number" min="0" value="180" /></label>
        <label class="nx-f">Jumlah lubang<input id="blHoles" type="number" min="1" value="28" /></label>
        <label class="nx-f">Bahan peledak <small>kg</small><input id="blKg" type="number" min="0" value="540" /></label>
      </div>
      <div class="nx-spec" style="padding:4px 16px">
        <dl><div><dt>Rata-rata isian per lubang</dt><dd id="blPf">—</dd></div></dl>
      </div>
      <div class="nx-foot">
        <small>Dijadwalkan oleh <b>${E(CURRENT_USER?.name || "-")}</b></small>
        <button type="submit" class="nx-btn dark">Simpan jadwal</button>
      </div>
    </form>`,
    );
    const upd = () => {
      const h = +$("blHoles")?.value || 0;
      const k = +$("blKg")?.value || 0;
      const out = $("blPf");
      if (out) out.textContent = h ? (k / h).toFixed(1) + " kg" : "—";
    };
    upd();
  }

  /* ---------- Modal: Mill (Mile 74) & Portsite ---------- */
  function openMillPortModal() {
    const lm = areaLiveMetrics(S.area);
    const m = lm.millMetrics || {};
    const p = lm.portsiteMetrics || {};
    const vp = clamp(Number(p.vesselProgressPct) || 0, 0, 100);
    const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    openModal(
      "millport",
      `Mill (Mile 74) & Portsite Amamapare — ${A().short}`,
      `<div class="nx">
      <section class="nx-kpis">
        <div><small>SAG Mill</small><b>${fmt(m.sagThroughputTph || 0)}<i>tph</i></b></div>
        <div><small>Ball Mill</small><b>${fmt(m.ballThroughputTph || 0)}<i>tph</i></b></div>
        <div><small>Recovery Cu</small><b>${m.cuRecoveryPct || 0}<i>%</i></b><em>Au ${m.auRecoveryPct || 0}%</em></div>
        <div><small>Stockpile</small><b>${fmt(p.stockpileDmt || 0)}<i>dmt</i></b></div>
      </section>
      <div class="nx-cols">
        <section class="nx-spec">
          <h4>Konsentrator<small>Mile 74</small></h4>
          <dl>
            ${row("Kadar Cu konsentrat", `${m.concGradeCuPct || 0}%`)}
            ${row("Kelembapan filter cake", `${m.concMoisturePct || 0}%`)}
            ${row("Densitas slurry", `${m.slurryDensityPct || 0}% solid`)}
            ${row("Tekanan pipa konsentrat", `${p.pipelinePressureBar || 0} bar`)}
          </dl>
        </section>
        <section class="nx-spec">
          <h4>Pengapalan<small>Portsite Amamapare</small></h4>
          <dl>
            ${row("Kapal sandar", E(p.vesselName || "-"))}
            ${row("Progres muat", `${vp}%`)}
          </dl>
          <div class="nx-meter"><i style="width:${vp}%"></i></div>
          <dl>
            ${row("Laju dewatering", `${p.dewateringRateTph || 0} tph`)}
            ${row("Estimasi selesai", E(p.vesselEta || "-"))}
          </dl>
        </section>
      </div>
    </div>`,
    );
  }

  /* ---------- Listener pendukung (tempel sekali, di dekat listener global lain) ---------- */
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-nxseg]");
    if (!b) return;
    const g = b.closest(".nx-opts");
    if (!g) return;
    g.querySelectorAll("[data-nxseg]").forEach((x) =>
      x.classList.toggle("on", x === b),
    );
    const h = document.getElementById(g.dataset.for);
    if (h) h.value = b.dataset.v;
  });
  document.addEventListener("input", (e) => {
    if (e.target.id !== "blHoles" && e.target.id !== "blKg") return;
    const h = +($("blHoles")?.value || 0);
    const k = +($("blKg")?.value || 0);
    const out = $("blPf");
    if (out) out.textContent = h ? (k / h).toFixed(1) + " kg" : "—";
  });

  const ROC_TEMPLATES = [
    {
      label: "Prioritas MineGem",
      area: "ALL",
      prio: "info",
      text: "Seluruh area agar memprioritaskan unit MineGem pada drawpoint basah dan menjaga rasio ventilasi > 98%.",
    },
    {
      label: "Clearance Blasting",
      area: "GBC",
      prio: "urgent",
      text: "Clearance peledakan dimulai 30 menit lagi. Kosongkan akses drift radius 180 m dan konfirmasi posisi aman ke ROC.",
    },
    {
      label: "Pengalihan Crusher",
      area: "GBC",
      prio: "warn",
      text: "Antrean haulage Crusher #1 meningkat. Alihkan unit dispatch north loop menuju Bypass Ore Pass Selatan.",
    },
    {
      label: "Serah Terima Shift",
      area: "ALL",
      prio: "info",
      text: "Persiapan serah terima shift. Verifikasi log drawpoint, checklist keselamatan, dan sinkronisasi data sebelum pergantian jam.",
    },
  ];

  function senderInitials(name) {
    const parts = String(name || "ROC")
      .replace(/[^A-Za-z\s]/g, "")
      .trim()
      .split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return (parts[0] || "RO").slice(0, 2).toUpperCase();
  }

  function buildRocFeedData() {
    const msgs = window.PTFI_DOMAIN.broadcasts || [];
    const filtered = msgs.filter(
      (m) =>
        (rocFilter.prio === "ALL" || m.priority === rocFilter.prio) &&
        (rocFilter.area === "ALL" || m.area === rocFilter.area),
    );
    const feedHtml = filtered.length
      ? filtered
          .map((m, idx) => {
            const pCls =
              m.priority === "urgent"
                ? "is-urgent"
                : m.priority === "warn"
                  ? "is-warn"
                  : "is-info";
            const prioLabel =
              m.priority === "urgent"
                ? "Darurat"
                : m.priority === "warn"
                  ? "Peringatan"
                  : "Informasi";
            const av = senderInitials(m.sender);
            const tStr = new Date(m.ts).toLocaleString("id-ID", {
              timeZone: "Asia/Jakarta",
              day: "2-digit",
              month: "short",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            });
            return `<article class="roc-entry ${pCls}" style="--d:${Math.min(idx, 10)}">
              <div class="roc-entry-top">
                <div class="roc-sender">
                  <span class="roc-av">${E(av)}</span>
                  <div class="roc-sender-meta">
                    <b>${E(m.sender)}</b>
                    <small>${E(m.role)}</small>
                  </div>
                </div>
                <div class="roc-tags">
                  <span class="roc-tag ${pCls}"><i></i>${prioLabel}</span>
                  <span class="roc-area-chip">${E(m.area === "ALL" ? "Semua Area" : m.area)}</span>
                </div>
              </div>
              <p class="roc-msg">${E(m.message)}</p>
              <div class="roc-foot">
                <span class="roc-time">${tStr} WIB · Kanal ROC</span>
                <span class="roc-acts">
                  <button type="button" class="roc-act" data-a="roccopy" data-id="${idx}">${I("copy")}Salin</button>
                  <button type="button" class="roc-act" data-a="rocreply" data-v="${E(m.area)}">Balas Area</button>
                </span>
              </div>
            </article>`;
          })
          .join("")
      : `<div class="roc-empty">${I("radio")}<b>Tidak ada siaran pada filter ini</b><p>Ubah filter prioritas atau area untuk melihat log komunikasi ruang kendali lainnya.</p></div>`;
    return { filtered, feedHtml };
  }

  function updateRocFeedInPlace() {
    const feedEl = $("rocFeed");
    if (!feedEl) {
      openBroadcastModal();
      return;
    }
    const { filtered, feedHtml } = buildRocFeedData();
    feedEl.innerHTML = feedHtml;
    const cntEl = $("rocShownCount");
    if (cntEl) cntEl.textContent = `${filtered.length} tampil`;
    document
      .querySelectorAll('.roc-chip[data-a="rocfilt"]')
      .forEach((b) => b.classList.toggle("on", b.dataset.v === rocFilter.prio));
  }

  function openBroadcastModal() {
    window.PTFI_DOMAIN.unreadBroadcasts = 0;
    renderTop();
    const msgs = window.PTFI_DOMAIN.broadcasts || [];
    const urgentN = msgs.filter((m) => m.priority === "urgent").length;
    const warnN = msgs.filter((m) => m.priority === "warn").length;
    const onDuty = (window.PTFI_DOMAIN.personnel || []).filter(
      (p) => p.status === "on_duty",
    ).length;
    const online = window.PTFI_DOMAIN.sseConnected;
    const shiftTitle = CUR_SHIFT === "night" ? "Shift Malam" : "Shift Pagi";
    const shiftWin = CUR_SHIFT === "night" ? "18:00 – 06:00" : "06:00 – 18:00";

    const { filtered, feedHtml } = buildRocFeedData();

    const prioChip = (k, lbl) =>
      `<button type="button" class="roc-chip ${rocFilter.prio === k ? "on" : ""}" data-a="rocfilt" data-v="${k}">${k !== "ALL" ? '<i class="dot"></i>' : ""}${lbl}</button>`;

    const areas = [
      ["ALL", "Semua Area"],
      ["GBC", "GBC"],
      ["DMLZ", "DMLZ"],
      ["BGS", "Big Gossan"],
    ];
    const prios = [
      ["info", "Informasi", "Koordinasi shift"],
      ["warn", "Peringatan", "Waspada drift"],
      ["urgent", "Darurat", "Evakuasi / Stop"],
    ];

    openModal(
      "broadcast",
      "Siaran Ruang Kendali (ROC Dispatch)",
      `<div class="sx roc-wrap">
        <div class="roc-stats">
          <div class="roc-stat">
            <span class="roc-stat-lbl">Total Siaran</span>
            <div class="roc-stat-val"><b>${msgs.length}</b><span class="roc-live ${online ? "on" : ""}"><i></i>${online ? "SSE Live" : "Polling"}</span></div>
          </div>
          <div class="roc-stat">
            <span class="roc-stat-lbl">Prioritas Tinggi</span>
            <div class="roc-stat-val"><b>${urgentN + warnN}</b><span class="roc-stat-sub">${urgentN} darurat · ${warnN} warn</span></div>
          </div>
          <div class="roc-stat">
            <span class="roc-stat-lbl">Personel Terhubung</span>
            <div class="roc-stat-val"><b>${onDuty}</b><span class="roc-stat-sub">On-Duty · 3 Tambang</span></div>
          </div>
          <div class="roc-stat">
            <span class="roc-stat-lbl">Window Operasi</span>
            <div class="roc-stat-val"><b>${shiftTitle}</b><span class="roc-stat-sub">${shiftWin}</span></div>
          </div>
        </div>

        <div class="roc-grid">
          <div class="roc-log-col">
            <div class="roc-sec-h">
              <span>${I("radio")}Log Siaran &amp; Instruksi ROC</span>
              <small id="rocShownCount">${filtered.length} tampil</small>
            </div>
            <div class="roc-filters">
              <div class="roc-chips">
                ${prioChip("ALL", "Semua")}
                ${prioChip("urgent", "Darurat")}
                ${prioChip("warn", "Peringatan")}
                ${prioChip("info", "Informasi")}
              </div>
              <select id="rocFiltArea" class="roc-sel" aria-label="Filter area siaran">
                ${areas.map(([k, l]) => `<option value="${k}" ${rocFilter.area === k ? "selected" : ""}>${l}</option>`).join("")}
              </select>
            </div>
            <div id="rocFeed" class="roc-feed">${feedHtml}</div>
          </div>

          <div class="roc-comp">
            <div class="roc-comp-h">
              <div class="roc-comp-ic">${I("send")}</div>
              <div>
                <b>Komposer Instruksi ROC</b>
                <small>Siaran langsung ke seluruh terminal aktif</small>
              </div>
            </div>
            <form id="bcForm">
              <input type="hidden" id="bcArea" value="${E(rocDraft.area)}" />
              <input type="hidden" id="bcPrio" value="${E(rocDraft.prio)}" />

              <div class="roc-fld">
                <label>Area Tujuan</label>
                <div class="roc-seg">
                  ${areas.map(([k, l]) => `<button type="button" class="roc-seg-btn ${rocDraft.area === k ? "on" : ""}" data-a="rocarea" data-v="${k}">${l}</button>`).join("")}
                </div>
              </div>

              <div class="roc-fld">
                <label>Tingkat Prioritas</label>
                <div class="roc-prios">
                  ${prios.map(([k, t, s]) => `<button type="button" class="roc-prio ${rocDraft.prio === k ? "on" : ""}" data-a="rocprio" data-v="${k}"><b><i></i>${t}</b><small>${s}</small></button>`).join("")}
                </div>
              </div>

              <div class="roc-fld">
                <label>Template Operasional Cepat</label>
                <div class="roc-tpls">
                  ${ROC_TEMPLATES.map((t, i) => `<button type="button" class="roc-tpl" data-a="roctpl" data-id="${i}">+ ${t.label}</button>`).join("")}
                </div>
              </div>

              <div class="roc-fld">
                <label><span>Pesan Instruksi</span><span id="bcCount" class="roc-cnt">${rocDraft.msg.length}/320</span></label>
                <textarea id="bcMsg" class="roc-ta" maxlength="320" required placeholder="Tulis instruksi koordinasi shift, drawpoint, haulage, atau safety clearance…">${E(rocDraft.msg)}</textarea>
              </div>

              <button type="submit" class="btn roc-submit">${I("send")}Kirim Siaran Real-Time</button>
            </form>
            <div class="roc-comp-foot">
              <span>Pengirim: <b>${E(CURRENT_USER?.name || "Dispatcher")}</b></span>
              <span>Kanal: ROC SSE-Push · Audit Aktif</span>
            </div>
          </div>
        </div>
      </div>`,
    );
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => reject(new Error("Gagal membaca file"));
      r.readAsDataURL(file);
    });
  }

  let hubTab = "telemetry";
  let hubCache = {
    apiKey: "",
    ingestLogs: [],
    notifyCfg: null,
    deliveries: [],
    backups: [],
    attachments: [],
  };

  function renderHubTabContent() {
    const q = LS(QUEUE_KEY, []);
    const isAdmin =
      CURRENT_USER && ["mine.director", "it.sec"].includes(CURRENT_USER.user);

    if (hubTab === "telemetry") {
      const logs = hubCache.ingestLogs || [];
      return `<div class="hub-grid">
        <div class="hub-card">
          <div class="hub-ch"><div><b>Konektor Sensor &amp; SCADA (REST Ingest)</b><small>Endpoint: <code>POST /api/telemetry/ingest</code></small></div><span class="hub-badge g">Aktif</span></div>
          <div class="hub-keybox">
            <span class="hub-keylbl">X-API-Key</span>
            <code>${E(hubCache.apiKey || "Hanya tampil untuk Admin / Direktur")}</code>
            ${hubCache.apiKey ? `<button type="button" class="roc-act" data-a="copykey">${I("copy")}Salin</button>` : ""}
            ${isAdmin ? `<button type="button" class="roc-act" data-a="rotkey">Rotasi Key</button>` : ""}
          </div>
          <form id="ingestTestForm" class="hub-form">
            <div class="hub-row2">
              <label>Tipe Sensor
                <select id="ingType">
                  <option value="rfid">AeroScout RFID (Personel)</option>
                  <option value="ecology">Ekologi &amp; ARD (pH / TSS)</option>
                  <option value="gas">Gas &amp; Ventilasi (CO / Airflow)</option>
                </select>
              </label>
              <label>Area
                <select id="ingArea">
                  <option value="GBC">GBC</option>
                  <option value="DMLZ">DMLZ</option>
                  <option value="BGS">Big Gossan</option>
                </select>
              </label>
            </div>
            <div class="hub-row2">
              <label>Target ID (Emp ID / Sensor)
                <input id="ingTarget" value="FI-30124" placeholder="mis. FI-30124 atau ARD-01" />
              </label>
              <label>Nilai Utama (Fatigue % / pH / Airflow)
                <input id="ingVal" value="24" placeholder="24 atau 6.50" />
              </label>
            </div>
            <label>Zona / Lokasi Detail
              <input id="ingZone" value="GBC · Panel AD" placeholder="Lokasi sensor" />
            </label>
            <button type="submit" class="btn roc-submit">${I("send")}Kirim Paket Telemetri Uji</button>
          </form>
        </div>
        <div class="hub-card">
          <div class="hub-ch"><div><b>Log Ingestion Terbaru</b><small>${logs.length} paket tercatat</small></div></div>
          <div class="hub-list">${
            logs.length
              ? logs
                  .map(
                    (l) => `<div class="hub-li">
                      <div><b>${E(l.summary || l.sensorType)}</b><small>${E(l.source)} · ${new Date(l.ts).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" })} WIB</small></div>
                      <span class="hub-chip">${E(l.area)}</span>
                    </div>`,
                  )
                  .join("")
              : '<div class="hub-empty">Belum ada paket telemetri eksternal masuk.</div>'
          }</div>
        </div>
      </div>`;
    }

    if (hubTab === "notify") {
      const cfg = hubCache.notifyCfg || {
        enabled: false,
        webhookUrl: "",
        telegramBotToken: "",
        telegramChatId: "",
        minSeverity: "warn",
        events: { fatigue: true, tarp: true, broadcast: true, ecology: true },
      };
      const dels = hubCache.deliveries || [];
      return `<div class="hub-grid">
        <div class="hub-card">
          <div class="hub-ch"><div><b>Kanal Notifikasi Eksternal</b><small>Webhook (Slack/Teams/n8n) &amp; Telegram Bot</small></div><span class="hub-badge ${cfg.enabled ? "g" : ""}">${cfg.enabled ? "Aktif" : "Nonaktif"}</span></div>
          <form id="notifyCfgForm" class="hub-form">
            <label class="hub-chk"><input id="ncEnabled" type="checkbox" ${cfg.enabled ? "checked" : ""} /><span>Aktifkan pengiriman notifikasi eksternal otomatis</span></label>
            <label>Webhook URL (HTTP POST JSON)
              <input id="ncWebhook" type="url" value="${E(cfg.webhookUrl || "")}" placeholder="https://hooks.slack.com/services/..." />
            </label>
            <div class="hub-row2">
              <label>Telegram Bot Token
                <input id="ncTgToken" type="password" value="" placeholder="${cfg.hasTelegramToken ? "Tersimpan (isi untuk ganti)" : "123456:ABC..."}" />
              </label>
              <label>Telegram Chat ID
                <input id="ncTgChat" value="${E(cfg.telegramChatId || "")}" placeholder="-100123456789" />
              </label>
            </div>
            <label>Ambang Prioritas Minimum
              <select id="ncMinSev">
                <option value="warn" ${cfg.minSeverity === "warn" ? "selected" : ""}>Peringatan &amp; Darurat</option>
                <option value="urgent" ${cfg.minSeverity === "urgent" ? "selected" : ""}>Hanya Darurat / Kritis</option>
              </select>
            </label>
            <div class="hub-chks">
              <label class="hub-chk"><input id="ncEvFat" type="checkbox" ${cfg.events?.fatigue !== false ? "checked" : ""} /><span>Fatigue ≥ 60%</span></label>
              <label class="hub-chk"><input id="ncEvTarp" type="checkbox" ${cfg.events?.tarp !== false ? "checked" : ""} /><span>Insiden TARP ≥ 3</span></label>
              <label class="hub-chk"><input id="ncEvBc" type="checkbox" ${cfg.events?.broadcast !== false ? "checked" : ""} /><span>ROC Dispatch</span></label>
              <label class="hub-chk"><input id="ncEvEco" type="checkbox" ${cfg.events?.ecology !== false ? "checked" : ""} /><span>Deviasi Ekologi</span></label>
            </div>
            <div class="hub-row2">
              <button type="submit" class="btn roc-submit">Simpan Konfigurasi</button>
              <button type="button" class="btn l" data-a="hubtestnotify">Uji Kirim Sekarang</button>
            </div>
          </form>
        </div>
        <div class="hub-card">
          <div class="hub-ch"><div><b>Riwayat Pengiriman</b><small>${dels.length} log terbaru</small></div></div>
          <div class="hub-list">${
            dels.length
              ? dels
                  .map(
                    (d) => `<div class="hub-li">
                      <div><b>${E(d.title)}</b><small>${E(d.channel)} · ${E(d.detail)} · ${new Date(d.ts).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" })}</small></div>
                      <span class="hub-badge ${d.ok ? "g" : "r"}">${d.ok ? "Terkirim" : "Gagal"}</span>
                    </div>`,
                  )
                  .join("")
              : '<div class="hub-empty">Belum ada riwayat notifikasi terkirim.</div>'
          }</div>
        </div>
      </div>`;
    }

    if (hubTab === "backup") {
      const bks = hubCache.backups || [];
      return `<div class="hub-grid">
        <div class="hub-card">
          <div class="hub-ch"><div><b>Ekspor Laporan Shift Handover</b><small>Format CSV kompatibel Microsoft Excel (UTF-8 BOM)</small></div></div>
          <div class="hub-form">
            <label>Area Laporan
              <select id="hoArea">
                <option value="ALL">Semua Area (GBC, DMLZ, Big Gossan)</option>
                <option value="GBC">Grasberg Block Cave (GBC)</option>
                <option value="DMLZ">Deep Mill Level Zone (DMLZ)</option>
                <option value="BGS">Big Gossan (BGS)</option>
              </select>
            </label>
            <button type="button" class="btn roc-submit" data-a="handovercsv">${I("doc")}Unduh Laporan Handover (CSV)</button>
          </div>
          <div class="hub-sep"></div>
          <div class="hub-ch"><div><b>Snapshot Backup SQLite</b><small>Hot backup via <code>VACUUM INTO</code> ke <code>data/backups/</code></small></div></div>
          <button type="button" class="btn l" style="width:100%" data-a="hubbackup" ${!isAdmin ? "disabled" : ""}>Buat Snapshot SQLite Sekarang</button>
        </div>
        <div class="hub-card">
          <div class="hub-ch"><div><b>Arsip Backup Database (.db)</b><small>${bks.length} file tersedia</small></div></div>
          <div class="hub-list">${
            bks.length
              ? bks
                  .map(
                    (b) => `<div class="hub-li">
                      <div><b>${E(b.filename)}</b><small>${Math.max(1, Math.round(b.sizeBytes / 1024))} KB · ${new Date(b.createdAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })}</small></div>
                      <a class="roc-act" href="/api/backups/${encodeURIComponent(b.filename)}" download>Unduh</a>
                    </div>`,
                  )
                  .join("")
              : '<div class="hub-empty">Belum ada snapshot backup SQLite.</div>'
          }</div>
        </div>
      </div>`;
    }

    if (hubTab === "attachments") {
      const atts = hubCache.attachments || [];
      return `<div class="hub-grid">
        <div class="hub-card">
          <div class="hub-ch"><div><b>Unggah Foto / Dokumen Lapangan</b><small>Bukti inspeksi, JSA, atau dokumentasi insiden (maks 2 MB)</small></div></div>
          <form id="hubAttForm" class="hub-form">
            <div class="hub-row2">
              <label>Entitas
                <select id="attEntType">
                  <option value="incident">Insiden / TARP</option>
                  <option value="work_order">Work Order CMMS</option>
                  <option value="blast">Jadwal Blasting</option>
                </select>
              </label>
              <label>ID Referensi
                <input id="attEntId" required value="INC-001" placeholder="mis. INC-..., WO-..., BL-..." />
              </label>
            </div>
            <label>Pilih File (JPG, PNG, WebP, PDF, TXT)
              <input id="attFileInput" type="file" required accept="image/jpeg,image/png,image/webp,application/pdf,.txt" class="hub-file" />
            </label>
            <button type="submit" class="btn roc-submit">Unggah Lampiran</button>
          </form>
        </div>
        <div class="hub-card">
          <div class="hub-ch"><div><b>Daftar Lampiran Tersimpan</b><small>${atts.length} berkas</small></div></div>
          <div class="hub-list">${
            atts.length
              ? atts
                  .map(
                    (a) => `<div class="hub-li">
                      <div><b>${E(a.filename)}</b><small>${E(a.entityType)} · ${E(a.entityId)} · ${Math.max(1, Math.round(a.sizeBytes / 1024))} KB</small></div>
                      <span class="roc-acts">
                        <a class="roc-act" href="/api/attachments/${encodeURIComponent(a.id)}/download" target="_blank" rel="noopener">Buka</a>
                        <button type="button" class="roc-act" data-a="attdel" data-id="${E(a.id)}">Hapus</button>
                      </span>
                    </div>`,
                  )
                  .join("")
              : '<div class="hub-empty">Belum ada foto atau dokumen lapangan yang diunggah.</div>'
          }</div>
        </div>
      </div>`;
    }

    // offline tab
    const onl = navigator.onLine;
    return `<div class="hub-card">
      <div class="hub-ch">
        <div><b>Antrean Sinkronisasi Offline (Underground Queue)</b><small>Status jaringan: ${onl ? "Terhubung ke server" : "Offline — mutasi otomatis diantrekan"}</small></div>
        <span class="hub-badge ${onl ? "g" : "r"}">${onl ? "Online" : "Offline"}</span>
      </div>
      <div class="hub-list" style="margin-bottom:12px">${
        q.length
          ? q
              .map(
                (item, idx) => `<div class="hub-li">
                  <div><b>${E(item.method || "POST")} ${E(item.url)}</b><small>Antrean #${idx + 1} · siap disinkronkan saat online</small></div>
                  <span class="hub-chip">Pending</span>
                </div>`,
              )
              .join("")
          : '<div class="hub-empty">Tidak ada aksi tertunda. Seluruh data telah tersinkron dengan server.</div>'
      }</div>
      <div class="hub-row2">
        <button type="button" class="btn roc-submit" data-a="hubsync">Sinkronkan Sekarang (${q.length})</button>
        <button type="button" class="btn l" data-a="hubclearq" ${q.length ? "" : "disabled"}>Bersihkan Antrean</button>
      </div>
    </div>`;
  }

  function updateHubInPlace() {
    const body = $("hubBody");
    if (!body) {
      openOpsHubModal(hubTab);
      return;
    }
    body.innerHTML = renderHubTabContent();
    document
      .querySelectorAll('.hub-tab[data-a="hubtab"]')
      .forEach((b) => b.classList.toggle("on", b.dataset.v === hubTab));
  }

  async function refreshHubData() {
    try {
      const [ing, ntf, bks, atts] = await Promise.all([
        window.ptfiApiFetch("/api/telemetry/ingest").catch(() => ({})),
        window.ptfiApiFetch("/api/notifications/config").catch(() => ({})),
        window.ptfiApiFetch("/api/backups").catch(() => ({})),
        window.ptfiApiFetch("/api/attachments").catch(() => ({})),
      ]);
      hubCache.apiKey = ing.apiKey || "";
      hubCache.ingestLogs = ing.logs || [];
      hubCache.notifyCfg = ntf.config || null;
      hubCache.deliveries = ntf.deliveries || [];
      hubCache.backups = bks.backups || [];
      hubCache.attachments = atts.attachments || [];
    } catch {}
  }

  async function openOpsHubModal(tab) {
    if (tab) hubTab = tab;
    await refreshHubData();
    const qCnt = LS(QUEUE_KEY, []).length;
    const tabs = [
      ["telemetry", "Telemetri Sensor"],
      ["notify", "Notifikasi Eksternal"],
      ["backup", "Handover & Backup"],
      ["attachments", "Lampiran Lapangan"],
      ["offline", `Offline Sync${qCnt ? ` (${qCnt})` : ""}`],
    ];
    openModal(
      "opshub",
      "Pusat Integrasi, Notifikasi & Backup",
      `<div class="sx roc-wrap hub-wrap">
        <div class="hub-tabs">
          ${tabs.map(([k, l]) => `<button type="button" class="hub-tab ${hubTab === k ? "on" : ""}" data-a="hubtab" data-v="${k}">${l}</button>`).join("")}
        </div>
        <div id="hubBody">${renderHubTabContent()}</div>
      </div>`,
    );
  }

  function openChangePassModal() {
    openModal(
      "chgpass",
      "Ganti Kata Sandi Akun",
      `<form id="chgPassForm" class="pt-form">
        <label class="full">Kata Sandi Saat Ini<input id="cpCur" type="password" required /></label>
        <label class="full">Kata Sandi Baru (min. 8 karakter)<input id="cpNew" type="password" minlength="8" required /></label>
        <label class="full">Konfirmasi Kata Sandi Baru<input id="cpConf" type="password" minlength="8" required /></label>
        <div class="full"><button type="submit" class="btn">Perbarui Kata Sandi</button></div>
      </form>`,
    );
  }

  /* ---------- User Management & RBAC (modern card layout) ---------- */
  const UM_TINTS = [
    ["#e5eee6", "#2c5a34"],
    ["#e8f1fe", "#1d5fc2"],
    ["#fff0d4", "#8a5a00"],
    ["#eee9fd", "#6b3fd4"],
    ["#fde8e7", "#c0353a"],
    ["#e1f2ef", "#17766a"],
  ];

  function umTint(seed) {
    let h = 0;
    for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return UM_TINTS[h % UM_TINTS.length];
  }

  function umPageLabel(key) {
    const p = (typeof PAGES !== "undefined" ? PAGES : []).find(
      (x) => x[0] === key,
    );
    return p ? p[2] : key;
  }

  function umChips(items, cls, max) {
    if (!items || !items.length)
      return '<span class="um-chip more">Tidak ada</span>';
    const shown = items.slice(0, max);
    const rest = items.length - shown.length;
    return (
      shown.map((t) => `<span class="um-chip ${cls}">${E(t)}</span>`).join("") +
      (rest > 0 ? `<span class="um-chip more">+${rest}</span>` : "")
    );
  }

  function umCardHTML(u, idx) {
    const me = CURRENT_USER && u.user === CURRENT_USER.user;
    const tint = umTint(u.user);
    const totalPages = (typeof PAGES !== "undefined" ? PAGES : []).length || 1;
    const nPages = (u.pages || []).length;
    const cover = clamp(Math.round((nPages / totalPages) * 100), 0, 100);
    const actions = me
      ? `<span style="font-size:11.5px;color:var(--mut);padding:6px 2px">Akun yang sedang Anda gunakan</span>`
      : `<button type="button" class="um-btn ${u.active ? "dan" : "ok"}" data-um="utoggle" data-id="${E(u.user)}" data-v="${u.active ? "0" : "1"}">${u.active ? "Nonaktifkan" : "Aktifkan"}</button>
         <button type="button" class="um-btn" data-um="uresetpw" data-id="${E(u.user)}">${I("lock")}Reset Sandi</button>`;
    return `<article class="um-card ${u.active ? "" : "off"}" style="--d:${Math.min(idx, 10)}">
      <div class="um-top">
        <span class="um-av" style="background:${tint[0]};color:${tint[1]}">${E(senderInitials(u.name))}<i class="um-dot ${u.active ? "on" : ""}"></i></span>
        <div class="um-id"><b>${E(u.name)}${me ? '<span class="um-me">Anda</span>' : ""}</b><small>@${E(u.user)} · ${E(u.empId)}</small></div>
        <span class="dm-tag ${u.active ? "g" : "r"}"><i class="dot"></i>${u.active ? "Aktif" : "Nonaktif"}</span>
      </div>
      <div class="um-role">${I("shield")}${E(u.role)}</div>
      <div class="um-sec"><span class="um-lbl">Modul</span><div class="um-chips">${umChips((u.pages || []).map(umPageLabel), "", 3)}</div></div>
      <div class="um-sec"><span class="um-lbl">Area</span><div class="um-chips">${umChips(u.areas || [], "a", 4)}</div></div>
      <div class="um-cover"><div class="dm-bar"><i style="width:${cover}%;background:linear-gradient(90deg,var(--gp),var(--green))"></i></div><small>${nPages}/${totalPages} modul</small></div>
      <div class="um-foot">${actions}</div>
    </article>`;
  }

  function umFiltered() {
    const q = umState.q.trim().toLowerCase();
    return (umState.users || [])
      .filter((u) => {
        if (umState.st === "ACTIVE" && !u.active) return false;
        if (umState.st === "OFF" && u.active) return false;
        if (!q) return true;
        return `${u.name} ${u.user} ${u.empId} ${u.role}`
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => {
        const am = CURRENT_USER && a.user === CURRENT_USER.user ? 0 : 1;
        const bm = CURRENT_USER && b.user === CURRENT_USER.user ? 0 : 1;
        if (am !== bm) return am - bm;
        if (a.active !== b.active) return a.active ? -1 : 1;
        return String(a.name).localeCompare(String(b.name), "id");
      });
  }

  function umListHTML() {
    const rows = umFiltered();
    if (!rows.length) {
      return `<div class="um-empty"><b>Tidak ada akun yang cocok</b>Coba ubah kata kunci pencarian atau filter status.</div>`;
    }
    return rows.map((u, i) => umCardHTML(u, i)).join("");
  }

  function umMatrixHTML() {
    const rows = umFiltered();
    const pagesAll = typeof PAGES !== "undefined" ? PAGES : [];
    const areaKeys = typeof AREAS !== "undefined" ? Object.keys(AREAS) : [];
    if (!rows.length) {
      return `<div class="um-empty"><b>Tidak ada akun yang cocok</b>Coba ubah kata kunci pencarian atau filter status.</div>`;
    }
    const th = (t) => `<th class="c"><span>${E(t)}</span></th>`;
    const cell = (on) =>
      `<td class="c"><span class="umx ${on ? "on" : ""}">${on ? "✓" : "–"}</span></td>`;
    const body = rows
      .map((u) => {
        const tint = umTint(u.user);
        return `<tr class="${u.active ? "" : "off"}">
          <td class="s"><div class="umx-id"><span class="um-av sm" style="background:${tint[0]};color:${tint[1]}">${E(senderInitials(u.name))}</span><span><b>${E(u.name)}</b><small>${E(u.role)}</small></span></div></td>
          ${pagesAll.map((p) => cell((u.pages || []).includes(p[0]))).join("")}
          ${areaKeys.map((k) => cell((u.areas || []).includes(k))).join("")}
          <td class="c"><span class="dm-tag ${u.active ? "g" : "r"}"><i class="dot"></i>${u.active ? "Aktif" : "Nonaktif"}</span></td>
        </tr>`;
      })
      .join("");
    return `<div class="umfs-matrix"><table>
      <thead>
        <tr><th class="s" rowspan="2">Akun</th><th class="g" colspan="${pagesAll.length}">Modul</th><th class="g" colspan="${areaKeys.length}">Area</th><th class="c" rowspan="2"><span>Status</span></th></tr>
        <tr>${pagesAll.map((p) => th(p[2])).join("")}${areaKeys.map((k) => th(k)).join("")}</tr>
      </thead>
      <tbody>${body}</tbody>
    </table></div>`;
  }

  function umBodyHTML() {
    return umState.view === "matrix"
      ? umMatrixHTML()
      : `<div class="umfs-grid">${umListHTML()}</div>`;
  }

  function renderUserMgmtList() {
    const box = $("umBody");
    if (box) box.innerHTML = umBodyHTML();
  }

  function umSetDrawer(open) {
    umState.create = !!open;
    $("umDrawer")?.classList.toggle("open", umState.create);
    $("umScrim")?.classList.toggle("open", umState.create);
    $("umAddBtn")?.classList.toggle("on", umState.create);
    if (umState.create) setTimeout(() => $("nuEmp")?.focus(), 380);
  }

  function closeUserMgmt() {
    const ov = $("umFs");
    if (ov) ov.remove();
    document.body.style.overflow = "";
    umState.create = false;
  }

  function umHandleClick(e) {
    const el = e.target.closest && e.target.closest("[data-um]");
    if (!el) return;
    const k = el.dataset.um;
    if (k === "close") {
      closeUserMgmt();
    } else if (k === "new") {
      umSetDrawer(!umState.create);
    } else if (k === "closedrawer") {
      umSetDrawer(false);
    } else if (k === "filt") {
      umState.st = el.dataset.v || "ALL";
      document
        .querySelectorAll('#umFs [data-um="filt"]')
        .forEach((b) => b.classList.toggle("on", b.dataset.v === umState.st));
      renderUserMgmtList();
    } else if (k === "view") {
      umState.view = el.dataset.v === "matrix" ? "matrix" : "cards";
      document
        .querySelectorAll('#umFs [data-um="view"]')
        .forEach((b) => b.classList.toggle("on", b.dataset.v === umState.view));
      renderUserMgmtList();
    } else if (k === "utoggle") {
      window
        .ptfiApiFetch(`/api/users/${encodeURIComponent(el.dataset.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ active: el.dataset.v === "1" }),
        })
        .then(() => {
          toast("Status akun diperbarui");
          openUserMgmtModal();
        })
        .catch((err) => toast(err.message));
    } else if (k === "uresetpw") {
      const pw = prompt(
        "Kata sandi baru untuk " + el.dataset.id + " (min. 8 karakter):",
      );
      if (!pw) return;
      window
        .ptfiApiFetch(`/api/users/${encodeURIComponent(el.dataset.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ password: pw }),
        })
        .then(() => toast("Kata sandi berhasil direset"))
        .catch((err) => toast(err.message));
    }
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !$("umFs")) return;
    if (umState.create) umSetDrawer(false);
    else closeUserMgmt();
  });

  async function openUserMgmtModal() {
    if (!CURRENT_USER || CURRENT_USER.user !== "mine.director") {
      toast(
        "Hanya Mine Operations Director yang dapat mengakses Manajemen Pengguna",
      );
      return;
    }
    try {
      const data = await window.ptfiApiFetch("/api/users");
      const list = data.users || [];
      umState.users = list;

      const pagesAll = typeof PAGES !== "undefined" ? PAGES : [];
      const total = list.length;
      const activeN = list.filter((u) => u.active).length;
      const offN = total - activeN;
      const fullN = list.filter(
        (u) => (u.pages || []).length >= pagesAll.length,
      ).length;

      const stats = [
        ["Total Akun", total, "b", "users"],
        ["Akun Aktif", activeN, "g", "shield"],
        ["Nonaktif", offN, "r", "lock"],
        ["Akses Penuh", fullN, "p", "scan"],
      ]
        .map(
          (s, i) =>
            `<div class="um-stat" style="--d:${i}"><span class="um-ic ${s[2]}">${I(s[3])}</span><div><b>${s[1]}</b><small>${s[0]}</small></div></div>`,
        )
        .join("");

      const seg = [
        ["ALL", "Semua", total],
        ["ACTIVE", "Aktif", activeN],
        ["OFF", "Nonaktif", offN],
      ]
        .map(
          ([k, l, n]) =>
            `<button type="button" class="${umState.st === k ? "on" : ""}" data-um="filt" data-v="${k}">${l}<em>${n}</em></button>`,
        )
        .join("");

      const tabs = [
        ["cards", "Daftar Akun"],
        ["matrix", "Matriks Akses"],
      ]
        .map(
          ([k, l]) =>
            `<button type="button" class="${umState.view === k ? "on" : ""}" data-um="view" data-v="${k}">${l}</button>`,
        )
        .join("");

      const pagePicks = pagesAll
        .map(
          (p) =>
            `<label class="um-pick"><input type="checkbox" name="nuPage" value="${E(p[0])}" ${p[0] === "production" ? "checked" : ""}/><span>${E(p[2])}</span></label>`,
        )
        .join("");
      const areaPicks = Object.keys(AREAS)
        .map(
          (k) =>
            `<label class="um-pick"><input type="checkbox" name="nuArea" value="${E(k)}" checked/><span>${E(k)}</span></label>`,
        )
        .join("");

      const open = umState.create ? "open" : "";
      const html = `
        <header class="umfs-head"><div class="umfs-hin">
          <div class="umfs-title">
            <span class="um-ic p">${I("users")}</span>
            <div><small>Administrasi · RBAC</small><h2>Manajemen Pengguna &amp; RBAC</h2></div>
          </div>
          <div class="umfs-hact">
            <button type="button" class="um-add ${open ? "on" : ""}" id="umAddBtn" data-um="new"><i>+</i>Akun Baru</button>
            <button type="button" class="umfs-x" data-um="close" aria-label="Tutup layar penuh">Tutup<kbd>Esc</kbd></button>
          </div>
        </div></header>

        <main class="umfs-main"><div class="umfs-inner">
          <div class="um-stats">${stats}</div>
          <div class="umfs-toolbar">
            <div class="um-seg umfs-tabs">${tabs}</div>
            <label class="um-search">${I("search")}<input id="umSearch" type="search" autocomplete="off" placeholder="Cari nama, username, ID, atau jabatan…" value="${E(umState.q)}" /></label>
            <div class="um-seg">${seg}</div>
          </div>
          <div id="umBody" class="umfs-body">${umBodyHTML()}</div>
        </div></main>

        <div class="umfs-scrim ${open}" id="umScrim" data-um="closedrawer"></div>
        <aside class="umfs-drawer ${open}" id="umDrawer" aria-label="Tambah akun operator">
          <form id="newUserForm" class="umfs-form">
            <div class="umfs-dh">
              <div><b>Tambah Akun Operator</b><small>Tentukan identitas, modul, dan area yang boleh diakses.</small></div>
              <button type="button" class="umfs-x ic" data-um="closedrawer" aria-label="Tutup panel">×</button>
            </div>
            <div class="umfs-db">
              <div class="um-fields">
                <label>ID Karyawan<input id="nuEmp" required placeholder="FI-240901" autocomplete="off" /></label>
                <label>Username<input id="nuUser" required placeholder="ops.malam" autocomplete="off" /></label>
                <label>Nama Lengkap<input id="nuName" required placeholder="B. Santoso" autocomplete="off" /></label>
                <label>Jabatan / Role<input id="nuRole" required value="Shift Supervisor" autocomplete="off" /></label>
                <label>Kata Sandi Awal<input id="nuPass" type="password" minlength="8" required placeholder="Min. 8 karakter" autocomplete="new-password" /></label>
              </div>
              <div class="um-perm"><span class="um-lbl">Modul yang diizinkan</span><div class="um-pickrow">${pagePicks}</div></div>
              <div class="um-perm"><span class="um-lbl">Area yang diizinkan</span><div class="um-pickrow">${areaPicks}</div></div>
            </div>
            <div class="umfs-df">
              <button type="button" class="btn l" data-um="closedrawer">Batal</button>
              <button type="submit" class="btn">Buat Akun</button>
            </div>
          </form>
        </aside>`;

      let ov = $("umFs");
      if (!ov) {
        ov = document.createElement("div");
        ov.id = "umFs";
        ov.className = "umfs enter";
        ov.setAttribute("role", "dialog");
        ov.setAttribute("aria-modal", "true");
        ov.setAttribute("aria-label", "Manajemen Pengguna & RBAC");
        ov.addEventListener("click", umHandleClick);
        document.body.appendChild(ov);
        document.body.style.overflow = "hidden";
        setTimeout(() => ov.classList.remove("enter"), 500);
      }
      const keepScroll = ov.querySelector(".umfs-main")?.scrollTop || 0;
      ov.innerHTML = html;
      const mainEl = ov.querySelector(".umfs-main");
      if (mainEl) mainEl.scrollTop = keepScroll;
    } catch (err) {
      toast(err.message || "Gagal memuat pengguna");
    }
  }

  /* ---------- Live Animated CCTV Renderer + Stream URL Config ---------- */
  camHTML = function () {
    const feeds = (window.PTFI_DOMAIN.cctvFeeds || []).filter(
      (f) => camAreaFilter === "ALL" || f.area === camAreaFilter,
    );
    const chips = ["ALL", "GBC", "DMLZ", "BGS"]
      .map(
        (k) =>
          `<button class="dm-btn ${camAreaFilter === k ? "pri" : ""}" data-a="camfilt" data-v="${k}">${k === "ALL" ? "Semua Area" : k}</button>`,
      )
      .join("");
    const cards = (
      feeds.length
        ? feeds
        : [
            {
              id: "CAM-GBC-03",
              area: "GBC",
              name: "GBC Extraction Level · CAM-03",
              spec: "1080p60 · H.265 · Telemetry Feed",
              mode: "optical",
              target: "LHD-GBC-01",
              streamUrl: "",
            },
          ]
    )
      .map(
        (f) => `<div class="cam-live-box">
          ${
            f.streamUrl
              ? `<img src="${E(f.streamUrl)}" alt="${E(f.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='block'" /><canvas class="pt-cam-cv" data-cam="${E(f.id)}" data-mode="${E(f.mode)}" data-target="${E(f.target)}" width="480" height="270" style="display:none"></canvas>`
              : `<canvas class="pt-cam-cv" data-cam="${E(f.id)}" data-mode="${E(f.mode)}" data-target="${E(f.target)}" width="480" height="270"></canvas>`
          }
          <div class="cam-bar">
            <span><b>${E(f.name)}</b><br><small style="opacity:.75">${E(f.spec)}</small></span>
            <span style="display:flex;gap:5px">
              <button class="dm-btn" data-a="camsnap" data-id="${E(f.id)}">Snapshot</button>
              <button class="dm-btn" data-a="camurl" data-id="${E(f.id)}">Stream URL</button>
            </span>
          </div>
        </div>`,
      )
      .join("");
    setTimeout(startCamLoop, 40);
    return `<div class="cam-ctl">${chips}<span style="margin-left:auto;font-size:12px;color:var(--mut)">Feed telemetri real-time & dukungan RTSP/MJPEG proxy</span></div><div class="cams">${cards}</div>`;
  };

  function startCamLoop() {
    clearInterval(camAnimTimer);
    let t = 0;
    const draw = () => {
      const cvs = document.querySelectorAll("canvas.pt-cam-cv");
      if (!cvs.length) {
        clearInterval(camAnimTimer);
        return;
      }
      t += 0.12;
      cvs.forEach((cv, idx) => {
        if (cv.style.display === "none") return;
        const ctx2 = cv.getContext("2d");
        const W = cv.width,
          H = cv.height;
        const mode = cv.dataset.mode || "optical";
        ctx2.fillStyle = mode === "thermal" ? "#1c0e24" : "#0e1411";
        ctx2.fillRect(0, 0, W, H);
        // Tunnel perspective ribs
        ctx2.strokeStyle =
          mode === "thermal"
            ? "rgba(255,140,60,0.28)"
            : "rgba(120,180,140,0.22)";
        ctx2.lineWidth = 1.5;
        for (let r = 0; r < 6; r++) {
          const inset = 22 + r * 30;
          ctx2.strokeRect(inset, inset * 0.55, W - inset * 2, H - inset * 1.1);
        }
        // Moving haulage vehicle / beacon
        const mx = 150 + Math.sin(t + idx * 1.3) * 75;
        const my = 155 + Math.cos(t * 0.7 + idx) * 8;
        ctx2.fillStyle =
          mode === "thermal" ? "rgba(255,95,40,0.75)" : "rgba(251,176,59,0.22)";
        ctx2.beginPath();
        ctx2.ellipse(mx + 38, my + 16, 65, 22, 0, 0, Math.PI * 2);
        ctx2.fill();
        ctx2.fillStyle = mode === "thermal" ? "#ffd042" : "#fbb03b";
        ctx2.fillRect(mx, my, 76, 30);
        // Bounding detection box
        ctx2.strokeStyle = mode === "wetmuck" ? "#5ccbfa" : "#43a047";
        ctx2.lineWidth = 2;
        ctx2.strokeRect(mx - 6, my - 6, 88, 42);
        ctx2.font = "11px monospace";
        ctx2.fillStyle = "#43a047";
        ctx2.fillText(`${cv.dataset.target} · TRACKING`, mx - 4, my - 10);
        // HUD overlay
        ctx2.fillStyle = "rgba(255,255,255,0.88)";
        ctx2.fillText(
          `● LIVE  ${cv.dataset.cam}  ${new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" })} WIB`,
          12,
          20,
        );
        if (mode === "wetmuck") {
          ctx2.fillStyle = "#5ccbfa";
          ctx2.fillText("MOISTURE SENSOR: 18.4% · MINEGEM REMOTE", 12, H - 12);
        }
      });
    };
    draw();
    camAnimTimer = setInterval(draw, 120);
  }

  /* ---------- Hook `act()` and Form Submissions ---------- */
  const _actPrev = act;
  act = function (a, d, e) {
    if (S.menu === "hrmore" && a !== "menu") {
      S.menu = null;
      renderTop();
    }
    if (a === "sound") {
      sirenEnabled = !sirenEnabled;
      SV(SOUND_KEY, sirenEnabled);
      if (sirenEnabled) playCritChime();
      toast(
        sirenEnabled
          ? "Sirene alarm kritis diaktifkan"
          : "Sirene alarm dibisukan",
      );
      renderTop();
      return;
    }
    if (a === "rocfilt") {
      rocFilter.prio = d.v || "ALL";
      updateRocFeedInPlace();
      return;
    }
    if (a === "rocarea") {
      rocDraft.area = d.v || "ALL";
      const inp = $("bcArea");
      if (inp) inp.value = rocDraft.area;
      document
        .querySelectorAll('[data-a="rocarea"]')
        .forEach((b) =>
          b.classList.toggle("on", b.dataset.v === rocDraft.area),
        );
      return;
    }
    if (a === "rocprio") {
      rocDraft.prio = d.v || "info";
      const inp = $("bcPrio");
      if (inp) inp.value = rocDraft.prio;
      document
        .querySelectorAll('[data-a="rocprio"]')
        .forEach((b) =>
          b.classList.toggle("on", b.dataset.v === rocDraft.prio),
        );
      return;
    }
    if (a === "roctpl") {
      const tpl = ROC_TEMPLATES[+d.id];
      if (tpl) {
        rocDraft.area = tpl.area;
        rocDraft.prio = tpl.prio;
        rocDraft.msg = tpl.text;
        const ai = $("bcArea");
        const pi = $("bcPrio");
        const mi = $("bcMsg");
        const cnt = $("bcCount");
        if (ai) ai.value = tpl.area;
        if (pi) pi.value = tpl.prio;
        if (mi) {
          mi.value = tpl.text;
          mi.focus();
        }
        if (cnt) cnt.textContent = `${tpl.text.length}/320`;
        document
          .querySelectorAll('[data-a="rocarea"]')
          .forEach((b) => b.classList.toggle("on", b.dataset.v === tpl.area));
        document
          .querySelectorAll('[data-a="rocprio"]')
          .forEach((b) => b.classList.toggle("on", b.dataset.v === tpl.prio));
      }
      return;
    }
    if (a === "roccopy") {
      const msgs = (window.PTFI_DOMAIN.broadcasts || []).filter(
        (m) =>
          (rocFilter.prio === "ALL" || m.priority === rocFilter.prio) &&
          (rocFilter.area === "ALL" || m.area === rocFilter.area),
      );
      const item = msgs[+d.id];
      if (item) {
        try {
          navigator.clipboard.writeText(
            `[${item.area}] ${item.sender}: ${item.message}`,
          );
        } catch {}
        toast("Instruksi siaran disalin");
      }
      return;
    }
    if (a === "rocreply") {
      rocDraft.area = d.v || "ALL";
      const ai = $("bcArea");
      if (ai) ai.value = rocDraft.area;
      document
        .querySelectorAll('[data-a="rocarea"]')
        .forEach((b) =>
          b.classList.toggle("on", b.dataset.v === rocDraft.area),
        );
      $("bcMsg")?.focus();
      toast(
        `Target balasan diset ke ${rocDraft.area === "ALL" ? "Semua Area" : rocDraft.area}`,
      );
      return;
    }
    if (a === "lockscreen") {
      S.menu = null;
      S.modal = null;
      renderModal();
      showLockOverlay();
      return;
    }
    if (a === "broadcast") {
      openBroadcastModal();
      return;
    }
    if (a === "opshub") {
      S.menu = null;
      openOpsHubModal();
      return;
    }
    if (a === "hubtab") {
      hubTab = d.v || "telemetry";
      updateHubInPlace();
      return;
    }
    if (a === "copykey") {
      if (hubCache.apiKey) {
        navigator.clipboard?.writeText(hubCache.apiKey).catch(() => {});
        toast("API Key telemetri disalin");
      }
      return;
    }
    if (a === "rotkey") {
      window
        .ptfiApiFetch("/api/telemetry/key/rotate", { method: "POST" })
        .then((r) => {
          hubCache.apiKey = r.apiKey || "";
          toast("API Key telemetri berhasil dirotasi");
          updateHubInPlace();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "hubtestnotify") {
      window
        .ptfiApiFetch("/api/notifications/test", { method: "POST" })
        .then((r) => {
          hubCache.deliveries = r.deliveries || [];
          toast("Notifikasi uji dikirim");
          updateHubInPlace();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "handovercsv") {
      const areaVal = $("hoArea")?.value || S.area || "ALL";
      const url = `/api/reports/handover.csv?area=${encodeURIComponent(areaVal)}&day=${S.day}&shift=${S.shift}`;
      window.open(url, "_blank", "noopener");
      toast(`Mengunduh laporan handover (${areaVal})`);
      return;
    }
    if (a === "hubbackup") {
      window
        .ptfiApiFetch("/api/backups", { method: "POST" })
        .then((r) => {
          hubCache.backups = r.backups || [];
          toast(`Snapshot SQLite dibuat: ${r.backup?.filename || ""}`);
          updateHubInPlace();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "hubsync") {
      flushOfflineQueue()
        .then(() => {
          toast("Sinkronisasi antrean offline selesai");
          updateHubInPlace();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "hubclearq") {
      SV(QUEUE_KEY, []);
      toast("Antrean offline dibersihkan");
      updateHubInPlace();
      renderTop();
      return;
    }
    if (a === "attdel") {
      window
        .ptfiApiFetch(`/api/attachments/${encodeURIComponent(d.id)}`, {
          method: "DELETE",
        })
        .then(async () => {
          await refreshHubData();
          toast("Lampiran dihapus");
          updateHubInPlace();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "chgpass") {
      openChangePassModal();
      return;
    }
    if (a === "regbio") {
      registerServerPasskey();
      return;
    }
    if (a === "usermgmt") {
      umState.q = "";
      umState.st = "ALL";
      umState.view = "cards";
      umState.create = false;
      S.menu = null;
      S.modal = null;
      renderModal();
      openUserMgmtModal();
      return;
    }
    if (a === "millport") {
      openMillPortModal();
      return;
    }
    if (a === "wo") {
      openWorkOrdersModal(d.id || "");
      return;
    }
    if (a === "newinc") {
      openNewIncidentModal();
      return;
    }
    if (a === "newblast") {
      openNewBlastModal();
      return;
    }
    if (a === "uact" && d.v === "assign") {
      openBlockAssignModal(d.id);
      return;
    }
    if (a === "uact" && d.v === "route") {
      openRoutePickerModal(d.id);
      return;
    }
    if (a === "pickblk") {
      const reason = ($("assignReason")?.value || "").trim();
      if (!reason) {
        toast("Alasan pengalihan wajib diisi untuk audit");
        return;
      }
      const prev =
        S.assign[d.id] || fleet().find((u) => u.id === d.id)?.blk || "-";
      S.assign[d.id] = d.v;
      saveOpsState();
      S.modal = null;
      sendOpAction({
        kind: "assign",
        area: S.area,
        id: d.id,
        prev,
        value: d.v,
        reason,
      }).catch((err) => toast(err.message));
      toast(`${d.id} dialihkan ke blok ${d.v}`);
      renderAll();
      return;
    }
    if (a === "pickroute") {
      const reason = (
        $("routeReason")?.value || "Penyesuaian rute dispatch"
      ).trim();
      S.routeAlt = S.routeAlt || {};
      if (d.v) S.routeAlt[d.id] = d.v;
      else delete S.routeAlt[d.id];
      SV("ptfi_route_v1", S.routeAlt);
      S.modal = null;
      sendOpAction({
        kind: "route",
        area: S.area,
        id: d.id,
        value: d.v || false,
        reason,
      }).catch((err) => toast(err.message));
      toast(`Rute ${d.id} diperbarui`);
      renderAll();
      return;
    }
    if (a === "camfilt") {
      camAreaFilter = d.v;
      S.modal = null;
      openModal("cctv", "Remote Operations & CCTV", camHTML());
      return;
    }
    if (a === "camsnap") {
      const cv = document.querySelector(`canvas.pt-cam-cv[data-cam="${d.id}"]`);
      if (cv) {
        const link = document.createElement("a");
        link.href = cv.toDataURL("image/png");
        link.download = `${d.id}-${Date.now()}.png`;
        link.click();
        toast("Snapshot " + d.id + " diunduh");
      }
      return;
    }
    if (a === "camurl") {
      const cur =
        (window.PTFI_DOMAIN.cctvFeeds.find((f) => f.id === d.id) || {})
          .streamUrl || "";
      const url = prompt(
        "Masukkan URL stream MJPEG/HLS/Image (kosongkan untuk feed telemetri):",
        cur,
      );
      if (url === null) return;
      window
        .ptfiApiFetch("/api/cctv/config", {
          method: "POST",
          body: JSON.stringify({ camId: d.id, streamUrl: url }),
        })
        .then((res) => {
          window.PTFI_DOMAIN.cctvFeeds = res.feeds || [];
          S.modal = null;
          openModal("cctv", "Remote Operations & CCTV", camHTML());
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "pstat") {
      window
        .ptfiApiFetch(`/api/personnel/${encodeURIComponent(d.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ status: d.v }),
        })
        .then((res) => {
          window.PTFI_DOMAIN.personnel = res.personnel || [];
          toast("Status personel diperbarui");
          renderRight();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "wost") {
      window
        .ptfiApiFetch(`/api/work-orders/${encodeURIComponent(d.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ status: d.v }),
        })
        .then((res) => {
          window.PTFI_DOMAIN.workOrders = res.workOrders || [];
          if (res.ops) applyServerOps(res.ops);
          toast("Work Order diperbarui");
          openWorkOrdersModal();
          renderAll();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "blastnext") {
      window
        .ptfiApiFetch(`/api/blasts/${encodeURIComponent(d.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ status: d.v }),
        })
        .then((res) => {
          window.PTFI_DOMAIN.blasts = res.blasts || [];
          toast("Status peledakan → " + d.v);
          renderRight();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "incclose") {
      window
        .ptfiApiFetch(`/api/incidents/${encodeURIComponent(d.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "closed" }),
        })
        .then((res) => {
          window.PTFI_DOMAIN.incidents = res.incidents || [];
          toast("Insiden ditutup");
          renderRight();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "utoggle") {
      window
        .ptfiApiFetch(`/api/users/${encodeURIComponent(d.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ active: d.v === "1" }),
        })
        .then(() => {
          toast("Status akun diperbarui");
          openUserMgmtModal();
        })
        .catch((err) => toast(err.message));
      return;
    }
    if (a === "uresetpw") {
      const pw = prompt(
        "Kata sandi baru untuk " + d.id + " (min. 8 karakter):",
      );
      if (!pw) return;
      window
        .ptfiApiFetch(`/api/users/${encodeURIComponent(d.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ password: pw }),
        })
        .then(() => toast("Kata sandi berhasil direset"))
        .catch((err) => toast(err.message));
      return;
    }

    // Intercept server sync for existing core actions
    const beforeFlags = JSON.stringify(S.flags);
    const beforeUnitSt = JSON.stringify(S.unitSt);
    const beforeLocked = JSON.stringify(S.locked);
    const beforeMute = JSON.stringify(S.mute);

    _actPrev(a, d, e);

    if (a === "setflag" && JSON.stringify(S.flags) !== beforeFlags) {
      sendOpAction({
        kind: "setflag",
        area: S.area,
        id: d.id,
        value: d.v,
        timeStr: hh(S.t),
      }).catch(() => {});
    } else if (a === "unitst" && JSON.stringify(S.unitSt) !== beforeUnitSt) {
      sendOpAction({
        kind: "unitst",
        area: S.area,
        id: d.id,
        value: d.v,
        timeStr: hh(S.t),
      }).catch(() => {});
    } else if (
      a === "uact" &&
      d.v === "lock" &&
      JSON.stringify(S.locked) !== beforeLocked
    ) {
      sendOpAction({
        kind: "lock",
        area: S.area,
        id: d.id,
        value: Boolean(S.locked[d.id]),
      }).catch(() => {});
    } else if (
      a === "uact" &&
      (d.v === "flag" || d.v === "reset") &&
      JSON.stringify(S.unitSt) !== beforeUnitSt
    ) {
      sendOpAction({
        kind: "unitst",
        area: S.area,
        id: d.id,
        value: S.unitSt[d.id] || "",
      }).catch(() => {});
    } else if (a === "mute" && JSON.stringify(S.mute) !== beforeMute) {
      const k = S.area + d.v;
      sendOpAction({
        kind: "mute",
        area: S.area,
        key: k,
        value: Boolean(S.mute[k]),
      }).catch(() => {});
    } else if (a === "readall") {
      sendOpAction({ kind: "readall", area: S.area }).catch(() => {});
    } else if (a === "alack") {
      sendOpAction({ kind: "alarm_ack", area: S.area, id: d.id }).catch(
        () => {},
      );
    } else if (a === "resetdb") {
      sendOpAction({ kind: "resetdb", area: S.area }).catch(() => {});
    }
  };

  /* ---------- Global Form & Filter Listeners ---------- */
  document.addEventListener("input", (e) => {
    if (e.target.id === "pFiltQ") {
      personnelFilter.q = e.target.value;
      renderPersonnelRight();
      const inp = $("pFiltQ");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
    if (e.target.id === "umSearch") {
      umState.q = e.target.value;
      renderUserMgmtList();
    }
    if (e.target.id === "bcMsg") {
      rocDraft.msg = e.target.value;
      const cnt = $("bcCount");
      if (cnt) cnt.textContent = `${e.target.value.length}/320`;
    }
  });
  document.addEventListener("change", (e) => {
    if (e.target.id === "rocFiltArea") {
      rocFilter.area = e.target.value;
      updateRocFeedInPlace();
    }
    if (e.target.id === "pFiltBlk") {
      personnelFilter.blk = e.target.value;
      renderPersonnelRight();
    }
    if (e.target.id === "pFiltSt") {
      personnelFilter.st = e.target.value;
      renderPersonnelRight();
    }
    if (e.target.id === "idleMinSel") {
      SV(IDLE_MIN_KEY, +e.target.value);
      resetIdleTimer();
      toast(`Auto-lock terminal disetel ke ${e.target.value} menit`);
    }
    if (e.target.dataset && e.target.dataset.asg !== undefined) {
      sendOpAction({
        kind: "alarm_assign",
        area: S.area,
        id: e.target.dataset.asg,
        value: e.target.value,
      }).catch(() => {});
    }
    if (e.target.dataset && e.target.dataset.th) {
      sendOpAction({
        kind: "thresholds",
        area: S.area,
        key: e.target.dataset.th,
        value: +e.target.value,
      }).catch(() => {});
    }
    if (e.target.dataset && e.target.dataset.chk !== undefined) {
      setTimeout(() => {
        const key = `${S.area}:${S.day}:${S.shift}`;
        sendOpAction({
          kind: "handover",
          area: S.area,
          key,
          note: S.rnote || "",
          chk: S.rchk || {},
        }).catch(() => {});
      }, 20);
    }
  });
  let hoSaveTimer = null;
  document.addEventListener("input", (e) => {
    if (e.target.id === "rnote") {
      clearTimeout(hoSaveTimer);
      hoSaveTimer = setTimeout(() => {
        const key = `${S.area}:${S.day}:${S.shift}`;
        sendOpAction({
          kind: "handover",
          area: S.area,
          key,
          note: S.rnote || "",
          chk: S.rchk || {},
        }).catch(() => {});
      }, 600);
    }
  });
  document.addEventListener("click", (e) => {
    const aprBtn = e.target.closest && e.target.closest('[data-a="apr"]');
    if (aprBtn) {
      setTimeout(() => {
        const all = LS("ptfi_approval_v1", {});
        const key = `${S.area}:${S.day}`;
        if (all[key]) {
          sendOpAction({
            kind: "approval",
            area: S.area,
            key,
            record: all[key],
          }).catch(() => {});
        }
      }, 150);
    }
  });

  document.addEventListener("submit", async (e) => {
    const f = e.target;
    if (f.id === "woForm") {
      e.preventDefault();
      try {
        const res = await window.ptfiApiFetch("/api/work-orders", {
          method: "POST",
          body: JSON.stringify({
            unitId: $("woUnit").value,
            area: S.area,
            woType: $("woType").value,
            priority: $("woPrio").value,
            etaHours: +$("woEta").value,
            title: $("woTitle").value,
            parts: $("woParts").value,
            technician: $("woTech").value,
          }),
        });
        window.PTFI_DOMAIN.workOrders = res.workOrders || [];
        toast("Work Order dibuat: " + res.id);
        openWorkOrdersModal();
        renderAll();
      } catch (err) {
        toast(err.message);
      }
    } else if (f.id === "incForm") {
      e.preventDefault();
      try {
        const res = await window.ptfiApiFetch("/api/incidents", {
          method: "POST",
          body: JSON.stringify({
            area: S.area,
            dayNum: S.day,
            shiftType: S.shift,
            category: $("incCat").value,
            severity: $("incSev").value,
            blockId: $("incBlk").value,
            tarpLevel: +$("incTarp").value,
            title: $("incTitle").value,
            description: $("incDesc").value,
          }),
        });
        window.PTFI_DOMAIN.incidents = res.incidents || [];
        const fileEl = $("incFile");
        if (fileEl && fileEl.files && fileEl.files[0]) {
          const file = fileEl.files[0];
          const b64 = await readFileAsBase64(file);
          await window.ptfiApiFetch("/api/attachments", {
            method: "POST",
            body: JSON.stringify({
              entityType: "incident",
              entityId: res.id,
              filename: file.name,
              mimeType: file.type || "application/octet-stream",
              dataBase64: b64,
            }),
          });
        }
        S.modal = null;
        toast("Insiden dicatat: " + res.id);
        renderAll();
      } catch (err) {
        toast(err.message);
      }
    } else if (f.id === "ingestTestForm") {
      e.preventDefault();
      try {
        const sType = $("ingType").value;
        const val = Number($("ingVal").value);
        const payload = {
          sensorType: sType,
          area: $("ingArea").value,
          targetId: $("ingTarget").value,
          zone: $("ingZone").value,
          source: "hub-simulator",
        };
        if (sType === "rfid")
          payload.fatigueScore = Number.isFinite(val) ? val : 20;
        if (sType === "ecology") {
          payload.ph = Number.isFinite(val) ? val : 7.1;
          payload.tss = 22;
        }
        if (sType === "gas") payload.airflow = Number.isFinite(val) ? val : 48;
        const r = await window.ptfiApiFetch("/api/telemetry/ingest", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast("Paket diterima: " + (r.result?.summary || "OK"));
        await refreshHubData();
        updateHubInPlace();
      } catch (err) {
        toast(err.message);
      }
    } else if (f.id === "notifyCfgForm") {
      e.preventDefault();
      try {
        const payload = {
          enabled: $("ncEnabled").checked,
          webhookUrl: $("ncWebhook").value,
          telegramChatId: $("ncTgChat").value,
          minSeverity: $("ncMinSev").value,
          events: {
            fatigue: $("ncEvFat").checked,
            tarp: $("ncEvTarp").checked,
            broadcast: $("ncEvBc").checked,
            ecology: $("ncEvEco").checked,
          },
        };
        const tok = $("ncTgToken").value.trim();
        if (tok) payload.telegramBotToken = tok;
        const r = await window.ptfiApiFetch("/api/notifications/config", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        hubCache.notifyCfg = r.config;
        toast("Konfigurasi notifikasi disimpan");
        updateHubInPlace();
      } catch (err) {
        toast(err.message);
      }
    } else if (f.id === "hubAttForm") {
      e.preventDefault();
      try {
        const fEl = $("attFileInput");
        const file = fEl?.files?.[0];
        if (!file) {
          toast("Pilih file terlebih dahulu");
          return;
        }
        const b64 = await readFileAsBase64(file);
        await window.ptfiApiFetch("/api/attachments", {
          method: "POST",
          body: JSON.stringify({
            entityType: $("attEntType").value,
            entityId: $("attEntId").value,
            filename: file.name,
            mimeType: file.type || "application/octet-stream",
            dataBase64: b64,
          }),
        });
        toast("Lampiran diunggah: " + file.name);
        await refreshHubData();
        updateHubInPlace();
      } catch (err) {
        toast(err.message);
      }
    } else if (f.id === "blastForm") {
      e.preventDefault();
      try {
        const res = await window.ptfiApiFetch("/api/blasts", {
          method: "POST",
          body: JSON.stringify({
            area: S.area,
            blockId: $("blBlk").value,
            scheduledTime: $("blTime").value,
            clearanceM: +$("blRad").value,
            holes: +$("blHoles").value,
            chargeKg: +$("blKg").value,
          }),
        });
        window.PTFI_DOMAIN.blasts = res.blasts || [];
        S.modal = null;
        toast("Jadwal blasting disimpan");
        renderAll();
      } catch (err) {
        toast(err.message);
      }
    } else if (f.id === "bcForm") {
      e.preventDefault();
      try {
        const res = await window.ptfiApiFetch("/api/broadcasts", {
          method: "POST",
          body: JSON.stringify({
            area: $("bcArea").value,
            priority: $("bcPrio").value,
            message: $("bcMsg").value,
          }),
        });
        window.PTFI_DOMAIN.broadcasts = res.broadcasts || [];
        rocDraft.msg = "";
        toast("Siaran dikirim");
        openBroadcastModal();
      } catch (err) {
        toast(err.message);
      }
    } else if (f.id === "chgPassForm") {
      e.preventDefault();
      if ($("cpNew").value !== $("cpConf").value) {
        toast("Konfirmasi kata sandi tidak cocok");
        return;
      }
      try {
        await window.ptfiApiFetch("/api/auth/change-password", {
          method: "POST",
          body: JSON.stringify({
            currentPassword: $("cpCur").value,
            newPassword: $("cpNew").value,
          }),
        });
        S.modal = null;
        toast("Kata sandi berhasil diperbarui");
        renderAll();
      } catch (err) {
        toast(err.message);
      }
    } else if (f.id === "newUserForm") {
      e.preventDefault();
      const pages = [...f.querySelectorAll('input[name="nuPage"]:checked')].map(
        (x) => x.value,
      );
      const areas = [...f.querySelectorAll('input[name="nuArea"]:checked')].map(
        (x) => x.value,
      );
      if (!pages.length) {
        toast("Pilih minimal satu modul untuk akun ini");
        return;
      }
      if (!areas.length) {
        toast("Pilih minimal satu area untuk akun ini");
        return;
      }
      try {
        await window.ptfiApiFetch("/api/users", {
          method: "POST",
          body: JSON.stringify({
            empId: $("nuEmp").value,
            user: $("nuUser").value,
            name: $("nuName").value,
            role: $("nuRole").value,
            password: $("nuPass").value,
            pages,
            areas,
          }),
        });
        umState.create = false;
        toast("Akun baru ditambahkan");
        openUserMgmtModal();
      } catch (err) {
        toast(err.message);
      }
    }
  });

  if (CURRENT_USER) {
    window.ptfiOnEnter(CURRENT_USER, true);
  }
})();
