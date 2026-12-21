/**
 * =========================================================================
 * 《文意新 8 課》閱讀練功房 - Google Apps Script (GAS) 雲端後端
 * -------------------------------------------------------------------------
 * 功能：
 *   1. 【全班戰績總覽】每位學生自動彙整 1 列（含航道稱號、通關數/39、星數/117、第1~8課與成果驗收進度、完整進度 JSON）
 *   2. 【答題歷程紀錄】每次交卷自動追加 1 筆明細紀錄，完整追蹤學生學習軌跡
 *   3. 【全班錯題統計】自動累計全班各題答錯人次，協助教師精準檢討易錯題
 *   4. 【跨裝置自動接關】學生換裝置輸入相同「班級、座號、姓名」即可自動同步雲端進度
 * =========================================================================
 */

var SHEET_SUMMARY = '全班戰績總覽';
var SHEET_LOG = '答題歷程紀錄';
var SHEET_WRONG = '全班錯題統計';

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : 'ping';
  if (action === 'ping') {
    return jsonResponse({
      ok: true,
      service: 'Wenyi8 Reading Cloud Sync',
      timestamp: new Date().toISOString()
    });
  }
  return jsonResponse({ ok: false, error: 'Unsupported GET action' });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var payload = JSON.parse(raw);
    var action = payload.action || '';

    if (action === 'ping') {
      return jsonResponse({ ok: true, message: '連線成功！《文意新 8 課》Google 試算表雲端同步已就緒。' });
    }
    if (action === 'load') return handleLoad(payload);
    if (action === 'sync') return handleSync(payload);

    return jsonResponse({ ok: false, error: '未知的操作類型：' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  var summarySheet = ss.getSheetByName(SHEET_SUMMARY);
  if (!summarySheet) {
    summarySheet = ss.insertSheet(SHEET_SUMMARY);
    var headers1 = [
      '學生識別鍵', '最後更新時間', '班級', '座號', '姓名',
      '航道稱號', '通關單元(/39)', '累計星數(/117)', '平均答對率(%)', '已練習單元數',
      '第1課主旨', '第2課觀點', '第3課意涵', '第4課解釋', '第5課比較', '第6課推論', '第7課手法', '第8課圖表', '成果驗收',
      '錯題數', '完整進度JSON(系統同步用)'
    ];
    summarySheet.getRange(1, 1, 1, headers1.length).setValues([headers1]);
    styleHeaderRow(summarySheet, headers1.length, '#0c3559');
    summarySheet.setColumnWidth(2, 155);
    summarySheet.setColumnWidth(21, 160);
    summarySheet.hideColumns(1);
  }

  var logSheet = ss.getSheetByName(SHEET_LOG);
  if (!logSheet) {
    logSheet = ss.insertSheet(SHEET_LOG);
    var headers2 = [
      '提交時間', '班級', '座號', '姓名', '單元編號', '課次', '單元名稱',
      '答對題數', '總題數', '正確率(%)', '獲得星數', '是否過關'
    ];
    logSheet.getRange(1, 1, 1, headers2.length).setValues([headers2]);
    styleHeaderRow(logSheet, headers2.length, '#92400e');
    logSheet.setColumnWidth(1, 155);
    logSheet.setColumnWidth(7, 210);
  }

  var wrongSheet = ss.getSheetByName(SHEET_WRONG);
  if (!wrongSheet) {
    wrongSheet = ss.insertSheet(SHEET_WRONG);
    var headers3 = [
      '題目鍵', '單元編號', '單元名稱', '題號', '考點／文類', '累計答錯人次', '最近答錯時間'
    ];
    wrongSheet.getRange(1, 1, 1, headers3.length).setValues([headers3]);
    styleHeaderRow(wrongSheet, headers3.length, '#0f766e');
    wrongSheet.setColumnWidth(3, 210);
    wrongSheet.setColumnWidth(7, 155);
    wrongSheet.hideColumns(1);
  }

  return { summarySheet: summarySheet, logSheet: logSheet, wrongSheet: wrongSheet };
}

function styleHeaderRow(sheet, colCount, bgHex) {
  var range = sheet.getRange(1, 1, 1, colCount);
  range.setBackground(bgHex)
       .setFontColor('#fef9c3')
       .setFontWeight('bold')
       .setHorizontalAlignment('center')
       .setVerticalAlignment('middle');
  sheet.setFrozenRows(1);
  sheet.setRowHeight(1, 30);
}

function buildStudentKey(profile) {
  var cls = String(profile.className || '').trim();
  var seat = String(profile.seatNo || '').trim().replace(/^0+/, '') || '0';
  var name = String(profile.studentName || '').trim();
  if (!cls || !name) return '';
  return cls + '|' + seat + '|' + name;
}

function formatNowTW() {
  return Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
}

function handleLoad(payload) {
  var profile = payload.profile || {};
  var key = buildStudentKey(profile);
  if (!key) return jsonResponse({ ok: false, error: '請先輸入完整的班級、座號與姓名。' });

  var sheets = getOrCreateSheets();
  var sheet = sheets.summarySheet;
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return jsonResponse({ ok: true, found: false, message: '雲端尚無此同學紀錄。' });
  }

  var keys = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < keys.length; i++) {
    if (String(keys[i][0]) === key) {
      var rowNum = i + 2;
      var jsonText = String(sheet.getRange(rowNum, 21).getValue() || '');
      var updatedAt = String(sheet.getRange(rowNum, 2).getValue() || '');
      var cloudState = null;
      try { cloudState = jsonText ? JSON.parse(jsonText) : null; } catch (e) {}
      return jsonResponse({ ok: true, found: true, updatedAt: updatedAt, state: cloudState });
    }
  }
  return jsonResponse({ ok: true, found: false, message: '雲端尚無此同學紀錄。' });
}

