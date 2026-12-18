"use strict";

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT) || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, "students.db");
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";

// ---------- Form fields (text columns) ----------
const FIELDS = [
  ["session_year", "Session year"], ["shift", "Shift"],
  ["name_bn", "Name (Bangla)"], ["name_en", "Name (English)"],
  ["father_name_bn", "Father (Bangla)"], ["father_name_en", "Father (English)"],
  ["father_mobile", "Father mobile"], ["father_nid", "Father NID"],
  ["mother_name_bn", "Mother (Bangla)"], ["mother_name_en", "Mother (English)"],
  ["mother_mobile", "Mother mobile"], ["mother_nid", "Mother NID"],
  ["guardian_name", "Guardian"], ["guardian_mobile", "Guardian mobile"],
  ["pr_village_bn", "Present village (BN)"], ["pr_post_bn", "Present post (BN)"],
  ["pr_upazila_bn", "Present upazila (BN)"], ["pr_district_bn", "Present district (BN)"],
  ["pr_village_en", "Present village"], ["pr_post_en", "Present post"],
  ["pr_ps_en", "Present P.S."], ["pr_district_en", "Present district"],
  ["pm_village_bn", "Permanent village (BN)"], ["pm_post_bn", "Permanent post (BN)"],
  ["pm_upazila_bn", "Permanent upazila (BN)"], ["pm_district_bn", "Permanent district (BN)"],
  ["pm_village_en", "Permanent village"], ["pm_post_en", "Permanent post"],
  ["pm_ps_en", "Permanent P.S."], ["pm_district_en", "Permanent district"],
  ["dob", "Date of birth"],
  ["trade1", "Trade 1"], ["trade2", "Trade 2"], ["trade3", "Trade 3"], ["trade4", "Trade 4"],
  ["jsc_school", "JSC/JDC school"], ["jsc_board", "Board"], ["jsc_roll", "Board roll"],
  ["jsc_reg", "Registration no."], ["jsc_year", "Passing year"], ["jsc_gpa", "GPA"],
  ["receipt_no", "Receipt no."], ["receipt_date", "Receipt date"],
];
const NAMES = FIELDS.map(f => f[0]);

