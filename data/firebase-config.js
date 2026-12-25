// =========================================================
// 《文意新 8 課》文意練功房 - Firebase 正式雲端與學校登入設定檔
// =========================================================
// 【老師設定步驟（約 3 分鐘，免費 Spark 方案即可）】
// 1. 登入 Firebase Console (https://console.firebase.google.com/) 建立或開啟專案
// 2. 啟用 Authentication → Google 登入
// 3. 建立 Firestore Database（建議選 asia-east1 台灣機房），並發布 firestore.rules
// 4. 在「專案設定 → 您的應用程式 → 網頁 (</>)」複製 firebaseConfig 貼到下方
// 5. 將發布網址（例如 xxx.github.io）加到 Authentication → Settings → 授權網域
// 完整圖文說明請見同資料夾的「FIREBASE_設定指南.md」。

window.WENYI8_FIREBASE_CONFIG = {
  // 請將 Firebase Console 產生的 firebaseConfig 內容貼入下方引號中：
  firebaseConfig: {
    apiKey: "AIzaSyBcLIQlGwy8UthqRI1TOdOrGvEdTcRW6_4",
    authDomain: "lmjh-wenyi8.firebaseapp.com",
    projectId: "lmjh-wenyi8",
    storageBucket: "lmjh-wenyi8.firebasestorage.app",
    messagingSenderId: "763322350164",
    appId: "1:763322350164:web:8789ed55de59452cedcbc1"
  },

  // 限定登入之學校 Google Workspace 網域（僅限龍門國中師生）
  allowedDomain: "lmjh.tp.edu.tw",

  // 預設教師白名單（首次登入時由主管理者自動寫入 Firestore teachers 集合；之後可於教師後台自由增減）
  bootstrapTeachers: [
    {
      email: "oaoadna@lmjh.tp.edu.tw",
      name: "黃于珊老師",
      isAdmin: true
    },
    {
      email: "wafity@lmjh.tp.edu.tw",
      name: "王斐亭老師",
      isAdmin: false
    }
  ],

  // 學生每次交卷後是否自動同步至 Firestore 雲端
  autoSyncOnSubmit: true,

  // 證書圖卡頂部顯示之教學單位名稱
  orgLabel: "學思軒・航向偉大的國文航道・國中會考文意素養特訓"
};

// 保留相容別名供證書圖卡等既有模組讀取 orgLabel
window.WENYI8_CLOUD_CONFIG = {
  orgLabel: window.WENYI8_FIREBASE_CONFIG.orgLabel,
  autoSyncOnSubmit: window.WENYI8_FIREBASE_CONFIG.autoSyncOnSubmit
};