function handleSync(payload) {
  var profile = payload.profile || {};
  var key = buildStudentKey(profile);
  if (!key) return jsonResponse({ ok: false, error: '請先填寫班級、座號與姓名。' });

  var sheets = getOrCreateSheets();
  var summarySheet = sheets.summarySheet;
  var logSheet = sheets.logSheet;
  var wrongSheet = sheets.wrongSheet;
  var nowStr = formatNowTW();

  var incomingState = payload.state || {};
  var summary = payload.summary || {};

  var lastRow = summarySheet.getLastRow();
  var targetRow = -1;
  var existingState = null;

  if (lastRow >= 2) {
    var keys = summarySheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < keys.length; i++) {
      if (String(keys[i][0]) === key) {
        targetRow = i + 2;
        var oldJson = String(summarySheet.getRange(targetRow, 21).getValue() || '');
        try { existingState = oldJson ? JSON.parse(oldJson) : null; } catch (e) {}
        break;
      }
    }
  }

  var mergedState = mergeStates(existingState, incomingState);
  var chArr = Array.isArray(summary.chCleared) && summary.chCleared.length === 9
    ? summary.chCleared
    : [0, 0, 0, 0, 0, 0, 0, 0, 0];

  var recKeys = Object.keys(mergedState.records || {});
  var cleared = 0, stars = 0, corr = 0, tot = 0;
  for (var k = 0; k < recKeys.length; k++) {
    var r = mergedState.records[recKeys[k]];
    if (!r) continue;
    if ((r.stars || 0) >= 1) cleared++;
    stars += r.stars || 0;
    corr += r.bestCorrect || 0;
    tot += r.total || 0;
  }
  var acc = tot > 0 ? Math.round((corr / tot) * 100) : 0;
  var wrongCnt = Object.keys(mergedState.wrongBook || {}).length;

  var rowValues = [
    key,
    nowStr,
    String(profile.className || '').trim(),
    String(profile.seatNo || '').trim(),
    String(profile.studentName || '').trim(),
    summary.rankTitle || '啟航新水手',
    cleared,
    stars,
    acc,
    recKeys.length,
    chArr[0], chArr[1], chArr[2], chArr[3], chArr[4], chArr[5], chArr[6], chArr[7], chArr[8],
    wrongCnt,
    JSON.stringify(mergedState)
  ];

  if (targetRow === -1) {
    summarySheet.appendRow(rowValues);
  } else {
    summarySheet.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
  }

  if (payload.attempt && payload.attempt.unitId) {
    var a = payload.attempt;
    logSheet.appendRow([
      nowStr,
      String(profile.className || '').trim(),
      String(profile.seatNo || '').trim(),
      String(profile.studentName || '').trim(),
      a.unitId,
      a.ch === 9 ? '成果驗收' : ('第' + a.ch + '課'),
      a.title || '',
      a.correct,
      a.total,
      Math.round((a.correct / (a.total || 1)) * 100),
      a.stars,
      a.passed ? '過關' : '未過關'
    ]);

    if (Array.isArray(a.wrongItems) && a.wrongItems.length > 0) {
      updateWrongStats(wrongSheet, a.wrongItems, nowStr);
    }
  }

  return jsonResponse({ ok: true, updatedAt: nowStr, state: mergedState });
}