// ---------- Database ----------
// Old registrations stay in the "students" table, untouched.
// New board-form applications go in "applications".
const db = new DatabaseSync(DB_FILE);
db.exec("PRAGMA journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference TEXT UNIQUE,
  dup_key TEXT NOT NULL UNIQUE,
  declaration_accepted INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  photo TEXT, doc1 TEXT, doc2 TEXT,
  ${NAMES.map(n => `${n} TEXT NOT NULL DEFAULT ''`).join(",\n  ")}
)`);

const insertApp = db.prepare(`
INSERT INTO applications (dup_key, declaration_accepted, created_at, photo, doc1, doc2, ${NAMES.join(", ")})
VALUES (@dup_key, 1, @created_at, @photo, @doc1, @doc2, ${NAMES.map(n => "@" + n).join(", ")})`);
const setReference = db.prepare("UPDATE applications SET reference = ? WHERE id = ?");

function createApplication(row) {
  const params = { dup_key: row.dup_key, created_at: row.created_at, photo: row.photo, doc1: row.doc1, doc2: row.doc2 };
  NAMES.forEach(n => { params[n] = row[n]; });
  db.exec("BEGIN");
  try {
    const info = insertApp.run(params);
    const id = Number(info.lastInsertRowid);
    const year = new Date(row.created_at).getUTCFullYear();
    const reference = `REG-${year}-${String(id).padStart(5, "0")}`;
    setReference.run(reference, id);
    db.exec("COMMIT");
    return reference;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// ---------- Validation (mirrors the form) ----------
const MAX_IMAGE_CHARS = 4 * 1024 * 1024; // data-URL length per image
const IMAGE_RE = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const MOBILE = /^(?:\+?88)?01[3-9]\d{8}$/;
const NID = /^(\d{10}|\d{13}|\d{17})$/;
const clean = v => (typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();

function validate(body) {
  const e = {};
  const b = body && typeof body === "object" ? body : {};
  const v = {};
  NAMES.forEach(n => { v[n] = clean(b[n]); if (v[n].length > 200) e[n] = "This is too long."; });
  v.name_en = v.name_en.toUpperCase();

  [["name_bn", "Enter the applicant's name in Bangla."], ["name_en", "Enter the applicant's name in English."],
   ["father_name_bn", "Enter the father's name in Bangla."], ["mother_name_bn", "Enter the mother's name in Bangla."],
   ["dob", "Enter the date of birth."], ["trade1", "Enter the first choice of trade."],
   ["jsc_school", "Enter the JSC/JDC school name and address."]]
    .forEach(([k, msg]) => { if (!v[k]) e[k] = msg; });

  if (!["", "first", "second"].includes(v.shift)) e.shift = "Choose a shift.";
  if (v.dob && !e.dob && (!/^\d{4}-\d{2}-\d{2}$/.test(v.dob) || Number.isNaN(Date.parse(v.dob)) || v.dob > new Date().toISOString().slice(0, 10)))
    e.dob = "Enter a valid date of birth.";
  if (v.receipt_date && !/^\d{4}-\d{2}-\d{2}$/.test(v.receipt_date)) e.receipt_date = "Enter a valid date.";
  ["father_mobile", "mother_mobile", "guardian_mobile"].forEach(k => {
    if (v[k] && !MOBILE.test(v[k])) e[k] = "Enter an 11-digit mobile number, like 01712345678.";
  });
  if (!v.father_mobile && !v.mother_mobile && !v.guardian_mobile && !e.father_mobile)
    e.father_mobile = "Enter at least one mobile number (father, mother or guardian).";
  ["father_nid", "mother_nid"].forEach(k => {
    if (v[k] && !NID.test(v[k])) e[k] = "NID must be 10, 13 or 17 digits.";
  });
  if (v.session_year && !/^\d{4}$/.test(v.session_year)) e.session_year = "Enter a 4-digit year.";
  if (v.jsc_year && !/^\d{4}$/.test(v.jsc_year)) e.jsc_year = "Enter a 4-digit year.";
  if (!b.agree) e.agree = "Confirm the declaration (item 11) to continue.";

  const images = {};
  ["photo", "doc1", "doc2"].forEach(k => {
    const val = typeof b[k] === "string" ? b[k] : "";
    if (!val) { images[k] = null; return; }
    if (val.length > MAX_IMAGE_CHARS || !IMAGE_RE.test(val)) e[k] = "Upload a smaller JPG or PNG image.";
    else images[k] = val;
  });

  const phone = v.father_mobile || v.mother_mobile || v.guardian_mobile;
  v.dup_key = [v.name_en.toLowerCase(), v.dob, phone].join("|");
  return { errors: e, row: { ...v, ...images } };
}

// ---------- App ----------
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "15mb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

const submitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false,
  message: { error: "Too many submissions. Please try again later." },
});
const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 100, standardHeaders: true, legacyHeaders: false,
  message: { error: "Too many requests. Please try again later." },
});

app.post("/api/students", submitLimiter, (req, res) => {
  const { errors, row } = validate(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });

  row.created_at = new Date().toISOString();
  try {
    const reference = createApplication(row);
    return res.status(201).json({ reference, createdAt: row.created_at });
  } catch (err) {
    if (err && /constraint|UNIQUE/i.test(String(err.code) + " " + String(err.message))) {
      return res.status(409).json({ errors: { name_en: "This application was already submitted (same name, birth date and mobile)." } });
    }
    console.error("Save failed:", err);
    return res.status(500).json({ error: "Could not save the form." });
  }
});

function requireAdmin(req, res, next) {
  if (!ADMIN_TOKEN) return res.status(503).json({ error: "Admin access is disabled. Set ADMIN_TOKEN." });
  const header = req.get("authorization") || "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(ADMIN_TOKEN).digest();
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: "Unauthorized." });
  next();
}

const LIST_COLS = [["id", "ID"], ["reference", "Registration no."], ["created_at", "Submitted"], ...FIELDS];
const LIST_SQL = LIST_COLS.map(c => c[0]).join(", ");

app.get("/api/students", adminLimiter, requireAdmin, (req, res) => {
  res.json(db.prepare(`SELECT ${LIST_SQL} FROM applications ORDER BY id`).all());
});

function csvCell(value) {
  if (value === null || value === undefined) return '""';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return '"' + s.replace(/"/g, '""') + '"';
}

app.get("/api/students.csv", adminLimiter, requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT ${LIST_SQL} FROM applications ORDER BY id`).all();
  const lines = [LIST_COLS.map(c => csvCell(c[1])).join(",")]
    .concat(rows.map(r => LIST_COLS.map(c => csvCell(r[c[0]])).join(",")));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="students.csv"');
  res.send("\uFEFF" + lines.join("\r\n")); // BOM so Excel shows Bangla correctly
});

app.use(express.static(path.join(__dirname, "public")));

app.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large") return res.status(413).json({ error: "Upload is too large." });
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid request." });
  console.error(err);
  res.status(500).json({ error: "Server error." });
});

const server = app.listen(PORT, () => {
  console.log(`Student portal running at http://localhost:${PORT}`);
  if (!ADMIN_TOKEN) console.log("ADMIN_TOKEN is not set: admin endpoints are disabled.");
});

function shutdown() {
  server.close(() => { db.close(); process.exit(0); });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);