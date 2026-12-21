/* =========================================================
   學習護照・八大能力診斷・學習歷程時間軸・戰績證書圖卡(PNG)
   CSV成績單・進度通行碼(WY8K)・GAS雲端同步
   （《文意新 8 課》閱讀練功房專用）
   ========================================================= */
(function () {
  function core() {
    return window.Wenyi8Core;
  }

  function cloudCfg() {
    return window.WENYI8_CLOUD_CONFIG || {
      gasUrl: '',
      autoSyncOnSubmit: true,
      orgLabel: '學思軒・航向偉大的國文航道・國中會考文意素養特訓'
    };
  }

  function hasGasConfigured() {
    return !!(cloudCfg().gasUrl && String(cloudCfg().gasUrl).trim().startsWith('https://'));
  }

  function formatDateTime(ts) {
    const d = ts ? new Date(ts) : new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatDateCompact() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  }

  function fnv1aHex(str, len) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).toUpperCase().padStart(8, '0').slice(0, len || 6);
  }

  function toBase64Url(utf8Str) {
    const bytes = new TextEncoder().encode(utf8Str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(b64Url) {
    let b64 = b64Url.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  // ---------------- 一、學生基本資料 ----------------
  function readProfileInputs() {
    return {
      className: (document.getElementById('inputClassName')?.value || '').trim(),
      seatNo: (document.getElementById('inputSeatNo')?.value || '').trim(),
      studentName: (document.getElementById('inputStudentName')?.value || '').trim()
    };
  }

  function fillProfileInputs() {
    const st = core().getState();
    const pf = st.profile || {};
    const cEl = document.getElementById('inputClassName');
    const sEl = document.getElementById('inputSeatNo');
    const nEl = document.getElementById('inputStudentName');
    if (cEl) cEl.value = pf.className || '';
    if (sEl) sEl.value = pf.seatNo || '';
    if (nEl) nEl.value = pf.studentName || '';
  }

  window.saveStudentProfile = function () {
    const pf = readProfileInputs();
    if (!pf.studentName) {
      core().showToast('✏️ 請至少填寫「姓名」以署名戰績證書與成績單！');
      document.getElementById('inputStudentName')?.focus();
      return false;
    }
    const st = core().getState();
    st.profile = pf;
    core().saveState();
    core().refreshAllUI();
    renderPassportView();
    core().showToast(`✔ 已儲存身分：${pf.className ? pf.className + ' ' : ''}${pf.seatNo ? pf.seatNo + '號 ' : ''}${pf.studentName}`);
    return true;
  };

  function ensureProfileOrPrompt() {
    const st = core().getState();
    const inputPf = readProfileInputs();
    if (inputPf.studentName) {
      st.profile = inputPf;
      core().saveState();
    }
    const pf = st.profile || {};
    if (!pf.studentName) {
      core().showToast('✏️ 請先填寫「班級、座號、姓名」後再匯出！');
      document.getElementById('inputStudentName')?.focus();
      return null;
    }
    return pf;
  }

  // ---------------- 二、八大能力診斷與學習歷程時間軸 ----------------
  function renderSkillDiagnosis() {
    const el = document.getElementById('skillDiagnosisList');
    if (!el || !core()) return;
    const st = core().getState();
    const chapters = core().getChapters();
    const units = core().getUnits();

    el.innerHTML = chapters.map(ch => {
      const chUnits = units.filter(u => u.ch === ch.ch);
      const cleared = chUnits.filter(u => core().isCleared(u.id)).length;
      const stars = chUnits.reduce((s, u) => s + ((st.records[u.id]?.stars) || 0), 0);

      let corr = 0;
      let tot = 0;
      chUnits.forEach(u => {
        const rec = st.records[u.id];
        if (rec) {
          corr += rec.bestCorrect || 0;
          tot += rec.total || u.questions.length;
        }
      });

      const pctCleared = chUnits.length ? Math.round((cleared / chUnits.length) * 100) : 0;
      const accText = tot > 0 ? `正確率 ${Math.round((corr / tot) * 100)}%` : '尚未練習';
      const statusColor = tot === 0 ? '#94a3b8' : ((corr / tot) >= 0.8 ? '#047857' : ((corr / tot) >= 0.6 ? '#d97706' : '#dc2626'));

      return `
        <div class="skill-diag-row">
          <div class="skill-diag-top">
            <span class="skill-diag-name">${ch.code}・${ch.shortTitle}</span>
            <span class="skill-diag-meta">
              <span style="color:${statusColor};margin-right:8px;">${accText}</span>
              <span>${cleared}/${chUnits.length} 單元 (${stars}★)</span>
            </span>
          </div>
          <div class="skill-diag-bar">
            <div class="skill-diag-fill" style="width:${pctCleared}%;background:${ch.color};"></div>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderLearningHistory() {
    const el = document.getElementById('learningHistoryList');
    const pill = document.getElementById('historyCountPill');
    if (!el || !core()) return;
    const history = core().getState().history || [];
    if (pill) pill.textContent = `共 ${history.length} 筆紀錄`;

    if (history.length === 0) {
      el.innerHTML = `
        <div class="empty-state-box" style="padding:1.5rem 1rem;">
          <p style="font-size:0.86rem;">尚無作答歷程紀錄。完成任一單元測驗後，每次成績與星等都會自動記錄於此！</p>
        </div>
      `;
      return;
    }

    el.innerHTML = history.map(h => {
      const starsStr = '★'.repeat(h.stars || 0) + '☆'.repeat(Math.max(0, 3 - (h.stars || 0)));
      return `
        <div class="history-entry ${h.passed ? 'passed' : 'failed'}">
          <div>
            <div class="history-entry-title">${h.title} <span class="tag-pill" style="font-size:0.7rem;margin-left:4px;">${h.mode || '測驗'}</span></div>
            <div class="history-entry-time">${formatDateTime(h.ts)}</div>
          </div>
          <div class="history-entry-score">
            <div style="font-weight:900;color:${h.passed ? '#047857' : '#b45309'};">${h.correct}/${h.total} (${h.rate}%)</div>
            <div style="color:#d97706;font-size:0.82rem;letter-spacing:1px;">${starsStr}</div>
          </div>
        </div>
      `;
    }).join('');
  }

  // ---------------- 三、航向國文航道・戰績證書圖卡繪製（Canvas 1200x1640） ----------------
  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function renderCertificateCanvas() {
    const canvas = document.getElementById('certCanvas');
    if (!canvas || !core()) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;

    const st = core().getState();
    const pf = st.profile || {};
    const stats = core().getStatsSummary();
    const chapters = core().getChapters();
    const units = core().getUnits();

    // 1. 海洋書卷宣紙漸層底色
    const bgGrad = ctx.createLinearGradient(0, 0, W, H);
    bgGrad.addColorStop(0, '#fcfbf7');
    bgGrad.addColorStop(0.5, '#f4f9fd');
    bgGrad.addColorStop(1, '#faf5ea');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    const rad1 = ctx.createRadialGradient(180, 220, 20, 180, 220, 380);
    rad1.addColorStop(0, 'rgba(180, 83, 9, 0.07)');
    rad1.addColorStop(1, 'rgba(180, 83, 9, 0)');
    ctx.fillStyle = rad1;
    ctx.fillRect(0, 0, W, H);

    const rad2 = ctx.createRadialGradient(W - 160, H - 220, 20, W - 160, H - 220, 440);
    rad2.addColorStop(0, 'rgba(12, 53, 89, 0.09)');
    rad2.addColorStop(1, 'rgba(12, 53, 89, 0)');
    ctx.fillStyle = rad2;
    ctx.fillRect(0, 0, W, H);

    // 2. 雙層海藍與鎏金外框
    ctx.strokeStyle = '#0c3559';
    ctx.lineWidth = 8;
    roundRectPath(ctx, 36, 36, W - 72, H - 72, 22);
    ctx.stroke();

    ctx.strokeStyle = '#b45309';
    ctx.lineWidth = 2.5;
    roundRectPath(ctx, 54, 54, W - 108, H - 108, 16);
    ctx.stroke();

    // 四角小金方印
    const corners = [[66, 66], [W - 92, 66], [66, H - 92], [W - 92, H - 92]];
    ctx.strokeStyle = '#b45309';
    ctx.lineWidth = 2.5;
    corners.forEach(([cx, cy]) => {
      ctx.strokeRect(cx, cy, 26, 26);
      ctx.fillStyle = '#0c3559';
      ctx.fillRect(cx + 8, cy + 8, 10, 10);
    });

    // 3. 頂部學思軒青黛鎏金印章與主標
    const sealX = W / 2 - 44;
    const sealY = 86;
    roundRectPath(ctx, sealX, sealY, 88, 88, 14);
    ctx.fillStyle = '#0c3559';
    ctx.fill();
    ctx.strokeStyle = '#fde68a';
    ctx.lineWidth = 2.5;
    roundRectPath(ctx, sealX + 7, sealY + 7, 74, 74, 9);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 28px "Noto Serif TC", serif';
    ctx.textAlign = 'center';
    ctx.fillText('學思', W / 2, sealY + 40);
    ctx.fillStyle = '#fde68a';
    ctx.fillText('軒印', W / 2, sealY + 72);

    ctx.fillStyle = '#78350f';
    ctx.font = '700 22px "Noto Sans TC", sans-serif';
    ctx.fillText(cloudCfg().orgLabel || '學思軒・航向偉大的國文航道・國中會考文意素養特訓', W / 2, 214);

    ctx.fillStyle = '#0c3559';
    ctx.font = '900 48px "Noto Serif TC", serif';
    ctx.fillText('《文意新 8 課》閱讀闖關戰績證書', W / 2, 282);

    ctx.strokeStyle = '#b45309';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(210, 310);
    ctx.lineTo(W - 210, 310);
    ctx.stroke();

    // 4. 學生個人檔案卡片
    roundRectPath(ctx, 96, 340, W - 192, 168, 18);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.stroke();

    const clsText = pf.className ? pf.className : '未填班級';
    const seatText = pf.seatNo ? `${pf.seatNo} 號` : '未填座號';
    const nameText = pf.studentName ? pf.studentName : '（尚未填寫姓名）';

    ctx.textAlign = 'left';
    ctx.fillStyle = '#78716c';
    ctx.font = '700 21px "Noto Sans TC", sans-serif';
    ctx.fillText('航海挑戰者資料', 132, 384);

    ctx.fillStyle = '#1c1917';
    ctx.font = '900 42px "Noto Serif TC", serif';
    ctx.fillText(nameText, 132, 442);

    ctx.fillStyle = '#44403c';
    ctx.font = '700 24px "Noto Sans TC", sans-serif';
    ctx.fillText(`班級：${clsText}　｜　座號：${seatText}`, 132, 484);

    // 右側航海稱號徽章
    roundRectPath(ctx, W - 404, 368, 274, 112, 16);
    const badgeGrad = ctx.createLinearGradient(W - 404, 368, W - 130, 480);
    badgeGrad.addColorStop(0, '#0c3559');
    badgeGrad.addColorStop(1, '#b45309');
    ctx.fillStyle = badgeGrad;
    ctx.fill();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#fef3c7';
    ctx.font = '700 19px "Noto Sans TC", sans-serif';
    ctx.fillText(`國文航道稱號・${stats.currentRank.badge}`, W - 267, 408);

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 32px "Noto Serif TC", serif';
    ctx.fillText(stats.currentRank.title, W - 267, 458);

    // 5. 四大核心戰績數據卡
    const cards = [
      { label: '單元通關進度', val: `${stats.cleared}`, sub: `/ ${stats.totalUnits} 單元`, color: '#0c3559', bg: '#eff6ff', bd: '#bfdbfe' },
      { label: '累計獲得星數', val: `${stats.totalStars}`, sub: `/ ${stats.maxStars} ★`, color: '#b45309', bg: '#fffbeb', bd: '#fde68a' },
      { label: '平均答對率', val: stats.accuracy === null ? '--' : `${stats.accuracy}%`, sub: '歷史最佳平均', color: '#047857', bg: '#ecfdf5', bd: '#a7f3d0' },
      { label: '最佳累計答對', val: `${stats.totalCorrect}`, sub: `/ ${stats.totalQuestionsAll} 題`, color: '#0f766e', bg: '#f0fdfa', bd: '#99f6e4' }
    ];

    const cardW = (W - 192 - 48) / 4;
    const cardY = 536;
    cards.forEach((c, idx) => {
      const cx = 96 + idx * (cardW + 16);
      roundRectPath(ctx, cx, cardY, cardW, 146, 16);
      ctx.fillStyle = c.bg;
      ctx.fill();
      ctx.strokeStyle = c.bd;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = '#57534e';
      ctx.font = '700 20px "Noto Sans TC", sans-serif';
      ctx.fillText(c.label, cx + cardW / 2, cardY + 38);

      ctx.fillStyle = c.color;
      ctx.font = '900 44px "Noto Serif TC", serif';
      ctx.fillText(c.val, cx + cardW / 2, cardY + 95);

      ctx.fillStyle = '#78716c';
      ctx.font = '700 18px "Noto Sans TC", sans-serif';
      ctx.fillText(c.sub, cx + cardW / 2, cardY + 128);
    });

    // 6. 九大章節分課通關進度明細（兩欄五列）
    roundRectPath(ctx, 96, 710, W - 192, 668, 18);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#0c3559';
    ctx.font = '900 28px "Noto Serif TC", serif';
    ctx.fillText('八大解題專題 × 成果驗收・分課通關明細', 132, 762);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#78716c';
    ctx.font = '600 19px "Noto Sans TC", sans-serif';
    ctx.fillText('全書 39 單元・滿星 117 ★', W - 132, 760);

    const colW = (W - 192 - 72 - 36) / 2;
    chapters.forEach((ch, i) => {
      const col = i < 5 ? 0 : 1;
      const row = i % 5;
      const vx = 132 + col * (colW + 36);
      const vy = 804 + row * 110;

      const chUnits = units.filter(u => u.ch === ch.ch);
      const chCleared = chUnits.filter(u => core().isCleared(u.id)).length;
      const chStars = chUnits.reduce((s, u) => s + ((st.records[u.id]?.stars) || 0), 0);
      const ratio = chUnits.length ? chCleared / chUnits.length : 0;

      ctx.textAlign = 'left';
      ctx.fillStyle = '#1c1917';
      ctx.font = '800 21px "Noto Sans TC", sans-serif';
      ctx.fillText(`${ch.code}｜${ch.shortTitle}`, vx, vy + 24);

      ctx.textAlign = 'right';
      ctx.fillStyle = chCleared === chUnits.length && chUnits.length > 0 ? '#047857' : '#78350f';
      ctx.font = '800 20px "Noto Sans TC", sans-serif';
      ctx.fillText(`${chCleared}/${chUnits.length} 單元（${chStars}★）`, vx + colW, vy + 24);

      roundRectPath(ctx, vx, vy + 40, colW, 18, 9);
      ctx.fillStyle = '#f1f5f9';
      ctx.fill();

      if (ratio > 0) {
        roundRectPath(ctx, vx, vy + 40, Math.max(18, colW * ratio), 18, 9);
        ctx.fillStyle = ch.color || '#0e5a8a';
        ctx.fill();
      }

      ctx.textAlign = 'left';
      ctx.fillStyle = '#78716c';
      ctx.font = '500 16px "Noto Sans TC", sans-serif';
      ctx.fillText(`${ch.subtitle}・${ch.skillTag}`, vx, vy + 80);
    });

    // 右下第10格顯示「錯題清零與歷程摘要盒」
    const bx = 132 + (colW + 36);
    const by = 804 + 4 * 110;
    roundRectPath(ctx, bx, by + 2, colW, 86, 12);
    ctx.fillStyle = '#fffbeb';
    ctx.fill();
    ctx.strokeStyle = '#fcd34d';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#92400e';
    ctx.font = '800 19px "Noto Sans TC", sans-serif';
    ctx.fillText('📊 學習歷程與弱點追蹤', bx + 18, by + 34);
    ctx.fillStyle = '#44403c';
    ctx.font = '600 17px "Noto Sans TC", sans-serif';
    const histCnt = (st.history || []).length;
    ctx.fillText(`累計交卷 ${histCnt} 回 ｜ 待複習錯題 ${stats.wrongCount} 題`, bx + 18, by + 68);

    // 7. 底部核驗碼、核發時間與署名
    const nowText = formatDateTime();
    const verifySeed = `${clsText}|${seatText}|${nameText}|${stats.cleared}|${stats.totalStars}|${stats.accuracy}|${nowText.slice(0, 10)}`;
    const verifyCode = `WY8-${fnv1aHex(verifySeed, 6)}`;

    ctx.textAlign = 'left';
    ctx.fillStyle = '#57534e';
    ctx.font = '700 20px "Noto Sans TC", sans-serif';
    ctx.fillText(`核發時間：${nowText}`, 110, 1442);
    ctx.fillText(`成績核驗碼：${verifyCode}`, 110, 1476);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#0c3559';
    ctx.font = '700 26px "Noto Serif TC", serif';
    ctx.fillText('只要有心，人人都是國文神', W - 110, 1444);

    ctx.fillStyle = '#78350f';
    ctx.font = '600 19px "Noto Sans TC", sans-serif';
    ctx.fillText('學思軒黃于珊、王斐亭老師規劃設計 © 2027', W - 110, 1478);

    // 底部裝飾條
    roundRectPath(ctx, 110, 1512, W - 220, 46, 23);
    ctx.fillStyle = '#0c3559';
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fde68a';
    ctx.font = '700 20px "Noto Serif TC", serif';
    ctx.fillText('你不一定要很厲害才能開始，你要開始才能很厲害 — 文意新 8 課學習認證', W / 2, 1542);
  }

  window.downloadCertificatePNG = function () {
    const pf = ensureProfileOrPrompt();
    if (!pf) return;
    renderCertificateCanvas();
    const canvas = document.getElementById('certCanvas');
    if (!canvas) return;
    const link = document.createElement('a');
    const safeCls = (pf.className || '班級').replace(/[\\/:*?"<>|]/g, '');
    const safeSeat = (pf.seatNo || '座號').replace(/[\\/:*?"<>|]/g, '');
    const safeName = (pf.studentName || '學生').replace(/[\\/:*?"<>|]/g, '');
    link.download = `文意新8課戰績證書_${safeCls}_${safeSeat}_${safeName}_${formatDateCompact()}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    core().showToast('🖼️ 已下載高清戰績證書圖片 (.png)！');
  };

  // ---------------- 四、CSV 39 單元成績明細表匯出 ----------------
  function csvCell(val) {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  window.downloadGradesCSV = function () {
    const pf = ensureProfileOrPrompt();
    if (!pf) return;
    const st = core().getState();
    const stats = core().getStatsSummary();
    const units = core().getUnits();
    const chapters = core().getChapters();

    const rows = [];
    rows.push(['《文意新 8 課閱讀練功房》個人學習成績明細表']);
    rows.push(['班級', pf.className || '', '座號', pf.seatNo || '', '姓名', pf.studentName || '', '匯出時間', formatDateTime()]);
    rows.push([
      '航道稱號', stats.currentRank.title,
      '通關單元', `${stats.cleared}/${stats.totalUnits}`,
      '累計星數', `${stats.totalStars}/${stats.maxStars}`,
      '平均正確率', stats.accuracy === null ? '尚未作答' : `${stats.accuracy}%`
    ]);
    rows.push([]);
    rows.push([
      '班級', '座號', '姓名', '單元編號', '課次', '單元名稱', '文類', '原書頁碼',
      '通關狀態', '最高答對題數', '總題數', '最佳正確率(%)', '獲得星數(0-3)', '作答次數', '最後練習時間'
    ]);

    units.forEach(u => {
      const rec = st.records[u.id];
      const chObj = chapters.find(c => c.ch === u.ch);
      const status = !rec ? '未作答' : (rec.stars >= 1 ? '已通關' : '練習中');
      const bestC = rec ? rec.bestCorrect : 0;
      const tot = rec ? rec.total : u.questions.length;
      const pct = rec ? Math.round((rec.bestRate || 0) * 100) : '';
      const stars = rec ? rec.stars : 0;
      const att = rec ? rec.attempts : 0;
      const lastT = rec && rec.lastPlayed ? formatDateTime(rec.lastPlayed) : '';

      rows.push([
        pf.className || '',
        pf.seatNo || '',
        pf.studentName || '',
        String(u.id).padStart(2, '0'),
        chObj ? chObj.title : `第${u.ch}課`,
        u.title,
        u.genre,
        u.page,
        status,
        bestC,
        tot,
        pct,
        stars,
        att,
        lastT
      ]);
    });

    const csvText = '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    const safeCls = (pf.className || '班級').replace(/[\\/:*?"<>|]/g, '');
    const safeSeat = (pf.seatNo || '座號').replace(/[\\/:*?"<>|]/g, '');
    const safeName = (pf.studentName || '學生').replace(/[\\/:*?"<>|]/g, '');
    a.href = URL.createObjectURL(blob);
    a.download = `文意新8課成績明細_${safeCls}_${safeSeat}_${safeName}_${formatDateCompact()}.csv`;
    a.click();
    core().showToast('📊 已匯出 39 單元成績明細表 (.csv)，Excel 可直接開啟！');
  };

  // ---------------- 五、免傳檔「進度通行碼 (WY8K)」 ----------------
  function encodePasscode() {
    const st = core().getState();
    const pf = st.profile || {};
    const recArr = Object.keys(st.records || {}).map(idStr => {
      const r = st.records[idStr];
      return [Number(idStr), r.bestCorrect || 0, r.total || 10, r.stars || 0, r.attempts || 1];
    }).sort((a, b) => a[0] - b[0]);

    const wbArr = Object.values(st.wrongBook || {}).map(w => [
      w.unitId, w.qIndex, w.wrongCount || 1
    ]);

    const compact = {
      v: 1,
      p: [pf.className || '', pf.seatNo || '', pf.studentName || ''],
      r: recArr,
      f: st.favorites || [],
      fq: st.favQuestions || [],
      w: wbArr
    };

    const json = JSON.stringify(compact);
    const b64 = toBase64Url(json);
    const checksum = fnv1aHex(b64, 4);
    return `WY8K:${checksum}:${b64}`;
  }

  function decodePasscode(codeStr) {
    const trimmed = String(codeStr || '').trim().replace(/\s+/g, '');
    const parts = trimmed.split(':');
    if (parts.length !== 3 || parts[0] !== 'WY8K') {
      throw new Error('通行碼格式不正確，開頭應為 WY8K:');
    }
    const checksum = parts[1].toUpperCase();
    const b64 = parts[2];
    if (fnv1aHex(b64, 4) !== checksum) {
      throw new Error('通行碼校驗失敗，請確認是否完整複製（未缺漏字元）。');
    }

    const compact = JSON.parse(fromBase64Url(b64));
    const records = {};
    (compact.r || []).forEach(arr => {
      const [id, bestCorrect, total, stars, attempts] = arr;
      records[id] = {
        bestCorrect: Number(bestCorrect) || 0,
        total: Number(total) || 10,
        bestRate: total > 0 ? bestCorrect / total : 0,
        stars: Number(stars) || 0,
        attempts: Number(attempts) || 1,
        lastPlayed: Date.now()
      };
    });

    const wrongBook = {};
    (compact.w || []).forEach(arr => {
      const [unitId, qIndex, wrongCount] = arr;
      wrongBook[`${unitId}_${qIndex}`] = {
        unitId: Number(unitId),
        qIndex: Number(qIndex),
        wrongCount: Number(wrongCount) || 1,
        lastTime: Date.now()
      };
    });

    const pArr = compact.p || [];
    return {
      profile: {
        className: pArr[0] || '',
        seatNo: pArr[1] || '',
        studentName: pArr[2] || ''
      },
      records,
      favorites: Array.isArray(compact.f) ? compact.f.map(Number) : [],
      favQuestions: Array.isArray(compact.fq) ? compact.fq : [],
      wrongBook
    };
  }

  window.refreshPasscodeOutput = function () {
    const out = document.getElementById('passcodeOutput');
    if (out && core()) out.value = encodePasscode();
  };

  window.copyProgressPasscode = function () {
    refreshPasscodeOutput();
    const out = document.getElementById('passcodeOutput');
    if (!out || !out.value) return;
    navigator.clipboard.writeText(out.value)
      .then(() => core().showToast('📋 已複製進度通行碼！貼到 LINE Keep 即可帶到其他裝置還原'))
      .catch(() => {
        out.select();
        document.execCommand('copy');
        core().showToast('📋 已複製進度通行碼！');
      });
  };

  window.applyProgressPasscode = function (mode) {
    const inp = document.getElementById('passcodeInput');
    const raw = (inp?.value || '').trim();
    if (!raw) {
      core().showToast('請先在輸入框貼上 WY8K:... 進度通行碼！');
      return;
    }
    if (mode === 'replace' && !confirm('「完全覆蓋還原」會用通行碼的紀錄覆蓋這台裝置目前的進度，確定要繼續嗎？')) {
      return;
    }
    try {
      const decoded = decodePasscode(raw);
      core().mergeExternalState(decoded, mode);
      inp.value = '';
      renderPassportView();
      core().showToast(mode === 'replace' ? '🔄 已完全還原通行碼進度！' : '⚡ 已智慧合併進度並保留各單元最高分！');
    } catch (err) {
      core().showToast('❌ ' + (err.message || '通行碼無效'));
    }
  };

  // ---------------- 六、Google 試算表 GAS 雲端同步 ----------------
  function setCloudDotState(mode) {
    const dot = document.getElementById('navCloudDot');
    if (!dot) return;
    dot.classList.remove('online', 'syncing');
    if (mode === 'online') dot.classList.add('online');
    if (mode === 'syncing') dot.classList.add('syncing');
  }

  function updateCloudIndicator() {
    const badge = document.getElementById('cloudModeBadge');
    const box = document.getElementById('cloudStatusBox');
    const btnLoad = document.getElementById('btnCloudLoad');
    const btnSync = document.getElementById('btnCloudSync');
    const st = core() ? core().getState() : {};
    const configured = hasGasConfigured();

    if (configured) {
      setCloudDotState('online');
      if (badge) {
        badge.textContent = '☁️ 雲端同步已啟用';
        badge.className = 'tag-pill diff-1';
      }
      if (btnLoad) btnLoad.disabled = false;
      if (btnSync) btnSync.disabled = false;
      if (box) {
        box.className = 'cloud-status-box connected';
        const syncNote = st.lastCloudSync
          ? `最近雲端同步時間：<strong>${st.lastCloudSync}</strong>`
          : '填妥班級、座號、姓名後，每次交卷將自動同步至老師的 Google 試算表，換裝置也能按「從雲端載入接關」自動延續！';
        box.innerHTML = `✅ <strong>已連結 Google 試算表雲端同步</strong><br>${syncNote}`;
      }
    } else {
      setCloudDotState('offline');
      if (badge) {
        badge.textContent = '💾 本機離線模式';
        badge.className = 'tag-pill idiom';
      }
      if (btnLoad) btnLoad.disabled = true;
      if (btnSync) btnSync.disabled = true;
      if (box) {
        box.className = 'cloud-status-box offline';
        box.innerHTML = `💡 <strong>目前為本機離線模式</strong>：所有作答進度、學習歷程與錯題本皆自動保存於本機，並可使用「進度通行碼」、「戰績證書圖卡」與「CSV 成績明細」。<br>（老師若要啟用全班 Google 試算表雲端自動同步，請依 <code>gas/gas-cloud-setup-guide.md</code> 將部署網址貼入 <code>data/cloud-config.js</code>。）`;
      }
    }
  }

  async function postToGas(payload) {
    const url = String(cloudCfg().gasUrl || '').trim();
    if (!url) throw new Error('尚未設定 GAS 雲端網址');
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`伺服器回應異常 (${res.status})`);
    return await res.json();
  }

  function buildSummaryPayload() {
    const stats = core().getStatsSummary();
    const units = core().getUnits();
    const chCleared = [];
    for (let c = 1; c <= 9; c++) {
      chCleared.push(units.filter(u => u.ch === c && core().isCleared(u.id)).length);
    }
    return {
      rankTitle: stats.currentRank.title,
      cleared: stats.cleared,
      totalStars: stats.totalStars,
      accuracy: stats.accuracy === null ? 0 : stats.accuracy,
      chCleared
    };
  }

  window.cloudLoadProgress = async function () {
    if (!hasGasConfigured()) return core().showToast('尚未設定 Google 試算表雲端網址。');
    const pf = ensureProfileOrPrompt();
    if (!pf) return;
    if (!pf.className) {
      core().showToast('請同時填寫「班級」與「姓名」，才能精準查詢雲端紀錄！');
      document.getElementById('inputClassName')?.focus();
      return;
    }

    setCloudDotState('syncing');
    core().showToast('☁️ 正在從雲端查詢你的學習紀錄...');
    try {
      const data = await postToGas({ action: 'load', profile: pf });
      if (!data.ok) throw new Error(data.error || '查詢失敗');
      if (data.found && data.state) {
        core().mergeExternalState(data.state, 'merge');
        const st = core().getState();
        st.lastCloudSync = data.updatedAt || formatDateTime();
        core().saveState();
        renderPassportView();
        core().showToast(`✅ 成功載入雲端進度！（更新於 ${st.lastCloudSync}）`);
      } else {
        core().showToast('☁️ 雲端尚無此同學紀錄，你現在可以點「立即同步雲端」建立存檔！');
      }
      setCloudDotState('online');
    } catch (err) {
      setCloudDotState('online');
      core().showToast('❌ 雲端讀取失敗：' + (err.message || '請檢查網路與 GAS 權限'));
    }
  };

  window.cloudSyncNow = async function (attemptInfo, silent) {
    if (!hasGasConfigured()) {
      if (!silent) core().showToast('尚未設定 Google 試算表雲端網址。');
      return;
    }
    const st = core().getState();
    if (!silent) {
      const pfInput = readProfileInputs();
      if (pfInput.studentName) {
        st.profile = pfInput;
        core().saveState();
      }
    }
    const pf = st.profile || {};
    if (!pf.className || !pf.studentName) {
      if (!silent) core().showToast('✏️ 請先填寫「班級」與「姓名」再進行雲端同步！');
      return;
    }

    setCloudDotState('syncing');
    if (!silent) core().showToast('☁️ 正在同步進度至 Google 試算表...');
    try {
      const data = await postToGas({
        action: 'sync',
        profile: pf,
        state: st,
        summary: buildSummaryPayload(),
        attempt: attemptInfo || null
      });
      if (!data.ok) throw new Error(data.error || '同步失敗');
      if (data.state) core().mergeExternalState(data.state, 'merge');
      const latestSt = core().getState();
      latestSt.lastCloudSync = data.updatedAt || formatDateTime();
      core().saveState();
      setCloudDotState('online');

      if (silent) {
        core().showToast('☁️ 本次成績已自動同步至雲端試算表！');
      } else {
        renderPassportView();
        core().showToast(`✅ 雲端同步成功！（${latestSt.lastCloudSync}）`);
      }
    } catch (err) {
      setCloudDotState('online');
      if (!silent) core().showToast('❌ 雲端同步失敗：' + (err.message || '請確認 GAS 部署網址與網路'));
    }
  };

  function autoSyncAfterSubmit(attemptInfo) {
    if (!hasGasConfigured() || !cloudCfg().autoSyncOnSubmit) return;
    const pf = (core().getState().profile) || {};
    if (!pf.className || !pf.studentName) return;
    window.cloudSyncNow(attemptInfo, true);
  }

  // ---------------- 渲染完整學習護照視圖 ----------------
  function renderPassportView() {
    fillProfileInputs();
    updateCloudIndicator();
    renderSkillDiagnosis();
    renderLearningHistory();
    refreshPasscodeOutput();
    renderCertificateCanvas();
  }

  window.Wenyi8Passport = {
    renderPassportView,
    updateCloudIndicator,
    autoSyncAfterSubmit
  };

  window.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
      if (core()) updateCloudIndicator();
    }, 80);
  });
})();
