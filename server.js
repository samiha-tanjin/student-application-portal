"use strict";
// Student admission portal: Express + Postgres, runs locally and on Vercel.
// Vercel runs this file as a serverless function (it exports the app) and serves public/ from its CDN.

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const { Pool } = require("pg");

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";
const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || "";
const ON_VERCEL = !!process.env.VERCEL;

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

// ---------- Database (Postgres) ----------
const pool = DATABASE_URL
  ? new Pool({ connectionString: DATABASE_URL, max: ON_VERCEL ? 2 : 5, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000 })
  : null;
if (pool) pool.on("error", err => console.error("Idle database client error:", err.message));

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS applications (
          id BIGSERIAL PRIMARY KEY,
          reference TEXT UNIQUE,
          dup_key TEXT NOT NULL UNIQUE,
          declaration_accepted BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          ${NAMES.map(n => `${n} TEXT NOT NULL DEFAULT ''`).join(",\n          ")}
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS application_files (
          application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('photo','doc1','doc2')),
          mime TEXT NOT NULL,
          data BYTEA NOT NULL,
          PRIMARY KEY (application_id, kind)
        )`);
    })().catch(err => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

const INSERT_SQL = `INSERT INTO applications (dup_key, ${NAMES.join(", ")})
  VALUES ($1, ${NAMES.map((_, i) => "$" + (i + 2)).join(", ")}) RETURNING id, created_at`;

function decodeImage(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/.exec(dataUrl);
  return { mime: m[1], data: Buffer.from(m[2], "base64") };
}

async function createApplication(row) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const ins = await client.query(INSERT_SQL, [row.dup_key, ...NAMES.map(n => row[n])]);
    const id = ins.rows[0].id;
    const createdAt = ins.rows[0].created_at;
    const reference = `REG-${createdAt.getUTCFullYear()}-${String(id).padStart(5, "0")}`;
    await client.query("UPDATE applications SET reference = $1 WHERE id = $2", [reference, id]);
    for (const kind of ["photo", "doc1", "doc2"]) {
      if (!row[kind]) continue;
      const img = decodeImage(row[kind]);
      await client.query("INSERT INTO application_files (application_id, kind, mime, data) VALUES ($1,$2,$3,$4)", [id, kind, img.mime, img.data]);
    }
    await client.query("COMMIT");
    return { reference, createdAt: createdAt.toISOString() };
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (e) { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

// ---------- Validation (mirrors the form) ----------
const MAX_IMAGE_CHARS = 1.3 * 1024 * 1024; // data-URL length per image (Vercel rejects request bodies over 4.5 MB)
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
app.set("trust proxy", 1); // behind Vercel's proxy, so rate limits see the real visitor address
app.use(express.json({ limit: "4mb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

// Note: on Vercel each server instance keeps its own counters, so these limits are best-effort.
// Add a rate-limit rule in the Vercel Firewall for /api/students for a hard limit.
const submitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false,
  message: { error: "Too many submissions. Please try again later." },
});
const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 100, standardHeaders: true, legacyHeaders: false,
  message: { error: "Too many requests. Please try again later." },
});

// Every /api request needs the database
app.use("/api", async (req, res, next) => {
  if (!pool) return res.status(503).json({ error: "DATABASE_URL is not set on the server." });
  try { await ensureSchema(); next(); }
  catch (err) { console.error("Database unavailable:", err.message); res.status(503).json({ error: "Database unavailable." }); }
});

app.post("/api/students", submitLimiter, async (req, res) => {
  const { errors, row } = validate(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  try {
    const out = await createApplication(row);
    return res.status(201).json(out);
  } catch (err) {
    if (err && err.code === "23505") {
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

app.get("/api/students", adminLimiter, requireAdmin, async (req, res, next) => {
  try { res.json((await pool.query(`SELECT ${LIST_SQL} FROM applications ORDER BY id`)).rows); }
  catch (err) { next(err); }
});

function csvCell(value) {
  if (value === null || value === undefined) return '""';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return '"' + s.replace(/"/g, '""') + '"';
}

app.get("/api/students.csv", adminLimiter, requireAdmin, async (req, res, next) => {
  try {
    const rows = (await pool.query(`SELECT ${LIST_SQL} FROM applications ORDER BY id`)).rows;
    const lines = [LIST_COLS.map(c => csvCell(c[1])).join(",")]
      .concat(rows.map(r => LIST_COLS.map(c => csvCell(r[c[0]])).join(",")));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="students.csv"');
    res.send("\uFEFF" + lines.join("\r\n")); // BOM so Excel shows Bangla correctly
  } catch (err) { next(err); }
});

// Admin only: download a student's photo or document.  kind = photo | doc1 | doc2
app.get("/api/students/:id/files/:kind", adminLimiter, requireAdmin, async (req, res, next) => {
  const id = /^\d{1,15}$/.test(req.params.id) ? req.params.id : null;
  if (!id || !["photo", "doc1", "doc2"].includes(req.params.kind)) return res.status(404).json({ error: "Not found." });
  try {
    const r = await pool.query("SELECT mime, data FROM application_files WHERE application_id = $1 AND kind = $2", [id, req.params.kind]);
    if (!r.rows.length) return res.status(404).json({ error: "Not found." });
    res.setHeader("Content-Type", r.rows[0].mime);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(r.rows[0].data);
  } catch (err) { next(err); }
});

// On Vercel, public/ is served by the CDN (express.static is ignored there). Locally we serve it here.
if (!ON_VERCEL) app.use(express.static(path.join(__dirname, "public")));

app.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large") return res.status(413).json({ error: "Upload is too large." });
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid request." });
  console.error(err);
  res.status(500).json({ error: "Server error." });
});

if (require.main === module) {
  const server = app.listen(PORT, () => {
    console.log(`Student portal running at http://localhost:${PORT}`);
    if (!pool) console.log("DATABASE_URL is not set: the API will return 503.");
    if (!ADMIN_TOKEN) console.log("ADMIN_TOKEN is not set: admin endpoints are disabled.");
  });
  const shutdown = () => server.close(() => { (pool ? pool.end() : Promise.resolve()).then(() => process.exit(0)); });
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = app;