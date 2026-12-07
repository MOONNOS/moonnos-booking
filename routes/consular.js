// คิวกงสุลที่ร้านจองให้ลูกค้า: ปฏิทิน วันหยุด รอบเช้า/บ่าย และกฎผู้ยื่น 1 คน ห่างกัน 7 วัน
const express = require("express");
const { db } = require("../db");
const auth = require("../middleware/auth");
const { today, isDate } = require("../lib/dates");

const router = express.Router();
router.use("/cq", auth);

const PERIODS = ["am", "pm"]; // am = 10:00-12:30, pm = 13:31-15:30
const COOLDOWN_DAYS = 7;
const MAX_NAMES = 5;

const addDays = (s, n) => new Date(Date.parse(s + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const str = (v, max) => String(v == null ? "" : v).trim().slice(0, max);
// เลขบัตรประชาชน (หรือพาสปอร์ต): ตัดช่องว่างและขีดออก ให้เทียบกันได้
const cleanId = (v) => String(v == null ? "" : v).toUpperCase().replace(/[\s-]/g, "");
const okId = (s) => /^[A-Z0-9]{5,20}$/.test(s);
function cleanNames(v) {
  if (!Array.isArray(v)) return null;
  const out = v.map((x) => str(x, 200)).filter(Boolean);
  return out.length > MAX_NAMES ? null : out;
}
const parseNames = (s) => {
  try {
    const a = JSON.parse(s || "[]");
    return Array.isArray(a) ? a : [];
  } catch (e) {
    return [];
  }
};
async function holidayOf(date) {
  const r = await db.execute({ sql: "SELECT name FROM holidays WHERE date = ?", args: [date] });
  return r.rows.length ? r.rows[0].name : null;
}

// ---------- ปฏิทินรายเดือน ----------
router.get("/cq/month", async (req, res, next) => {
  try {
    const ym = String(req.query.ym || "");
    if (!/^\d{4}-\d{2}$/.test(ym)) return res.status(400).json({ ok: false, error: "invalid" });
    const from = ym + "-01", to = ym + "-31";
    const [h, s] = await Promise.all([
      db.execute({ sql: "SELECT date, name FROM holidays WHERE date BETWEEN ? AND ? ORDER BY date", args: [from, to] }),
      db.execute({
        sql: `SELECT s.date, s.period, s.capacity,
                (SELECT COUNT(*) FROM cq_bookings b WHERE b.date = s.date AND b.period = s.period AND b.status = 'active') AS used
              FROM cq_slots s WHERE s.date BETWEEN ? AND ? ORDER BY s.date, s.period`,
        args: [from, to],
      }),
    ]);
    res.json({
      ok: true,
      holidays: h.rows.map((x) => ({ date: x.date, name: x.name })),
      slots: s.rows.map((x) => ({ date: x.date, period: x.period, capacity: Number(x.capacity), used: Number(x.used) })),
    });
  } catch (e) {
    next(e);
  }
});

// ---------- ค้นหาผู้ยื่นด้วยเลขบัตรหรือชื่อ ----------
// ตอบนัดทั้งหมดของคนนั้น และวันแรกที่จองได้อีก (ห่างจากทุกนัดที่ยังไม่ยกเลิกอย่างน้อย 7 วัน)
function nextFree(dates, from) {
  let d = from;
  for (let i = 0; i < 400; i++) {
    const hit = dates.find((x) => x > addDays(d, -COOLDOWN_DAYS) && x < addDays(d, COOLDOWN_DAYS));
    if (!hit) return d;
    d = addDays(hit, COOLDOWN_DAYS);
  }
  return d;
}
router.get("/cq/search", async (req, res, next) => {
  try {
    const raw = str(req.query.q, 100);
    if (raw.length < 2) return res.status(400).json({ ok: false, error: "short" });
    const id = cleanId(raw);
    const r = await db.execute({
      sql: `SELECT id, date, period, name, idcard, names, status FROM cq_bookings
            WHERE (? != '' AND idcard LIKE ?) OR name LIKE ? ORDER BY date DESC, id DESC LIMIT 100`,
      args: [id.length >= 4 ? id : "", "%" + id + "%", "%" + raw + "%"],
    });
    const t = today(), people = new Map();
    r.rows.forEach((x) => {
      if (!people.has(x.idcard)) people.set(x.idcard, { idcard: x.idcard, name: x.name, bookings: [] });
      people.get(x.idcard).bookings.push({ id: x.id, date: x.date, period: x.period, status: x.status, names: parseNames(x.names).length });
    });
    const out = [...people.values()].slice(0, 20).map((p) => {
      const active = p.bookings.filter((b) => b.status === "active").map((b) => b.date);
      // ช่วงที่จองไม่ได้ = 6 วันก่อนและหลังแต่ละนัด เริ่มนับจากวันนี้ ช่วงที่ติดกันรวมเป็นช่วงเดียว
      const blocked = [];
      active
        .filter((d) => addDays(d, COOLDOWN_DAYS - 1) >= t)
        .sort()
        .forEach((d) => {
          let from = addDays(d, 1 - COOLDOWN_DAYS);
          if (from < t) from = t;
          const to = addDays(d, COOLDOWN_DAYS - 1), last = blocked[blocked.length - 1];
          if (last && from <= addDays(last.to, 1)) last.to = to;
          else blocked.push({ from, to });
        });
      return { ...p, next_free: nextFree(active, t), blocked };
    });
    res.json({ ok: true, today: t, people: out });
  } catch (e) {
    next(e);
  }
});

// ---------- รายละเอียดวัน ----------
router.get("/cq/day", async (req, res, next) => {
  try {
    const date = String(req.query.date || "");
    if (!isDate(date)) return res.status(400).json({ ok: false, error: "invalid" });
    const [hol, s, b] = await Promise.all([
      holidayOf(date),
      db.execute({ sql: "SELECT period, capacity FROM cq_slots WHERE date = ?", args: [date] }),
      db.execute({
        sql: "SELECT id, period, name, idcard, phone, note, names, status, created_at FROM cq_bookings WHERE date = ? ORDER BY period, id",
        args: [date],
      }),
    ]);
    const slots = {};
    s.rows.forEach((x) => (slots[x.period] = Number(x.capacity)));
    res.json({
      ok: true,
      holiday: hol,
      slots,
      bookings: b.rows.map((x) => ({ ...x, names: parseNames(x.names) })),
    });
  } catch (e) {
    next(e);
  }
});

// ---------- เปิด/แก้จำนวนคิวของรอบ (0 = ปิดรอบนั้น) ----------
router.put("/cq/slots", async (req, res, next) => {
  try {
    const b = req.body || {};
    const date = String(b.date || ""), period = String(b.period || ""), cap = Number(b.capacity);
    if (!isDate(date) || !PERIODS.includes(period) || !Number.isInteger(cap) || cap < 0 || cap > 100) {
      return res.status(400).json({ ok: false, error: "invalid" });
    }
    if (cap > 0 && (await holidayOf(date))) return res.status(409).json({ ok: false, error: "holiday" });
    if (cap === 0) {
      const c = await db.execute({
        sql: "SELECT COUNT(*) AS n FROM cq_bookings WHERE date = ? AND period = ? AND status = 'active'",
        args: [date, period],
      });
      if (Number(c.rows[0].n) === 0) {
        await db.execute({ sql: "DELETE FROM cq_slots WHERE date = ? AND period = ?", args: [date, period] });
        return res.json({ ok: true });
      }
    }
    await db.execute({
      sql: "INSERT INTO cq_slots (date, period, capacity) VALUES (?, ?, ?) ON CONFLICT(date, period) DO UPDATE SET capacity = excluded.capacity",
      args: [date, period, cap],
    });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

// ---------- จองคิวให้ลูกค้า ----------
router.post("/cq/bookings", async (req, res, next) => {
  try {
    const b = req.body || {};
    const date = String(b.date || ""), period = String(b.period || "");
    const name = str(b.name, 200), idcard = cleanId(b.idcard);
    const phone = str(b.phone, 40), note = str(b.note, 500);
    const names = cleanNames(b.names || []);
    if (!isDate(date) || !PERIODS.includes(period) || !name || names === null) {
      return res.status(400).json({ ok: false, error: "invalid" });
    }
    if (!okId(idcard)) return res.status(400).json({ ok: false, error: "bad_id" });
    if (await holidayOf(date)) return res.status(409).json({ ok: false, error: "holiday" });

    const s = await db.execute({
      sql: `SELECT s.capacity,
              (SELECT COUNT(*) FROM cq_bookings b WHERE b.date = s.date AND b.period = s.period AND b.status = 'active') AS used
            FROM cq_slots s WHERE s.date = ? AND s.period = ?`,
      args: [date, period],
    });
    if (!s.rows.length || Number(s.rows[0].capacity) === 0) return res.status(409).json({ ok: false, error: "closed" });
    if (Number(s.rows[0].used) >= Number(s.rows[0].capacity)) return res.status(409).json({ ok: false, error: "full" });

    // ผู้ยื่นคนเดียวกัน (เลขบัตรเดียวกัน) ต้องมีวันนัดห่างกันอย่างน้อย 7 วัน นับจากวันนัด
    const c = await db.execute({
      sql: "SELECT date, name FROM cq_bookings WHERE idcard = ? AND status = 'active' AND date > ? AND date < ? ORDER BY date LIMIT 1",
      args: [idcard, addDays(date, -COOLDOWN_DAYS), addDays(date, COOLDOWN_DAYS)],
    });
    if (c.rows.length) {
      const other = c.rows[0].date;
      return res.status(409).json({
        ok: false,
        error: "cooldown",
        other,
        other_name: c.rows[0].name,
        after: addDays(other, COOLDOWN_DAYS),
        before: addDays(other, -COOLDOWN_DAYS),
      });
    }

    const r = await db.execute({
      sql: "INSERT INTO cq_bookings (date, period, name, idcard, phone, note, names, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      args: [date, period, name, idcard, phone || null, note || null, JSON.stringify(names), new Date().toISOString()],
    });
    res.json({ ok: true, id: Number(r.lastInsertRowid) });
  } catch (e) {
    next(e);
  }
});

// ---------- แก้ชื่อคำร้อง / เบอร์ / หมายเหตุ (เพิ่มหรือลดชื่อทีหลังได้) ----------
router.put("/cq/bookings/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id), b = req.body || {};
    if (!Number.isInteger(id)) return res.status(400).json({ ok: false, error: "invalid" });
    const sets = [], args = [];
    if (b.names !== undefined) {
      const names = cleanNames(b.names);
      if (names === null) return res.status(400).json({ ok: false, error: "too_many_names" });
      sets.push("names = ?"); args.push(JSON.stringify(names));
    }
    if (b.phone !== undefined) { sets.push("phone = ?"); args.push(str(b.phone, 40) || null); }
    if (b.note !== undefined) { sets.push("note = ?"); args.push(str(b.note, 500) || null); }
    if (!sets.length) return res.status(400).json({ ok: false, error: "invalid" });
    args.push(id);
    await db.execute({ sql: "UPDATE cq_bookings SET " + sets.join(", ") + " WHERE id = ?", args });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

router.post("/cq/bookings/:id/cancel", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ ok: false, error: "invalid" });
    await db.execute({ sql: "UPDATE cq_bookings SET status = 'cancelled' WHERE id = ?", args: [id] });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

// ---------- วันหยุด (เพิ่มวันหยุดพิเศษ / ลบ) ----------
router.post("/cq/holidays", async (req, res, next) => {
  try {
    const b = req.body || {};
    const date = String(b.date || ""), name = str(b.name, 120);
    if (!isDate(date) || !name) return res.status(400).json({ ok: false, error: "invalid" });
    const c = await db.execute({
      sql: "SELECT COUNT(*) AS n FROM cq_bookings WHERE date = ? AND status = 'active'",
      args: [date],
    });
    if (Number(c.rows[0].n) > 0) return res.status(409).json({ ok: false, error: "has_bookings" });
    await db.batch(
      [
        { sql: "INSERT INTO holidays (date, name) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET name = excluded.name", args: [date, name] },
        { sql: "DELETE FROM cq_slots WHERE date = ?", args: [date] },
      ],
      "write"
    );
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

router.delete("/cq/holidays/:date", async (req, res, next) => {
  try {
    const date = req.params.date;
    if (!isDate(date)) return res.status(400).json({ ok: false, error: "invalid" });
    await db.execute({ sql: "DELETE FROM holidays WHERE date = ?", args: [date] });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

module.exports = router;
