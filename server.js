// 计算机英语词库 API + 学习进度同步
// - 词库：复用 Computer-English-Learning 的 data/content.js（同一作者的两个 PWA 共用）
// - 进度：写进 Render Postgres（免费档 30 天，到期前必须导出）

const express = require('express');
const { Pool } = require('pg');
const zlib = require('zlib');
const data = require('./data/content.js');

const app = express();
app.use(express.json({ limit: '64kb' }));

// CORS：只放行自己的静态站，避免任意网站往进度表里写数据
const ALLOW_ORIGINS = (process.env.ALLOW_ORIGINS ||
  'https://english-learning-8pzd.onrender.com,https://term-audio-tutor.onrender.com')
  .split(',').map((s) => s.trim()).filter(Boolean);

app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && (ALLOW_ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const PORT = process.env.PORT || 10000;

// ---------- 词库（内存索引，启动时建一次） ----------
const terms = [];
const categories = [];
for (const cat of data.categories || []) {
  categories.push({ id: cat.id, name: cat.name, nameCN: cat.nameCN, count: (cat.items || []).length });
  for (const item of cat.items || []) {
    terms.push({
      id: item.id,
      english: item.english,
      chinese: item.chinese,
      pronunciation: item.pronunciation || '',
      example: item.example || '',
      category: cat.id,
      categoryCN: cat.nameCN,
      _hay: `${item.english} ${item.chinese} ${item.example}`.toLowerCase(),
    });
  }
}

function search(q, limit = 20) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return terms.slice(0, limit);
  const hits = terms.filter((t) => t._hay.includes(needle));
  // 前缀命中排前面
  hits.sort((a, b) => {
    const ap = a.english.toLowerCase().startsWith(needle) ? 0 : 1;
    const bp = b.english.toLowerCase().startsWith(needle) ? 0 : 1;
    return ap - bp || a.english.localeCompare(b.english);
  });
  return hits.slice(0, limit);
}

const publicTerm = (t) => {
  const { _hay, ...rest } = t;
  return rest;
};

// ---------- 数据库 ----------
const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false },
      max: 3,
    })
  : null;

let dbReady = false;
async function initDb() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS progress (
      device_id  TEXT NOT NULL,
      app        TEXT NOT NULL DEFAULT 'english-learning',
      learned    INTEGER NOT NULL DEFAULT 0,
      total      INTEGER NOT NULL DEFAULT 0,
      streak     INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (device_id, app)
    )
  `);
  dbReady = true;
}

async function withDb(fn) {
  if (!pool || !dbReady) throw Object.assign(new Error('数据库未就绪'), { status: 503 });
  return fn();
}

// ---------- 路由 ----------
app.get('/health', async (req, res) => {
  let db = 'off';
  if (pool && dbReady) {
    try {
      await pool.query('SELECT 1');
      db = 'ok';
    } catch (e) {
      db = 'error';
    }
  }
  res.json({ ok: true, db, terms: terms.length, uptime: Math.round(process.uptime()) });
});

app.get('/api/stats', (req, res) => {
  res.json({ terms: terms.length, categories: categories.length, list: categories });
});

app.get('/api/categories', (req, res) => res.json(categories));

app.get('/api/search', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 20, 100);
  const items = search(req.query.q, limit);
  res.json({ query: req.query.q || '', count: items.length, items: items.map(publicTerm) });
});

app.get('/api/terms/:id', (req, res) => {
  const t = terms.find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'not found' });
  res.json(publicTerm(t));
});

// 进度同步：PUT 覆盖式写入（同一设备+应用只有一条）
app.post('/api/progress', async (req, res) => {
  const { device_id, app: appName = 'english-learning', learned = 0, total = 0, streak = 0 } = req.body || {};
  if (!device_id || String(device_id).length > 128) {
    return res.status(400).json({ error: 'device_id 必填（≤128 字符）' });
  }
  try {
    const row = await withDb(async () =>
      (
        await pool.query(
          `INSERT INTO progress (device_id, app, learned, total, streak, updated_at)
           VALUES ($1, $2, $3, $4, $5, now())
           ON CONFLICT (device_id, app)
           DO UPDATE SET learned = EXCLUDED.learned, total = EXCLUDED.total,
                         streak = EXCLUDED.streak, updated_at = now()
           RETURNING *`,
          [device_id, appName, learned | 0, total | 0, streak | 0],
        )
      ).rows[0],
    );
    res.json(row);
  } catch (e) {
    res.status(e.status || 500).json({ error: String(e.message || e) });
  }
});

app.get('/api/progress', async (req, res) => {
  const { device_id, app: appName = 'english-learning' } = req.query;
  if (!device_id) return res.status(400).json({ error: 'device_id 必填' });
  try {
    const row = await withDb(async () =>
      (await pool.query('SELECT * FROM progress WHERE device_id=$1 AND app=$2', [device_id, appName])).rows[0],
    );
    if (!row) return res.status(404).json({ error: 'no progress' });
    res.json(row);
  } catch (e) {
    res.status(e.status || 500).json({ error: String(e.message || e) });
  }
});

// 排行榜：证明"有状态"这件事真的成立
app.get('/api/leaderboard', async (req, res) => {
  try {
    const rows = await withDb(async () =>
      (
        await pool.query(
          `SELECT device_id, app, learned, total, streak, updated_at
           FROM progress ORDER BY learned DESC, updated_at DESC LIMIT 20`,
        )
      ).rows,
    );
    res.json({ count: rows.length, items: rows });
  } catch (e) {
    res.status(e.status || 500).json({ error: String(e.message || e) });
  }
});

// 备份导出：把整库导成 gzip JSON，由外部（本机 cron）拉走。
// 这样数据库不必对公网开放，也不需要付费 Cron Job。
app.get('/api/backup/export', async (req, res) => {
  const want = process.env.BACKUP_TOKEN;
  const got = req.get('X-Backup-Token') || req.query.token;
  if (!want) return res.status(503).json({ error: '服务端未设置 BACKUP_TOKEN，导出已禁用' });
  if (got !== want) return res.status(401).json({ error: 'token 不对' });

  try {
    const tables = (
      await withDb(async () =>
        (
          await pool.query(
            `SELECT table_name FROM information_schema.tables
             WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
          )
        ).rows,
      )
    ).map((r) => r.table_name);

    const dump = { exported_at: new Date().toISOString(), database: 'english-db', tables: {} };
    for (const t of tables) {
      // 表名来自 information_schema，不是用户输入；仍用双引号包裹防注入
      const { rows } = await pool.query(`SELECT * FROM "${t.replace(/"/g, '""')}"`);
      dump.tables[t] = rows;
    }
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(dump)));
    res.set('Content-Type', 'application/gzip');
    res.set('Content-Disposition', `attachment; filename="english-db-${Date.now()}.json.gz"`);
    res.send(gz);
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

