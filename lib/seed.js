"use strict";

const { hashPassword, getKV, setKV } = require("./db");

/**
 * Compute current Jakarta (WIB, UTC+7) day number and active shift type.
 */
function jakartaNowInfo() {
  const wib = new Date(Date.now() + 7 * 36e5);
  const dayNum = Math.floor(
    Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate()) / 864e5,
  );
  const hour =
    wib.getUTCHours() + wib.getUTCMinutes() / 60 + wib.getUTCSeconds() / 3600;
  const shiftType = hour >= 6 && hour < 18 ? "day" : "night";
  // If 00:00-05:59 WIB, active night shift started the previous calendar day at 18:00
  const shiftDay = hour < 6 ? dayNum - 1 : dayNum;
  return { dayNum, shiftDay, hour, shiftType };
}

const INITIAL_USERS = [
  {
    empId: "FI-240117",
    user: "mine.director",
    pass: "Tz4#vR8mQ!2kLp",
    name: "G. Hartanto",
    role: "Mine Operations Director",
    initials: "GH",
    pages: ["production", "personnel", "safety", "ecology"],
    areas: ["GBC", "DMLZ", "BGS"],
  },
  {
    empId: "FI-240283",
    user: "ops.prod",
    pass: "Kp9$wX3nB@7dHe",
    name: "C. Wibisono",
    role: "Production Superintendent",
    initials: "CW",
    pages: ["production"],
    areas: ["GBC", "DMLZ", "BGS"],
  },
  {
    empId: "FI-240451",
    user: "hr.workforce",
    pass: "Mv6&jT2cY#5rZq",
    name: "N. Anggraeni",
    role: "HR & Workforce Lead",
    initials: "NA",
    pages: ["personnel"],
    areas: ["GBC", "DMLZ", "BGS"],
  },
  {
    empId: "FI-240569",
    user: "ug.safety",
    pass: "Qd3!sL8xN$4gWb",
    name: "I. Firmansyah",
    role: "Underground Safety Officer",
    initials: "IF",
    pages: ["safety"],
    areas: ["GBC", "DMLZ", "BGS"],
  },
  {
    empId: "FI-240736",
    user: "env.tailings",
    pass: "Hf8@rB5kV#1tXm",
    name: "L. Puspitasari",
    role: "Environmental & Tailings Lead",
    initials: "LP",
    pages: ["ecology"],
    areas: ["GBC", "DMLZ", "BGS"],
  },
];

