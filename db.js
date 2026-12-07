const { createClient } = require("@libsql/client");
const { HOLIDAY_SEED, HOLIDAYS } = require("./lib/holidays");

// ใช้ฐานข้อมูล Turso ตามตัวแปร TURSO_DATABASE_URL / TURSO_AUTH_TOKEN
// ถ้าไม่ตั้งค่า จะใช้ไฟล์ในเครื่อง (สำหรับทดลองในคอมเท่านั้น)
const db = createClient({
  url: process.env.TURSO_DATABASE_URL || "file:data/local.db",
  authToken: process.env.TURSO_AUTH_TOKEN,
});

async function initDb() {
  await db.batch(
    [
      "CREATE TABLE IF NOT EXISTS slots (date TEXT PRIMARY KEY, capacity INTEGER NOT NULL DEFAULT 5)",
      "CREATE TABLE IF NOT EXISTS bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, line TEXT, note TEXT, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_bookings_date ON bookings(date)",
      // เอกสาร: ใบเสนอราคา (quotation) และใบวางบิล (billing)
      `CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        number TEXT NOT NULL UNIQUE,
        issue_date TEXT NOT NULL,
        end_date TEXT,
        customer_name TEXT NOT NULL,
        customer_address TEXT,
        customer_tax_id TEXT,
        customer_phone TEXT,
        items TEXT NOT NULL,
        subtotal REAL NOT NULL,
        discount REAL NOT NULL DEFAULT 0,
        vat_percent REAL NOT NULL DEFAULT 0,
        vat_amount REAL NOT NULL DEFAULT 0,
        total REAL NOT NULL,
        notes TEXT,
        ref_number TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_documents_type ON documents(type, id)",
      "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      // คิวกงสุลที่ร้านจองให้ลูกค้า (หน้า /cq แอดมินใช้อย่างเดียว)
      // period: am = รอบเช้า 10:00-12:30, pm = รอบบ่าย 13:31-15:30
      "CREATE TABLE IF NOT EXISTS cq_slots (date TEXT NOT NULL, period TEXT NOT NULL, capacity INTEGER NOT NULL, PRIMARY KEY (date, period))",
      // names = ชื่อคำร้องรับรองกงสุล เก็บเป็น JSON ไม่เกิน 5 ชื่อ
      "CREATE TABLE IF NOT EXISTS cq_bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, period TEXT NOT NULL, name TEXT NOT NULL, idcard TEXT NOT NULL, phone TEXT, note TEXT, names TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_cq_bookings_date ON cq_bookings(date)",
      "CREATE INDEX IF NOT EXISTS idx_cq_bookings_idcard ON cq_bookings(idcard)",
      "CREATE TABLE IF NOT EXISTS holidays (date TEXT PRIMARY KEY, name TEXT NOT NULL)",
    ],
    "write"
  );
  // ใส่วันหยุดราชการชุดเริ่มต้นแค่ครั้งเดียว (ถ้าแอดมินลบวันไหนทิ้ง จะไม่กลับมาอีก)
  const seeded = await db.execute({ sql: "SELECT value FROM settings WHERE key = 'holiday_seed'", args: [] });
  if (!seeded.rows.length || seeded.rows[0].value !== HOLIDAY_SEED) {
    await db.batch(
      [
        ...HOLIDAYS.map(([date, name]) => ({ sql: "INSERT OR IGNORE INTO holidays (date, name) VALUES (?, ?)", args: [date, name] })),
        { sql: "INSERT INTO settings (key, value) VALUES ('holiday_seed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", args: [HOLIDAY_SEED] },
      ],
      "write"
    );
  }
}

module.exports = { db, initDb };