function mergeStates(a, b) {
  if (!a) return b || {};
  if (!b) return a || {};
  var mergedRecords = {};
  var aRec = a.records || {};
  var bRec = b.records || {};
  var allIds = {};
  Object.keys(aRec).forEach(function (k) { allIds[k] = true; });
  Object.keys(bRec).forEach(function (k) { allIds[k] = true; });
  Object.keys(allIds).forEach(function (id) {
    var ra = aRec[id];
    var rb = bRec[id];
    if (!ra) mergedRecords[id] = rb;
    else if (!rb) mergedRecords[id] = ra;
    else {
      mergedRecords[id] = {
        bestCorrect: Math.max(ra.bestCorrect || 0, rb.bestCorrect || 0),
        total: Math.max(ra.total || 0, rb.total || 0),
        bestRate: Math.max(ra.bestRate || 0, rb.bestRate || 0),
        stars: Math.max(ra.stars || 0, rb.stars || 0),
        attempts: Math.max(ra.attempts || 0, rb.attempts || 0),
        lastPlayed: Math.max(ra.lastPlayed || 0, rb.lastPlayed || 0)
      };
    }
  });

  var mergedWrong = {};
  Object.keys(a.wrongBook || {}).forEach(function (k) { mergedWrong[k] = a.wrongBook[k]; });
  Object.keys(b.wrongBook || {}).forEach(function (k) { mergedWrong[k] = b.wrongBook[k]; });

  return {
    profile: b.profile || a.profile || {},
    records: mergedRecords,
    favorites: b.favorites || a.favorites || [],
    favQuestions: b.favQuestions || a.favQuestions || [],
    wrongBook: mergedWrong,
    history: b.history || a.history || []
  };
}

function updateWrongStats(sheet, wrongItems, nowStr) {
  var lastRow = sheet.getLastRow();
  var keyMap = {};
  if (lastRow >= 2) {
    var existing = sheet.getRange(2, 1, lastRow - 1, 6).getValues();
    for (var i = 0; i < existing.length; i++) {
      keyMap[String(existing[i][0])] = { row: i + 2, count: Number(existing[i][5]) || 0 };
    }
  }
  wrongItems.forEach(function (w) {
    var qKey = w.unitId + '_' + w.qNum;
    if (keyMap[qKey]) {
      var info = keyMap[qKey];
      info.count += 1;
      sheet.getRange(info.row, 6, 1, 2).setValues([[info.count, nowStr]]);
    } else {
      sheet.appendRow([qKey, w.unitId, w.title || '', w.qNum, w.type || '', 1, nowStr]);
    }
  });
}
