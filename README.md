# english-api

计算机英语词库检索 + 学习进度同步。为 `Computer-English-Learning` 和 `web-term-audio-tutor`
两个静态 PWA 提供后端：词库搜索、跨设备学习进度、排行榜。

- 词库：复用 `Computer-English-Learning/data/content.js`（2000 条，同作者）
- 存储：Render Postgres（免费档，30 天到期）
- 部署：Render 免费 Web Service（会休眠，空闲 15 分钟）

## 接口

```
GET  /health
GET  /api/stats
GET  /api/categories
GET  /api/search?q=deadlock&limit=5
GET  /api/terms/t001
POST /api/progress   {"device_id":"my-kali","learned":42,"total":300}
GET  /api/progress?device_id=my-kali
GET  /api/leaderboard
```

## 本地跑

```bash
npm ci
PORT=10000 node server.js          # 无 DATABASE_URL 时只提供检索
DATABASE_URL=postgres://... npm start
```
