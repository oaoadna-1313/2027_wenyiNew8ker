/* =========================================================
   《文意新 8 課》文意練功房 - Firebase Auth & Firestore 核心引擎
   功能：
   1. 龍門國中 (@lmjh.tp.edu.tw) Google 帳號登入與網域強制驗證
   2. 教師白名單自動分流（主管理者 Admin / 協同教師 / 學生）
   3. 學生邀請碼入班 ＋ 座號 (01~40) Firestore Transaction 原子防撞鎖
   4. 學生闖關進度、錯題本、歷史紀錄、班級易錯題統計即時同步
   5. 教師端班級、邀請碼、名單、白名單管理 API
   ========================================================= */
(function () {
  const CFG = () => window.WENYI8_FIREBASE_CONFIG || {};
  const ALLOWED_DOMAIN = () => String(CFG().allowedDomain || 'lmjh.tp.edu.tw').toLowerCase();

  let fbApp = null;
  let auth = null;
  let db = null;
  let initialized = false;
  let isConfigReady = false;
  let isFileProtocol = window.location.protocol === 'file:';

  // 目前登入者與身分狀態
  let currentAuthUser = null; // Firebase User
  let currentRole = 'guest'; // 'guest' | 'student_pending' | 'student' | 'teacher'
  let currentTeacher = null; // { email, name, isAdmin }
  let currentEnrollment = null; // { uid, email, studentName, classId, className, seatNumber, joinedAt }
  let currentClassConfig = null; // { id, name, inviteCode, teacherEmail, teacherName, allowPdf, unlockModeOverride }
  let lastSyncIso = '';
  let syncInProgress = false;
  let authCheckedOnce = false;

  const listeners = new Set();

  function emitAuthChange() {
    const snapshot = getAuthSnapshot();
    listeners.forEach(fn => {
      try { fn(snapshot); } catch (e) { console.error('[Wenyi8Firebase] listener error:', e); }
    });
  }

  function onAuthChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function pad2(n) {
    return String(Number(n)).padStart(2, '0');
  }

  function normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
  }

  function isAllowedSchoolEmail(email) {
    const norm = normalizeEmail(email);
    const domain = ALLOWED_DOMAIN();
    return norm.includes('@') && norm.endsWith('@' + domain);
  }

  function inferSuggestedSeatFromEmail(email) {
    // 例如 s1151318@lmjh.tp.edu.tw -> 後兩碼 18
    const norm = normalizeEmail(email);
    const local = norm.split('@')[0] || '';
    const m = local.match(/^s\d{5}(\d{2})$/i) || local.match(/(\d{2})$/);
    if (!m) return null;
    const num = Number(m[1]);
    return num >= 1 && num <= 40 ? num : null;
  }

  function findBootstrapTeacher(email) {
    const norm = normalizeEmail(email);
    const list = CFG().bootstrapTeachers || [];
    return list.find(t => normalizeEmail(t.email) === norm) || null;
  }

  function checkFirebaseConfigValid() {
    const fc = CFG().firebaseConfig || {};
    const required = ['apiKey', 'authDomain', 'projectId', 'appId'];
    return required.every(k => {
      const v = String(fc[k] || '').trim();
      return v.length > 5 && !v.includes('請貼上') && !v.includes('YOUR_');
    });
  }

  function formatDateTimeTW(isoOrTs) {
    if (!isoOrTs) return '';
    const d = new Date(isoOrTs);
    if (isNaN(d.getTime())) return String(isoOrTs);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function randomInviteCode(className) {
    const clean = String(className || 'CLS').replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'CLS';
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let suffix = '';
    for (let i = 0; i < 4; i++) {
      suffix += chars[Math.floor(Math.random() * chars.length)];
    }
    return `${clean}-${suffix}`;
  }

  // ---------------- 初始化 Firebase ----------------
  function initFirebase() {
    if (initialized) return;
    initialized = true;
    isConfigReady = checkFirebaseConfigValid();

    if (!isConfigReady || isFileProtocol || typeof window.firebase === 'undefined') {
      authCheckedOnce = true;
      currentRole = 'guest';
      applyGateUI();
      emitAuthChange();
      return;
    }

    try {
      fbApp = window.firebase.apps && window.firebase.apps.length
        ? window.firebase.app()
        : window.firebase.initializeApp(CFG().firebaseConfig);
      auth = window.firebase.auth();
      db = window.firebase.firestore();

      // 保持登入狀態（瀏覽器分頁重開不需重登）
      auth.setPersistence(window.firebase.auth.Auth.Persistence.LOCAL).catch(() => {});

      auth.onAuthStateChanged(async user => {
        await handleAuthStateChanged(user);
      });
    } catch (err) {
      console.error('[Wenyi8Firebase] init failed:', err);
      isConfigReady = false;
      authCheckedOnce = true;
      applyGateUI();
      emitAuthChange();
    }
  }

  // ---------------- 身分分流與雲端資料載入 ----------------
  async function handleAuthStateChanged(user) {
    authCheckedOnce = true;
    currentAuthUser = user || null;
    currentTeacher = null;
    currentEnrollment = null;
    currentClassConfig = null;

    if (!user) {
      currentRole = 'guest';
      if (window.Wenyi8Core && typeof window.Wenyi8Core.setActiveAccountScope === 'function') {
        window.Wenyi8Core.setActiveAccountScope(null);
      }
      applyGateUI();
      emitAuthChange();
      return;
    }

    const email = normalizeEmail(user.email);
    if (!isAllowedSchoolEmail(email)) {
      const msg = `⚠️ 僅限使用龍門國中學校帳號（@${ALLOWED_DOMAIN()}）登入！您剛才選擇的是 ${email || '非學校帳號'}，系統已自動登出。`;
      try { await auth.signOut(); } catch (e) {}
      currentAuthUser = null;
      currentRole = 'guest';
      applyGateUI();
      showAuthAlertBanner(msg, 'error');
      if (window.Wenyi8Core) window.Wenyi8Core.showToast(msg);
      emitAuthChange();
      return;
    }

    clearAuthAlertBanner();

    // 1. 檢查是否為教師白名單（Bootstrap 或 Firestore teachers 集合）
    try {
      let teacherDoc = null;
      const boot = findBootstrapTeacher(email);
      try {
        const snap = await db.collection('teachers').doc(email).get();
        if (snap.exists) {
          teacherDoc = snap.data();
        }
      } catch (e) {
        // 若尚未建立或權限規則檢查，fallback bootstrap
      }

      if (teacherDoc || boot) {
        currentRole = 'teacher';
        currentTeacher = {
          email,
          name: (teacherDoc && teacherDoc.name) || (boot && boot.name) || user.displayName || email.split('@')[0],
          isAdmin: !!(teacherDoc ? teacherDoc.isAdmin : (boot && boot.isAdmin))
        };

        // 主管理者首次登入時自動確保兩位預設教師文件寫入 Firestore
        if (currentTeacher.isAdmin) {
          seedBootstrapTeachersIfMissing(email).catch(err => console.warn('seed teachers skipped:', err));
        }

        if (window.Wenyi8Core && typeof window.Wenyi8Core.setActiveAccountScope === 'function') {
          window.Wenyi8Core.setActiveAccountScope(`teacher_${user.uid}`, {
            className: '教師身分',
            seatNo: '',
            studentName: currentTeacher.name,
            email
          });
        }

        applyGateUI();
        emitAuthChange();
        if (window.Wenyi8Core) {
          window.Wenyi8Core.showToast(`👑 歡迎 ${currentTeacher.name}！已解鎖全站與教師管理後台`);
        }
        return;
      }

      // 2. 學生身分：查詢是否已入班
      const stuSnap = await db.collection('students').doc(user.uid).get();
      if (!stuSnap.exists) {
        currentRole = 'student_pending';
        if (window.Wenyi8Core && typeof window.Wenyi8Core.setActiveAccountScope === 'function') {
          window.Wenyi8Core.setActiveAccountScope(null);
        }
        applyGateUI();
        emitAuthChange();
        // 自動彈出入班邀請碼視窗
        setTimeout(() => openJoinClassModal(), 220);
        return;
      }

      // 3. 已入班學生：載入班級設定與雲端學習進度
      const stuData = stuSnap.data();
      currentRole = 'student';
      currentEnrollment = {
        uid: user.uid,
        email,
        studentName: stuData.studentName || user.displayName || email.split('@')[0],
        classId: stuData.classId,
        className: stuData.className || '',
        seatNumber: Number(stuData.seatNumber) || 1,
        joinedAt: stuData.joinedAt || ''
      };
      lastSyncIso = stuData.lastActiveAt || '';

      try {
        const clsSnap = await db.collection('classes').doc(stuData.classId).get();
        if (clsSnap.exists) {
          currentClassConfig = { id: clsSnap.id, ...clsSnap.data() };
        }
      } catch (e) {}

      // 切換至該學生專屬本機儲存空間，並合併雲端進度（確保跨裝置同步＆共用平板不混用）
      if (window.Wenyi8Core && typeof window.Wenyi8Core.setActiveAccountScope === 'function') {
        window.Wenyi8Core.setActiveAccountScope(`stu_${user.uid}`, {
          className: currentEnrollment.className,
          seatNo: pad2(currentEnrollment.seatNumber),
          studentName: currentEnrollment.studentName,
          email
        });
        window.Wenyi8Core.mergeExternalState({
          profile: {
            className: currentEnrollment.className,
            seatNo: pad2(currentEnrollment.seatNumber),
            studentName: currentEnrollment.studentName
          },
          records: stuData.records || {},
          wrongBook: stuData.wrongBook || {},
          wrongStats: stuData.wrongStats || {},
          favorites: stuData.favorites || [],
          favQuestions: stuData.favQuestions || [],
          history: stuData.history || [],
          lastCloudSync: formatDateTimeTW(stuData.lastActiveAt)
        }, 'merge');

        // 若老師有針對該班設定強制闖關模式
        if (currentClassConfig && (currentClassConfig.unlockModeOverride === 'sequential' || currentClassConfig.unlockModeOverride === 'free')) {
          const st = window.Wenyi8Core.getState();
          st.unlockMode = currentClassConfig.unlockModeOverride;
          window.Wenyi8Core.saveState();
        }
      }

      // 靜默更新最後上線時間
      db.collection('students').doc(user.uid).update({
        lastActiveAt: new Date().toISOString()
      }).catch(() => {});

      applyGateUI();
      emitAuthChange();
      if (window.Wenyi8Core) {
        window.Wenyi8Core.refreshAllUI();
        window.Wenyi8Core.showToast(`⚓ 歡迎航向國文航道！${currentEnrollment.className} ${pad2(currentEnrollment.seatNumber)}號 ${currentEnrollment.studentName}`);
      }
    } catch (err) {
      console.error('[Wenyi8Firebase] role resolution error:', err);
      const errMsg = err && err.code === 'permission-denied'
        ? 'Firestore 存取權限不足，請老師確認已將最新 firestore.rules 發布至 Firebase Console！'
        : `連線 Firebase 時發生錯誤：${err.message || err}`;
      showAuthAlertBanner(errMsg, 'error');
      currentRole = 'student_pending';
      applyGateUI();
      emitAuthChange();
    }
  }

  async function seedBootstrapTeachersIfMissing(adminEmail) {
    const list = CFG().bootstrapTeachers || [];
    const now = new Date().toISOString();
    for (const t of list) {
      const em = normalizeEmail(t.email);
      if (!em) continue;
      const ref = db.collection('teachers').doc(em);
      const snap = await ref.get();
      if (!snap.exists) {
        await ref.set({
          email: em,
          name: t.name || em.split('@')[0],
          isAdmin: !!t.isAdmin,
          addedBy: adminEmail,
          addedAt: now
        });
      }
    }
  }

  // ---------------- Google 學校帳號登入／登出 ----------------
  async function signInWithSchoolGoogle() {
    if (isFileProtocol) {
      showAuthAlertBanner('偵測到目前是直接雙擊本機檔案（file://）開啟，Google 登入必須透過網址（例如 GitHub Pages、Firebase Hosting 或 http://localhost）執行。', 'warn');
      return;
    }
    if (!isConfigReady || !auth) {
      showAuthAlertBanner('尚未填入 Firebase 專案設定碼！請先依「FIREBASE_設定指南.md」將 firebaseConfig 填入 data/firebase-config.js。', 'warn');
      return;
    }

    clearAuthAlertBanner();
    const btn = document.getElementById('btnHeroSchoolLogin');
    const navBtn = document.getElementById('btnNavSchoolLogin');
    if (btn) { btn.disabled = true; btn.classList.add('loading'); }
    if (navBtn) { navBtn.disabled = true; }

    try {
      const provider = new window.firebase.auth.GoogleAuthProvider();
      provider.setCustomParameters({
        hd: ALLOWED_DOMAIN(),
        prompt: 'select_account'
      });
      await auth.signInWithPopup(provider);
    } catch (err) {
      console.error('[Wenyi8Firebase] signIn error:', err);
      let msg = '登入失敗，請再試一次。';
      if (err.code === 'auth/popup-closed-by-user') {
        msg = '您已關閉 Google 登入視窗。';
      } else if (err.code === 'auth/popup-blocked') {
        msg = '瀏覽器封鎖了登入彈窗，請允許彈出視窗後再試一次。';
      } else if (err.code === 'auth/unauthorized-domain') {
        msg = `此網域（${window.location.hostname}）尚未加入 Firebase 授權網域！請老師至 Firebase Console → Authentication → Settings → Authorized domains 新增此網域。`;
      } else if (err.message) {
        msg = `登入失敗：${err.message}`;
      }
      showAuthAlertBanner(msg, 'error');
      if (window.Wenyi8Core) window.Wenyi8Core.showToast(msg);
    } finally {
      if (btn) { btn.disabled = false; btn.classList.remove('loading'); }
      if (navBtn) { navBtn.disabled = false; }
    }
  }

  async function signOutSchoolAccount() {
    closeJoinClassModal();
    if (auth && currentAuthUser) {
      try {
        await auth.signOut();
      } catch (e) {}
    } else {
      currentAuthUser = null;
      currentRole = 'guest';
      currentTeacher = null;
      currentEnrollment = null;
      currentClassConfig = null;
      applyGateUI();
      emitAuthChange();
    }
    if (window.Wenyi8Core) {
      window.Wenyi8Core.showToast('👋 已安全登出學校帳號');
    }
  }

  // ---------------- 學生輸入邀請碼入班（原子交易防撞號） ----------------
  async function joinClassWithInviteCode(rawCode, seatNumber, rawName) {
    if (!auth || !db || !currentAuthUser) {
      throw new Error('請先使用龍門國中 Google 帳號登入。');
    }
    const code = String(rawCode || '').trim().toUpperCase();
    const seat = Number(seatNumber);
    const studentName = String(rawName || '').trim();
    const email = normalizeEmail(currentAuthUser.email);
    const uid = currentAuthUser.uid;

    if (!code) throw new Error('請輸入老師提供的班級邀請碼。');
    if (!Number.isInteger(seat) || seat < 1 || seat > 40) {
      throw new Error('請選擇有效的座號（女生 01～20 號、男生 21～40 號）。');
    }
    if (!studentName || studentName.length > 40) {
      throw new Error('請填寫你的真實姓名（1～40 字）。');
    }

    // 1. 查詢邀請碼對應班級
    const codeSnap = await db.collection('inviteCodes').doc(code).get();
    if (!codeSnap.exists || !codeSnap.data().active) {
      throw new Error(`找不到有效的班級邀請碼「${code}」，請確認是否輸入正確或向老師確認最新邀請碼。`);
    }
    const codeData = codeSnap.data();
    const classId = codeData.classId;
    const seat2 = pad2(seat);
    const lockId = `${classId}_${seat2}`;
    const nowIso = new Date().toISOString();

    const lockRef = db.collection('seatLocks').doc(lockId);
    const studentRef = db.collection('students').doc(uid);

    // 2. 使用 Firestore Transaction 確保同班同座號絕對不會被兩人同時搶佔
    const enrolledClassName = await db.runTransaction(async tx => {
      const [lockSnap, stuSnap] = await Promise.all([
        tx.get(lockRef),
        tx.get(studentRef)
      ]);

      if (stuSnap.exists) {
        const ex = stuSnap.data();
        throw new Error(`此帳號已加入「${ex.className}（${pad2(ex.seatNumber)}號）」，不需重複入班。`);
      }

      const clsName = codeData.className || '';

      if (lockSnap.exists) {
        const holder = lockSnap.data();
        throw new Error(`座號重複提醒：${clsName} ${seat2}號 已被「${holder.studentName || '其他同學'}」登記！請確認座號是否選錯，或聯繫老師協助調整。`);
      }

      tx.set(lockRef, {
        classId,
        seatNumber: seat,
        studentUid: uid,
        studentEmail: email,
        studentName,
        claimedAt: nowIso
      });

      tx.set(studentRef, {
        uid,
        email,
        studentName,
        classId,
        className: clsName,
        seatNumber: seat,
        joinedAt: nowIso,
        lastActiveAt: nowIso,
        clearedCount: 0,
        totalStars: 0,
        accuracy: null,
        attemptedUnits: 0,
        wrongCount: 0,
        rankTitle: '啟航新水手',
        totalAttempts: 0,
        records: {},
        wrongBook: {},
        wrongStats: {},
        favorites: [],
        favQuestions: [],
        history: [],
        settings: {
          unlockMode: 'sequential',
          soundEnabled: true,
          autoRemoveWrong: true,
          fontSizeIndex: 0,
          quizCheckMode: 'exam',
          quizLayoutMode: 'list'
        }
      });

      return clsName;
    });

    // 重新觸發登入後流程以載入並解鎖網站
    await handleAuthStateChanged(currentAuthUser);
    return { classId, className: enrolledClassName, seatNumber: seat, studentName };
  }

  // ---------------- 學生學習進度同步至 Firestore ----------------
  async function syncStudentProgress(attemptInfo, silent) {
    if (!db || !currentAuthUser || currentRole !== 'student' || !currentEnrollment) {
      if (!silent && window.Wenyi8Core) {
        window.Wenyi8Core.showToast(currentRole === 'teacher' ? '👩‍🏫 教師帳號瀏覽模式不需寫入學生個人成績表' : '尚未登入學生帳號');
      }
      return false;
    }
    if (syncInProgress) return false;
    syncInProgress = true;
    setCloudDotState('syncing');

    try {
      const core = window.Wenyi8Core;
      const st = core.getState();
      const stats = core.getStatsSummary();
      const nowIso = new Date().toISOString();

      // 累計錯題統計（供教師端「班級易錯題排行」分析，即使學生從錯題本移出仍保留班級歷史易錯紀錄）
      const wrongStats = { ...(st.wrongStats || {}) };
      if (attemptInfo && Array.isArray(attemptInfo.wrongItems)) {
        attemptInfo.wrongItems.forEach(item => {
          const key = `${item.unitId}_${item.qIndex}`;
          const prev = wrongStats[key] || {
            unitId: item.unitId,
            qIndex: item.qIndex,
            wrongCount: 0,
            choices: {}
          };
          const choices = { ...(prev.choices || {}) };
          if (item.chosen) {
            choices[item.chosen] = (choices[item.chosen] || 0) + 1;
          }
          wrongStats[key] = {
            unitId: item.unitId,
            qIndex: item.qIndex,
            wrongCount: (prev.wrongCount || 0) + 1,
            lastWrongAt: nowIso,
            choices
          };
        });
        st.wrongStats = wrongStats;
      }

      const totalAttempts = Math.min(10000, Object.values(st.records || {}).reduce((sum, r) => sum + (Number(r.attempts) || 0), 0));

      const updatePayload = {
        lastActiveAt: nowIso,
        clearedCount: Math.min(39, Math.max(0, Math.round(Number(stats.cleared) || 0))),
        totalStars: Math.min(117, Math.max(0, Math.round(Number(stats.totalStars) || 0))),
        accuracy: stats.accuracy === null ? null : Math.min(100, Math.max(0, Math.round(Number(stats.accuracy)))),
        attemptedUnits: Math.min(39, Math.max(0, Math.round(Number(stats.attemptedUnits) || 0))),
        wrongCount: Math.min(383, Math.max(0, Math.round(Number(stats.wrongCount) || 0))),
        rankTitle: String(stats.currentRank?.title || '啟航新水手').slice(0, 40),
        totalAttempts,
        records: st.records || {},
        wrongBook: st.wrongBook || {},
        wrongStats,
        favorites: (st.favorites || []).slice(0, 50),
        favQuestions: (st.favQuestions || []).slice(0, 400),
        history: (st.history || []).slice(0, 80),
        settings: {
          unlockMode: st.unlockMode || 'sequential',
          soundEnabled: !!st.soundEnabled,
          autoRemoveWrong: !!st.autoRemoveWrong,
          fontSizeIndex: Number(st.fontSizeIndex) || 0,
          quizCheckMode: st.quizCheckMode || 'exam',
          quizLayoutMode: st.quizLayoutMode || 'list'
        }
      };

      await db.collection('students').doc(currentAuthUser.uid).update(updatePayload);

      lastSyncIso = nowIso;
      st.lastCloudSync = formatDateTimeTW(nowIso);
      core.saveState();
      setCloudDotState('online');
      if (window.Wenyi8Passport) window.Wenyi8Passport.updateCloudIndicator();

      if (!silent) {
        core.showToast(`☁️ 已即時同步至 Firebase 雲端！（${st.lastCloudSync}）`);
      }
      return true;
    } catch (err) {
      console.error('[Wenyi8Firebase] sync error:', err);
      setCloudDotState('online');
      if (!silent && window.Wenyi8Core) {
        window.Wenyi8Core.showToast('❌ 雲端同步失敗：' + (err.message || '請檢查網路連線'));
      }
      return false;
    } finally {
      syncInProgress = false;
    }
  }

  async function reloadStudentFromCloud() {
    if (!db || !currentAuthUser || currentRole !== 'student') return false;
    setCloudDotState('syncing');
    try {
      const snap = await db.collection('students').doc(currentAuthUser.uid).get();
      if (!snap.exists) {
        window.Wenyi8Core?.showToast('找不到雲端學生資料，請重新整理頁面。');
        return false;
      }
      const d = snap.data();
      window.Wenyi8Core.mergeExternalState({
        profile: {
          className: d.className || '',
          seatNo: pad2(d.seatNumber),
          studentName: d.studentName || ''
        },
        records: d.records || {},
        wrongBook: d.wrongBook || {},
        wrongStats: d.wrongStats || {},
        favorites: d.favorites || [],
        favQuestions: d.favQuestions || [],
        history: d.history || [],
        lastCloudSync: formatDateTimeTW(d.lastActiveAt)
      }, 'merge');
      lastSyncIso = d.lastActiveAt || '';
      setCloudDotState('online');
      window.Wenyi8Passport?.renderPassportView();
      window.Wenyi8Core?.showToast('✅ 已從 Firebase 雲端載入最新進度！');
      return true;
    } catch (err) {
      setCloudDotState('online');
      window.Wenyi8Core?.showToast('❌ 載入失敗：' + (err.message || err));
      return false;
    }
  }

  // ---------------- 教師端 Firestore 管理 API ----------------
  function requireTeacher() {
    if (!db || currentRole !== 'teacher' || !currentTeacher) {
      throw new Error('此操作僅限教師白名單帳號執行。');
    }
  }

  async function fetchAllClasses() {
    requireTeacher();
    const snap = await db.collection('classes').get();
    return snap.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(c => !c.archived)
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant', { numeric: true }));
  }

  async function createClass({ name, inviteCode, teacherEmail, teacherName, allowPdf, unlockModeOverride }) {
    requireTeacher();
    const cleanName = String(name || '').trim();
    if (!cleanName || cleanName.length > 40) throw new Error('請輸入班級名稱（1～40字）。');
    const code = String(inviteCode || randomInviteCode(cleanName)).trim().toUpperCase();
    if (code.length < 4 || code.length > 20 || !/^[A-Z0-9_-]+$/.test(code)) {
      throw new Error('邀請碼須為 4～20 碼英數字、連字號(-)或底線(_)。');
    }

    const tEmail = normalizeEmail(teacherEmail || currentTeacher.email);
    const tName = String(teacherName || currentTeacher.name).trim();
    const nowIso = new Date().toISOString();

    const codeRef = db.collection('inviteCodes').doc(code);
    const existingCode = await codeRef.get();
    if (existingCode.exists && existingCode.data().active) {
      throw new Error(`邀請碼「${code}」已被其他班級使用，請更換一組邀請碼。`);
    }

    const classRef = db.collection('classes').doc();
    const batch = db.batch();
    batch.set(classRef, {
      name: cleanName,
      inviteCode: code,
      teacherEmail: tEmail,
      teacherName: tName,
      allowPdf: allowPdf !== false,
      unlockModeOverride: unlockModeOverride || 'student',
      archived: false,
      createdAt: nowIso,
      updatedAt: nowIso
    });
    batch.set(codeRef, {
      code,
      classId: classRef.id,
      className: cleanName,
      teacherEmail: tEmail,
      teacherName: tName,
      active: true,
      updatedAt: nowIso
    });
    await batch.commit();
    return { id: classRef.id, name: cleanName, inviteCode: code };
  }

  async function updateClassSettings(classId, updates) {
    requireTeacher();
    const nowIso = new Date().toISOString();
    const classRef = db.collection('classes').doc(classId);
    const clsSnap = await classRef.get();
    if (!clsSnap.exists) throw new Error('找不到該班級資料。');
    const oldData = clsSnap.data();

    const nextData = {
      name: updates.name !== undefined ? String(updates.name).trim() : oldData.name,
      inviteCode: oldData.inviteCode,
      teacherEmail: updates.teacherEmail !== undefined ? normalizeEmail(updates.teacherEmail) : oldData.teacherEmail,
      teacherName: updates.teacherName !== undefined ? String(updates.teacherName).trim() : oldData.teacherName,
      allowPdf: updates.allowPdf !== undefined ? !!updates.allowPdf : oldData.allowPdf !== false,
      unlockModeOverride: updates.unlockModeOverride !== undefined ? updates.unlockModeOverride : (oldData.unlockModeOverride || 'student'),
      archived: false,
      createdAt: oldData.createdAt || nowIso,
      updatedAt: nowIso
    };

    const batch = db.batch();
    batch.set(classRef, nextData);
    if (oldData.inviteCode) {
      batch.set(db.collection('inviteCodes').doc(oldData.inviteCode), {
        code: oldData.inviteCode,
        classId,
        className: nextData.name,
        teacherEmail: nextData.teacherEmail,
        teacherName: nextData.teacherName,
        active: true,
        updatedAt: nowIso
      });
    }
    await batch.commit();
  }

  async function regenerateClassInviteCode(classId) {
    requireTeacher();
    const nowIso = new Date().toISOString();
    const classRef = db.collection('classes').doc(classId);
    const clsSnap = await classRef.get();
    if (!clsSnap.exists) throw new Error('找不到班級');
    const oldData = clsSnap.data();

    let newCode = randomInviteCode(oldData.name);
    for (let i = 0; i < 5; i++) {
      const check = await db.collection('inviteCodes').doc(newCode).get();
      if (!check.exists) break;
      newCode = randomInviteCode(oldData.name);
    }

    const batch = db.batch();
    if (oldData.inviteCode) {
      batch.delete(db.collection('inviteCodes').doc(oldData.inviteCode));
    }
    batch.update(classRef, { inviteCode: newCode, updatedAt: nowIso });
    batch.set(db.collection('inviteCodes').doc(newCode), {
      code: newCode,
      classId,
      className: oldData.name,
      teacherEmail: oldData.teacherEmail,
      teacherName: oldData.teacherName,
      active: true,
      updatedAt: nowIso
    });
    await batch.commit();
    return newCode;
  }

  async function deleteClass(classId) {
    requireTeacher();
    const classRef = db.collection('classes').doc(classId);
    const clsSnap = await classRef.get();
    if (!clsSnap.exists) return;
    const oldData = clsSnap.data();

    const studentsSnap = await db.collection('students').where('classId', '==', classId).get();
    if (!studentsSnap.empty) {
      throw new Error(`「${oldData.name}」目前仍有 ${studentsSnap.size} 位學生在班內，請先移除班級名單後再刪除班級。`);
    }

    const batch = db.batch();
    if (oldData.inviteCode) {
      batch.delete(db.collection('inviteCodes').doc(oldData.inviteCode));
    }
    batch.delete(classRef);
    await batch.commit();
  }

  async function fetchStudentsByClass(classId) {
    requireTeacher();
    if (!classId) return [];
    const snap = await db.collection('students').where('classId', '==', classId).get();
    return snap.docs
      .map(doc => ({ uid: doc.id, ...doc.data() }))
      .sort((a, b) => (Number(a.seatNumber) || 99) - (Number(b.seatNumber) || 99));
  }

  async function updateStudentRoster({ uid, classId, className, oldSeatNumber, newSeatNumber, newName, email }) {
    requireTeacher();
    const newSeat = Number(newSeatNumber);
    const oldSeat = Number(oldSeatNumber);
    const cleanName = String(newName || '').trim();
    if (!cleanName || cleanName.length > 40) throw new Error('請輸入有效姓名。');
    if (!Number.isInteger(newSeat) || newSeat < 1 || newSeat > 40) throw new Error('座號須為 01～40。');

    const nowIso = new Date().toISOString();
    const stuRef = db.collection('students').doc(uid);
    const oldLockRef = db.collection('seatLocks').doc(`${classId}_${pad2(oldSeat)}`);
    const newLockRef = db.collection('seatLocks').doc(`${classId}_${pad2(newSeat)}`);

    await db.runTransaction(async tx => {
      if (newSeat !== oldSeat) {
        const newLockSnap = await tx.get(newLockRef);
        if (newLockSnap.exists && newLockSnap.data().studentUid !== uid) {
          throw new Error(`${className} ${pad2(newSeat)}號 已被「${newLockSnap.data().studentName}」使用！`);
        }
        tx.delete(oldLockRef);
      }
      tx.set(newLockRef, {
        classId,
        seatNumber: newSeat,
        studentUid: uid,
        studentEmail: normalizeEmail(email),
        studentName: cleanName,
        claimedAt: nowIso
      });
      tx.update(stuRef, {
        seatNumber: newSeat,
        studentName: cleanName
      });
    });
  }

  async function removeStudentFromClass(uid, classId, seatNumber) {
    requireTeacher();
    const batch = db.batch();
    batch.delete(db.collection('students').doc(uid));
    if (classId && seatNumber) {
      batch.delete(db.collection('seatLocks').doc(`${classId}_${pad2(seatNumber)}`));
    }
    await batch.commit();
  }

  async function fetchTeachers() {
    requireTeacher();
    const snap = await db.collection('teachers').get();
    const map = new Map();
    (CFG().bootstrapTeachers || []).forEach(t => {
      const em = normalizeEmail(t.email);
      map.set(em, { email: em, name: t.name, isAdmin: !!t.isAdmin, addedBy: '系統預設', addedAt: '' });
    });
    snap.docs.forEach(doc => {
      const d = doc.data();
      map.set(doc.id, { email: doc.id, ...d });
    });
    return Array.from(map.values()).sort((a, b) => {
      if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
      return a.email.localeCompare(b.email);
    });
  }

  async function addOrUpdateTeacher(rawEmailOrPrefix, name, isAdmin) {
    requireTeacher();
    if (!currentTeacher.isAdmin) throw new Error('只有主管理者可以新增或修改教師白名單。');
    let em = normalizeEmail(rawEmailOrPrefix);
    if (!em.includes('@')) em = `${em}@${ALLOWED_DOMAIN()}`;
    if (!isAllowedSchoolEmail(em)) {
      throw new Error(`教師帳號必須為 @${ALLOWED_DOMAIN()} 學校信箱。`);
    }
    const cleanName = String(name || '').trim() || em.split('@')[0];
    await db.collection('teachers').doc(em).set({
      email: em,
      name: cleanName,
      isAdmin: em === 'oaoadna@lmjh.tp.edu.tw' ? true : !!isAdmin,
      addedBy: currentTeacher.email,
      addedAt: new Date().toISOString()
    });
  }

  async function deleteTeacher(email) {
    requireTeacher();
    if (!currentTeacher.isAdmin) throw new Error('只有主管理者可以移除教師白名單。');
    const em = normalizeEmail(email);
    if (em === 'oaoadna@lmjh.tp.edu.tw' || em === currentTeacher.email) {
      throw new Error('不可移除系統主管理者或您自己的帳號。');
    }
    await db.collection('teachers').doc(em).delete();
  }

  // ---------------- 做法 A：門面鎖定與 UI 控制 ----------------
  function isUnlockedForApp() {
    return currentRole === 'student' || currentRole === 'teacher';
  }

  function setCloudDotState(mode) {
    const dot = document.getElementById('navCloudDot');
    if (!dot) return;
    dot.classList.remove('online', 'syncing');
    if (mode === 'online') dot.classList.add('online');
    if (mode === 'syncing') dot.classList.add('syncing');
  }

  function showAuthAlertBanner(msg, type) {
    const el = document.getElementById('heroAuthAlert');
    if (!el) return;
    el.className = `hero-auth-alert ${type || 'info'}`;
    el.textContent = msg;
    el.style.display = 'flex';
  }

  function clearAuthAlertBanner() {
    const el = document.getElementById('heroAuthAlert');
    if (!el) return;
    el.style.display = 'none';
    el.textContent = '';
  }

  function applyGateUI() {
    const unlocked = isUnlockedForApp();
    document.body.classList.toggle('app-locked', !unlocked);
    document.body.classList.toggle('is-teacher', currentRole === 'teacher');

    // Hero 行動按鈕切換（做法 A）
    const unlockedActions = document.getElementById('heroUnlockedActions');
    const lockedActions = document.getElementById('heroLockedActions');
    const lockedHint = document.getElementById('heroLockedHint');
    const btnHeroLogin = document.getElementById('btnHeroSchoolLogin');
    const btnHeroJoin = document.getElementById('btnHeroJoinClass');
    const btnHeroSwitch = document.getElementById('btnHeroSwitchAccount');
    const gateStepsSection = document.getElementById('landingGateSection');

    if (unlockedActions) unlockedActions.style.display = unlocked ? 'flex' : 'none';
    if (lockedActions) lockedActions.style.display = unlocked ? 'none' : 'flex';
    if (gateStepsSection) gateStepsSection.style.display = unlocked ? 'none' : 'block';

    if (!unlocked) {
      if (currentRole === 'student_pending' && currentAuthUser) {
        if (btnHeroLogin) btnHeroLogin.style.display = 'none';
        if (btnHeroJoin) btnHeroJoin.style.display = 'inline-flex';
        if (btnHeroSwitch) btnHeroSwitch.style.display = 'inline-flex';
        if (lockedHint) {
          lockedHint.innerHTML = `已登入學校帳號 <strong>${escapeHtml(currentAuthUser.email)}</strong>，請輸入老師提供的「班級邀請碼」並登記座號，即可立即解鎖 39 關與詳解講義！`;
        }
      } else {
        if (btnHeroLogin) btnHeroLogin.style.display = 'inline-flex';
        if (btnHeroJoin) btnHeroJoin.style.display = 'none';
        if (btnHeroSwitch) btnHeroSwitch.style.display = 'none';
        if (lockedHint) {
          if (isFileProtocol) {
            lockedHint.innerHTML = `⚠️ 目前為本機 <code>file://</code> 預覽模式；部署至 GitHub Pages 或 Firebase Hosting（或透過 <code>localhost</code> 開啟）後即可使用龍門國中 Google 帳號登入。`;
          } else if (!isConfigReady) {
            lockedHint.innerHTML = `🛠️ 尚未完成 Firebase 設定：請老師依 <code>FIREBASE_設定指南.md</code> 將 <code>firebaseConfig</code> 填入 <code>data/firebase-config.js</code>。`;
          } else {
            lockedHint.innerHTML = `🔒 僅限龍門國中師生（<code>@${ALLOWED_DOMAIN()}</code>）登入使用・學生加入班級後即解鎖全站 39 關、三色螢光筆詳解與雲端護照`;
          }
        }
      }
    } else {
      // 已解鎖：處理該班是否開放全套詳解講義 PDF
      const allowPdf = currentRole === 'teacher' || !currentClassConfig || currentClassConfig.allowPdf !== false;
      const pdfHeroBtn = document.getElementById('btnHeroAnthologyPdf');
      if (pdfHeroBtn) pdfHeroBtn.style.display = allowPdf ? 'inline-flex' : 'none';
    }

    // 頂部導覽列：登入按鈕 vs. 完整功能導覽＋使用者膠囊
    const navUnlocked = document.getElementById('navUnlockedGroup');
    const navLocked = document.getElementById('navLockedGroup');
    const navTeacherBtn = document.getElementById('nav-teacher');
    const navUserBadge = document.getElementById('navUserChip');
    const navPendingWrap = document.getElementById('navPendingWrap');
    const navLoginBtn = document.getElementById('btnNavSchoolLogin');

    if (navUnlocked) navUnlocked.style.display = unlocked ? 'flex' : 'none';
    if (navLocked) navLocked.style.display = unlocked ? 'none' : 'flex';
    if (navTeacherBtn) navTeacherBtn.style.display = currentRole === 'teacher' ? 'inline-flex' : 'none';

    if (!unlocked) {
      if (navLoginBtn) navLoginBtn.style.display = currentRole === 'student_pending' ? 'none' : 'inline-flex';
      if (navPendingWrap) navPendingWrap.style.display = currentRole === 'student_pending' ? 'inline-flex' : 'none';
    } else if (navUserBadge) {
      if (currentRole === 'teacher' && currentTeacher) {
        navUserBadge.innerHTML = `
          <span class="user-role-pill teacher">${currentTeacher.isAdmin ? '👑 主管理者' : '👩‍🏫 教師'}</span>
          <span class="user-chip-name">${escapeHtml(currentTeacher.name)}</span>
        `;
      } else if (currentRole === 'student' && currentEnrollment) {
        navUserBadge.innerHTML = `
          <span class="user-role-pill student">${escapeHtml(currentEnrollment.className)}・${pad2(currentEnrollment.seatNumber)}號</span>
          <span class="user-chip-name">${escapeHtml(currentEnrollment.studentName)}</span>
        `;
      }
      setCloudDotState('online');
    }

    // 控制頁尾工具列（未解鎖時隱藏存檔匯入匯出）
    const footerTools = document.querySelector('.footer-tools-row');
    if (footerTools) footerTools.style.display = unlocked ? 'flex' : 'none';

    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  // ---------------- 學生入班邀請碼 Modal ----------------
  function openJoinClassModal() {
    if (currentRole !== 'student_pending' || !currentAuthUser) {
      if (currentRole === 'guest') {
        signInWithSchoolGoogle();
      }
      return;
    }

    const modal = document.getElementById('joinClassModal');
    if (!modal) return;

    const emailEl = document.getElementById('joinModalEmail');
    const nameInput = document.getElementById('joinStudentNameInput');
    const seatSelect = document.getElementById('joinSeatSelect');
    const codeInput = document.getElementById('joinInviteCodeInput');
    const errBox = document.getElementById('joinModalError');

    if (emailEl) emailEl.textContent = currentAuthUser.email || '';
    if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
    if (codeInput) codeInput.value = '';

    // 預填座號（若學號尾數可推斷）
    if (seatSelect) {
      const suggested = inferSuggestedSeatFromEmail(currentAuthUser.email);
      let opts = `<option value="">請選擇座號（01～40）</option>`;
      opts += `<optgroup label="女生座號（01～20 號）">`;
      for (let i = 1; i <= 20; i++) {
        opts += `<option value="${i}" ${suggested === i ? 'selected' : ''}>${pad2(i)} 號（女）</option>`;
      }
      opts += `</optgroup><optgroup label="男生座號（21～40 號）">`;
      for (let i = 21; i <= 40; i++) {
        opts += `<option value="${i}" ${suggested === i ? 'selected' : ''}>${pad2(i)} 號（男）</option>`;
      }
      opts += `</optgroup>`;
      seatSelect.innerHTML = opts;
    }

    if (nameInput && !nameInput.value) {
      const dn = String(currentAuthUser.displayName || '').trim();
      // 若 displayName 含數字學號則留空請學生輸入真實中文姓名，否則帶入
      nameInput.value = /^[\u4e00-\u9fff·\s]{2,10}$/.test(dn) ? dn : '';
    }

    modal.classList.add('open');
    setTimeout(() => codeInput && codeInput.focus(), 120);
    if (window.lucide) window.lucide.createIcons();
  }

  function closeJoinClassModal() {
    const modal = document.getElementById('joinClassModal');
    if (modal) modal.classList.remove('open');
  }

  async function handleJoinClassSubmit(evt) {
    if (evt) evt.preventDefault();
    const codeInput = document.getElementById('joinInviteCodeInput');
    const seatSelect = document.getElementById('joinSeatSelect');
    const nameInput = document.getElementById('joinStudentNameInput');
    const errBox = document.getElementById('joinModalError');
    const submitBtn = document.getElementById('btnJoinClassSubmit');

    if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '驗證邀請碼與座號中...';
    }

    try {
      const res = await joinClassWithInviteCode(
        codeInput?.value,
        seatSelect?.value,
        nameInput?.value
      );
      closeJoinClassModal();
      window.Wenyi8Core?.showToast(`🎉 成功加入 ${res.className}（${pad2(res.seatNumber)}號 ${res.studentName}）！已解鎖全站 39 關`);
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message || '加入班級失敗，請確認邀請碼與座號。';
        errBox.style.display = 'block';
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i data-lucide="key-round" style="width:16px;height:16px;"></i> 驗證邀請碼並解鎖網站';
        if (window.lucide) window.lucide.createIcons();
      }
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getAuthSnapshot() {
    return {
      isConfigReady,
      isFileProtocol,
      authCheckedOnce,
      role: currentRole,
      unlocked: isUnlockedForApp(),
      user: currentAuthUser ? {
        uid: currentAuthUser.uid,
        email: normalizeEmail(currentAuthUser.email),
        displayName: currentAuthUser.displayName || ''
      } : null,
      teacher: currentTeacher ? { ...currentTeacher } : null,
      enrollment: currentEnrollment ? { ...currentEnrollment } : null,
      classConfig: currentClassConfig ? { ...currentClassConfig } : null,
      lastSyncIso,
      allowedDomain: ALLOWED_DOMAIN()
    };
  }

  window.Wenyi8Firebase = {
    init: initFirebase,
    onAuthChange,
    getSnapshot: getAuthSnapshot,
    isUnlocked: isUnlockedForApp,
    signIn: signInWithSchoolGoogle,
    signOut: signOutSchoolAccount,
    openJoinClassModal,
    closeJoinClassModal,
    handleJoinClassSubmit,
    syncStudentProgress,
    reloadStudentFromCloud,
    formatDateTimeTW,
    pad2,
    randomInviteCode,
    // Teacher APIs
    fetchAllClasses,
    createClass,
    updateClassSettings,
    regenerateClassInviteCode,
    deleteClass,
    fetchStudentsByClass,
    updateStudentRoster,
    removeStudentFromClass,
    fetchTeachers,
    addOrUpdateTeacher,
    deleteTeacher
  };

  window.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('joinClassForm');
    if (form) form.addEventListener('submit', handleJoinClassSubmit);
    initFirebase();
  });
})();