// 首页：给前端一个能直接看的落地页 + 用法示例
const LANDING = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Computer English API</title>
<style>
 body{margin:0;background:#0d1117;color:#e6edf3;font:15px/1.6 -apple-system,"Noto Sans CJK SC",sans-serif}
 .wrap{max-width:760px;margin:0 auto;padding:40px 20px}
 h1{font-size:22px;margin:0 0 6px} .sub{color:#8b949e;margin-bottom:24px}
 code{background:#161b22;border:1px solid #21262d;border-radius:6px;padding:2px 6px;font-size:13px}
 pre{background:#161b22;border:1px solid #21262d;border-radius:10px;padding:14px;overflow:auto;font-size:13px}
 a{color:#58a6ff} .k{color:#3fb950}
</style>
<div class="wrap">
<h1>Computer English API</h1>
<div class="sub">词库检索 + 学习进度同步 · 由 Render 免费档 + Postgres 驱动</div>
<p>词条 <span class="k" id="n">…</span> 条 · 分类 <span class="k" id="c">…</span> 个</p>
<pre>GET  /api/search?q=deadlock&limit=5
GET  /api/terms/t001
GET  /api/categories
POST /api/progress   {"device_id":"my-kali","learned":42,"total":300}
GET  /api/progress?device_id=my-kali
GET  /api/leaderboard
GET  /health</pre>
<p><a href="/api/search?q=deadlock">试一下搜索 deadlock</a> · <a href="/api/leaderboard">看排行榜</a></p>
</div>
<script>
fetch('/api/stats').then(r=>r.json()).then(d=>{
  document.getElementById('n').textContent=d.terms;
  document.getElementById('c').textContent=d.categories;
}).catch(()=>{});
</script></html>`;

app.get('/', (req, res) => res.type('html').send(LANDING));

app.use((req, res) => res.status(404).json({ error: 'not found', path: req.path }));

// ---------- 启动 ----------
app.listen(PORT, '0.0.0.0', async () => {
  console.log(`[english-api] listening on 0.0.0.0:${PORT}, terms=${terms.length}`);
  if (!pool) {
    console.warn('[english-api] DATABASE_URL 未设置：只提供词库检索，进度同步返回 503');
    return;
  }
  for (let i = 1; i <= 5; i++) {
    try {
      await initDb();
      console.log('[english-api] 数据库就绪');
      return;
    } catch (e) {
      console.warn(`[english-api] 数据库连接失败（第 ${i} 次）：${e.message}`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
});
