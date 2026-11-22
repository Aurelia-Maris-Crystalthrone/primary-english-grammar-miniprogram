// 拍照批改的记录（本机持久化，一台手机一份，按用户隔离）。
//
// 为什么不塞进 utils/store.js 的错题本：那本的键是**题库题目 id**
// （book.entries[question.id]），拍照认出来的题大部分根本不在题库里，塞不进去。
// 所以拍照记录单独存，错题另走一条线（见 mistakesOf）：
//   · 认出原题的 → 由调用方走原生 store.addMistake()，和刷题错题完全一样
//   · 没认出来的 → 只在这里，进「拍照错题」列表
// 这样刷题链路一行都不用改。

const storage = require("../storage");
const account = require("../account");
const score = require("./score");

const KEY_PREFIX = "grammar.ocr.v1.";
// 只留最近几份：一份卷子十几道题，存太多会把本地存储撑大，用户也翻不动
const MAX_RECORDS = 10;

function key(userId) {
  return KEY_PREFIX + (userId || account.currentId());
}

function nowISO() {
  return new Date().toISOString();
}

function uid() {
  return "ocr" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
}

function listRecords(userId) {
  const raw = storage.get(key(userId), null);
  return Array.isArray(raw) ? raw : [];
}

function saveRecords(list, userId) {
  storage.set(key(userId), (list || []).slice(0, MAX_RECORDS));
}

/** 用题格数组重算汇总（人工改判后要立刻看到百分比变化） */
function recount(cells) {
  const list = cells || [];
  const summary = score.summarize(list);
  return Object.assign({}, summary, {
    level: score.level(summary),
    cells: list,
    wrongCells: list.filter(function (cell) { return score.isWrongish(cell); }),
    pendingCells: list.filter(function (cell) { return cell.state === score.STATE.PENDING; })
  });
}

/**
 * 存一次批改结果，返回记录本身。
 * 只存判断要用的字段，模型原话不进本地存储（几万字符，没必要）。
 */
function addRecord(result, extra) {
  const record = Object.assign({
    id: uid(),
    at: nowISO(),
    status: (result && result.status) || "",
    imageQuality: (result && result.imageQuality) || "",
    qualityReason: (result && result.qualityReason) || "",
    cells: ((result && result.cells) || []).map(function (cell) {
      return Object.assign({}, cell, { edited: false });
    })
  }, extra || {});

  const list = listRecords();
  list.unshift(record);
  saveRecords(list);
  return record;
}

function getRecord(id, userId) {
  return listRecords(userId).filter(function (item) { return item && item.id === id; })[0] || null;
}

function updateRecord(id, patch, userId) {
  const list = listRecords(userId);
  let next = null;
  const updated = list.map(function (item) {
    if (!item || item.id !== id) return item;
    next = Object.assign({}, item, patch || {});
    return next;
  });
  if (next) saveRecords(updated);
  return next;
}

/**
 * 人工改判一个空。
 * state: right / wrong / pending。改完把整题的 hit/total/state 重算一遍，
 * 再写回记录 —— 页面上看到的百分比必须和存储里的保持一致。
 */
function setBlankState(recordId, no, blankNo, state, userId) {
  const record = getRecord(recordId, userId);
  if (!record) return null;

  const cells = record.cells.map(function (cell) {
    if (!cell || cell.no !== no) return cell;
    const blanks = (cell.blanks || []).map(function (blank) {
      if (!blank || blank.no !== blankNo) return blank;
      const ok = state === "right" ? true : (state === "wrong" ? false : null);
      return Object.assign({}, blank, { ok: ok, state: state, edited: true });
    });
    const next = Object.assign({}, cell, { blanks: blanks, edited: true });
    score.applySettle(next);
    if (!next.total) next.state = score.STATE.PENDING;
    return next;
  });

  return updateRecord(recordId, { cells: cells }, userId);
}

/**
 * 整题改判：把这一题的所有空一起改成同一个判定（填空题最常用）。
 * 只接受 right / wrong / pending —— 「部分对」是每个空推导出来的
 * （见 score.settle），整题设成它只会让所有空变成「没看清」，反而丢判定。
 */
function setCellState(recordId, no, state, userId) {
  if (state !== "right" && state !== "wrong" && state !== "pending") return null;
  const record = getRecord(recordId, userId);
  if (!record) return null;

  const cells = record.cells.map(function (cell) {
    if (!cell || cell.no !== no) return cell;
    const ok = state === "right" ? true : (state === "wrong" ? false : null);
    const blanks = (cell.blanks || []).map(function (blank) {
      return Object.assign({}, blank, { ok: ok, state: state, edited: true });
    });
    const next = Object.assign({}, cell, { blanks: blanks, edited: true });
    score.applySettle(next);
    if (!next.total) next.state = score.STATE.PENDING;
    return next;
  });

  return updateRecord(recordId, { cells: cells }, userId);
}

function removeRecord(id, userId) {
  saveRecords(listRecords(userId).filter(function (item) { return item && item.id !== id; }), userId);
}

function clearAll(userId) {
  storage.remove(key(userId));
}

/**
 * 还没进题库错题本的拍照错题：按题干去重，保留最近一次。
 * 已经接上题库 id 的题由调用方直接写进原生错题本，不在这里重复出现。
 */
function mistakesOf(userId) {
  const seen = {};
  const out = [];

  listRecords(userId).forEach(function (record) {
    (record.cells || []).forEach(function (cell) {
      if (!cell || !score.isWrongish(cell)) return;
      if (cell.questionId) return; // 认出原题的走原生错题本
      const id = String(cell.stem || "").replace(/[\s_]+/g, "").slice(0, 60);
      if (!id || seen[id]) return;
      seen[id] = true;
      out.push(Object.assign({}, cell, { recordId: record.id, at: record.at }));
    });
  });

  return out;
}

module.exports = {
  MAX_RECORDS: MAX_RECORDS,
  recount: recount,
  listRecords: listRecords,
  addRecord: addRecord,
  getRecord: getRecord,
  updateRecord: updateRecord,
  setBlankState: setBlankState,
  setCellState: setCellState,
  removeRecord: removeRecord,
  clearAll: clearAll,
  mistakesOf: mistakesOf
};
