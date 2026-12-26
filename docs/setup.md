# 開通登入和 AI（主人做一次，約 10 分鐘）

網站本身已經上線。後端 `worker/` 部署好、金鑰放進去之後，頁面上方會自動出現 Google 登入按鈕，不用再改網頁。

**這個 repo 是公開的：金鑰和任何人的 email 都不要寫進檔案**，全部用下面的 `secret put` 放。

## 1. Claude API key

到 <https://platform.claude.com/> 開一把新的 key，專門給這個網站用，並在 Console 設每月花費上限。網頁搜尋（web search）要是開的。

## 2. 部署後端（Mac 終端機）

```bash
git clone https://github.com/AnLei1627/evidence-cutter && cd evidence-cutter/worker
npm install
npx wrangler login
npx wrangler deploy
npx wrangler secret put ANTHROPIC_API_KEY   # 貼上第 1 步的 key
npx wrangler secret put ADMIN_EMAILS        # 你自己的 Gmail：可以用，也看得到回饋
npx wrangler secret put ALLOWED_EMAILS      # 其他可以用的人，多個用逗號隔開
npx wrangler secret put ADMIN_TOKEN         # 選用：24 字以上的亂碼，給 scripts/feedback 用
```

`deploy` 印出的網址要是 `https://evidence-cutter.anlei-tutorboard.workers.dev`。不一樣的話，改 `index.html` 裡的 `const API=`。

## 3. Google 登入

沿用 TutorBoard 那組用戶端 ID，所以登入畫面上的名稱會是 TutorBoard。到 <https://console.cloud.google.com/> 的 TutorBoard 專案：

- 〔用戶端〕→「已授權的 JavaScript 來源」要有 `https://anlei1627.github.io`
- 〔目標對象〕如果還是「測試中」，把每個要登入的 Gmail 加進「測試使用者」

想要獨立的名稱，就另外建一個用戶端，再改 `worker/wrangler.jsonc` 的 `GOOGLE_CLIENT_ID` 和 `index.html` 的 `GID`。

## 之後

- **加人、移除人**：重跑 `npx wrangler secret put ALLOWED_EMAILS`，輸入完整的新名單。移除後馬上失效。
- **每人每天的次數**：`worker/wrangler.jsonc` 的 `DAILY_CALLS`（預設 60）。切一張卡通常算 2 次（切卡、找引用）。
- **看回饋**：用 `ADMIN_EMAILS` 的帳號登入 → Settings → Feedback inbox。