const AREA_BASELINES = {
  GBC: {
    safetyMetrics: [
      { airflow: 1765, req: 1800, gas: 1, seismic: 2 },
      { airflow: 892, req: 900, gas: 0, seismic: 1 },
      { airflow: 2580, req: 2600, gas: 0, seismic: 0 },
      { airflow: 695, req: 700, gas: 0, seismic: 0 },
    ],
    ecologyMetrics: [
      { val: 384, cap: 480, ph: 7.4, tss: 24 },
      { val: 92, cap: 120, ph: 6.7, tss: 31 },
      { val: 268, cap: 350, ph: 7.2, tss: 18 },
      { val: 214, cap: 260, ph: 7.5, tss: 16 },
    ],
    millMetrics: {
      sagThroughputTph: 3120,
      ballThroughputTph: 3045,
      cuRecoveryPct: 89.4,
      auRecoveryPct: 81.2,
      agRecoveryPct: 76.5,
      concGradeCuPct: 27.8,
      concMoisturePct: 8.6,
      slurryDensityPct: 64.2,
    },
    portsiteMetrics: {
      stockpileDmt: 42850,
      pipelinePressureBar: 68.4,
      dewateringRateTph: 145,
      vesselName: "MV Grasberg Spirit",
      vesselProgressPct: 68,
      vesselEta: "22:30 WIB",
    },
    refugeChambers: [
      {
        id: "RC-GBC-01",
        loc: "PB1S North",
        cap: 24,
        occ: 0,
        o2: 20.9,
        co2: 0.04,
        status: "READY",
      },
      {
        id: "RC-GBC-02",
        loc: "PB1S South",
        cap: 24,
        occ: 0,
        o2: 20.8,
        co2: 0.05,
        status: "READY",
      },
    ],
    flags: { BB: "wet", DA: "restr" },
  },
  DMLZ: {
    safetyMetrics: [
      { airflow: 968, req: 980, gas: 1, seismic: 2 },
      { airflow: 512, req: 520, gas: 0, seismic: 1 },
      { airflow: 1410, req: 1420, gas: 0, seismic: 0 },
      { airflow: 398, req: 400, gas: 0, seismic: 0 },
    ],
    ecologyMetrics: [
      { val: 218, cap: 280, ph: 7.3, tss: 26 },
      { val: 64, cap: 85, ph: 6.5, tss: 34 },
      { val: 162, cap: 210, ph: 7.1, tss: 19 },
      { val: 128, cap: 165, ph: 7.4, tss: 17 },
    ],
    millMetrics: {
      sagThroughputTph: 1680,
      ballThroughputTph: 1640,
      cuRecoveryPct: 90.1,
      auRecoveryPct: 82.6,
      agRecoveryPct: 78.0,
      concGradeCuPct: 28.4,
      concMoisturePct: 8.4,
      slurryDensityPct: 63.8,
    },
    portsiteMetrics: {
      stockpileDmt: 26410,
      pipelinePressureBar: 66.9,
      dewateringRateTph: 98,
      vesselName: "MV Amamapare Carrier",
      vesselProgressPct: 42,
      vesselEta: "Besok 09:00 WIB",
    },
    refugeChambers: [
      {
        id: "RC-DMLZ-01",
        loc: "PB2 East",
        cap: 20,
        occ: 0,
        o2: 20.9,
        co2: 0.04,
        status: "READY",
      },
      {
        id: "RC-DMLZ-02",
        loc: "PB2 West",
        cap: 20,
        occ: 0,
        o2: 20.8,
        co2: 0.05,
        status: "READY",
      },
    ],
    flags: { AD: "wet" },
  },
  BGS: {
    safetyMetrics: [
      { airflow: 142, req: 145, gas: 0, seismic: 1 },
      { airflow: 94, req: 95, gas: 0, seismic: 0 },
      { airflow: 178, req: 180, gas: 0, seismic: 0 },
      { airflow: 74, req: 75, gas: 0, seismic: 0 },
    ],
    ecologyMetrics: [
      { val: 96, cap: 165, ph: 7.5, tss: 18 },
      { val: 38, cap: 60, ph: 6.9, tss: 22 },
      { val: 112, cap: 145, ph: 7.4, tss: 15 },
      { val: 88, cap: 115, ph: 7.6, tss: 14 },
    ],
    millMetrics: {
      sagThroughputTph: 315,
      ballThroughputTph: 308,
      cuRecoveryPct: 91.8,
      auRecoveryPct: 84.5,
      agRecoveryPct: 83.1,
      concGradeCuPct: 29.2,
      concMoisturePct: 8.2,
      slurryDensityPct: 62.5,
    },
    portsiteMetrics: {
      stockpileDmt: 8920,
      pipelinePressureBar: 64.1,
      dewateringRateTph: 48,
      vesselName: "MV Mimika Bulk",
      vesselProgressPct: 85,
      vesselEta: "16:45 WIB",
    },
    refugeChambers: [
      {
        id: "RC-BG-01",
        loc: "Stope Zone 1",
        cap: 16,
        occ: 0,
        o2: 20.9,
        co2: 0.03,
        status: "READY",
      },
    ],
    flags: {},
  },
};

const SUPERVISORS_DAY = [
  "Ir. Hendra Wijaya (Badge #88412)",
  "Rizky Pratama, S.T. (Badge #89104)",
  "Bagus Setiawan, S.T. (Badge #87930)",
];
const SUPERVISORS_NIGHT = [
  "Darmawan Putra, S.T. (Badge #88705)",
  "Arief Nugroho, S.T. (Badge #89421)",
  "Yohanes Wonda, S.T. (Badge #88119)",
];

