/* =========================================================
   《文意新 8 課》文意練功房 - 教師端監控與班級管理後台
   參考學思軒課堂基地（同科共備 × 各師獨立帶班）設計：
   1. 班級闖關總覽（KPI ＋ 座號 01~40 × 39 關熱力矩陣 ＋ 一鍵複製未完成名單 ＋ CSV）
   2. 班級易錯題排行（彙整全班答錯人次與選項分布，一鍵直達原題投影檢討）
   3. 班級與邀請碼管理（大字投影、PDF／闖關模式開關、重新產生邀請碼）
   4. 班級名單管理（座號調整、姓名修正、移除學生）
   5. 教師白名單管理（僅主管理者 Admin 可增減協同教師）
   ========================================================= */
(function () {
  const ui = {
    activeTab: 'overview', // overview | wrongstats | classes | roster | teachers
    onlyMyClasses: true,
    selectedClassId: null,
    chapterFilter: '1', // 'all' | '1'..'9'
    genderFilter: 'all', // all | female | male
    unfinishedOnly: false,
    wrongChapterFilter: 'all',
    loading: false,
    loadedOnce: false,
    classes: [],
    teachers: [],
    studentsByClass: {} // { [classId]: StudentDoc[] }
  };

  function fb() { return window.Wenyi8Firebase; }
  function core() { return window.Wenyi8Core; }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) {
    return String(Number(n) || 0).padStart(2, '0');
  }

  function formatShortTime(iso) {
    if (!iso) return '尚未紀錄';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function isActiveWithinDays(iso, days) {
    if (!iso) return false;
    const t = new Date(iso).getTime();
    if (isNaN(t)) return false;
    return (Date.now() - t) <= days * 24 * 60 * 60 * 1000;
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    return Promise.resolve();
  }

  function getScopedClasses() {
    const snap = fb()?.getSnapshot();
    const myEmail = snap?.teacher?.email || '';
    if (!ui.onlyMyClasses) return ui.classes;
    return ui.classes.filter(c => (c.teacherEmail || '').toLowerCase() === myEmail);
  }

  function ensureClassSelection() {
    const scoped = getScopedClasses();
    if (scoped.length === 0) {
      ui.selectedClassId = null;
      return;
    }
    if (!ui.selectedClassId || !scoped.some(c => c.id === ui.selectedClassId)) {
      ui.selectedClassId = scoped[0].id;
    }
  }

  async function loadDashboardData(forceRefresh) {
    const snap = fb()?.getSnapshot();
    if (!snap || snap.role !== 'teacher') return;

    ui.loading = true;
    render();

    try {
      const [classes, teachers] = await Promise.all([
        fb().fetchAllClasses(),
        fb().fetchTeachers()
      ]);
      ui.classes = classes;
      ui.teachers = teachers;
      ui.loadedOnce = true;

      // 若自己名下還沒有任何班級但系統有共備班級，先自動顯示全部方便查看
      const myEmail = snap.teacher?.email || '';
      const myOwn = classes.filter(c => (c.teacherEmail || '').toLowerCase() === myEmail);
      if (myOwn.length === 0 && classes.length > 0) {
        ui.onlyMyClasses = false;
      }

      ensureClassSelection();
      if (ui.selectedClassId && (forceRefresh || !ui.studentsByClass[ui.selectedClassId])) {
        ui.studentsByClass[ui.selectedClassId] = await fb().fetchStudentsByClass(ui.selectedClassId);
      }
    } catch (err) {
      console.error('[TeacherDashboard] load error:', err);
      core()?.showToast('❌ 載入教師後台資料失敗：' + (err.message || err));
    } finally {
      ui.loading = false;
      render();
    }
  }

  async function selectClass(classId, forceReload) {
    ui.selectedClassId = classId;
    if (classId && (forceReload || !ui.studentsByClass[classId])) {
      ui.loading = true;
      render();
      try {
        ui.studentsByClass[classId] = await fb().fetchStudentsByClass(classId);
      } catch (err) {
        core()?.showToast('❌ 載入班級學生失敗：' + (err.message || err));
      } finally {
        ui.loading = false;
      }
    }
    render();
  }

  // ---------------- 主渲染函式 ----------------
  function render() {
    const root = document.getElementById('teacherDashboardRoot');
    if (!root) return;
    const snap = fb()?.getSnapshot();
    if (!snap || snap.role !== 'teacher') {
      root.innerHTML = `<div class="empty-state-box"><p>此專區僅限教師白名單帳號進入。</p></div>`;
      return;
    }

    ensureClassSelection();
    const scopedClasses = getScopedClasses();
    const myEmail = snap.teacher?.email || '';
    const myClasses = ui.classes.filter(c => (c.teacherEmail || '').toLowerCase() === myEmail);
    const isAdmin = !!snap.teacher?.isAdmin;
    const activeClass = scopedClasses.find(c => c.id === ui.selectedClassId) || null;
    const activeStudents = activeClass ? (ui.studentsByClass[activeClass.id] || []) : [];

    let tabHtml = '';
    if (ui.loading && !ui.loadedOnce) {
      tabHtml = `<div class="td-loading-card"><div class="td-spinner"></div><p>正在從 Firebase Firestore 載入班級與學生學習資料...</p></div>`;
    } else if (ui.activeTab === 'overview') {
      tabHtml = renderOverviewTab(scopedClasses, activeClass, activeStudents);
    } else if (ui.activeTab === 'wrongstats') {
      tabHtml = renderWrongStatsTab(scopedClasses, activeClass, activeStudents);
    } else if (ui.activeTab === 'classes') {
      tabHtml = renderClassesTab(scopedClasses);
    } else if (ui.activeTab === 'roster') {
      tabHtml = renderRosterTab(scopedClasses, activeClass, activeStudents);
    } else if (ui.activeTab === 'teachers' && isAdmin) {
      tabHtml = renderTeachersTab();
    }

    root.innerHTML = `
      <div class="td-header-bar">
        <div>
          <div class="section-kicker">
            <i data-lucide="graduation-cap" style="width:15px;height:15px;"></i>
            龍門國中教師監控與共備後台・Firebase Firestore 即時同步
          </div>
          <h2 class="section-title serif">
            ${esc(snap.teacher.name)}的教學指揮艦橋
            <span class="user-role-pill teacher" style="font-size:0.76rem;vertical-align:middle;margin-left:6px;">
              ${isAdmin ? '👑 主管理者 Admin' : '👩‍🏫 協同教師'}
            </span>
          </h2>
          <p class="section-desc">
            共管 <strong>${myClasses.length}</strong> 個授課班級（全系統共 ${ui.classes.length} 班）・即時掌握學生 39 關闖關進度、答對率、上線時間與班級易錯題分布。
          </p>
        </div>
        <div class="td-header-actions">
          <button class="p-btn outline" onclick="Wenyi8Teacher.refreshAll()">
            <i data-lucide="refresh-cw" style="width:15px;height:15px;"></i> 重新同步資料
          </button>
          <button class="p-btn primary" onclick="Wenyi8Teacher.openCreateClassModal()">
            <i data-lucide="plus-circle" style="width:15px;height:15px;"></i> 建立新班級
          </button>
          <button class="btn-back-map" onclick="switchView('map')">
            <i data-lucide="map" style="width:15px;height:15px;"></i> 回到練功房
          </button>
        </div>
      </div>

      <div class="td-scope-bar">
        <div class="td-scope-label">🤝 <strong>同科共備視角切換</strong>：</div>
        <div class="td-scope-btns">
          <button class="filter-chip ${ui.onlyMyClasses ? 'active' : ''}" onclick="Wenyi8Teacher.setClassScope(true)">
            只看我授課的班級（${myClasses.length}）
          </button>
          <button class="filter-chip ${!ui.onlyMyClasses ? 'active' : ''}" onclick="Wenyi8Teacher.setClassScope(false)">
            全部共備班級（${ui.classes.length}）
          </button>
        </div>
      </div>

      <div class="td-tabs">
        <button class="td-tab ${ui.activeTab === 'overview' ? 'active' : ''}" onclick="Wenyi8Teacher.switchTab('overview')">
          <i data-lucide="bar-chart-3" style="width:16px;height:16px;"></i> 班級闖關總覽
        </button>
        <button class="td-tab ${ui.activeTab === 'wrongstats' ? 'active' : ''}" onclick="Wenyi8Teacher.switchTab('wrongstats')">
          <i data-lucide="flame" style="width:16px;height:16px;"></i> 班級易錯題排行
        </button>
        <button class="td-tab ${ui.activeTab === 'classes' ? 'active' : ''}" onclick="Wenyi8Teacher.switchTab('classes')">
          <i data-lucide="key-round" style="width:16px;height:16px;"></i> 班級與邀請碼（${scopedClasses.length}）
        </button>
        <button class="td-tab ${ui.activeTab === 'roster' ? 'active' : ''}" onclick="Wenyi8Teacher.switchTab('roster')">
          <i data-lucide="users" style="width:16px;height:16px;"></i> 班級名單管理
        </button>
        ${isAdmin ? `
          <button class="td-tab admin-tab ${ui.activeTab === 'teachers' ? 'active' : ''}" onclick="Wenyi8Teacher.switchTab('teachers')">
            <i data-lucide="shield-check" style="width:16px;height:16px;"></i> 教師白名單（${ui.teachers.length}）
          </button>
        ` : ''}
      </div>

      ${ui.loading && ui.loadedOnce ? `<div class="td-inline-loading">☁️ 正在讀取最新班級資料...</div>` : ''}
      ${tabHtml}
    `;

    if (window.lucide) window.lucide.createIcons();
  }

  function renderClassPills(scopedClasses, activeClass) {
    if (scopedClasses.length === 0) return '';
    return `
      <div class="td-class-pills">
        ${scopedClasses.map(c => {
          const cached = ui.studentsByClass[c.id];
          const cntText = cached ? ` (${cached.length}人)` : '';
          return `
            <button class="td-class-pill ${activeClass && c.id === activeClass.id ? 'active' : ''}"
                    onclick="Wenyi8Teacher.selectClass('${esc(c.id)}')">
              <strong>${esc(c.name)}</strong>${cntText}
              <span class="td-pill-code">${esc(c.inviteCode)}</span>
            </button>
          `;
        }).join('')}
      </div>
    `;
  }

  // ---------------- Tab 1: 班級闖關總覽（KPI + 39 關熱力矩陣） ----------------
  function renderOverviewTab(scopedClasses, activeClass, students) {
    if (!activeClass) {
      return `
        <div class="empty-state-box">
          <h3>尚未建立任何授課班級</h3>
          <p style="margin:0.5rem 0 1rem;">請點右上角「建立新班級」產生專屬班級邀請碼，學生登入後輸入邀請碼即可自動出現在這裡！</p>
          <button class="p-btn primary" onclick="Wenyi8Teacher.openCreateClassModal()">＋ 立即建立第一個班級</button>
        </div>
      `;
    }

    const units = core()?.getUnits() || [];
    const chapters = core()?.getChapters() || [];
    const visibleUnits = ui.chapterFilter === 'all'
      ? units
      : units.filter(u => String(u.ch) === String(ui.chapterFilter));

    // KPI 計算
    const girls = students.filter(s => Number(s.seatNumber) <= 20).length;
    const boys = students.filter(s => Number(s.seatNumber) >= 21).length;
    const avgCleared = students.length
      ? (students.reduce((sum, s) => sum + (Number(s.clearedCount) || 0), 0) / students.length).toFixed(1)
      : '0.0';
    const withAcc = students.filter(s => typeof s.accuracy === 'number');
    const avgAcc = withAcc.length
      ? Math.round(withAcc.reduce((sum, s) => sum + s.accuracy, 0) / withAcc.length)
      : null;
    const active7d = students.filter(s => isActiveWithinDays(s.lastActiveAt, 7)).length;
    const zeroProgress = students.filter(s => (Number(s.attemptedUnits) || 0) === 0).length;

    // 篩選學生
    const filteredStudents = students.filter(s => {
      const seat = Number(s.seatNumber) || 0;
      if (ui.genderFilter === 'female' && seat > 20) return false;
      if (ui.genderFilter === 'male' && seat < 21) return false;
      if (ui.unfinishedOnly) {
        const allPassed = visibleUnits.every(u => {
          const rec = s.records && s.records[u.id];
          return rec && (rec.stars || 0) >= 1;
        });
        if (allPassed) return false;
      }
      return true;
    });

    const rowsHtml = filteredStudents.length === 0
      ? `<tr><td colspan="${visibleUnits.length + 3}" style="text-align:center;padding:2rem;color:var(--gray);">目前篩選條件下沒有符合的學生（${students.length === 0 ? '尚無學生使用邀請碼入班' : '全數皆已完成本區關卡！'}）。</td></tr>`
      : filteredStudents.map(st => {
          const seat = Number(st.seatNumber) || 0;
          const seatCls = seat <= 20 ? 'female' : 'male';
          let scopeCleared = 0;

          const cells = visibleUnits.map(u => {
            const rec = st.records && st.records[u.id];
            let cls = 'cell-none';
            let text = '—';
            let tip = `${pad2(seat)}號 ${st.studentName}｜第${pad2(u.id)}關 ${u.title}：尚未作答`;
            if (rec) {
              const pct = Math.round((rec.bestRate || 0) * 100);
              const stars = rec.stars || 0;
              if (stars >= 3) {
                cls = 'cell-perfect';
                text = '100';
                scopeCleared++;
              } else if (stars >= 1) {
                cls = 'cell-pass';
                text = `${pct}`;
                scopeCleared++;
              } else {
                cls = 'cell-try';
                text = `${pct}`;
              }
              tip = `${pad2(seat)}號 ${st.studentName}｜第${pad2(u.id)}關 ${u.title}：最佳 ${rec.bestCorrect}/${rec.total}（${pct}%，${stars}★），作答 ${rec.attempts || 1} 次`;
            }
            return `
              <td class="td-matrix-cell">
                <button class="td-heat-btn ${cls}" title="${esc(tip)}"
                        onclick="Wenyi8Teacher.openStudentDetail('${esc(activeClass.id)}', '${esc(st.uid)}', ${u.id})">
                  ${text}
                </button>
              </td>
            `;
          }).join('');

          const scopePct = visibleUnits.length ? Math.round((scopeCleared / visibleUnits.length) * 100) : 0;

          return `
            <tr>
              <td class="td-sticky-col">
                <button class="td-student-name-btn" onclick="Wenyi8Teacher.openStudentDetail('${esc(activeClass.id)}', '${esc(st.uid)}')">
                  <span class="td-seat-badge ${seatCls}">${pad2(seat)}</span>
                  <span class="td-stu-name">${esc(st.studentName)}</span>
                </button>
              </td>
              <td style="white-space:nowrap;text-align:center;">
                <strong style="color:${scopePct === 100 ? 'var(--emerald)' : 'var(--ocean-deep)'};">${scopeCleared}/${visibleUnits.length}</strong>
                <div style="font-size:0.72rem;color:var(--gray);">全書 ${st.clearedCount || 0}/39・${st.accuracy === null || st.accuracy === undefined ? '--' : st.accuracy + '%'}</div>
              </td>
              <td style="white-space:nowrap;font-size:0.78rem;color:var(--gray);">
                ${formatShortTime(st.lastActiveAt)}
              </td>
              ${cells}
            </tr>
          `;
        }).join('');

    return `
      ${renderClassPills(scopedClasses, activeClass)}

      <div class="td-kpi-grid">
        <div class="td-kpi-card">
          <div class="td-kpi-label">${esc(activeClass.name)} 已入班人數</div>
          <div class="td-kpi-value">${students.length} <span>人</span></div>
          <div class="td-kpi-sub">女(01~20)：${girls}人 ｜ 男(21~40)：${boys}人</div>
        </div>
        <div class="td-kpi-card">
          <div class="td-kpi-label">全班平均通關單元</div>
          <div class="td-kpi-value" style="color:var(--ocean-primary);">${avgCleared} <span>/ 39 關</span></div>
          <div class="td-kpi-sub">邀請碼：<strong>${esc(activeClass.inviteCode)}</strong></div>
        </div>
        <div class="td-kpi-card">
          <div class="td-kpi-label">全班平均答對率</div>
          <div class="td-kpi-value" style="color:var(--emerald);">${avgAcc === null ? '--' : avgAcc + '%'}</div>
          <div class="td-kpi-sub">已開始作答：${withAcc.length} 人</div>
        </div>
        <div class="td-kpi-card">
          <div class="td-kpi-label">近 7 日活躍 ／ 零進度預警</div>
          <div class="td-kpi-value" style="color:var(--gold-primary);">${active7d} <span>活躍</span> / <span style="color:var(--danger);font-size:1.35rem;">${zeroProgress}</span> <span>未練</span></div>
          <div class="td-kpi-sub">點擊表格學生姓名可看完整歷程</div>
        </div>
      </div>

      <div class="td-toolbar">
        <div class="td-toolbar-group">
          <select class="wb-select" onchange="Wenyi8Teacher.setChapterFilter(this.value)">
            <option value="all" ${ui.chapterFilter === 'all' ? 'selected' : ''}>全書 39 單元總覽</option>
            ${chapters.map(c => `<option value="${c.ch}" ${String(ui.chapterFilter) === String(c.ch) ? 'selected' : ''}>${esc(c.code)}・${esc(c.shortTitle)}</option>`).join('')}
          </select>
          <select class="wb-select" onchange="Wenyi8Teacher.setGenderFilter(this.value)">
            <option value="all" ${ui.genderFilter === 'all' ? 'selected' : ''}>全部座號（01～40）</option>
            <option value="female" ${ui.genderFilter === 'female' ? 'selected' : ''}>女生座號（01～20）</option>
            <option value="male" ${ui.genderFilter === 'male' ? 'selected' : ''}>男生座號（21～40）</option>
          </select>
          <label class="td-check-pill">
            <input type="checkbox" ${ui.unfinishedOnly ? 'checked' : ''} onchange="Wenyi8Teacher.setUnfinishedOnly(this.checked)">
            僅看未全通關
          </label>
        </div>

        <div class="td-toolbar-group">
          <button class="p-btn outline" onclick="Wenyi8Teacher.openCopyUnfinishedModal('${esc(activeClass.id)}')">
            <i data-lucide="clipboard-copy" style="width:15px;height:15px;"></i> 一鍵複製未完成名單
          </button>
          <button class="p-btn emerald" onclick="Wenyi8Teacher.exportClassCSV('${esc(activeClass.id)}')">
            <i data-lucide="file-spreadsheet" style="width:15px;height:15px;"></i> 匯出班級 CSV 成績表
          </button>
        </div>
      </div>

      <div class="td-legend-row">
        <span><i class="td-dot none"></i> 未作答</span>
        <span><i class="td-dot try"></i> 未及格 (&lt;60%)</span>
        <span><i class="td-dot pass"></i> 已通關 (60~99%)</span>
        <span><i class="td-dot perfect"></i> 滿分三星 (100%)</span>
        <span style="margin-left:auto;color:var(--gray);">💡 點擊學生姓名或任一成績格可查看詳細作答歷程</span>
      </div>

      <div class="td-table-wrap">
        <table class="td-table">
          <thead>
            <tr>
              <th class="td-sticky-col">座號 ／ 姓名</th>
              <th style="text-align:center;">區間通關</th>
              <th>最後上線</th>
              ${visibleUnits.map(u => `
                <th class="td-unit-th" title="第 ${pad2(u.id)} 關：${esc(u.title)}（${esc(u.genre)}）">
                  <div>#${pad2(u.id)}</div>
                  <div class="td-unit-th-sub">${esc(u.genre.replace('文類', ''))}</div>
                </th>
              `).join('')}
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    `;
  }

  // ---------------- Tab 2: 班級易錯題排行 ----------------
  function renderWrongStatsTab(scopedClasses, activeClass, students) {
    if (!activeClass) {
      return `<div class="empty-state-box"><p>請先建立或選擇班級。</p></div>`;
    }

    const units = core()?.getUnits() || [];
    const chapters = core()?.getChapters() || [];
    const unitMap = new Map(units.map(u => [u.id, u]));

    // 彙整全班答錯紀錄（合併 wrongStats 與 wrongBook，確保資料完整）
    const aggMap = new Map();
    students.forEach(st => {
      const seenKeysForStudent = new Set();
      const ws = st.wrongStats || {};
      Object.keys(ws).forEach(k => {
        const item = ws[k];
        if (!item) return;
        seenKeysForStudent.add(k);
        const cur = aggMap.get(k) || {
          unitId: Number(item.unitId),
          qIndex: Number(item.qIndex),
          studentCount: 0,
          totalWrongTimes: 0,
          choices: { A: 0, B: 0, C: 0, D: 0 },
          studentNames: []
        };
        cur.studentCount++;
        cur.totalWrongTimes += Number(item.wrongCount) || 1;
        cur.studentNames.push(`${pad2(st.seatNumber)}${st.studentName}`);
        if (item.choices) {
          ['A', 'B', 'C', 'D'].forEach(opt => {
            cur.choices[opt] += Number(item.choices[opt]) || 0;
          });
        }
        aggMap.set(k, cur);
      });

      const wb = st.wrongBook || {};
      Object.keys(wb).forEach(k => {
        if (seenKeysForStudent.has(k)) return;
        const item = wb[k];
        if (!item) return;
        const cur = aggMap.get(k) || {
          unitId: Number(item.unitId),
          qIndex: Number(item.qIndex),
          studentCount: 0,
          totalWrongTimes: 0,
          choices: { A: 0, B: 0, C: 0, D: 0 },
          studentNames: []
        };
        cur.studentCount++;
        cur.totalWrongTimes += Number(item.wrongCount) || 1;
        cur.studentNames.push(`${pad2(st.seatNumber)}${st.studentName}`);
        aggMap.set(k, cur);
      });
    });

    let ranked = Array.from(aggMap.values())
      .map(item => {
        const u = unitMap.get(item.unitId);
        const q = u && u.questions ? u.questions[item.qIndex] : null;
        return { ...item, unit: u, question: q };
      })
      .filter(x => x.unit && x.question);

    if (ui.wrongChapterFilter !== 'all') {
      ranked = ranked.filter(x => String(x.unit.ch) === String(ui.wrongChapterFilter));
    }

    ranked.sort((a, b) => {
      if (b.studentCount !== a.studentCount) return b.studentCount - a.studentCount;
      return b.totalWrongTimes - a.totalWrongTimes;
    });

    const topList = ranked.slice(0, 15);

    const cardsHtml = topList.length === 0
      ? `<div class="empty-state-box"><h3>目前尚無班級錯題紀錄</h3><p>等 ${esc(activeClass.name)} 同學開始作答交卷後，系統會自動彙整本班最高錯題率 Top 15 與各選項誤選分布！</p></div>`
      : topList.map((item, idx) => {
          const u = item.unit;
          const q = item.question;
          const chObj = chapters.find(c => c.ch === u.ch);
          const totalChoices = item.choices.A + item.choices.B + item.choices.C + item.choices.D;
          const distHtml = totalChoices > 0
            ? `<div class="td-choice-dist">
                ${['A', 'B', 'C', 'D'].map(opt => {
                  const cnt = item.choices[opt] || 0;
                  const pct = Math.round((cnt / totalChoices) * 100);
                  const isAns = q.answer === opt;
                  return `
                    <div class="td-choice-chip ${isAns ? 'is-ans' : (cnt > 0 ? 'is-trap' : '')}">
                      <span>(${opt}) ${isAns ? '正解' : '誤選'}</span>
                      <strong>${cnt}次 (${pct}%)</strong>
                    </div>
                  `;
                }).join('')}
              </div>`
            : '';

          return `
            <div class="td-wrong-card">
              <div class="td-wrong-head">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="td-rank-num">TOP ${idx + 1}</span>
                  <span class="vol-code-pill">${esc(chObj ? chObj.code : `第${u.ch}課`)}</span>
                  <strong>第 ${pad2(u.id)} 關・${esc(u.title)}（第 ${item.qIndex + 1} 題）</strong>
                  <span class="tag-pill idiom">${esc(q.subCategory || u.genre)}</span>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                  <span class="td-wrong-stat-pill">🔥 ${item.studentCount} 人答錯・累計 ${item.totalWrongTimes} 次</span>
                  <button class="p-btn primary" style="padding:0.36rem 0.72rem;font-size:0.8rem;"
                          onclick="openUnit(${u.id}, ${item.qIndex})">
                    🎯 檢視原題詳解
                  </button>
                </div>
              </div>
              <div class="td-wrong-stem">${q.stem}</div>
              <div class="td-wrong-ans">✔ 正確答案：(${esc(q.answer)})</div>
              ${distHtml}
              <div class="td-wrong-students">答錯同學：${esc(item.studentNames.join('、'))}</div>
            </div>
          `;
        }).join('');

    return `
      ${renderClassPills(scopedClasses, activeClass)}

      <div class="td-toolbar" style="margin-bottom:1rem;">
        <div class="td-toolbar-group">
          <strong>🎯 ${esc(activeClass.name)} 高頻易錯題 Top 15</strong>
          <select class="wb-select" onchange="Wenyi8Teacher.setWrongChapterFilter(this.value)">
            <option value="all" ${ui.wrongChapterFilter === 'all' ? 'selected' : ''}>全部課次</option>
            ${chapters.map(c => `<option value="${c.ch}" ${String(ui.wrongChapterFilter) === String(c.ch) ? 'selected' : ''}>${esc(c.code)}・${esc(c.shortTitle)}</option>`).join('')}
          </select>
        </div>
        <span style="font-size:0.84rem;color:var(--gray);">點「檢視原題詳解」可直接跳轉課堂投影講解</span>
      </div>

      <div class="td-wrong-list">${cardsHtml}</div>
    `;
  }

  // ---------------- Tab 3: 班級與邀請碼管理 ----------------
  function renderClassesTab(scopedClasses) {
    if (scopedClasses.length === 0) {
      return `
        <div class="empty-state-box">
          <h3>目前視角底下尚無班級</h3>
          <p style="margin:0.5rem 0 1rem;">建立班級後會自動產生 8 碼邀請碼，可於教室大字投影讓全班一分鐘完成入班！</p>
          <button class="p-btn primary" onclick="Wenyi8Teacher.openCreateClassModal()">＋ 建立新班級</button>
        </div>
      `;
    }

    const snap = fb()?.getSnapshot();
    const myEmail = snap?.teacher?.email || '';

    return `
      <div class="td-class-cards-grid">
        ${scopedClasses.map(c => {
          const cached = ui.studentsByClass[c.id];
          const countLabel = cached ? `已入班 ${cached.length} 人` : '點「查總覽」載入人數';
          const isMine = (c.teacherEmail || '').toLowerCase() === myEmail;
          const allowPdf = c.allowPdf !== false;
          const modeLabel = c.unlockModeOverride === 'sequential'
            ? '強制依序闖關'
            : (c.unlockModeOverride === 'free' ? '全開自由探索' : '學生自行切換');

          return `
            <div class="td-class-card">
              <div class="td-class-card-top">
                <strong class="serif" style="font-size:1.25rem;color:var(--ocean-deep);">${esc(c.name)}</strong>
                <span class="tag-pill ${cached ? 'diff-1' : 'idiom'}">${countLabel}</span>
              </div>
              <div class="td-class-meta">
                授課教師：<strong style="color:${isMine ? 'var(--ocean-primary)' : 'var(--slate)'};">${esc(c.teacherName || c.teacherEmail)}</strong>
              </div>
              <div class="td-invite-box">
                <span class="td-invite-code">${esc(c.inviteCode)}</span>
                <button class="p-btn outline" style="padding:0.28rem 0.6rem;font-size:0.78rem;"
                        onclick="Wenyi8Teacher.copyInviteCode('${esc(c.inviteCode)}')">
                  複製
                </button>
              </div>
              <div class="td-class-toggles">
                <label class="td-toggle-row">
                  <span>全套詳解講義 PDF</span>
                  <button class="filter-chip ${allowPdf ? 'active' : ''}"
                          onclick="Wenyi8Teacher.toggleClassPdf('${esc(c.id)}', ${!allowPdf})">
                    ${allowPdf ? '✔ 已開放' : '🔒 已隱藏'}
                  </button>
                </label>
                <div class="td-toggle-row">
                  <span>闖關模式規定</span>
                  <select class="wb-select" style="font-size:0.78rem;padding:0.2rem 0.5rem;"
                          onchange="Wenyi8Teacher.changeClassUnlockMode('${esc(c.id)}', this.value)">
                    <option value="student" ${!c.unlockModeOverride || c.unlockModeOverride === 'student' ? 'selected' : ''}>學生自行切換</option>
                    <option value="sequential" ${c.unlockModeOverride === 'sequential' ? 'selected' : ''}>強制依序闖關</option>
                    <option value="free" ${c.unlockModeOverride === 'free' ? 'selected' : ''}>全開自由探索</option>
                  </select>
                </div>
              </div>
              <div class="td-class-card-actions">
                <button class="p-btn primary" style="flex:1;" onclick="Wenyi8Teacher.openProjectCodeModal('${esc(c.id)}')">
                  📺 教室大字投影
                </button>
                <button class="p-btn outline" onclick="Wenyi8Teacher.jumpToOverview('${esc(c.id)}')">
                  查總覽 →
                </button>
              </div>
              <div class="td-class-card-foot">
                <button class="footer-link-btn" style="color:var(--slate);border-color:var(--border);"
                        onclick="Wenyi8Teacher.regenInviteCode('${esc(c.id)}')">🔄 更換邀請碼</button>
                ${(snap?.teacher?.isAdmin || isMine)
                  ? `<button class="footer-link-btn" style="color:var(--danger);border-color:var(--danger-border);"
                             onclick="Wenyi8Teacher.deleteClassConfirm('${esc(c.id)}')">刪除班級</button>`
                  : `<span></span>`}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  // ---------------- Tab 4: 班級名單管理 ----------------
  function renderRosterTab(scopedClasses, activeClass, students) {
    if (!activeClass) {
      return `<div class="empty-state-box"><p>請先建立或選擇班級。</p></div>`;
    }

    const rows = students.length === 0
      ? `<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--gray);">尚無學生加入「${esc(activeClass.name)}」。</td></tr>`
      : students.map(st => {
          const seat = Number(st.seatNumber) || 0;
          const seatCls = seat <= 20 ? 'female' : 'male';
          return `
            <tr>
              <td><span class="td-seat-badge ${seatCls}">${pad2(seat)}</span></td>
              <td><strong>${esc(st.studentName)}</strong></td>
              <td style="font-family:ui-monospace,monospace;font-size:0.82rem;color:var(--slate);">${esc(st.email)}</td>
              <td style="font-size:0.82rem;color:var(--gray);">${formatShortTime(st.joinedAt)}</td>
              <td style="font-size:0.82rem;"><strong>${st.clearedCount || 0}/39 關</strong>（${st.totalStars || 0}★）</td>
              <td style="white-space:nowrap;">
                <button class="p-btn outline" style="padding:0.25rem 0.6rem;font-size:0.78rem;"
                        onclick="Wenyi8Teacher.openEditStudentModal('${esc(activeClass.id)}', '${esc(st.uid)}')">
                  編輯座號／姓名
                </button>
                <button class="p-btn outline" style="padding:0.25rem 0.6rem;font-size:0.78rem;color:var(--danger);border-color:var(--danger-border);"
                        onclick="Wenyi8Teacher.removeStudentConfirm('${esc(activeClass.id)}', '${esc(st.uid)}')">
                  移出班級
                </button>
              </td>
            </tr>
          `;
        }).join('');

    return `
      ${renderClassPills(scopedClasses, activeClass)}
      <div class="td-table-wrap">
        <table class="td-table">
          <thead>
            <tr>
              <th>座號</th>
              <th>真實姓名</th>
              <th>學校 Google 帳號</th>
              <th>入班時間</th>
              <th>目前進度</th>
              <th>名單操作</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  // ---------------- Tab 5: 教師白名單管理（Admin Only） ----------------
  function renderTeachersTab() {
    const domain = fb()?.getSnapshot()?.allowedDomain || 'lmjh.tp.edu.tw';
    return `
      <div class="passport-card" style="margin-bottom:1rem;">
        <div class="passport-card-head">
          <div class="passport-card-title serif">👑 新增同科共備教師白名單</div>
          <span class="tag-pill diff-1">登入即自動獲得教師後台權限</span>
        </div>
        <form id="tdAddTeacherForm" class="td-add-teacher-form" onsubmit="Wenyi8Teacher.handleAddTeacher(event)">
          <div class="form-field">
            <label>學校帳號前綴或完整 Email</label>
            <input type="text" id="tdNewTeacherEmail" placeholder="例如：teacher01（自動補 @${esc(domain)}）" required>
          </div>
          <div class="form-field">
            <label>教師顯示名稱</label>
            <input type="text" id="tdNewTeacherName" placeholder="例如：陳老師" required maxlength="30">
          </div>
          <div class="form-field" style="justify-content:flex-end;">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-bottom:0.45rem;">
              <input type="checkbox" id="tdNewTeacherAdmin"> 設為主管理者（可管理白名單）
            </label>
            <button type="submit" class="p-btn primary">＋ 新增教師帳號</button>
          </div>
        </form>
      </div>

      <div class="td-table-wrap">
        <table class="td-table">
          <thead>
            <tr>
              <th>教師姓名</th>
              <th>學校 Email</th>
              <th>角色權限</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            ${ui.teachers.map(t => {
              const isBootstrapAdmin = t.email === 'oaoadna@lmjh.tp.edu.tw';
              return `
                <tr>
                  <td><strong>${esc(t.name)}</strong></td>
                  <td style="font-family:ui-monospace,monospace;font-size:0.84rem;">${esc(t.email)}</td>
                  <td>
                    <span class="user-role-pill teacher">${t.isAdmin ? '👑 主管理者 Admin' : '👩‍🏫 協同教師'}</span>
                  </td>
                  <td>
                    ${isBootstrapAdmin
                      ? `<span style="font-size:0.8rem;color:var(--gray);">系統預設主管理者</span>`
                      : `<button class="p-btn outline" style="padding:0.25rem 0.6rem;font-size:0.78rem;color:var(--danger);border-color:var(--danger-border);"
                                 onclick="Wenyi8Teacher.removeTeacherConfirm('${esc(t.email)}')">移除權限</button>`}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  // ---------------- 教師後台通用 Modal ----------------
  function openTeacherModal(title, bodyHtml, footHtml, extraCls) {
    const modal = document.getElementById('teacherActionModal');
    if (!modal) return;
    const dialog = modal.querySelector('.modal-dialog');
    if (dialog) dialog.className = `modal-dialog ${extraCls || ''}`;
    document.getElementById('teacherModalTitle').innerHTML = title;
    document.getElementById('teacherModalBody').innerHTML = bodyHtml;
    document.getElementById('teacherModalFooter').innerHTML = footHtml || `<button class="p-btn outline" onclick="Wenyi8Teacher.closeModal()">關閉</button>`;
    modal.classList.add('open');
    if (window.lucide) window.lucide.createIcons();
  }

  function closeModal() {
    const modal = document.getElementById('teacherActionModal');
    if (modal) modal.classList.remove('open');
  }

  // ---------------- 學生詳情彈窗 ----------------
  function openStudentDetail(classId, uid, highlightUnitId) {
    const students = ui.studentsByClass[classId] || [];
    const st = students.find(s => s.uid === uid);
    if (!st) return;

    const chapters = core()?.getChapters() || [];
    const units = core()?.getUnits() || [];
    const history = (st.history || []).slice(0, 15);

    const focusUnit = highlightUnitId ? units.find(u => u.id === highlightUnitId) : null;
    const focusRec = focusUnit && st.records ? st.records[focusUnit.id] : null;
    const focusBox = focusUnit
      ? `<div class="td-detail-highlight">
          <strong>📌 點選單元：第 ${pad2(focusUnit.id)} 關・${esc(focusUnit.title)}</strong>
          <div>${focusRec
            ? `最佳成績：<strong>${focusRec.bestCorrect}/${focusRec.total}（${Math.round((focusRec.bestRate || 0) * 100)}%，${'★'.repeat(focusRec.stars || 0)}）</strong>・作答 ${focusRec.attempts || 1} 次・最後練習 ${formatShortTime(focusRec.lastPlayed)}`
            : '尚未作答此單元'}</div>
        </div>`
      : '';

    const skillRows = chapters.map(ch => {
      const chUnits = units.filter(u => u.ch === ch.ch);
      const cleared = chUnits.filter(u => st.records && st.records[u.id] && st.records[u.id].stars >= 1).length;
      const pct = chUnits.length ? Math.round((cleared / chUnits.length) * 100) : 0;
      return `
        <div class="skill-diag-row">
          <div class="skill-diag-top">
            <span class="skill-diag-name">${esc(ch.code)}・${esc(ch.shortTitle)}</span>
            <span class="skill-diag-meta">${cleared}/${chUnits.length} 單元 (${pct}%)</span>
          </div>
          <div class="skill-diag-bar"><div class="skill-diag-fill" style="width:${pct}%;background:${ch.color};"></div></div>
        </div>
      `;
    }).join('');

    const histRows = history.length === 0
      ? `<p style="font-size:0.84rem;color:var(--gray);">尚無交卷歷程紀錄。</p>`
      : history.map(h => `
          <div class="history-entry ${h.passed ? 'passed' : 'failed'}">
            <div>
              <div class="history-entry-title">${esc(h.title)} <span class="tag-pill" style="font-size:0.68rem;">${esc(h.mode || '測驗')}</span></div>
              <div class="history-entry-time">${formatShortTime(h.ts)}</div>
            </div>
            <div class="history-entry-score">
              <div style="font-weight:800;color:${h.passed ? '#047857' : '#b45309'};">${h.correct}/${h.total} (${h.rate}%)</div>
              <div style="color:#d97706;font-size:0.78rem;">${'★'.repeat(h.stars || 0)}${'☆'.repeat(Math.max(0, 3 - (h.stars || 0)))}</div>
            </div>
          </div>
        `).join('');

    openTeacherModal(
      `🎓 ${esc(st.className)} ${pad2(st.seatNumber)}號 ${esc(st.studentName)}｜學習詳情`,
      `
        <div style="font-size:0.84rem;color:var(--slate);margin-bottom:0.8rem;">
          帳號：<code>${esc(st.email)}</code> ｜ 稱號：<strong>${esc(st.rankTitle || '啟航新水手')}</strong> ｜ 全書通關 <strong>${st.clearedCount || 0}/39</strong>（${st.totalStars || 0}★）｜ 待複習錯題 <strong>${st.wrongCount || 0} 題</strong>
        </div>
        ${focusBox}
        <h4 class="serif" style="margin:0.8rem 0 0.4rem;color:var(--ocean-deep);">八大專題通關進度</h4>
        <div class="skill-diag-list" style="margin-bottom:1rem;">${skillRows}</div>
        <h4 class="serif" style="margin:0.8rem 0 0.4rem;color:var(--ocean-deep);">最近 15 筆交卷紀錄</h4>
        <div class="history-timeline" style="max-height:240px;">${histRows}</div>
      `,
      `<button class="p-btn primary" onclick="Wenyi8Teacher.closeModal()">關閉視窗</button>`,
      'wide'
    );
  }

  // ---------------- 建立班級 / 大字投影 / 一鍵複製未完成名單 / 編輯學生 ----------------
  function openCreateClassModal() {
    const snap = fb()?.getSnapshot();
    const myEmail = snap?.teacher?.email || '';
    const isAdmin = !!snap?.teacher?.isAdmin;
    const defaultTeacherOpts = isAdmin && ui.teachers.length
      ? ui.teachers.map(t => `<option value="${esc(t.email)}" ${t.email === myEmail ? 'selected' : ''}>${esc(t.name)}（${esc(t.email)}）</option>`).join('')
      : `<option value="${esc(myEmail)}" selected>${esc(snap?.teacher?.name || myEmail)}（${esc(myEmail)}）</option>`;

    openTeacherModal(
      `🔑 建立新班級與邀請碼`,
      `
        <form id="tdCreateClassForm" onsubmit="Wenyi8Teacher.handleCreateClass(event)" style="display:flex;flex-direction:column;gap:0.85rem;">
          <div class="form-field">
            <label>班級名稱 *</label>
            <input type="text" id="tdClassNameInput" placeholder="例如：813班 或 908班" required maxlength="30"
                   oninput="Wenyi8Teacher.previewAutoCode(this.value)">
          </div>
          <div class="form-field">
            <label>班級邀請碼（可自動產生或自訂 4~20 碼英數）*</label>
            <input type="text" id="tdClassCodeInput" placeholder="例如：813-K4P9" required maxlength="20"
                   oninput="this.dataset.manual='1'"
                   style="text-transform:uppercase;font-family:ui-monospace,monospace;">
          </div>
          <div class="form-field">
            <label>指派授課教師</label>
            <select id="tdClassTeacherSelect" class="wb-select" style="width:100%;">${defaultTeacherOpts}</select>
          </div>
          <div class="form-field">
            <label>闖關模式規定</label>
            <select id="tdClassUnlockMode" class="wb-select" style="width:100%;">
              <option value="student">學生自行切換（依序闖關／自由探索）</option>
              <option value="sequential">強制依序闖關</option>
              <option value="free">全開自由探索</option>
            </select>
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-size:0.88rem;cursor:pointer;">
            <input type="checkbox" id="tdClassAllowPdf" checked> 開放本班下載「全套詳解講義 PDF」
          </label>
          <div id="tdCreateClassErr" class="join-error-box" style="display:none;"></div>
        </form>
      `,
      `
        <button class="p-btn outline" onclick="Wenyi8Teacher.closeModal()">取消</button>
        <button class="p-btn primary" onclick="document.getElementById('tdCreateClassForm').requestSubmit()">建立班級並產生邀請碼</button>
      `,
      'compact'
    );
  }

  function previewAutoCode(val) {
    const codeInput = document.getElementById('tdClassCodeInput');
    if (codeInput && (!codeInput.dataset.manual || !codeInput.value)) {
      codeInput.value = fb().randomInviteCode(val);
    }
  }

  async function handleCreateClass(evt) {
    evt.preventDefault();
    const name = document.getElementById('tdClassNameInput')?.value.trim();
    const inviteCode = document.getElementById('tdClassCodeInput')?.value.trim().toUpperCase();
    const teacherEmail = document.getElementById('tdClassTeacherSelect')?.value;
    const teacherObj = ui.teachers.find(t => t.email === teacherEmail);
    const teacherName = teacherObj ? teacherObj.name : (fb().getSnapshot().teacher?.name || teacherEmail);
    const allowPdf = !!document.getElementById('tdClassAllowPdf')?.checked;
    const unlockModeOverride = document.getElementById('tdClassUnlockMode')?.value || 'student';
    const errEl = document.getElementById('tdCreateClassErr');

    try {
      const created = await fb().createClass({ name, inviteCode, teacherEmail, teacherName, allowPdf, unlockModeOverride });
      closeModal();
      core()?.showToast(`✅ 已建立「${created.name}」，邀請碼：${created.inviteCode}`);
      ui.selectedClassId = created.id;
      await loadDashboardData(true);
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || '建立失敗';
        errEl.style.display = 'block';
      }
    }
  }

  function openProjectCodeModal(classId) {
    const cls = ui.classes.find(c => c.id === classId);
    if (!cls) return;
    openTeacherModal(
      `📺 教室大字投影｜${esc(cls.name)} 入班邀請碼`,
      `
        <div class="td-project-box">
          <div class="td-project-title serif">${esc(cls.name)}《文意新 8 課》班級邀請碼</div>
          <div class="td-project-code">${esc(cls.inviteCode)}</div>
          <div class="td-project-steps">
            <div>① 開啟網站 → 點 <strong>「以龍門國中帳號登入」</strong>（<code>@lmjh.tp.edu.tw</code>）</div>
            <div>② 輸入上方邀請碼，選擇你的<strong>真實座號（女 01~20／男 21~40）</strong>與姓名</div>
            <div>③ 驗證完成即永久解鎖全站 39 關與雲端學習護照！</div>
          </div>
        </div>
      `,
      `
        <button class="p-btn outline" onclick="Wenyi8Teacher.copyInviteCode('${esc(cls.inviteCode)}')">📋 複製邀請碼</button>
        <button class="p-btn primary" onclick="Wenyi8Teacher.closeModal()">關閉投影</button>
      `,
      'wide'
    );
  }

  function openCopyUnfinishedModal(classId) {
    const cls = ui.classes.find(c => c.id === classId);
    const students = ui.studentsByClass[classId] || [];
    const units = core()?.getUnits() || [];
    if (!cls) return;

    const unitOpts = [
      `<option value="all_zero">完全尚未開始練習（0 關）的同學</option>`,
      ...units.map(u => `<option value="${u.id}">第 ${pad2(u.id)} 關・${esc(u.title)} 尚未通關</option>`)
    ].join('');

    openTeacherModal(
      `📋 一鍵複製未完成名單｜${esc(cls.name)}`,
      `
        <div class="form-field" style="margin-bottom:0.8rem;">
          <label>選擇要檢核的目標關卡</label>
          <select id="tdUnfinishedUnitSelect" class="wb-select" style="width:100%;" onchange="Wenyi8Teacher.updateUnfinishedPreview('${esc(classId)}')">
            ${unitOpts}
          </select>
        </div>
        <textarea id="tdUnfinishedText" class="passcode-textarea" style="min-height:140px;font-size:0.9rem;" readonly></textarea>
      `,
      `
        <button class="p-btn outline" onclick="Wenyi8Teacher.closeModal()">關閉</button>
        <button class="p-btn primary" onclick="Wenyi8Teacher.copyUnfinishedTextarea()">📋 一鍵複製名單</button>
      `,
      'compact'
    );
    updateUnfinishedPreview(classId);
  }

  function updateUnfinishedPreview(classId) {
    const cls = ui.classes.find(c => c.id === classId);
    const students = ui.studentsByClass[classId] || [];
    const units = core()?.getUnits() || [];
    const sel = document.getElementById('tdUnfinishedUnitSelect')?.value;
    const out = document.getElementById('tdUnfinishedText');
    if (!cls || !out) return;

    let label = '';
    let list = [];
    if (sel === 'all_zero') {
      label = '尚未開始練習（0 關）';
      list = students.filter(s => (Number(s.attemptedUnits) || 0) === 0);
    } else {
      const uid = Number(sel);
      const u = units.find(x => x.id === uid);
      label = u ? `第 ${pad2(u.id)} 關〈${u.title}〉尚未通關` : '尚未通關';
      list = students.filter(s => !(s.records && s.records[uid] && (s.records[uid].stars || 0) >= 1));
    }

    if (list.length === 0) {
      out.value = `🎉【${cls.name}】${label}：0 人（全班已達標！）`;
    } else {
      const names = list.map(s => `${pad2(s.seatNumber)}號 ${s.studentName}`).join('、');
      out.value = `【${cls.name}｜文意新8課】${label}（共 ${list.length} 人）：\n${names}`;
    }
  }

  function copyUnfinishedTextarea() {
    const out = document.getElementById('tdUnfinishedText');
    if (!out) return;
    copyText(out.value).then(() => {
      core()?.showToast('📋 已複製未完成名單，可直接貼到聯絡簿或班群！');
    });
  }

  function exportClassCSV(classId) {
    const cls = ui.classes.find(c => c.id === classId);
    const students = ui.studentsByClass[classId] || [];
    const units = core()?.getUnits() || [];
    if (!cls) return;

    const csvCell = v => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const header = [
      '班級', '座號', '姓名', '學校Email', '已通關單元數', '累計星數', '平均正確率(%)', '待複習錯題數', '最後上線時間',
      ...units.map(u => `#${pad2(u.id)} ${u.title}`)
    ];
    const rows = [header];
    students.forEach(st => {
      const unitCells = units.map(u => {
        const rec = st.records && st.records[u.id];
        if (!rec) return '';
        return `${Math.round((rec.bestRate || 0) * 100)}% (${rec.stars || 0}★)`;
      });
      rows.push([
        cls.name,
        pad2(st.seatNumber),
        st.studentName,
        st.email,
        st.clearedCount || 0,
        st.totalStars || 0,
        st.accuracy === null || st.accuracy === undefined ? '' : st.accuracy,
        st.wrongCount || 0,
        formatShortTime(st.lastActiveAt),
        ...unitCells
      ]);
    });

    const csvText = '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    a.download = `文意新8課_${cls.name}_班級成績總表_${today}.csv`;
    a.click();
    core()?.showToast(`📊 已匯出「${cls.name}」班級成績 CSV 總表！`);
  }

  function openEditStudentModal(classId, uid) {
    const cls = ui.classes.find(c => c.id === classId);
    const students = ui.studentsByClass[classId] || [];
    const st = students.find(s => s.uid === uid);
    if (!cls || !st) return;

    let seatOpts = `<optgroup label="女生座號（01～20）">`;
    for (let i = 1; i <= 20; i++) {
      seatOpts += `<option value="${i}" ${Number(st.seatNumber) === i ? 'selected' : ''}>${pad2(i)} 號（女）</option>`;
    }
    seatOpts += `</optgroup><optgroup label="男生座號（21～40）">`;
    for (let i = 21; i <= 40; i++) {
      seatOpts += `<option value="${i}" ${Number(st.seatNumber) === i ? 'selected' : ''}>${pad2(i)} 號（男）</option>`;
    }
    seatOpts += `</optgroup>`;

    openTeacherModal(
      `✏️ 編輯學生資料｜${esc(cls.name)}`,
      `
        <form id="tdEditStuForm" onsubmit="Wenyi8Teacher.handleEditStudent(event, '${esc(classId)}', '${esc(uid)}')" style="display:flex;flex-direction:column;gap:0.8rem;">
          <div style="font-size:0.84rem;color:var(--gray);">學校帳號：<code>${esc(st.email)}</code></div>
          <div class="form-field">
            <label>調整座號（01～40）</label>
            <select id="tdEditStuSeat" class="wb-select" style="width:100%;">${seatOpts}</select>
          </div>
          <div class="form-field">
            <label>真實姓名</label>
            <input type="text" id="tdEditStuName" value="${esc(st.studentName)}" required maxlength="40">
          </div>
          <div id="tdEditStuErr" class="join-error-box" style="display:none;"></div>
        </form>
      `,
      `
        <button class="p-btn outline" onclick="Wenyi8Teacher.closeModal()">取消</button>
        <button class="p-btn primary" onclick="document.getElementById('tdEditStuForm').requestSubmit()">儲存修改</button>
      `,
      'compact'
    );
  }

  async function handleEditStudent(evt, classId, uid) {
    evt.preventDefault();
    const cls = ui.classes.find(c => c.id === classId);
    const st = (ui.studentsByClass[classId] || []).find(s => s.uid === uid);
    if (!cls || !st) return;

    const newSeat = Number(document.getElementById('tdEditStuSeat')?.value);
    const newName = document.getElementById('tdEditStuName')?.value.trim();
    const errEl = document.getElementById('tdEditStuErr');

    try {
      await fb().updateStudentRoster({
        uid,
        classId,
        className: cls.name,
        oldSeatNumber: st.seatNumber,
        newSeatNumber: newSeat,
        newName,
        email: st.email
      });
      closeModal();
      core()?.showToast(`✅ 已更新為 ${pad2(newSeat)}號 ${newName}`);
      await selectClass(classId, true);
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || '更新失敗';
        errEl.style.display = 'block';
      }
    }
  }

  async function removeStudentConfirm(classId, uid) {
    const cls = ui.classes.find(c => c.id === classId);
    const st = (ui.studentsByClass[classId] || []).find(s => s.uid === uid);
    if (!cls || !st) return;
    if (!confirm(`確定要將「${cls.name} ${pad2(st.seatNumber)}號 ${st.studentName}」移出班級嗎？\n（移出後將釋出該座號，該生需重新輸入邀請碼入班）`)) return;
    try {
      await fb().removeStudentFromClass(uid, classId, st.seatNumber);
      core()?.showToast(`已移除 ${st.studentName} 並釋出 ${pad2(st.seatNumber)} 號`);
      await selectClass(classId, true);
    } catch (err) {
      core()?.showToast('❌ 移除失敗：' + (err.message || err));
    }
  }

  async function toggleClassPdf(classId, allowPdf) {
    try {
      await fb().updateClassSettings(classId, { allowPdf });
      core()?.showToast(allowPdf ? '✅ 已開放該班詳解講義 PDF' : '🔒 已隱藏該班詳解講義 PDF');
      await loadDashboardData(false);
    } catch (err) {
      core()?.showToast('❌ 更新失敗：' + (err.message || err));
    }
  }

  async function changeClassUnlockMode(classId, unlockModeOverride) {
    try {
      await fb().updateClassSettings(classId, { unlockModeOverride });
      core()?.showToast('✅ 已更新該班闖關模式設定');
      await loadDashboardData(false);
    } catch (err) {
      core()?.showToast('❌ 更新失敗：' + (err.message || err));
    }
  }

  async function regenInviteCode(classId) {
    const cls = ui.classes.find(c => c.id === classId);
    if (!cls) return;
    if (!confirm(`確定要重新產生「${cls.name}」的邀請碼嗎？\n（舊邀請碼 ${cls.inviteCode} 將立即失效，已入班學生不受影響）`)) return;
    try {
      const code = await fb().regenerateClassInviteCode(classId);
      core()?.showToast(`🔄 已更新「${cls.name}」新邀請碼：${code}`);
      await loadDashboardData(false);
    } catch (err) {
      core()?.showToast('❌ 更換邀請碼失敗：' + (err.message || err));
    }
  }

  async function deleteClassConfirm(classId) {
    const cls = ui.classes.find(c => c.id === classId);
    if (!cls) return;
    if (!confirm(`確定要刪除班級「${cls.name}」嗎？`)) return;
    try {
      await fb().deleteClass(classId);
      core()?.showToast(`已刪除班級「${cls.name}」`);
      await loadDashboardData(true);
    } catch (err) {
      core()?.showToast('❌ ' + (err.message || err));
    }
  }

  async function handleAddTeacher(evt) {
    evt.preventDefault();
    const emailInput = document.getElementById('tdNewTeacherEmail');
    const nameInput = document.getElementById('tdNewTeacherName');
    const adminCheck = document.getElementById('tdNewTeacherAdmin');
    try {
      await fb().addOrUpdateTeacher(emailInput?.value, nameInput?.value, !!adminCheck?.checked);
      core()?.showToast('✅ 已新增教師白名單！該老師下次以學校帳號登入將自動獲得後台權限');
      await loadDashboardData(false);
    } catch (err) {
      core()?.showToast('❌ ' + (err.message || err));
    }
  }

  async function removeTeacherConfirm(email) {
    if (!confirm(`確定要移除教師「${email}」的後台權限嗎？`)) return;
    try {
      await fb().deleteTeacher(email);
      core()?.showToast(`已移除教師白名單：${email}`);
      await loadDashboardData(false);
    } catch (err) {
      core()?.showToast('❌ ' + (err.message || err));
    }
  }

  window.Wenyi8Teacher = {
    openDashboard() {
      if (!ui.loadedOnce) {
        loadDashboardData(true);
      } else {
        render();
      }
    },
    refreshAll() {
      loadDashboardData(true);
    },
    switchTab(tab) {
      ui.activeTab = tab;
      if ((tab === 'overview' || tab === 'wrongstats' || tab === 'roster') && ui.selectedClassId && !ui.studentsByClass[ui.selectedClassId]) {
        selectClass(ui.selectedClassId, true);
      } else {
        render();
      }
    },
    setClassScope(onlyMine) {
      ui.onlyMyClasses = !!onlyMine;
      ensureClassSelection();
      if (ui.selectedClassId && !ui.studentsByClass[ui.selectedClassId]) {
        selectClass(ui.selectedClassId, true);
      } else {
        render();
      }
    },
    selectClass,
    setChapterFilter(v) { ui.chapterFilter = v; render(); },
    setGenderFilter(v) { ui.genderFilter = v; render(); },
    setUnfinishedOnly(v) { ui.unfinishedOnly = !!v; render(); },
    setWrongChapterFilter(v) { ui.wrongChapterFilter = v; render(); },
    jumpToOverview(classId) {
      ui.activeTab = 'overview';
      selectClass(classId, !ui.studentsByClass[classId]);
    },
    copyInviteCode(code) {
      copyText(code).then(() => core()?.showToast(`📋 已複製邀請碼：${code}`));
    },
    openStudentDetail,
    openCreateClassModal,
    previewAutoCode,
    handleCreateClass,
    openProjectCodeModal,
    openCopyUnfinishedModal,
    updateUnfinishedPreview,
    copyUnfinishedTextarea,
    exportClassCSV,
    openEditStudentModal,
    handleEditStudent,
    removeStudentConfirm,
    toggleClassPdf,
    changeClassUnlockMode,
    regenInviteCode,
    deleteClassConfirm,
    handleAddTeacher,
    removeTeacherConfirm,
    closeModal
  };
})();
