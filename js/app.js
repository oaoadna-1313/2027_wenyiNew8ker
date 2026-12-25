/* =========================================================
   《文意新 8 課》文意練功房 - 核心闖關、三色螢光筆測驗與錯題本引擎
   ========================================================= */
(function () {
  const BASE_STORAGE_KEY = 'wenyi8_reading_state_v2';
  let activeStorageKey = null;
  const PASS_THRESHOLD = 0.6; // 答對率 >= 60% 即過關解鎖下一關

  let UNITS = [];
  let CHAPTERS = [];
  let GENRES = [];
  let RANKS = [];
  let STRATEGIES = [];

  const defaultState = {
    unlockMode: 'sequential', // 'sequential' | 'free'
    soundEnabled: true,
    autoRemoveWrong: true,
    fontSizeIndex: 0, // 0=標準, 1=加大, 2=特大
    quizCheckMode: 'exam', // 'exam' | 'instant'
    quizLayoutMode: 'list', // 'list' | 'focus'
    profile: { className: '', seatNo: '', studentName: '' },
    lastCloudSync: '',
    records: {}, // { [unitId]: { bestCorrect, total, bestRate, stars, attempts, lastPlayed } }
    favorites: [], // [unitId, ...]
    favQuestions: [], // ['unitId_qIndex', ...]
    wrongBook: {}, // { 'unitId_qIndex': { unitId, qIndex, wrongCount, lastTime } }
    wrongStats: {}, // { 'unitId_qIndex': { unitId, qIndex, wrongCount, lastWrongAt, choices } }
    history: [] // [ { ts, unitId, title, correct, total, rate, stars, passed, mode } ]
  };

  function cloneDefaultState() {
    return JSON.parse(JSON.stringify(defaultState));
  }

  let state = cloneDefaultState();
  let currentView = 'map';
  let mapLayout = 'cards'; // 'cards' | 'matrix' | 'genre'
  let activeCh = 1;
  let mapFilter = 'all';
  let favSubTab = 'units';

  // 測驗狀態
  let currentUnit = null; // normal unit object OR virtual wrong-drill unit
  let isWrongDrill = false;
  let currentAnswers = {}; // { qIdx: 'A'|'B'|'C'|'D' }
  let instantRevealed = {}; // { qIdx: true } (for instant mode)
  let isSubmitted = false;
  let focusIndex = 0;
  let showWrongOnly = false;
  let speakingQIdx = null;
  let pickedRandomUnitId = 1;
  let toastTimer = null;

  function loadStateForKey(key) {
    if (!key) return cloneDefaultState();
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return cloneDefaultState();
      const parsed = JSON.parse(raw);
      return {
        ...cloneDefaultState(),
        ...parsed,
        profile: { className: '', seatNo: '', studentName: '', ...(parsed.profile || {}) },
        records: parsed.records || {},
        favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
        favQuestions: Array.isArray(parsed.favQuestions) ? parsed.favQuestions : [],
        wrongBook: parsed.wrongBook || {},
        wrongStats: parsed.wrongStats || {},
        history: Array.isArray(parsed.history) ? parsed.history : []
      };
    } catch (e) {
      return cloneDefaultState();
    }
  }

  function persistState() {
    if (!activeStorageKey) return;
    try {
      localStorage.setItem(activeStorageKey, JSON.stringify(state));
    } catch (e) {}
  }

  function setActiveAccountScope(scopeKey, verifiedProfile) {
    activeStorageKey = scopeKey ? `${BASE_STORAGE_KEY}_${scopeKey}` : null;
    state = loadStateForKey(activeStorageKey);
    if (verifiedProfile) {
      state.profile = {
        className: verifiedProfile.className || state.profile.className || '',
        seatNo: verifiedProfile.seatNo || state.profile.seatNo || '',
        studentName: verifiedProfile.studentName || state.profile.studentName || ''
      };
      persistState();
    }
    if (!scopeKey) {
      stopTTS();
      currentUnit = null;
      currentView = 'map';
      document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
      const mapEl = document.getElementById('view-map');
      if (mapEl) mapEl.classList.add('active');
      const hero = document.getElementById('heroSection');
      if (hero) hero.style.display = 'block';
    } else {
      refreshAllUI();
    }
  }

  function isSiteUnlocked() {
    return !!(window.Wenyi8Firebase && window.Wenyi8Firebase.isUnlocked());
  }

  function requireUnlocked(actionName) {
    if (isSiteUnlocked()) return true;
    const snap = window.Wenyi8Firebase?.getSnapshot();
    if (snap && snap.role === 'student_pending') {
      showToast('🔑 請先輸入班級邀請碼並登記座號，即可解鎖全部功能！');
      window.Wenyi8Firebase.openJoinClassModal();
    } else {
      showToast(`🔒 請先使用龍門國中帳號（@lmjh.tp.edu.tw）登入${actionName ? '以使用' + actionName : ''}！`);
    }
    return false;
  }

  function isPdfAllowedForCurrentUser() {
    const snap = window.Wenyi8Firebase?.getSnapshot();
    if (!snap || snap.role === 'teacher') return true;
    if (snap.classConfig && snap.classConfig.allowPdf === false) return false;
    return true;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function stripHtml(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = String(html ?? '');
    return tmp.textContent || tmp.innerText || '';
  }

  function showToast(msg) {
    const el = document.getElementById('toastBox');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2700);
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  // ---------------- 進度、解鎖與星等計算 ----------------
  function isCleared(unitId) {
    const rec = state.records[unitId];
    return !!(rec && rec.stars >= 1);
  }

  function isUnlocked(unit) {
    if (!unit) return false;
    if (state.unlockMode === 'free') return true;
    if (unit.stage === 1) return true;
    if (isCleared(unit.id)) return true;
    const prev = UNITS.find(u => u.ch === unit.ch && u.stage === unit.stage - 1);
    return prev ? isCleared(prev.id) : true;
  }

  function calcStars(correct, total) {
    const rate = total > 0 ? correct / total : 0;
    if (rate === 1) return 3;
    if (rate >= 0.8) return 2;
    if (rate >= PASS_THRESHOLD) return 1;
    return 0;
  }

  function renderStarsHtml(stars) {
    let html = '';
    for (let i = 1; i <= 3; i++) {
      html += i <= stars ? '★' : '<span class="dim">★</span>';
    }
    return html;
  }

  function getStatsSummary() {
    let cleared = 0;
    let totalStars = 0;
    let totalCorrect = 0;
    let totalAttemptedQ = 0;
    let attemptedUnits = 0;
    let totalQuestionsAll = 0;

    UNITS.forEach(u => {
      totalQuestionsAll += (u.questions || []).length;
      const rec = state.records[u.id];
      if (rec) {
        attemptedUnits++;
        if ((rec.stars || 0) >= 1) cleared++;
        totalStars += rec.stars || 0;
        totalCorrect += rec.bestCorrect || 0;
        totalAttemptedQ += rec.total || (u.questions || []).length;
      }
    });

    const accuracy = totalAttemptedQ > 0 ? Math.round((totalCorrect / totalAttemptedQ) * 100) : null;
    let currentRank = RANKS[0] || { title: '啟航新水手', badge: '初登航道', minCleared: 0 };
    let nextRank = null;
    for (let i = 0; i < RANKS.length; i++) {
      if (cleared >= RANKS[i].minCleared) {
        currentRank = RANKS[i];
        nextRank = RANKS[i + 1] || null;
      }
    }

    return {
      cleared,
      totalUnits: UNITS.length,
      totalStars,
      maxStars: UNITS.length * 3,
      accuracy,
      attemptedUnits,
      totalCorrect,
      totalAttemptedQ,
      totalQuestionsAll,
      wrongCount: Object.keys(state.wrongBook).length,
      favCount: state.favorites.length + state.favQuestions.length,
      currentRank,
      nextRank
    };
  }

  function findNextRecommendedUnit() {
    const inActive = UNITS.find(u => u.ch === activeCh && isUnlocked(u) && !isCleared(u.id));
    if (inActive) return inActive;
    const anyOpen = UNITS.find(u => isUnlocked(u) && !isCleared(u.id));
    if (anyOpen) return anyOpen;
    return UNITS[0];
  }

  // ---------------- 更新頁首、Hero 與戰績儀表板 ----------------
  function updateHeaderAndDashboard() {
    const stats = getStatsSummary();

    const wrongBadge = document.getElementById('navWrongCount');
    const favBadge = document.getElementById('navFavCount');
    if (wrongBadge) wrongBadge.textContent = stats.wrongCount;
    if (favBadge) favBadge.textContent = stats.favCount;

    const modeBtn = document.getElementById('btnModeToggle');
    const mapDesc = document.getElementById('mapModeDesc');
    if (state.unlockMode === 'free') {
      modeBtn.classList.add('free-mode');
      modeBtn.innerHTML = `<i data-lucide="unlock"></i><span id="modeToggleText">自由探索</span>`;
      if (mapDesc) {
        mapDesc.textContent = '目前為「自由探索模式」：全書 39 個單元皆已開放，可自由挑選任一課次與文類進行練習或課堂導讀。';
      }
    } else {
      modeBtn.classList.remove('free-mode');
      modeBtn.innerHTML = `<i data-lucide="lock"></i><span id="modeToggleText">依序闖關</span>`;
      if (mapDesc) {
        mapDesc.textContent = '目前為「依序闖關模式」：每課第 1 單元預設開啟，答對率達 60% 即過關並解鎖下一單元（右上角可隨時切換自由探索）。';
      }
    }

    document.getElementById('fleetRankBadge').textContent = stats.currentRank.badge;
    document.getElementById('fleetRankTitle').textContent = stats.currentRank.title;
    document.getElementById('fleetRankNext').textContent = stats.nextRank
      ? `再通關 ${stats.nextRank.minCleared - stats.cleared} 個單元晉升「${stats.nextRank.title}」`
      : '恭喜達成最高榮耀「文意新8課大航海王」！';

    const studentTag = document.getElementById('fleetStudentTag');
    const pf = state.profile || {};
    if (studentTag) {
      if (pf.studentName || pf.className) {
        const parts = [pf.className, pf.seatNo ? `${pf.seatNo}號` : '', pf.studentName].filter(Boolean);
        studentTag.textContent = parts.join(' ');
        studentTag.style.display = 'inline-flex';
      } else {
        studentTag.style.display = 'none';
      }
    }

    document.getElementById('fleetClearedVal').textContent = stats.cleared;
    document.getElementById('fleetClearedBar').style.width = `${Math.min(100, (stats.cleared / (stats.totalUnits || 39)) * 100)}%`;

    document.getElementById('fleetStarsVal').textContent = stats.totalStars;
    document.getElementById('fleetStarsBar').style.width = `${Math.min(100, (stats.totalStars / (stats.maxStars || 117)) * 100)}%`;

    document.getElementById('fleetAccVal').textContent = stats.accuracy === null ? '--' : `${stats.accuracy}%`;
    document.getElementById('fleetExtraSub').textContent = stats.attemptedUnits > 0
      ? `已練 ${stats.attemptedUnits} 單元 · 最佳累計答對 ${stats.totalCorrect}/${stats.totalQuestionsAll} 題 · 錯題 ${stats.wrongCount} 題`
      : '點選下方任一單元立即展開航程';

    const nextU = findNextRecommendedUnit();
    const heroStartLabel = document.getElementById('heroStartLabel');
    if (heroStartLabel && nextU) {
      heroStartLabel.textContent = stats.attemptedUnits === 0
        ? `開始第 ${String(nextU.id).padStart(2, '0')} 關：${nextU.title}`
        : `繼續闖關（第 ${String(nextU.id).padStart(2, '0')} 關）`;
    }

    const soundBtn = document.getElementById('btnSoundToggle');
    if (soundBtn) soundBtn.textContent = state.soundEnabled ? '🔊 音效：開啟' : '🔇 音效：靜音';

    const autoRm = document.getElementById('wbAutoRemove');
    if (autoRm) autoRm.checked = !!state.autoRemoveWrong;

    const navProfileLabel = document.getElementById('navProfileLabel');
    if (navProfileLabel) {
      if (pf.studentName) {
        const clsPart = pf.className ? pf.className : '';
        const seatPart = pf.seatNo ? `-${pf.seatNo}` : '';
        navProfileLabel.textContent = `${clsPart}${seatPart} ${pf.studentName}`.trim();
      } else {
        navProfileLabel.textContent = '護照／成績單';
      }
    }

    if (window.Wenyi8Passport && typeof window.Wenyi8Passport.updateCloudIndicator === 'function') {
      window.Wenyi8Passport.updateCloudIndicator();
    }

    refreshIcons();
  }

  // ---------------- 主視圖切換 ----------------
  window.switchView = function (viewName) {
    if (!requireUnlocked()) return;
    const snap = window.Wenyi8Firebase?.getSnapshot();
    if (viewName === 'teacher' && (!snap || snap.role !== 'teacher')) {
      showToast('⚠️ 此專區僅限教師白名單帳號存取。');
      return;
    }

    stopTTS();
    currentView = viewName;

    document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.add('active');

    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    const navBtn = document.getElementById(`nav-${viewName}`);
    if (navBtn) navBtn.classList.add('active');

    const hero = document.getElementById('heroSection');
    const dash = document.getElementById('fleetDashboardWrap');
    const showTopChrome = viewName !== 'quiz' && viewName !== 'teacher';
    if (hero) hero.style.display = showTopChrome ? 'block' : 'none';
    if (dash) dash.style.display = showTopChrome ? 'block' : 'none';

    if (viewName === 'map') {
      renderChapterTabs();
      renderMapContent();
    } else if (viewName === 'strategy') {
      renderStrategyView();
    } else if (viewName === 'wrongbook') {
      populateWrongBookFilter();
      renderWrongBookView();
    } else if (viewName === 'favorites') {
      renderFavoritesView();
    } else if (viewName === 'passport') {
      if (window.Wenyi8Passport && typeof window.Wenyi8Passport.renderPassportView === 'function') {
        window.Wenyi8Passport.renderPassportView();
      }
    } else if (viewName === 'teacher') {
      if (window.Wenyi8Teacher && typeof window.Wenyi8Teacher.openDashboard === 'function') {
        window.Wenyi8Teacher.openDashboard();
      }
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
    refreshIcons();
  };

  window.backToMap = function () {
    switchView('map');
  };

  window.toggleUnlockMode = function () {
    if (!requireUnlocked()) return;
    const snap = window.Wenyi8Firebase?.getSnapshot();
    if (snap && snap.role === 'student' && snap.classConfig &&
        (snap.classConfig.unlockModeOverride === 'sequential' || snap.classConfig.unlockModeOverride === 'free')) {
      const modeName = snap.classConfig.unlockModeOverride === 'sequential' ? '依序闖關模式' : '自由探索模式';
      showToast(`🔒 老師已為本班設定統一採用「${modeName}」。`);
      return;
    }
    state.unlockMode = state.unlockMode === 'sequential' ? 'free' : 'sequential';
    persistState();
    updateHeaderAndDashboard();
    if (currentView === 'map') renderMapContent();
    showToast(
      state.unlockMode === 'free'
        ? '🔓 已切換為「自由探索模式」：全書 39 個單元全面開放！'
        : '🔒 已切換為「依序闖關模式」：逐關解鎖挑戰！'
    );
  };

  window.continueChallenge = function () {
    if (!requireUnlocked('闖關練習')) return;
    const nextU = findNextRecommendedUnit();
    if (nextU) openUnit(nextU.id);
  };

  // ---------------- 闖關地圖（卡片 / 目次全景 / 五大文類） ----------------
  window.setMapLayout = function (layout) {
    mapLayout = layout;
    document.getElementById('tabLayoutCards').classList.toggle('active', layout === 'cards');
    document.getElementById('tabLayoutMatrix').classList.toggle('active', layout === 'matrix');
    document.getElementById('tabLayoutGenre').classList.toggle('active', layout === 'genre');

    document.getElementById('chapterTabsWrap').style.display = layout === 'cards' ? 'block' : 'none';
    document.getElementById('mapCardsPanel').style.display = layout === 'cards' ? 'block' : 'none';
    document.getElementById('mapMatrixPanel').style.display = layout === 'matrix' ? 'block' : 'none';
    document.getElementById('mapGenrePanel').style.display = layout === 'genre' ? 'block' : 'none';

    renderMapContent();
  };

  function renderChapterTabs() {
    const container = document.getElementById('chapterTabsGrid');
    if (!container) return;

    const stats = getStatsSummary();
    const allPct = stats.totalUnits ? Math.round((stats.cleared / stats.totalUnits) * 100) : 0;

    const chCardsHtml = CHAPTERS.map(c => {
      const chUnits = UNITS.filter(u => u.ch === c.ch);
      const clearedCount = chUnits.filter(u => isCleared(u.id)).length;
      const pct = chUnits.length ? Math.round((clearedCount / chUnits.length) * 100) : 0;
      const isAct = activeCh === c.ch && mapFilter !== 'all39';

      return `
        <button class="vol-tab-card ${isAct ? 'active' : ''}"
                style="--vol-color:${c.color}; --vol-bg:${c.badgeBg};"
                onclick="selectChapter(${c.ch})">
          <div class="vol-tab-top">
            <span class="vol-code-pill">${escapeHtml(c.code)}</span>
            <span class="vol-progress-pill ${clearedCount === chUnits.length && chUnits.length > 0 ? 'completed' : ''}">
              ${clearedCount}/${chUnits.length}
            </span>
          </div>
          <div class="vol-tab-name serif">${escapeHtml(c.shortTitle)}</div>
          <div class="vol-tab-sub">${escapeHtml(c.subtitle)}</div>
          <div class="vol-tab-mini-bar">
            <div class="vol-tab-mini-fill" style="width:${pct}%"></div>
          </div>
        </button>
      `;
    }).join('');

    const allCardHtml = `
      <button class="vol-tab-card ${mapFilter === 'all39' ? 'active' : ''}"
              style="--vol-color:#b45309; --vol-bg:#fef3c7;"
              onclick="selectAllUnitsTab()">
        <div class="vol-tab-top">
          <span class="vol-code-pill">全書總覽</span>
          <span class="vol-progress-pill ${stats.cleared === stats.totalUnits && stats.totalUnits > 0 ? 'completed' : ''}">
            ${stats.cleared}/${stats.totalUnits}
          </span>
        </div>
        <div class="vol-tab-name serif">全部 39 單元</div>
        <div class="vol-tab-sub">383 題會考素養一次看</div>
        <div class="vol-tab-mini-bar">
          <div class="vol-tab-mini-fill" style="width:${allPct}%"></div>
        </div>
      </button>
    `;

    container.innerHTML = chCardsHtml + allCardHtml;
  }

  window.selectAllUnitsTab = function () {
    const btn = document.querySelector('#filterChips .filter-chip[data-filter="all39"]');
    setMapFilter('all39', btn);
  };

  window.selectChapter = function (chNum) {
    activeCh = chNum;
    if (mapFilter === 'all39') {
      mapFilter = 'all';
      document.querySelectorAll('#filterChips .filter-chip').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === 'all');
      });
    }
    if (mapLayout !== 'cards') setMapLayout('cards');
    else {
      renderChapterTabs();
      renderMapContent();
    }
  };

  window.setMapFilter = function (filterVal, btnEl) {
    mapFilter = filterVal;
    document.querySelectorAll('#filterChips .filter-chip').forEach(b => b.classList.remove('active'));
    if (btnEl) btnEl.classList.add('active');
    renderChapterTabs();
    renderMapContent();
  };

  function unitMatchesFilterAndQuery(u, query) {
    const rec = state.records[u.id];
    if (mapFilter === 'uncleared' && isCleared(u.id)) return false;
    if (mapFilter === 'cleared' && !isCleared(u.id)) return false;
    if (mapFilter === 'not3star' && (rec && rec.stars === 3)) return false;

    if (query) {
      const chInfo = CHAPTERS.find(c => c.ch === u.ch);
      const hay = [
        String(u.id),
        u.title,
        u.lessonName,
        u.genre,
        u.page,
        u.preview,
        (u.sampleAuthors || []).join(' '),
        chInfo ? `${chInfo.title} ${chInfo.subtitle} ${chInfo.skillTag}` : ''
      ].join(' ').toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  }

  window.renderMapContent = function () {
    const query = (document.getElementById('mapSearchInput')?.value || '').trim().toLowerCase();
    if (mapLayout === 'cards') renderStageCardsView(query);
    else if (mapLayout === 'matrix') renderMatrixView(query);
    else if (mapLayout === 'genre') renderGenreView(query);
    refreshIcons();
  };

  function renderStageCardsView(query) {
    const bannerEl = document.getElementById('chapterBanner');
    const gridEl = document.getElementById('stagesGrid');
    if (!gridEl) return;

    const searchAcrossAll = query.length > 0 || mapFilter === 'all39';
    let list = searchAcrossAll ? [...UNITS] : UNITS.filter(u => u.ch === activeCh);
    list = list.filter(u => unitMatchesFilterAndQuery(u, query));

    if (bannerEl) {
      if (searchAcrossAll) {
        bannerEl.style.borderLeftColor = 'var(--ocean-primary)';
        bannerEl.innerHTML = `
          <div>
            <h3 class="serif">${query ? `搜尋「${escapeHtml(query)}」的結果` : '《文意新 8 課》全書 39 單元總覽'}</h3>
            <p>共找到 <strong>${list.length}</strong> 個符合條件的閱讀測驗單元</p>
          </div>
          <div class="volume-banner-meta">
            <span class="meta-pill">8 大專題課＋2 回成果驗收</span>
            <button class="meta-pill pdf-link" onclick="openAnthologyModal()">📚 全套詳解講義合訂本 PDF</button>
          </div>
        `;
      } else {
        const chInfo = CHAPTERS.find(c => c.ch === activeCh) || CHAPTERS[0];
        const chUnits = UNITS.filter(u => u.ch === activeCh);
        const chCleared = chUnits.filter(u => isCleared(u.id)).length;
        const chStars = chUnits.reduce((s, u) => s + ((state.records[u.id]?.stars) || 0), 0);
        const chTotalQ = chUnits.reduce((s, u) => s + u.questions.length, 0);
        bannerEl.style.borderLeftColor = chInfo.color;
        bannerEl.innerHTML = `
          <div>
            <h3 class="serif">${escapeHtml(chInfo.title)} — 「${escapeHtml(chInfo.subtitle)}」</h3>
            <p>${escapeHtml(chInfo.description)}</p>
          </div>
          <div class="volume-banner-meta">
            <span class="meta-pill">通關：${chCleared} / ${chUnits.length} 單元</span>
            <span class="meta-pill">星數：${chStars} / ${chUnits.length * 3} ★</span>
            <span class="meta-pill">共 ${chTotalQ} 題</span>
            <a href="${escapeHtml(chInfo.anthology)}" target="_blank" rel="noopener" class="meta-pill pdf-link">
              📚 本課合訂本詳解 PDF
            </a>
          </div>
        `;
      }
    }

    if (list.length === 0) {
      gridEl.innerHTML = `
        <div class="empty-state-box" style="grid-column:1/-1;">
          <h3 class="serif">找不到符合條件的單元</h3>
          <p>請嘗試更換搜尋關鍵字或切換上方篩選條件。</p>
        </div>
      `;
      return;
    }

    gridEl.innerHTML = list.map(u => buildStageCardHtml(u)).join('');
  }

  function buildStageCardHtml(u) {
    const unlocked = isUnlocked(u);
    const rec = state.records[u.id];
    const cleared = isCleared(u.id);
    const starred = state.favorites.includes(u.id);
    const chInfo = CHAPTERS.find(c => c.ch === u.ch);
    const numStr = String(u.id).padStart(2, '0');

    let statusPillHtml = `<span class="stage-score-pill pending">待挑戰・${u.questions.length} 題</span>`;
    let ctaText = '進入闖關 ➔';
    if (!unlocked) {
      statusPillHtml = `<span class="stage-score-pill locked">🔒 未解鎖</span>`;
      ctaText = '通關前關解鎖';
    } else if (cleared) {
      const pct = Math.round((rec.bestRate || 0) * 100);
      statusPillHtml = `<span class="stage-score-pill">最佳 ${rec.bestCorrect}/${rec.total} (${pct}%)</span>`;
      ctaText = '再次精練 ➔';
    } else if (rec) {
      const pct = Math.round((rec.bestRate || 0) * 100);
      statusPillHtml = `<span class="stage-score-pill pending">上次 ${rec.bestCorrect}/${rec.total} (${pct}%)</span>`;
      ctaText = '捲土重來 ➔';
    }

    const authorsHtml = (u.sampleAuthors || []).slice(0, 2)
      .map(a => `<span class="tag-pill">${escapeHtml(a.length > 14 ? a.slice(0, 14) + '…' : a)}</span>`).join('');

    return `
      <div class="stage-card ${cleared ? 'cleared' : ''} ${!unlocked ? 'locked' : ''}"
           onclick="handleStageClick(${u.id})">
        <div class="stage-card-header">
          <div class="stage-num-badge">${numStr}</div>
          <div class="stage-main-info">
            <div class="stage-title-row">
              <span class="stage-title serif">${escapeHtml(u.title)}</span>
              <button class="star-fav-btn ${starred ? 'starred' : ''}"
                      onclick="event.stopPropagation(); toggleFavoriteUnit(${u.id})"
                      title="${starred ? '取消收藏本單元' : '加入收藏本單元'}">★</button>
            </div>
            <div class="stage-source">${escapeHtml(chInfo ? chInfo.code : '')}・原書 ${escapeHtml(u.page)}・全 ${u.questions.length} 題</div>
          </div>
          <div class="stage-status-right">
            <div class="star-row">${renderStarsHtml(rec ? rec.stars : 0)}</div>
            ${statusPillHtml}
          </div>
        </div>

        <div class="stage-preview serif">${escapeHtml(u.preview || '')}</div>

        <div class="stage-footer">
          <div class="stage-tags">
            <span class="tag-pill idiom">${escapeHtml(u.genre)}</span>
            ${authorsHtml}
          </div>
          <div class="stage-card-actions">
            <a href="${escapeHtml(u.handout)}" target="_blank" rel="noopener"
               class="stage-pdf-btn" onclick="event.stopPropagation()" title="開啟本單元詳解講義 PDF">
              📖 詳解講義
            </a>
            <span class="stage-cta">${ctaText}</span>
          </div>
        </div>
      </div>
    `;
  }

  function renderMatrixView(query) {
    const tbody = document.getElementById('matrixTableBody');
    const appendixEl = document.getElementById('matrixAppendixGrid');
    if (!tbody) return;

    const genreKeys = GENRES.map(g => g.key);
    let rowsHtml = '';

    CHAPTERS.filter(c => c.ch <= 8).forEach(ch => {
      let cellsHtml = `
        <th class="row-chapter-header">
          <span class="chapter-badge-sm" style="background:${ch.color};">${escapeHtml(ch.code)}</span>
          <div class="chapter-name-sm serif">${escapeHtml(ch.shortTitle)}</div>
          <div class="chapter-sub-sm">「${escapeHtml(ch.subtitle)}」</div>
          <a href="${escapeHtml(ch.anthology)}" target="_blank" rel="noopener"
             style="display:inline-block;margin-top:6px;font-size:0.73rem;color:#b45309;background:#fffbeb;border:1px solid #fcd34d;border-radius:6px;padding:2px 7px;text-decoration:none;font-weight:800;">
            📚 本課合訂本
          </a>
        </th>
      `;

      genreKeys.forEach(gKey => {
        const u = UNITS.find(item => item.ch === ch.ch && item.genre === gKey);
        if (!u) {
          cellsHtml += `<td><div class="rest-box"><span>🚴‍♂️</span><span>會考無此分類</span></div></td>`;
        } else {
          const visible = unitMatchesFilterAndQuery(u, query);
          const unlocked = isUnlocked(u);
          const cleared = isCleared(u.id);
          const rec = state.records[u.id];
          const pctText = rec ? `${Math.round((rec.bestRate || 0) * 100)}%` : `${u.questions.length}題`;

          cellsHtml += `
            <td style="opacity:${visible ? '1' : '0.22'};">
              <div class="matrix-unit-box ${cleared ? 'cleared' : ''} ${!unlocked ? 'locked' : ''}">
                <div class="matrix-unit-top">
                  <span class="matrix-page-tag">${escapeHtml(u.page)}</span>
                  <span class="star-row" style="font-size:0.82rem;">${renderStarsHtml(rec ? rec.stars : 0)}</span>
                </div>
                <div class="matrix-btns">
                  <a href="${escapeHtml(u.handout)}" target="_blank" rel="noopener" class="matrix-btn pdf">📖 詳解講義</a>
                  <button class="matrix-btn play ${!unlocked ? 'locked' : ''}" onclick="handleStageClick(${u.id})">
                    ${unlocked ? (cleared ? `✔ 精練 (${pctText})` : `⚔️ 闖關 (${pctText})`) : '🔒 待解鎖'}
                  </button>
                </div>
              </div>
            </td>
          `;
        }
      });

      rowsHtml += `<tr>${cellsHtml}</tr>`;
    });

    tbody.innerHTML = rowsHtml;

    // 底部成果驗收列
    const revUnits = UNITS.filter(u => u.ch === 9);
    if (appendixEl) {
      appendixEl.innerHTML = revUnits.map(u => {
        const unlocked = isUnlocked(u);
        const cleared = isCleared(u.id);
        const rec = state.records[u.id];
        const pctText = rec ? `最佳 ${rec.bestCorrect}/${rec.total} (${Math.round((rec.bestRate || 0) * 100)}%)` : `全 ${u.questions.length} 題`;
        return `
          <div class="appendix-card" style="border-left-color:${u.id === 38 ? '#0f766e' : '#4338ca'};">
            <div>
              <div class="serif" style="font-size:1.05rem;font-weight:900;color:var(--ocean-deep);">
                ${u.id === 38 ? '🎯' : '🏆'} ${escapeHtml(u.title)}
              </div>
              <div style="font-size:0.8rem;color:var(--gray);margin:2px 0 4px;">原書 ${escapeHtml(u.page)} ｜ ${pctText}</div>
              <div class="star-row" style="font-size:0.95rem;">${renderStarsHtml(rec ? rec.stars : 0)}</div>
            </div>
            <div class="matrix-btns" style="min-width:128px;">
              <a href="${escapeHtml(u.handout)}" target="_blank" rel="noopener" class="matrix-btn pdf">📖 詳解講義</a>
              <button class="matrix-btn play ${!unlocked ? 'locked' : ''}" onclick="handleStageClick(${u.id})">
                ${unlocked ? (cleared ? '✔ 再次挑戰' : '⚔️ 進入驗收') : '🔒 通過(一)解鎖'}
              </button>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  function renderGenreView(query) {
    const wrap = document.getElementById('genreSectionsWrap');
    if (!wrap) return;

    wrap.innerHTML = GENRES.map(g => {
      const matched = UNITS.filter(u => u.genre === g.key && unitMatchesFilterAndQuery(u, query));
      const clearedCount = matched.filter(u => isCleared(u.id)).length;
      return `
        <div class="genre-block">
          <div class="genre-block-head">
            <div class="genre-block-title serif">
              <span>${g.icon}</span>
              <span>【${escapeHtml(g.key)}】貫穿八課專題</span>
              <span class="tag-pill diff-1">${clearedCount} / ${matched.length} 通關</span>
            </div>
            <div class="genre-tip-pill">💡 ${escapeHtml(g.tip)}</div>
          </div>
          ${matched.length > 0
            ? `<div class="stages-grid">${matched.map(u => buildStageCardHtml(u)).join('')}</div>`
            : `<div class="empty-state-box"><p>此文類目前無符合篩選條件的單元。</p></div>`
          }
        </div>
      `;
    }).join('');
  }

  window.handleStageClick = function (unitId) {
    const u = UNITS.find(item => item.id === unitId);
    if (!u) return;
    if (!isUnlocked(u)) {
      showToast('🔒 請先通過本課上一單元（答對率 ≥ 60%），或點右上角切換「自由探索」模式立即全開！');
      return;
    }
    openUnit(unitId);
  };

  // ---------------- 開啟單元測驗 / 錯題特訓工作區 ----------------
  window.openUnit = function (unitId, jumpToQIdx) {
    if (!requireUnlocked('單元測驗')) return;
    const u = UNITS.find(item => item.id === unitId);
    if (!u) return;

    stopTTS();
    isWrongDrill = false;
    currentUnit = u;
    activeCh = u.ch;
    currentAnswers = {};
    instantRevealed = {};
    isSubmitted = false;
    showWrongOnly = false;
    focusIndex = typeof jumpToQIdx === 'number' && jumpToQIdx >= 0 && jumpToQIdx < u.questions.length ? jumpToQIdx : 0;

    renderQuizWorkspace();
    switchView('quiz');

    if (typeof jumpToQIdx === 'number' && state.quizLayoutMode === 'list') {
      setTimeout(() => {
        const el = document.getElementById(`qcard-${jumpToQIdx}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 150);
    }
  };

  window.startWrongBookDrill = function () {
    const chFilter = document.getElementById('wbChapterFilter')?.value || 'all';
    const entries = getFilteredWrongEntries(chFilter);
    if (entries.length === 0) {
      showToast('目前沒有錯題可以特訓喔！');
      return;
    }

    stopTTS();
    isWrongDrill = true;
    currentUnit = {
      id: -1,
      ch: 0,
      stage: 1,
      lessonName: '錯題特訓',
      genre: '弱點專攻',
      title: chFilter === 'all' ? `個人錯題特訓卷（共 ${entries.length} 題）` : `第 ${chFilter} 課錯題特訓卷（共 ${entries.length} 題）`,
      page: '錯題精選',
      handout: '',
      questions: entries.map(e => ({
        ...e.qObj,
        _originUnitId: e.unit.id,
        _originUnitTitle: e.unit.title,
        _originQIndex: e.item.qIndex
      }))
    };

    currentAnswers = {};
    instantRevealed = {};
    isSubmitted = false;
    showWrongOnly = false;
    focusIndex = 0;

    renderQuizWorkspace();
    switchView('quiz');
    showToast(`⚡ 已啟動錯題特訓測驗（共 ${entries.length} 題），答對即可移出錯題本！`);
  };

  function renderQuizWorkspace() {
    const u = currentUnit;
    if (!u) return;

    const chInfo = CHAPTERS.find(c => c.ch === u.ch);
    const pillEl = document.getElementById('qzChapterPill');
    if (pillEl) {
      if (isWrongDrill) {
        pillEl.textContent = '⚡ 錯題特訓';
        pillEl.style.background = '#fee2e2';
        pillEl.style.color = '#991b1b';
      } else {
        pillEl.textContent = `${chInfo ? chInfo.code : ''}・第 ${String(u.id).padStart(2, '0')} 關`;
        pillEl.style.background = chInfo ? chInfo.badgeBg : 'var(--ocean-soft)';
        pillEl.style.color = chInfo ? chInfo.color : 'var(--ocean-deep)';
      }
    }

    document.getElementById('qzUnitTitle').textContent = u.title;
    document.getElementById('qzPagePill').textContent = isWrongDrill ? `全 ${u.questions.length} 題` : `原書 ${u.page}・${u.questions.length} 題`;

    const handoutBtn = document.getElementById('qzHandoutBtn');
    if (handoutBtn) {
      if (u.handout && isPdfAllowedForCurrentUser()) {
        handoutBtn.href = u.handout;
        handoutBtn.style.display = 'inline-flex';
      } else {
        handoutBtn.style.display = 'none';
      }
    }

    const favBtn = document.getElementById('qzFavBtn');
    if (favBtn) {
      favBtn.style.display = isWrongDrill ? 'none' : 'inline-block';
      favBtn.classList.toggle('starred', state.favorites.includes(u.id));
    }

    // 上下單元按鈕
    const prevU = !isWrongDrill ? UNITS.find(x => x.id === u.id - 1) : null;
    const nextU = !isWrongDrill ? UNITS.find(x => x.id === u.id + 1) : null;
    const btnPrev = document.getElementById('btnPrevUnit');
    const btnNext = document.getElementById('btnNextUnit');
    if (btnPrev) {
      btnPrev.style.display = isWrongDrill ? 'none' : 'inline-flex';
      btnPrev.disabled = !prevU;
    }
    if (btnNext) {
      btnNext.style.display = isWrongDrill ? 'none' : 'inline-flex';
      btnNext.disabled = !nextU || !isUnlocked(nextU);
    }

    // 同步控制按鈕狀態
    document.getElementById('btnPracticeExam').classList.toggle('active', state.quizCheckMode === 'exam');
    document.getElementById('btnPracticeInstant').classList.toggle('active', state.quizCheckMode === 'instant');
    document.getElementById('btnQuizFocus').classList.toggle('active', state.quizLayoutMode === 'focus');
    document.getElementById('btnQuizList').classList.toggle('active', state.quizLayoutMode === 'list');

    applyFontSizeClass(document.getElementById('quizQuestionsList'));

    const wrongOnlyBtn = document.getElementById('btnWrongOnlyFilter');
    if (wrongOnlyBtn) {
      wrongOnlyBtn.style.display = isSubmitted ? 'inline-flex' : 'none';
      wrongOnlyBtn.classList.toggle('active', showWrongOnly);
      document.getElementById('wrongOnlyLabel').textContent = showWrongOnly ? '顯示全部題目' : '只看答錯題';
    }

    const resCard = document.getElementById('resultSummaryCard');
    if (resCard && !isSubmitted) {
      resCard.classList.remove('visible', 'failed');
    }

    const submitBar = document.getElementById('submitBar');
    if (submitBar) {
      submitBar.style.display = (!isSubmitted && state.quizCheckMode === 'exam') ? 'flex' : 'none';
    }

    renderQuizNavDots();
    renderQuizQuestions();
    updateQuizProgressUI();
    refreshIcons();
  }

  window.setQuizCheckMode = function (mode) {
    if (state.quizCheckMode === mode) return;
    if (Object.keys(currentAnswers).length > 0 && !isSubmitted) {
      if (!confirm('切換批改模式會清除目前尚未交卷的作答選項，確定切換嗎？')) return;
      currentAnswers = {};
      instantRevealed = {};
    }
    state.quizCheckMode = mode;
    persistState();
    renderQuizWorkspace();
    showToast(mode === 'instant' ? '⚡ 已切換為「逐題即時批改」：每選一題立刻展開三色螢光筆詳解！' : '📋 已切換為「整卷交卷模式」：全部答完一次交卷結算星等！');
  };

  window.setQuizLayoutMode = function (mode) {
    state.quizLayoutMode = mode;
    persistState();
    renderQuizWorkspace();
  };

  window.toggleShowWrongOnly = function () {
    showWrongOnly = !showWrongOnly;
    renderQuizWorkspace();
  };

  function isQuestionRevealed(qIdx) {
    return isSubmitted || (state.quizCheckMode === 'instant' && !!instantRevealed[qIdx]);
  }

  function renderQuizNavDots() {
    const container = document.getElementById('quizNavDots');
    if (!container || !currentUnit) return;

    container.innerHTML = currentUnit.questions.map((q, idx) => {
      const chosen = currentAnswers[idx];
      const revealed = isQuestionRevealed(idx);
      let cls = '';
      if (revealed && chosen) {
        cls = chosen === q.answer ? 'correct' : 'wrong';
      } else if (chosen) {
        cls = 'answered';
      }
      if (state.quizLayoutMode === 'focus' && idx === focusIndex) {
        cls += ' current';
      }
      return `<button class="q-dot ${cls}" onclick="jumpToQuestion(${idx})">${idx + 1}</button>`;
    }).join('');
  }

  window.jumpToQuestion = function (idx) {
    if (!currentUnit) return;
    focusIndex = idx;
    if (state.quizLayoutMode === 'focus') {
      renderQuizNavDots();
      renderQuizQuestions();
      window.scrollTo({ top: 120, behavior: 'smooth' });
    } else {
      const card = document.getElementById(`qcard-${idx}`);
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  window.moveFocusQuestion = function (delta) {
    if (!currentUnit) return;
    const nextIdx = focusIndex + delta;
    if (nextIdx >= 0 && nextIdx < currentUnit.questions.length) {
      focusIndex = nextIdx;
      renderQuizNavDots();
      renderQuizQuestions();
      window.scrollTo({ top: 120, behavior: 'smooth' });
    }
  };

  function renderQuizQuestions() {
    const u = currentUnit;
    const container = document.getElementById('quizQuestionsList');
    const pager = document.getElementById('focusPagerBar');
    if (!u || !container) return;

    let indices = u.questions.map((_, i) => i);
    if (isSubmitted && showWrongOnly) {
      indices = indices.filter(i => currentAnswers[i] !== u.questions[i].answer);
      if (indices.length === 0) {
        container.innerHTML = `<div class="empty-state-box"><h3 class="serif">🎉 太棒了！本單元全對，沒有答錯的題目！</h3></div>`;
        if (pager) pager.style.display = 'none';
        return;
      }
    }

    if (state.quizLayoutMode === 'focus') {
      if (!indices.includes(focusIndex)) focusIndex = indices[0];
      const pos = indices.indexOf(focusIndex);
      container.innerHTML = buildQuestionCardHtml(u.questions[focusIndex], focusIndex);
      if (pager) {
        pager.style.display = 'flex';
        document.getElementById('focusPagerInfo').textContent = `第 ${focusIndex + 1} / ${u.questions.length} 題`;
        document.getElementById('btnFocusPrev').disabled = pos <= 0;
        document.getElementById('btnFocusNext').disabled = pos >= indices.length - 1;
      }
    } else {
      if (pager) pager.style.display = 'none';
      container.innerHTML = indices.map(idx => buildQuestionCardHtml(u.questions[idx], idx)).join('');
    }

    // 綁定圖片點擊放大事件
    container.querySelectorAll('.passage-img').forEach(img => {
      img.title = '點擊放大檢視圖表';
      img.onclick = () => openImgLightbox(img.getAttribute('src'), img.getAttribute('alt') || '圖表檢視');
    });

    refreshIcons();
  }

  function buildQuestionCardHtml(q, qIdx) {
    const u = currentUnit;
    const chosen = currentAnswers[qIdx];
    const revealed = isQuestionRevealed(qIdx);
    const originUnitId = isWrongDrill ? q._originUnitId : u.id;
    const originQIdx = isWrongDrill ? q._originQIndex : qIdx;
    const favQKey = `${originUnitId}_${originQIdx}`;
    const isFavQ = state.favQuestions.includes(favQKey);

    let cardCls = '';
    let statusTagHtml = '';
    if (revealed && chosen) {
      const right = chosen === q.answer;
      cardCls = right ? 'is-correct' : 'is-wrong';
      statusTagHtml = right
        ? `<span class="q-status-tag correct">✔ 答對了</span>`
        : `<span class="q-status-tag wrong">✘ 答錯（正解：${q.answer}）</span>`;
    }

    const passageHtml = revealed ? (q.passageHighlight || q.passage || '') : (q.passage || '');
    const imgBlock = q.img_html ? `<div class="passage-img-wrap">${q.img_html}<div class="img-zoom-hint">🔍 點擊圖表可放大檢視</div></div>` : '';
    const subCatHtml = q.subCategory ? `<span class="q-subcat-pill">考點：${escapeHtml(q.subCategory)}</span>` : '';
    const originTagHtml = isWrongDrill ? `<span class="q-type-pill">${escapeHtml(q._originUnitTitle)}・第 ${originQIdx + 1} 題</span>` : '';

    const notesHtml = (q.notes && q.notes.trim()) ? `
      <div class="notes-box">
        <div class="notes-title">📌【生難字詞注釋】</div>
        <div>${escapeHtml(q.notes)}</div>
      </div>
    ` : '';

    const optionsHtml = (q.options || []).map(opt => {
      let optCls = '';
      let markTag = '';
      if (!revealed) {
        if (chosen === opt.key) optCls = 'selected';
      } else {
        if (opt.key === q.answer) {
          optCls = 'correct-answer';
          markTag = chosen === opt.key
            ? `<span class="opt-mark-tag" style="color:var(--emerald);">✔ 你的正解</span>`
            : `<span class="opt-mark-tag" style="color:var(--emerald);">✔ 正確答案</span>`;
        } else if (chosen === opt.key) {
          optCls = 'wrong-selected';
          markTag = `<span class="opt-mark-tag" style="color:var(--danger);">✘ 你的選擇</span>`;
        }
      }

      return `
        <button class="option-item ${optCls}"
                ${revealed ? 'disabled' : ''}
                onclick="selectOption(${qIdx}, '${opt.key}')">
          <span class="option-letter">${opt.key}</span>
          <span>${opt.text}</span>
          ${markTag}
        </button>
      `;
    }).join('');

    const transHtml = (q.translation && q.translation.trim()) ? `
      <div class="translation-box">
        <div class="translation-header">🌐【現代白話語譯】</div>
        <div>${escapeHtml(q.translation)}</div>
      </div>
    ` : '';

    const optAnalysisHtml = (q.optionAnalysis && q.optionAnalysis.length) ? `
      <div class="option-analysis-box">
        <div style="font-weight:900;color:var(--ocean-deep);margin-bottom:0.55rem;">📝【選項逐項深入剖析】</div>
        ${q.optionAnalysis.map(a => `
          <div class="analysis-item">
            <span class="analysis-tag ${a.status === 'correct' ? 'is-correct' : 'is-wrong'}">(${a.key}) ${a.status === 'correct' ? '✅ 正解' : '❌ 誤'}</span>
            <span>${a.reason}</span>
          </div>
        `).join('')}
      </div>
    ` : '';

    const isThisSpeaking = speakingQIdx === qIdx;

    return `
      <div class="question-card ${cardCls}" id="qcard-${qIdx}">
        <div class="q-meta">
          <div class="q-meta-left">
            <span class="q-num-pill">第 ${qIdx + 1} 題</span>
            <span class="q-type-pill">${escapeHtml(q.category || u.genre)}</span>
            ${subCatHtml}
            ${originTagHtml}
          </div>
          <div class="q-meta-right">
            ${statusTagHtml}
            <button class="tool-chip ${isThisSpeaking ? 'active' : ''}" onclick="toggleQuestionTTS(${qIdx})" title="朗讀本題文本與題幹">
              <i data-lucide="volume-2"></i> <span>${isThisSpeaking ? '停止' : '朗讀'}</span>
            </button>
            <button class="star-fav-btn ${isFavQ ? 'starred' : ''}"
                    onclick="toggleFavoriteQuestion(${originUnitId}, ${originQIdx})"
                    title="${isFavQ ? '取消收藏此題' : '星號收藏此題'}">★</button>
          </div>
        </div>

        ${(imgBlock || passageHtml) ? `
          <div class="passage-text-box">
            ${imgBlock}
            ${passageHtml ? `<div class="passage-text-body serif">${passageHtml}</div>` : ''}
            ${q.author ? `<span class="passage-author">—— ${escapeHtml(q.author)}</span>` : ''}
          </div>
        ` : ''}

        ${notesHtml}

        <div class="q-stem">${q.stem}</div>

        <div class="options-list">${optionsHtml}</div>

        <div class="explanation-card ${revealed ? 'visible' : ''}" id="exp-${qIdx}">
          <div class="explanation-header">
            <div class="explanation-title">📚【核心詳解與三色螢光筆理路】正解：(${q.answer})</div>
            <div class="hl-legend">
              <div class="legend-item"><span class="legend-dot" style="background:#facc15"></span> 黃：核心證據</div>
              <div class="legend-item"><span class="legend-dot" style="background:#f43f5e"></span> 粉：轉折／標點</div>
              <div class="legend-item"><span class="legend-dot" style="background:#10b981"></span> 綠：推論／主旨</div>
            </div>
          </div>
          <div class="clue-box">
            <div class="clue-label">🎯【解題之眼・直擊死穴】</div>
            <div>${q.clue || ''}</div>
          </div>
          <div class="exp-paragraph">${q.explanation || ''}</div>
          ${transHtml}
          ${optAnalysisHtml}
        </div>
      </div>
    `;
  }

  window.selectOption = function (qIdx, optKey) {
    if (!currentUnit || isQuestionRevealed(qIdx)) return;
    currentAnswers[qIdx] = optKey;

    const card = document.getElementById(`qcard-${qIdx}`);
    if (card) card.classList.remove('unanswered-highlight');

    if (state.quizCheckMode === 'instant') {
      const q = currentUnit.questions[qIdx];
      const right = optKey === q.answer;
      instantRevealed[qIdx] = true;
      playSingleTone(right);

      // 即時寫入或移出錯題本
      const originUnitId = isWrongDrill ? q._originUnitId : currentUnit.id;
      const originQIdx = isWrongDrill ? q._originQIndex : qIdx;
      const wbKey = `${originUnitId}_${originQIdx}`;
      if (right) {
        if (state.autoRemoveWrong && state.wrongBook[wbKey]) {
          delete state.wrongBook[wbKey];
          showToast('✔ 答對了！本題已熟練並自動移出錯題本！');
        }
      } else {
        const prev = state.wrongBook[wbKey];
        state.wrongBook[wbKey] = {
          unitId: originUnitId,
          qIndex: originQIdx,
          wrongCount: prev ? (prev.wrongCount || 1) + 1 : 1,
          lastTime: Date.now()
        };
      }
      persistState();
      updateHeaderAndDashboard();

      // 若本單元全部題目都已即時作答完畢，自動結算通關！
      if (Object.keys(instantRevealed).length === currentUnit.questions.length) {
        finalizeQuizResult(true);
        return;
      }
    }

    renderQuizNavDots();
    renderQuizQuestions();
    updateQuizProgressUI();
  };

  function updateQuizProgressUI() {
    if (!currentUnit) return;
    const total = currentUnit.questions.length;
    const answered = Object.keys(currentAnswers).length;
    const liveEl = document.getElementById('quizLiveStat');
    if (liveEl) {
      if (isSubmitted || state.quizCheckMode === 'instant') {
        const revealedKeys = Object.keys(currentAnswers).filter(k => isQuestionRevealed(Number(k)));
        const rightCnt = revealedKeys.filter(k => currentAnswers[k] === currentUnit.questions[Number(k)].answer).length;
        const acc = revealedKeys.length > 0 ? Math.round((rightCnt / revealedKeys.length) * 100) : null;
        liveEl.textContent = acc !== null
          ? `已答 ${answered}/${total} 題 · 答對 ${rightCnt} 題 (${acc}%)`
          : `已作答 ${answered} / ${total} 題`;
      } else {
        liveEl.textContent = `已作答 ${answered} / ${total} 題`;
      }
    }
    const subEl = document.getElementById('submitProgressText');
    if (subEl) {
      subEl.innerHTML = `已作答 <strong style="color:var(--ocean-primary);">${answered}</strong> / ${total} 題`;
    }
  }

  window.submitCurrentQuiz = function () {
    if (!currentUnit || isSubmitted) return;
    const total = currentUnit.questions.length;
    const missingIdx = currentUnit.questions.findIndex((_, i) => !currentAnswers[i]);
    if (missingIdx !== -1) {
      if (state.quizLayoutMode === 'focus') {
        focusIndex = missingIdx;
        renderQuizNavDots();
        renderQuizQuestions();
      }
      setTimeout(() => {
        const card = document.getElementById(`qcard-${missingIdx}`);
        if (card) {
          card.classList.add('unanswered-highlight');
          card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 40);
      showToast(`✏️ 第 ${missingIdx + 1} 題尚未作答，請完成後再交卷！`);
      return;
    }
    finalizeQuizResult(false);
  };

  function finalizeQuizResult(fromInstantMode) {
    const u = currentUnit;
    if (!u) return;
    isSubmitted = true;

    const total = u.questions.length;
    let correctCount = 0;
    let addedWrong = 0;
    let removedWrong = 0;
    const wrongItemsForCloud = [];

    u.questions.forEach((q, qIdx) => {
      const originUnitId = isWrongDrill ? q._originUnitId : u.id;
      const originQIdx = isWrongDrill ? q._originQIndex : qIdx;
      const wbKey = `${originUnitId}_${originQIdx}`;
      const isRight = currentAnswers[qIdx] === q.answer;

      if (isRight) {
        correctCount++;
        if (!fromInstantMode && state.autoRemoveWrong && state.wrongBook[wbKey]) {
          delete state.wrongBook[wbKey];
          removedWrong++;
        }
      } else {
        if (!fromInstantMode) {
          const prev = state.wrongBook[wbKey];
          state.wrongBook[wbKey] = {
            unitId: originUnitId,
            qIndex: originQIdx,
            wrongCount: prev ? (prev.wrongCount || 1) + 1 : 1,
            lastTime: Date.now()
          };
          addedWrong++;
        }
        wrongItemsForCloud.push({
          unitId: originUnitId,
          qIndex: originQIdx,
          title: isWrongDrill ? q._originUnitTitle : u.title,
          qNum: originQIdx + 1,
          chosen: currentAnswers[qIdx] || '',
          correctAnswer: q.answer,
          type: q.subCategory || q.category || u.genre
        });
      }
    });

    const rate = total > 0 ? correctCount / total : 0;
    const pct = Math.round(rate * 100);
    const stars = calcStars(correctCount, total);
    const passed = stars >= 1;

    let wasClearedBefore = false;
    if (!isWrongDrill) {
      const prevRec = state.records[u.id];
      wasClearedBefore = !!(prevRec && prevRec.stars >= 1);
      state.records[u.id] = {
        bestCorrect: Math.max(correctCount, prevRec?.bestCorrect || 0),
        total,
        bestRate: Math.max(rate, prevRec?.bestRate || 0),
        stars: Math.max(stars, prevRec?.stars || 0),
        attempts: (prevRec?.attempts || 0) + 1,
        lastPlayed: Date.now()
      };
    }

    // 寫入個人學習歷程時間軸
    state.history.unshift({
      ts: Date.now(),
      unitId: u.id,
      title: u.title,
      correct: correctCount,
      total,
      rate: pct,
      stars,
      passed,
      mode: isWrongDrill ? '錯題特訓' : (fromInstantMode ? '逐題練習' : '整卷闖關')
    });
    if (state.history.length > 80) state.history = state.history.slice(0, 80);

    persistState();
    updateHeaderAndDashboard();
    renderQuizWorkspace();

    // 呈現結算卡片
    const resCard = document.getElementById('resultSummaryCard');
    resCard.classList.add('visible');
    resCard.classList.toggle('failed', !passed);

    let titleMsg = '💪 再接再厲！';
    if (isWrongDrill) {
      titleMsg = stars === 3 ? '🏆 錯題全數制霸！弱點清零！' : '⚡ 錯題特訓完成！實力大進！';
    } else if (stars === 3) {
      titleMsg = '🏆 滿分通關！國文航道強者風範！';
    } else if (stars === 2) {
      titleMsg = '🎉 優秀過關！文意掌握相當精準！';
    } else if (stars === 1) {
      titleMsg = '✨ 達標過關！成功解鎖下一關！';
    }

    document.getElementById('resBadgeTitle').textContent = titleMsg;
    document.getElementById('resStarsBig').innerHTML = renderStarsHtml(stars);

    const nextU = !isWrongDrill ? UNITS.find(x => x.id === u.id + 1) : null;
    let extraHint = '';
    if (!isWrongDrill) {
      if (passed && !wasClearedBefore && nextU && nextU.ch === u.ch) {
        extraHint = `｜🔓 已解鎖下一關〈${nextU.title}〉！`;
      } else if (!passed) {
        extraHint = '｜答對率達 60% 即可過關，先詳閱三色螢光筆與解題之眼吧！';
      }
    }
    if (addedWrong > 0) extraHint += `（${addedWrong} 題已收錄至錯題本）`;
    if (removedWrong > 0) extraHint += `（${removedWrong} 題已熟練移出錯題本）`;

    document.getElementById('resScoreLine').textContent =
      `本次作答：答對 ${correctCount} / ${total} 題（正確率 ${pct}%）${extraHint}`;

    const btnNextAfter = document.getElementById('btnNextUnitAfterPass');
    if (btnNextAfter) {
      if (!isWrongDrill && nextU && isUnlocked(nextU)) {
        btnNextAfter.style.display = 'inline-flex';
        btnNextAfter.innerHTML = `<i data-lucide="arrow-right-circle" style="width:18px;height:18px;"></i> 挑戰下一關：${escapeHtml(nextU.title)}`;
      } else if (isWrongDrill) {
        btnNextAfter.style.display = 'inline-flex';
        btnNextAfter.innerHTML = `<i data-lucide="book-x" style="width:18px;height:18px;"></i> 返回錯題本`;
        btnNextAfter.onclick = () => switchView('wrongbook');
      } else {
        btnNextAfter.style.display = 'none';
      }
      if (!isWrongDrill) btnNextAfter.onclick = () => goAdjacentUnit(1);
    }

    playFeedbackSound(passed);
    refreshIcons();
    resCard.scrollIntoView({ behavior: 'smooth', block: 'start' });

    // 若非錯題特訓，觸發 GAS 雲端自動同步
    if (!isWrongDrill && window.Wenyi8Passport && typeof window.Wenyi8Passport.autoSyncAfterSubmit === 'function') {
      window.Wenyi8Passport.autoSyncAfterSubmit({
        unitId: u.id,
        ch: u.ch,
        title: u.title,
        correct: correctCount,
        total,
        stars,
        passed,
        wrongItems: wrongItemsForCloud
      });
    }
  }

  window.retryCurrentUnit = function () {
    if (!currentUnit) return;
    currentAnswers = {};
    instantRevealed = {};
    isSubmitted = false;
    showWrongOnly = false;
    focusIndex = 0;
    renderQuizWorkspace();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  window.goAdjacentUnit = function (delta) {
    if (!currentUnit || isWrongDrill) return;
    const target = UNITS.find(x => x.id === currentUnit.id + delta);
    if (!target) return;
    if (!isUnlocked(target)) {
      showToast('🔒 請先通過本關再挑戰下一單元，或切換為「自由探索」模式！');
      return;
    }
    openUnit(target.id);
  };

  // ---------------- 語音朗讀 TTS、字級調整、收藏與圖片放大 ----------------
  window.toggleQuestionTTS = function (qIdx) {
    if (!currentUnit) return;
    if (!('speechSynthesis' in window)) {
      showToast('此瀏覽器不支援語音朗讀功能。');
      return;
    }
    if (speakingQIdx === qIdx) {
      stopTTS();
      renderQuizQuestions();
      return;
    }
    stopTTS();
    const q = currentUnit.questions[qIdx];
    const text = `${stripHtml(q.passage)}。題目：${stripHtml(q.stem)}`;
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'zh-TW';
    utter.rate = 0.94;
    const voices = window.speechSynthesis.getVoices();
    const zhVoice = voices.find(v => v.lang.includes('zh-TW')) || voices.find(v => v.lang.includes('zh'));
    if (zhVoice) utter.voice = zhVoice;

    speakingQIdx = qIdx;
    renderQuizQuestions();
    utter.onend = utter.onerror = () => {
      speakingQIdx = null;
      if (currentView === 'quiz') renderQuizQuestions();
    };
    window.speechSynthesis.speak(utter);
  };

  function stopTTS() {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    speakingQIdx = null;
  }

  function applyFontSizeClass(el) {
    if (!el) return;
    el.classList.remove('font-lg', 'font-xl');
    const labels = ['字級：標準', '字級：加大', '字級：特大'];
    if (state.fontSizeIndex === 1) el.classList.add('font-lg');
    if (state.fontSizeIndex === 2) el.classList.add('font-xl');
    const lbl = document.getElementById('fontSizeLabel');
    if (lbl) lbl.textContent = labels[state.fontSizeIndex] || labels[0];
  }

  window.cycleFontSize = function () {
    state.fontSizeIndex = (state.fontSizeIndex + 1) % 3;
    persistState();
    applyFontSizeClass(document.getElementById('quizQuestionsList'));
  };

  window.toggleFavoriteUnit = function (unitId) {
    const idx = state.favorites.indexOf(unitId);
    if (idx === -1) {
      state.favorites.push(unitId);
      showToast('★ 已將本單元加入星號收藏！');
    } else {
      state.favorites.splice(idx, 1);
      showToast('已從收藏單元移出。');
    }
    persistState();
    updateHeaderAndDashboard();
    if (currentView === 'map') renderMapContent();
    if (currentView === 'favorites') renderFavoritesView();
    if (currentUnit && !isWrongDrill && currentUnit.id === unitId) {
      const btn = document.getElementById('qzFavBtn');
      if (btn) btn.classList.toggle('starred', state.favorites.includes(unitId));
    }
  };

  window.toggleCurrentUnitFavorite = function () {
    if (currentUnit && !isWrongDrill) toggleFavoriteUnit(currentUnit.id);
  };

  window.toggleFavoriteQuestion = function (unitId, qIndex) {
    const key = `${unitId}_${qIndex}`;
    const idx = state.favQuestions.indexOf(key);
    if (idx === -1) {
      state.favQuestions.push(key);
      showToast('★ 已收藏此題至「星號收藏」！');
    } else {
      state.favQuestions.splice(idx, 1);
      showToast('已取消收藏此題。');
    }
    persistState();
    updateHeaderAndDashboard();
    if (currentView === 'quiz') renderQuizQuestions();
    if (currentView === 'favorites') renderFavoritesView();
  };

  window.openImgLightbox = function (src, caption) {
    const modal = document.getElementById('imgLightboxModal');
    const img = document.getElementById('lightboxImg');
    const cap = document.getElementById('lightboxCaption');
    if (img) img.src = src;
    if (cap) cap.textContent = caption || '';
    if (modal) modal.classList.add('open');
  };

  window.closeImgLightbox = function () {
    const modal = document.getElementById('imgLightboxModal');
    if (modal) modal.classList.remove('open');
  };

  // ---------------- 解題心法、合訂本與官階體系 ----------------
  function buildAnthologyCardsHtml() {
    return CHAPTERS.map(c => {
      const chUnits = UNITS.filter(u => u.ch === c.ch);
      const qCount = chUnits.reduce((s, u) => s + u.questions.length, 0);
      return `
        <a href="${escapeHtml(c.anthology)}" target="_blank" rel="noopener" class="anthology-link">
          <div>
            <div>📚 ${escapeHtml(c.title)}</div>
            <div class="anthology-sub">${escapeHtml(c.subtitle)}</div>
          </div>
          <span class="anthology-count">${qCount} 題</span>
        </a>
      `;
    }).join('');
  }

  function renderStrategyView() {
    const sGrid = document.getElementById('strategyGrid');
    if (sGrid) {
      sGrid.innerHTML = STRATEGIES.map(s => `
        <div class="strategy-card ${escapeHtml(s.color)}">
          <span class="strategy-num">${escapeHtml(s.num)}</span>
          <h3 class="strategy-title serif">${escapeHtml(s.title)}</h3>
          <p class="strategy-summary">${escapeHtml(s.summary)}</p>
          <ul class="strategy-steps">
            ${s.steps.map(step => `<li>${escapeHtml(step)}</li>`).join('')}
          </ul>
          <button class="strategy-go-btn" onclick="jumpToChapter(${s.ch})">前往第 ${s.ch} 課闖關 ➔</button>
        </div>
      `).join('');
    }

    const anthGrid = document.getElementById('strategyAnthologyGrid');
    if (anthGrid) anthGrid.innerHTML = buildAnthologyCardsHtml();

    const stats = getStatsSummary();
    const rGrid = document.getElementById('ranksGrid');
    if (rGrid) {
      rGrid.innerHTML = RANKS.map(r => {
        const achieved = stats.cleared >= r.minCleared;
        return `
          <div class="rank-tier-card ${achieved ? 'achieved' : ''}">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.35rem;">
              <strong class="serif" style="color:var(--ocean-deep);font-size:1.04rem;">${escapeHtml(r.title)}</strong>
              <span class="tag-pill ${achieved ? 'diff-1' : ''}">${achieved ? '✔ 已達成' : `需過 ${r.minCleared} 關`}</span>
            </div>
            <div style="font-size:0.82rem;color:var(--slate);">${escapeHtml(r.desc)}</div>
          </div>
        `;
      }).join('');
    }
  }

  window.jumpToChapter = function (chNum) {
    activeCh = chNum;
    mapLayout = 'cards';
    switchView('map');
    showToast(`🧭 已為你切換至第 ${chNum} 課闖關地圖！`);
  };

  // ---------------- 錯題本視圖 ----------------
  function populateWrongBookFilter() {
    const sel = document.getElementById('wbChapterFilter');
    if (!sel) return;
    const prevVal = sel.value || 'all';
    sel.innerHTML = `<option value="all">全部課次錯題</option>` +
      CHAPTERS.map(c => `<option value="${c.ch}">${escapeHtml(c.title)}</option>`).join('');
    sel.value = prevVal;
  }

  function getFilteredWrongEntries(chFilter) {
    return Object.entries(state.wrongBook)
      .map(([key, item]) => {
        const unit = UNITS.find(u => u.id === item.unitId);
        const qObj = unit?.questions?.[item.qIndex];
        return unit && qObj ? { key, item, unit, qObj } : null;
      })
      .filter(Boolean)
      .filter(e => chFilter === 'all' || String(e.unit.ch) === String(chFilter))
      .sort((a, b) => (b.item.lastTime || 0) - (a.item.lastTime || 0));
  }

  window.renderWrongBookView = function () {
    const chFilter = document.getElementById('wbChapterFilter')?.value || 'all';
    const entries = getFilteredWrongEntries(chFilter);

    document.getElementById('wbSummaryText').textContent = `目前共收錄 ${entries.length} 題錯題`;
    const listEl = document.getElementById('wrongBookList');
    if (!listEl) return;

    if (entries.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state-box">
          <h3 class="serif">✨ 太棒了！目前沒有錯題</h3>
          <p>當你在測驗中答錯題目時，系統會自動收錄到這裡，附帶三色螢光筆詳解與一鍵重練功能。</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = entries.map(({ key, item, unit, qObj }) => {
      const correctOpt = (qObj.options || []).find(o => o.key === qObj.answer);
      const ansText = correctOpt ? correctOpt.text : '';
      return `
        <div class="wb-item">
          <div class="wb-item-top">
            <span class="wb-item-passage serif">第 ${String(unit.id).padStart(2, '0')} 單元〈${escapeHtml(unit.title)}〉・第 ${item.qIndex + 1} 題${qObj.subCategory ? `（考點：${escapeHtml(qObj.subCategory)}）` : ''}</span>
            <span class="wb-count-tag">累計錯誤 ${item.wrongCount || 1} 次</span>
          </div>
          ${qObj.img_html ? `<div class="passage-img-wrap" style="max-width:460px;">${qObj.img_html}</div>` : ''}
          ${qObj.passage ? `<div class="wb-item-excerpt serif">${qObj.passageHighlight || escapeHtml(qObj.passage)}</div>` : ''}
          <div class="wb-item-q">${qObj.stem}</div>
          <div class="wb-item-ans">✔ 正確答案：(${qObj.answer}) ${ansText}</div>
          ${qObj.clue ? `<div class="wb-item-clue"><strong>🎯 解題之眼：</strong>${qObj.clue}</div>` : ''}
          <div class="wb-item-exp"><strong>📚 核心詳解：</strong>${qObj.explanation || ''}</div>
          <div class="wb-item-btns">
            <button class="tool-chip active" onclick="openUnit(${unit.id}, ${item.qIndex})">🎯 回到本單元重練</button>
            <button class="tool-chip" onclick="removeWrongItem('${key}')">🗑️ 我學會了，移出錯題本</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.passage-img').forEach(img => {
      img.onclick = () => openImgLightbox(img.getAttribute('src'), img.getAttribute('alt') || '圖表檢視');
    });
  };

  window.removeWrongItem = function (key) {
    delete state.wrongBook[key];
    persistState();
    updateHeaderAndDashboard();
    renderWrongBookView();
    showToast('✔ 已從錯題本移出！');
  };

  window.saveSettings = function () {
    const cb = document.getElementById('wbAutoRemove');
    state.autoRemoveWrong = cb ? cb.checked : true;
    persistState();
  };

  function buildWrongBookPlainText() {
    const chFilter = document.getElementById('wbChapterFilter')?.value || 'all';
    const entries = getFilteredWrongEntries(chFilter);
    return entries.map(({ unit, qObj, item }, idx) => {
      const correctOpt = (qObj.options || []).find(o => o.key === qObj.answer);
      return `${idx + 1}. 【第${String(unit.id).padStart(2, '0')}單元 ${unit.title}・第${item.qIndex + 1}題】\n` +
        `文本：${stripHtml(qObj.passage)}\n` +
        `題幹：${stripHtml(qObj.stem)}\n` +
        `正確答案：(${qObj.answer}) ${stripHtml(correctOpt ? correctOpt.text : '')}\n` +
        `解題之眼：${stripHtml(qObj.clue)}\n` +
        `核心詳解：${stripHtml(qObj.explanation)}\n` +
        `（累計答錯 ${item.wrongCount || 1} 次）`;
    }).join('\n\n----------------------------------------\n\n');
  }

  window.copyWrongBook = function () {
    const text = buildWrongBookPlainText();
    if (!text) return showToast('目前沒有錯題可複製！');
    navigator.clipboard.writeText(text)
      .then(() => showToast('📋 已複製全部錯題筆記至剪貼簿！'))
      .catch(() => showToast('複製失敗，請改用下載 TXT 筆記功能。'));
  };

  window.downloadWrongBook = function () {
    const text = buildWrongBookPlainText();
    if (!text) return showToast('目前沒有錯題可下載！');
    const blob = new Blob([`《文意新 8 課文意練功房》個人錯題本\n\n${text}`], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '文意新8課_個人錯題本.txt';
    a.click();
    showToast('💾 已下載錯題本 TXT 筆記！');
  };

  window.clearWrongBook = function () {
    if (Object.keys(state.wrongBook).length === 0) return;
    if (!confirm('確定要清空所有錯題紀錄嗎？此動作無法復原。')) return;
    state.wrongBook = {};
    persistState();
    updateHeaderAndDashboard();
    renderWrongBookView();
    showToast('🧹 已清空錯題本！');
  };

  // ---------------- 星號收藏視圖 ----------------
  window.setFavSubTab = function (tab) {
    favSubTab = tab;
    document.getElementById('favTabUnits').classList.toggle('active', tab === 'units');
    document.getElementById('favTabQuestions').classList.toggle('active', tab === 'questions');
    document.getElementById('favoritesUnitsPanel').style.display = tab === 'units' ? 'block' : 'none';
    document.getElementById('favoritesQuestionsPanel').style.display = tab === 'questions' ? 'block' : 'none';
    renderFavoritesView();
  };

  function renderFavoritesView() {
    const favUnits = UNITS.filter(u => state.favorites.includes(u.id));
    document.getElementById('favUnitCount').textContent = favUnits.length;
    document.getElementById('favQuestionCount').textContent = state.favQuestions.length;

    const uGrid = document.getElementById('favoritesGrid');
    if (uGrid) {
      uGrid.innerHTML = favUnits.length === 0
        ? `<div class="empty-state-box" style="grid-column:1/-1;"><h3 class="serif">尚未收藏任何單元</h3><p>點擊關卡卡片或測驗頁右上角的「★」即可收藏單元！</p></div>`
        : favUnits.map(u => buildStageCardHtml(u)).join('');
    }

    const qList = document.getElementById('favoriteQuestionsList');
    if (qList) {
      const items = state.favQuestions.map(k => {
        const [uid, qidx] = k.split('_').map(Number);
        const unit = UNITS.find(u => u.id === uid);
        const qObj = unit?.questions?.[qidx];
        return unit && qObj ? { key: k, unit, qIdx: qidx, qObj } : null;
      }).filter(Boolean);

      if (items.length === 0) {
        qList.innerHTML = `<div class="empty-state-box"><h3 class="serif">尚未收藏任何單題</h3><p>作答時點擊任一題右上角的「★」，就能把經典好題收進這裡考前複習！</p></div>`;
      } else {
        qList.innerHTML = items.map(({ unit, qIdx, qObj }) => {
          const correctOpt = (qObj.options || []).find(o => o.key === qObj.answer);
          return `
            <div class="wb-item fav-q-item">
              <div class="wb-item-top">
                <span class="wb-item-passage serif">★ 第 ${String(unit.id).padStart(2, '0')} 單元〈${escapeHtml(unit.title)}〉・第 ${qIdx + 1} 題</span>
                <span class="tag-pill idiom">${escapeHtml(qObj.subCategory || unit.genre)}</span>
              </div>
              ${qObj.passage ? `<div class="wb-item-excerpt serif">${qObj.passageHighlight || escapeHtml(qObj.passage)}</div>` : ''}
              <div class="wb-item-q">${qObj.stem}</div>
              <div class="wb-item-ans">✔ 正確答案：(${qObj.answer}) ${correctOpt ? correctOpt.text : ''}</div>
              ${qObj.clue ? `<div class="wb-item-clue"><strong>🎯 解題之眼：</strong>${qObj.clue}</div>` : ''}
              <div class="wb-item-btns">
                <button class="tool-chip active" onclick="openUnit(${unit.id}, ${qIdx})">🎯 前往此題練習</button>
                <button class="tool-chip" onclick="toggleFavoriteQuestion(${unit.id}, ${qIdx})">取消收藏</button>
              </div>
            </div>
          `;
        }).join('');
      }
    }
  }

  // ---------------- 全套合訂本 Modal & 隨機抽籤 Modal ----------------
  window.openAnthologyModal = function () {
    if (!requireUnlocked('全套詳解講義 PDF')) return;
    if (!isPdfAllowedForCurrentUser()) {
      showToast('🔒 老師目前暫未對本班開放下載全套詳解講義 PDF。');
      return;
    }
    const grid = document.getElementById('modalAnthologyGrid');
    if (grid) grid.innerHTML = buildAnthologyCardsHtml();
    document.getElementById('anthologyModal').classList.add('open');
    refreshIcons();
  };

  window.closeAnthologyModal = function () {
    document.getElementById('anthologyModal').classList.remove('open');
  };

  window.openRandomPicker = function () {
    if (!requireUnlocked('隨機抽單元啟航')) return;
    document.getElementById('pickerModal').classList.add('open');
    window.drawRandomUnit();
    refreshIcons();
  };

  window.drawRandomUnit = function () {
    const candidates = UNITS.filter(u => isUnlocked(u) && !isCleared(u.id));
    const pool = candidates.length > 0 ? candidates : UNITS.filter(u => isUnlocked(u));
    const pick = pool[Math.floor(Math.random() * pool.length)] || UNITS[0];
    pickedRandomUnitId = pick.id;
    const chInfo = CHAPTERS.find(c => c.ch === pick.ch);

    const badge = document.getElementById('pickerBadge');
    badge.textContent = `${chInfo ? chInfo.code : ''} · ${pick.genre}`;
    badge.style.background = chInfo ? chInfo.color : 'var(--ocean-primary)';
    document.getElementById('pickerUnitName').textContent = `第 ${String(pick.id).padStart(2, '0')} 關・${pick.title}`;
    document.getElementById('pickerUnitMeta').textContent = `原書 ${pick.page}・全 ${pick.questions.length} 題`;
    document.getElementById('pickerDesc').textContent = chInfo ? chInfo.description : '';
  };

  window.enterPickedUnit = function () {
    closePickerModal();
    openUnit(pickedRandomUnitId);
  };

  window.closePickerModal = function () {
    document.getElementById('pickerModal').classList.remove('open');
  };

  // ---------------- 存檔備份、匯入、重置與音效 ----------------
  window.exportProgressBackup = function () {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `wenyi8_progress_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    showToast('💾 已匯出學習存檔 (.json)！');
  };

  window.importProgressBackup = function (evt) {
    const file = evt.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(String(reader.result));
        if (!imported || typeof imported !== 'object' || !imported.records) throw new Error('格式無效');
        state = { ...cloneDefaultState(), ...imported };
        persistState();
        refreshAllUI();
        showToast('📂 學習存檔匯入成功！');
      } catch (err) {
        showToast('❌ 匯入失敗：存檔 JSON 格式無效。');
      }
      evt.target.value = '';
    };
    reader.readAsText(file);
  };

  window.resetAllProgress = function () {
    if (!confirm('確定要重置所有通關紀錄、星數、學習歷程、收藏與錯題本嗎？此動作無法復原。')) return;
    state = cloneDefaultState();
    persistState();
    refreshAllUI();
    switchView('map');
    showToast('↺ 已重置所有學習進度。');
  };

  window.toggleSoundEffect = function () {
    state.soundEnabled = !state.soundEnabled;
    persistState();
    updateHeaderAndDashboard();
    showToast(state.soundEnabled ? '🔊 已開啟答題音效' : '🔇 已靜音');
  };

  function playSingleTone(isCorrect) {
    if (!state.soundEnabled) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isCorrect ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(isCorrect ? 587.33 : 329.63, now);
      osc.frequency.setValueAtTime(isCorrect ? 880 : 261.63, now + 0.1);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.36);
    } catch (e) {}
  }

  function playFeedbackSound(isPass) {
    if (!state.soundEnabled) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const now = ctx.currentTime;
      const notes = isPass ? [523.25, 659.25, 783.99, 1046.5] : [330, 261.63];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.1);
        gain.gain.setValueAtTime(0.09, now + idx * 0.1);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.1 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.1);
        osc.stop(now + idx * 0.1 + 0.3);
      });
    } catch (e) {}
  }

  // ---------------- 智慧合併外部進度（供通行碼與 GAS 雲端同步共用） ----------------
  function mergeExternalState(incoming, mode) {
    if (!incoming || typeof incoming !== 'object') return;
    if (mode === 'replace') {
      state = {
        ...cloneDefaultState(),
        ...incoming,
        profile: { className: '', seatNo: '', studentName: '', ...(incoming.profile || state.profile || {}) },
        records: incoming.records || {},
        favorites: Array.isArray(incoming.favorites) ? incoming.favorites : [],
        favQuestions: Array.isArray(incoming.favQuestions) ? incoming.favQuestions : [],
        wrongBook: incoming.wrongBook || {},
        history: Array.isArray(incoming.history) ? incoming.history : []
      };
      persistState();
      refreshAllUI();
      return;
    }

    const mergedRecords = { ...state.records };
    const incRec = incoming.records || {};
    Object.keys(incRec).forEach(idStr => {
      const a = mergedRecords[idStr];
      const b = incRec[idStr];
      if (!b) return;
      if (!a) {
        mergedRecords[idStr] = { ...b };
      } else {
        mergedRecords[idStr] = {
          bestCorrect: Math.max(a.bestCorrect || 0, b.bestCorrect || 0),
          total: Math.max(a.total || 0, b.total || 0),
          bestRate: Math.max(a.bestRate || 0, b.bestRate || 0),
          stars: Math.max(a.stars || 0, b.stars || 0),
          attempts: Math.max(a.attempts || 0, b.attempts || 0),
          lastPlayed: Math.max(a.lastPlayed || 0, b.lastPlayed || 0)
        };
      }
    });

    const favSet = new Set([...(state.favorites || []), ...(incoming.favorites || [])]);
    const favQSet = new Set([...(state.favQuestions || []), ...(incoming.favQuestions || [])]);
    const mergedWrong = { ...(incoming.wrongBook || {}), ...(state.wrongBook || {}) };
    const mergedWrongStats = { ...(incoming.wrongStats || {}), ...(state.wrongStats || {}) };

    // 合併學習歷程（依時間戳去重並排序）
    const histMap = new Map();
    [...(state.history || []), ...(incoming.history || [])].forEach(h => {
      if (h && h.ts) histMap.set(`${h.ts}_${h.unitId}`, h);
    });
    const mergedHistory = Array.from(histMap.values())
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .slice(0, 80);

    const curPf = state.profile || {};
    const incPf = incoming.profile || {};

    state = {
      ...state,
      profile: {
        className: curPf.className || incPf.className || '',
        seatNo: curPf.seatNo || incPf.seatNo || '',
        studentName: curPf.studentName || incPf.studentName || ''
      },
      lastCloudSync: incoming.lastCloudSync || state.lastCloudSync || '',
      records: mergedRecords,
      favorites: Array.from(favSet).map(Number).sort((x, y) => x - y),
      favQuestions: Array.from(favQSet),
      wrongBook: mergedWrong,
      wrongStats: mergedWrongStats,
      history: mergedHistory
    };
    persistState();
    refreshAllUI();
  }

  function refreshAllUI() {
    updateHeaderAndDashboard();
    if (currentView === 'map') {
      renderChapterTabs();
      renderMapContent();
    } else if (currentView === 'wrongbook') {
      renderWrongBookView();
    } else if (currentView === 'favorites') {
      renderFavoritesView();
    } else if (currentView === 'strategy') {
      renderStrategyView();
    } else if (currentView === 'passport' && window.Wenyi8Passport) {
      window.Wenyi8Passport.renderPassportView();
    }
  }

  // 對外暴露核心 API 給 passport.js / firebase-service.js / teacher-dashboard.js
  window.Wenyi8Core = {
    getState: () => state,
    saveState: persistState,
    setActiveAccountScope,
    getUnits: () => UNITS,
    getChapters: () => CHAPTERS,
    getStatsSummary,
    isCleared,
    showToast,
    mergeExternalState,
    refreshAllUI
  };

  // ---------------- 初始化 ----------------
  window.addEventListener('DOMContentLoaded', () => {
    UNITS = (window.WENYI8_UNITS || []).slice().sort((a, b) => a.id - b.id);
    CHAPTERS = window.WENYI8_CHAPTERS || [];
    GENRES = window.WENYI8_GENRES || [];
    RANKS = window.WENYI8_RANKS || [];
    STRATEGIES = window.WENYI8_STRATEGIES || [];

    updateHeaderAndDashboard();
    renderChapterTabs();
    renderMapContent();

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        closeAnthologyModal();
        closePickerModal();
        closeImgLightbox();
        window.Wenyi8Firebase?.closeJoinClassModal();
        window.Wenyi8Teacher?.closeModal();
      }
    });
  });
})();
