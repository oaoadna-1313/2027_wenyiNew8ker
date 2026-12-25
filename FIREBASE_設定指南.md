# 《文意新 8 課文意練功房》Firebase 學校帳號登入＋教師後台設定指南

本網站已完成 **Firebase Authentication（龍門國中 `@lmjh.tp.edu.tw` Google 帳號登入）**、**Firestore 即時雲端同步**、**做法 A 門面解鎖流程** 與 **教師監控後台** 整合。  
您只需依下列 **5 個步驟（約 3 分鐘，使用免費 Spark 方案、免綁信用卡）** 完成 Firebase Console 設定即可正式啟用！

---

## 步驟一：建立（或開啟）Firebase 專案
1. 前往 [Firebase Console](https://console.firebase.google.com/) 並登入您的 Google 帳號。
2. 點選 **「建立專案」**（或點選現有要共用的專案）：
   - 專案名稱建議填：`lmjh-wenyi8`
   - Google Analytics 可直接關閉 → 點 **「建立專案」**。

---

## 步驟二：啟用 Google 登入（Authentication）
1. 左側選單 → **建構 → Authentication** → 點 **「開始使用」**。
2. 切換到 **「Sign-in method（登入方式）」** 分頁 → 點 **「Google」**：
   - 開啟「啟用」開關
   - 選擇「專案支援電子郵件」
   - 點 **「儲存」**。
3. 切換到 **「Settings（設定）」→「Authorized domains（授權網域）」**：
   - 點 **「新增網域」**，加入您發布網站的網域（例如 `oaoadna.github.io`，**不要**加 `https://` 或路徑；本機測試可保留預設的 `localhost`）。

---

## 步驟三：建立 Cloud Firestore 資料庫並發布安全規則
1. 左側選單 → **建構 → Firestore Database** → 點 **「建立資料庫」**。
2. 資料庫位置選擇 **`asia-east1`（台灣機房，速度最快）** → 選 **「以正式版模式啟動」** → 點「建立」。
3. 建立完成後，點上方 **「規則（Rules）」** 分頁：
   - 打開本資料夾中的 [`firestore.rules`](./firestore.rules)，**全選複製裡面的全部內容**。
   - 貼上覆蓋 Firebase Console 的規則編輯區 → 點 **「發布（Publish）」**！

> 🔒 **安全規則重點**：
> - 強制限定 `@lmjh.tp.edu.tw` 且已驗證之學校 Google 帳號。
> - 預設白名單老師：`oaoadna@lmjh.tp.edu.tw`（主管理者 Admin）、`wafity@lmjh.tp.edu.tw`（協同教師）。
> - 學生只能讀寫自己的作答進度，無法偷看其他同學成績，也無法自行竄改班級／座號。
> - 採用原子交易 `seatLocks` 防撞機制，同班同一座號絕不會被兩位學生重複登記。

---

## 步驟四：取得 `firebaseConfig` 並貼入設定檔
1. 點左上角 **⚙️ 專案設定（Project settings）** → 往下滑到 **「您的應用程式（Your apps）」**。
2. 點 **`</>`（網頁圖示）** 註冊 Web App（暱稱可填 `wenyi8-web`，不需勾選 Firebase Hosting）。
3. 畫面會顯示一段 `const firebaseConfig = { ... };`，複製引號內的 6 個值，打開本資料夾的 [`data/firebase-config.js`](./data/firebase-config.js)，貼入對應欄位：

```js
firebaseConfig: {
  apiKey: "AIzaSy...",
  authDomain: "lmjh-wenyi8.firebaseapp.com",
  projectId: "lmjh-wenyi8",
  storageBucket: "lmjh-wenyi8.firebasestorage.app",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abcdef..."
}
```

---

## 步驟五：上線測試與開班流程
1. 將整個 `2027_文意新8課成品` 資料夾部署到 **GitHub Pages**（或 Firebase Hosting）。
   *(提醒：Google 登入不支援直接雙擊本機 `file://` 開啟，需透過 `https://...` 或 `http://localhost` 網址開啟。)*
2. **老師首次登入**：
   - 打開網站 → 畫面先呈現《航向偉大的國文航道》門面（做法 A）→ 點金色 **「使用龍門國中帳號登入啟航」**。
   - 以 `oaoadna@lmjh.tp.edu.tw`（主管理者）或 `wafity@lmjh.tp.edu.tw` 登入 → 自動解鎖全站並在頂部出現 **「👩‍🏫 教師後台」**。
   - 進入「教師後台 → 建立新班級」（例如 `808班`、`813班`），取得班級邀請碼並按 **「📺 教室大字投影」** 給全班看！
3. **學生入班與學習**：
   - 學生用 `@lmjh.tp.edu.tw` 登入 → 自動跳出入班視窗 → 輸入邀請碼、選擇座號（女 01～20、男 21～40）、填真實姓名 → 立即解鎖全部 39 關！
   - 每次交卷自動即時同步至 Firestore，老師在「教師後台」即可即時檢視：
     - **📊 班級闖關總覽**（KPI、座號 × 39 關熱力矩陣、點名字看歷程、一鍵複製未完成名單、匯出 CSV）
     - **🎯 班級易錯題排行**（自動彙整本班 Top 15 高頻錯題與 A/B/C/D 誤選分布，一鍵跳轉課堂投影講解）
     - **🔑 班級與邀請碼管理**（大字投影、PDF 顯示開關、闖關模式規定）
     - **👥 班級名單管理**（座號調整、姓名修正、移出班級）
     - **👑 教師白名單管理**（主管理者可隨時新增其他同科共備教師）