const INITIAL_PERSONNEL = [
  {
    emp_id: "FI-30112",
    name: "Y. Kogoya",
    role: "LHD Operator",
    area: "GBC",
    block_id: "BA",
    level_idx: 0,
    rfid_tag: "RFID-4410",
    rfid_zone: "GBC · Drawpoint BA",
    kimper_valid: "2027-08-15",
    fatigue_score: 14,
    status: "on-site",
  },
  {
    emp_id: "FI-30118",
    name: "M. Tabuni",
    role: "LHD Operator",
    area: "GBC",
    block_id: "BA",
    level_idx: 0,
    rfid_tag: "RFID-4412",
    rfid_zone: "GBC · Drawpoint BA",
    kimper_valid: "2027-05-20",
    fatigue_score: 19,
    status: "on-site",
  },
  {
    emp_id: "FI-30124",
    name: "A. Wanimbo",
    role: "MineGem Specialist",
    area: "GBC",
    block_id: "BB",
    level_idx: 0,
    rfid_tag: "RFID-4429",
    rfid_zone: "ROC Console #01",
    kimper_valid: "2027-11-02",
    fatigue_score: 11,
    status: "on-site",
  },
  {
    emp_id: "FI-30135",
    name: "F. Rahayaan",
    role: "LHD Operator",
    area: "GBC",
    block_id: "AC",
    level_idx: 0,
    rfid_tag: "RFID-4435",
    rfid_zone: "GBC · Panel AC",
    kimper_valid: "2027-03-10",
    fatigue_score: 28,
    status: "on-site",
  },
  {
    emp_id: "FI-30141",
    name: "D. Numfor",
    role: "LHD Operator",
    area: "GBC",
    block_id: "AD",
    level_idx: 0,
    rfid_tag: "RFID-4440",
    rfid_zone: "GBC · Panel AD",
    kimper_valid: "2027-09-18",
    fatigue_score: 22,
    status: "on-site",
  },
  {
    emp_id: "FI-30159",
    name: "R. Kaisiepo",
    role: "AD60 Haul Truck",
    area: "GBC",
    block_id: "BA",
    level_idx: 1,
    rfid_tag: "RFID-4461",
    rfid_zone: "GBC · Haulage North",
    kimper_valid: "2027-06-30",
    fatigue_score: 31,
    status: "on-site",
  },
  {
    emp_id: "FI-30166",
    name: "S. Rumkorem",
    role: "AD60 Haul Truck",
    area: "GBC",
    block_id: "AD",
    level_idx: 1,
    rfid_tag: "RFID-4470",
    rfid_zone: "GBC · Crusher #2",
    kimper_valid: "2027-04-12",
    fatigue_score: 68,
    status: "fatigue-alert",
  },
  {
    emp_id: "FI-30172",
    name: "H. Pattinama",
    role: "AD60 Haul Truck",
    area: "GBC",
    block_id: "CB",
    level_idx: 1,
    rfid_tag: "RFID-4478",
    rfid_zone: "GBC · Panel CB",
    kimper_valid: "2027-10-05",
    fatigue_score: 17,
    status: "on-site",
  },
  {
    emp_id: "FI-30188",
    name: "K. Magai",
    role: "Geotech Inspector",
    area: "GBC",
    block_id: "DA",
    level_idx: 0,
    rfid_tag: "RFID-4490",
    rfid_zone: "GBC · Extensometer Bay",
    kimper_valid: "2027-12-01",
    fatigue_score: 12,
    status: "on-site",
  },
  {
    emp_id: "FI-30195",
    name: "T. Mote",
    role: "Mill Control Tech",
    area: "GBC",
    block_id: "BA",
    level_idx: 2,
    rfid_tag: "RFID-4501",
    rfid_zone: "Mill · Mile 74 SAG",
    kimper_valid: "2027-07-22",
    fatigue_score: 9,
    status: "on-site",
  },
  {
    emp_id: "FI-30203",
    name: "E. Pigai",
    role: "Portsite Loader",
    area: "GBC",
    block_id: "CB",
    level_idx: 3,
    rfid_tag: "RFID-4510",
    rfid_zone: "Amamapare Berth 1",
    kimper_valid: "2027-08-30",
    fatigue_score: 15,
    status: "on-site",
  },

  {
    emp_id: "FI-31102",
    name: "J. Mandowen",
    role: "LHD Operator",
    area: "DMLZ",
    block_id: "BA",
    level_idx: 0,
    rfid_tag: "RFID-5102",
    rfid_zone: "DMLZ · Drawbell BA",
    kimper_valid: "2027-07-14",
    fatigue_score: 16,
    status: "on-site",
  },
  {
    emp_id: "FI-31114",
    name: "P. Yoku",
    role: "LHD Operator",
    area: "DMLZ",
    block_id: "BB",
    level_idx: 0,
    rfid_tag: "RFID-5114",
    rfid_zone: "DMLZ · Drawbell BB",
    kimper_valid: "2027-09-09",
    fatigue_score: 21,
    status: "on-site",
  },
  {
    emp_id: "FI-31129",
    name: "T. Wanggai",
    role: "LHD Operator",
    area: "DMLZ",
    block_id: "AC",
    level_idx: 0,
    rfid_tag: "RFID-5129",
    rfid_zone: "DMLZ · Panel AC",
    kimper_valid: "2027-02-28",
    fatigue_score: 24,
    status: "on-site",
  },
  {
    emp_id: "FI-31144",
    name: "E. Solossa",
    role: "LHD Operator",
    area: "DMLZ",
    block_id: "CB",
    level_idx: 0,
    rfid_tag: "RFID-5144",
    rfid_zone: "DMLZ · Panel CB",
    kimper_valid: "2027-10-19",
    fatigue_score: 18,
    status: "on-site",
  },
  {
    emp_id: "FI-31155",
    name: "L. Dimara",
    role: "AD60 Haul Truck",
    area: "DMLZ",
    block_id: "BA",
    level_idx: 1,
    rfid_tag: "RFID-5155",
    rfid_zone: "DMLZ · Overland Belt",
    kimper_valid: "2027-06-11",
    fatigue_score: 25,
    status: "on-site",
  },
  {
    emp_id: "FI-31168",
    name: "N. Inggamer",
    role: "AD60 Haul Truck",
    area: "DMLZ",
    block_id: "BB",
    level_idx: 1,
    rfid_tag: "RFID-5168",
    rfid_zone: "DMLZ · Haulage South",
    kimper_valid: "2027-08-03",
    fatigue_score: 64,
    status: "fatigue-alert",
  },
  {
    emp_id: "FI-31174",
    name: "K. Rumbiak",
    role: "Blast Crew Lead",
    area: "DMLZ",
    block_id: "AD",
    level_idx: 0,
    rfid_tag: "RFID-5174",
    rfid_zone: "DMLZ · Magazine Bay",
    kimper_valid: "2027-11-25",
    fatigue_score: 13,
    status: "on-site",
  },

  {
    emp_id: "FI-32104",
    name: "G. Rumayomi",
    role: "R1700G Operator",
    area: "BGS",
    block_id: "BA",
    level_idx: 0,
    rfid_tag: "RFID-6204",
    rfid_zone: "Big Gossan · Stope BA",
    kimper_valid: "2027-09-12",
    fatigue_score: 12,
    status: "on-site",
  },
  {
    emp_id: "FI-32116",
    name: "W. Sroyer",
    role: "R1700G Operator",
    area: "BGS",
    block_id: "BB",
    level_idx: 0,
    rfid_tag: "RFID-6216",
    rfid_zone: "Big Gossan · Stope BB",
    kimper_valid: "2027-05-07",
    fatigue_score: 15,
    status: "on-site",
  },
  {
    emp_id: "FI-32128",
    name: "B. Korwa",
    role: "R1700G Operator",
    area: "BGS",
    block_id: "AC",
    level_idx: 0,
    rfid_tag: "RFID-6228",
    rfid_zone: "Big Gossan · Stope AC",
    kimper_valid: "2027-08-21",
    fatigue_score: 18,
    status: "on-site",
  },
  {
    emp_id: "FI-32140",
    name: "C. Yarangga",
    role: "R1700G Operator",
    area: "BGS",
    block_id: "CB",
    level_idx: 0,
    rfid_tag: "RFID-6240",
    rfid_zone: "Big Gossan · Stope CB",
    kimper_valid: "2027-07-01",
    fatigue_score: 20,
    status: "on-site",
  },
  {
    emp_id: "FI-32152",
    name: "O. Waromi",
    role: "AD45 Truck Driver",
    area: "BGS",
    block_id: "BA",
    level_idx: 1,
    rfid_tag: "RFID-6252",
    rfid_zone: "Big Gossan · Decline",
    kimper_valid: "2027-10-14",
    fatigue_score: 16,
    status: "on-site",
  },
  {
    emp_id: "FI-32165",
    name: "V. Fonataba",
    role: "AD45 Truck Driver",
    area: "BGS",
    block_id: "BB",
    level_idx: 1,
    rfid_tag: "RFID-6265",
    rfid_zone: "Big Gossan · Crusher",
    kimper_valid: "2027-04-29",
    fatigue_score: 22,
    status: "on-site",
  },
];

/**
 * Seed initial database records if empty, and ensure 30 days x 2 shifts exist.
 * @param {import('node:sqlite').DatabaseSync} db
 */
function seedDatabase(db) {
  const now = Date.now();
  const { shiftDay } = jakartaNowInfo();

  const userCount = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
  if (userCount === 0) {
    const insUser = db.prepare(`
      INSERT INTO users (emp_id, username, password_hash, name, role, initials, pages_json, areas_json, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    for (const u of INITIAL_USERS) {
      insUser.run(
        u.empId,
        u.user,
        hashPassword(u.pass),
        u.name,
        u.role,
        u.initials,
        JSON.stringify(u.pages),
        JSON.stringify(u.areas),
        now,
        now,
      );
    }
  }

  // Ensure 30 days x 2 shifts (day + night) snapshots for all 3 areas
  const insShift = db.prepare(`
    INSERT OR IGNORE INTO shift_snapshots
      (shift_key, area, day_num, shift_type, factor, supervisor, alert_json, safety_json, ecology_json, mill_json, portsite_json, block_flags_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const factors = [1.0, 0.98, 1.02, 0.96, 1.01, 0.99, 0.97, 1.03, 0.95, 1.0];
  for (const area of ["GBC", "DMLZ", "BGS"]) {
    const base = AREA_BASELINES[area];
    for (let offset = 0; offset < 30; offset++) {
      const d = shiftDay - offset;
      for (const st of ["day", "night"]) {
        const key = `${area}:${d}:${st}`;
        const seedIdx =
          (offset * 2 + (st === "night" ? 1 : 0)) % factors.length;
        const factor = Number(
          (factors[seedIdx] * (st === "night" ? 0.97 : 1.0)).toFixed(3),
        );
        const supList = st === "day" ? SUPERVISORS_DAY : SUPERVISORS_NIGHT;
        const supervisor =
          supList[
            (offset + (area === "DMLZ" ? 1 : area === "BGS" ? 2 : 0)) %
              supList.length
          ];

        let alert = null;
        if (offset === 0 && st === "day" && area === "GBC") {
          alert = {
            start: 0.24,
            end: 0.315,
            block: "BB",
            title: "Peringatan Wet Muck & Mikroseismik — Drawpoint BB",
            desc: "Sensor kelembapan dan tekanan pori drawpoint BB mencatat saturasi air 18,4% disertai 2 kejadian mikroseismik lokal (Mw 0,8).",
          };
        } else if (offset === 0 && st === "night") {
          alert = {
            start: 0.35,
            end: 0.44,
            block: area === "DMLZ" ? "AD" : "BB",
            title: `Pemantauan Shift Malam — ${area}`,
            desc: "Kalibrasi kipas ventilasi sekunder & pemeriksaan drawpoint otomatis MineGem.",
          };
        } else if (offset === 1) {
          alert = {
            start: 0.42,
            end: 0.495,
            block: "AD",
            title: "Penyesuaian Aliran Udara Booster Fan — Panel AD",
            desc: "Kalibrasi damper saluran sekunder AD kembali normal dalam 45 menit.",
          };
        } else if (offset === 3) {
          alert = {
            start: 0.61,
            end: 0.685,
            block: "CB",
            title: "Inspeksi Terjadwal Belt Conveyor #2 — Haulage Level",
            desc: "Penggantian roller idler segmen 4B selesai sesuai jadwal preventif.",
          };
        }

        const safety = base.safetyMetrics.map((m, idx) => ({
          airflow: Math.round(m.airflow * (1 + ((offset % 3) - 1) * 0.008)),
          req: m.req,
          gas: offset === 0 ? m.gas : idx === 0 && offset % 5 === 0 ? 1 : 0,
          seismic:
            offset === 0 ? m.seismic : idx === 0 && offset % 4 === 0 ? 1 : 0,
        }));
        const ecology = base.ecologyMetrics.map((m) => ({
          val: Math.round(m.val * factor),
          cap: m.cap,
          ph: Number((m.ph + ((offset % 3) - 1) * 0.05).toFixed(2)),
          tss: Math.max(10, Math.round(m.tss + ((offset % 4) - 1.5) * 2)),
        }));
        const mill = {
          ...base.millMetrics,
          sagThroughputTph: Math.round(
            base.millMetrics.sagThroughputTph * factor,
          ),
          ballThroughputTph: Math.round(
            base.millMetrics.ballThroughputTph * factor,
          ),
        };
        const portsite = {
          ...base.portsiteMetrics,
          stockpileDmt: Math.round(
            base.portsiteMetrics.stockpileDmt * (0.94 + (offset % 5) * 0.02),
          ),
        };

        insShift.run(
          key,
          area,
          d,
          st,
          factor,
          supervisor,
          alert ? JSON.stringify(alert) : null,
          JSON.stringify(safety),
          JSON.stringify(ecology),
          JSON.stringify(mill),
          JSON.stringify(portsite),
          JSON.stringify(offset === 0 ? base.flags : {}),
        );
      }
    }
  }

  // Personnel
  if (db.prepare("SELECT COUNT(*) AS c FROM personnel_roster").get().c === 0) {
    const insP = db.prepare(`
      INSERT INTO personnel_roster (emp_id, name, role, area, block_id, level_idx, rfid_tag, rfid_zone, kimper_valid, fatigue_score, status, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const p of INITIAL_PERSONNEL) {
      insP.run(
        p.emp_id,
        p.name,
        p.role,
        p.area,
        p.block_id,
        p.level_idx,
        p.rfid_tag,
        p.rfid_zone,
        p.kimper_valid,
        p.fatigue_score,
        p.status,
        now - Math.floor(Math.random() * 180000),
      );
    }
  }

  // CMMS Work Orders
  if (db.prepare("SELECT COUNT(*) AS c FROM work_orders").get().c === 0) {
    const insWo = db.prepare(`
      INSERT INTO work_orders (id, unit_id, area, priority, wo_type, title, parts, technician, eta_hours, smu_hours, status, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insWo.run(
      "WO-2026-101",
      "LHD-GBC-06",
      "GBC",
      "high",
      "PM-500",
      "Servis hidrolik boom & penggantian seal silinder",
      "Seal Kit R2900G, Oli ISO VG46",
      "Tim Mekanik UG-2",
      3.5,
      14820,
      "in_progress",
      "ops.prod",
      now - 7200000,
      now,
    );
    insWo.run(
      "WO-2026-102",
      "UGT-GBC-04",
      "GBC",
      "critical",
      "Breakdown",
      "Perbaikan sensor tekanan transmisi & modul ECM",
      "Sensor Pressure Cat 344-7391",
      "H. Siahaan",
      5.0,
      11405,
      "open",
      "ops.prod",
      now - 3600000,
      now,
    );
    insWo.run(
      "WO-2026-103",
      "LHD-DMLZ-05",
      "DMLZ",
      "medium",
      "PM-250",
      "Inspeksi rem basah & kalibrasi sistem fire suppression",
      "Filter Transmisi, Kit Ansul",
      "Tim Service Bay 3",
      2.0,
      9640,
      "in_progress",
      "ops.prod",
      now - 5400000,
      now,
    );
  }

  // Blasts
  if (db.prepare("SELECT COUNT(*) AS c FROM blasts").get().c === 0) {
    const insB = db.prepare(`
      INSERT INTO blasts (id, area, block_id, scheduled_time, clearance_m, holes, charge_kg, status, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insB.run(
      "BL-GBC-01",
      "GBC",
      "BA",
      "17:30 WIB",
      180,
      32,
      640,
      "planned",
      "ug.safety",
      now,
    );
    insB.run(
      "BL-GBC-02",
      "GBC",
      "BB",
      "05:15 WIB",
      200,
      18,
      310,
      "cleared",
      "ug.safety",
      now,
    );
    insB.run(
      "BL-DMLZ-01",
      "DMLZ",
      "AD",
      "17:45 WIB",
      180,
      26,
      520,
      "planned",
      "ug.safety",
      now,
    );
    insB.run(
      "BL-BGS-01",
      "BGS",
      "CB",
      "17:15 WIB",
      150,
      22,
      410,
      "ventilated",
      "ug.safety",
      now,
    );
  }

  // Incidents
  if (db.prepare("SELECT COUNT(*) AS c FROM incidents").get().c === 0) {
    const insInc = db.prepare(`
      INSERT INTO incidents (id, area, day_num, shift_type, category, severity, title, description, block_id, tarp_level, status, reported_by, ts)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insInc.run(
      "INC-GBC-01",
      "GBC",
      shiftDay,
      "day",
      "Geoteknik",
      "warn",
      "Saturasi Wet Muck Meningkat",
      "Pembacaan kadar air drawpoint BB 18,4%; unit dialihkan ke MineGem remote.",
      "BB",
      2,
      "open",
      "ug.safety",
      now - 3600000,
    );
    insInc.run(
      "INC-GBC-02",
      "GBC",
      shiftDay,
      "day",
      "Geoteknik",
      "crit",
      "Pembatasan Akses Zona DA",
      "Extensometer DA mendeteksi pergerakan > 4 mm/hari; akses personil ditutup.",
      "DA",
      3,
      "investigating",
      "ug.safety",
      now - 7200000,
    );
    insInc.run(
      "INC-DMLZ-01",
      "DMLZ",
      shiftDay,
      "day",
      "Lingkungan",
      "warn",
      "Penurunan pH Saluran ARD",
      "pH titik pemantauan ARD turun ke 6,5; laju dosing kapur dinaikkan 12%.",
      "AD",
      2,
      "open",
      "env.tailings",
      now - 1800000,
    );
  }

  // Broadcasts
  if (db.prepare("SELECT COUNT(*) AS c FROM broadcasts").get().c === 0) {
    db.prepare(
      `
      INSERT INTO broadcasts (ts, sender, role, area, priority, message)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
    ).run(
      now - 900000,
      "G. Hartanto",
      "Mine Operations Director",
      "ALL",
      "info",
      "Seluruh area agar memprioritaskan unit MineGem pada drawpoint basah dan menjaga rasio ventilasi > 98%.",
    );
  }

  // Default KV operational overrides
  if (!getKV(db, "ops_flags", null)) {
    setKV(db, "ops_flags", {
      GBC: { BB: "wet", DA: "restr" },
      DMLZ: { AD: "wet" },
      BGS: {},
    });
  }
  if (!getKV(db, "ops_assign", null)) setKV(db, "ops_assign", {});
  if (!getKV(db, "ops_unit_st", null)) setKV(db, "ops_unit_st", {});
  if (!getKV(db, "ops_locked", null)) setKV(db, "ops_locked", {});
  if (!getKV(db, "ops_route_alt", null)) setKV(db, "ops_route_alt", {});
  if (!getKV(db, "ops_mute", null)) setKV(db, "ops_mute", {});
  if (!getKV(db, "ops_thresholds", null)) {
    setKV(db, "ops_thresholds", {
      coW: 8,
      coC: 12,
      airW: 0.98,
      airC: 0.9,
      seis: 2,
      gasW: 1,
      gasC: 3,
      ph: 6.6,
      tss: 40,
    });
  }
  if (!getKV(db, "ops_alarms", null)) setKV(db, "ops_alarms", {});
  if (!getKV(db, "ops_handover", null)) setKV(db, "ops_handover", {});
  if (!getKV(db, "ops_approval", null)) setKV(db, "ops_approval", {});
  if (!getKV(db, "ops_sched", null)) {
    setKV(db, "ops_sched", {
      on: false,
      time: "18:05",
      fmt: "pdf",
      scope: "area",
      email: "",
    });
  }
  if (!getKV(db, "ops_notes", null)) {
    setKV(db, "ops_notes", [
      {
        t: "09:14",
        sev: "warn",
        txt: "Wet muck terdeteksi di drawpoint BB (GBC · Extraction Level) — pemuatan dialihkan ke MineGem",
        read: false,
      },
      {
        t: "08:42",
        sev: "crit",
        txt: "Zona DA (GBC) ditandai pembatasan akses geoteknik berdasarkan pembacaan extensometer",
        read: false,
      },
      {
        t: "07:15",
        sev: "ok",
        txt: "Rail dispatch GBC beroperasi penuh — 3/3 consist elektrik aktif menuju Crusher #1–#3",
        read: true,
      },
    ]);
  }
  if (!getKV(db, "ops_cctv_urls", null)) setKV(db, "ops_cctv_urls", {});
}

module.exports = {
  jakartaNowInfo,
  AREA_BASELINES,
  seedDatabase,
};
