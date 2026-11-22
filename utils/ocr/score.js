// 拍照批改的结算口径
// 主指标用「题级」（整题判对才算对），与 utils/quiz.js 的 summarize 一致；
// 「按空算」只作副行展示，给部分对一个出口。

const STATE = {
  RIGHT: "right",
  PARTIAL: "partial",
  WRONG: "wrong",
  PENDING: "pending",
  VOID: "void"
};

// 与 utils/quiz.js 保持一致，避免同一产品出现两套阈值
const PASS_RATIO = 0.8;
const REVIEW_RATIO = 0.6;

// 一题里只要有一个空判不出来，整题算「没看清」，不进分母。
//
// 这两句必须一致：如果这里改成「把判不出的空剔掉、拿剩下的结算」，
// 一道「一空没看清、一空做对」的两空题就会被算成全对，分数虚高 ——
// 而页面上写的是「没看清的字不瞎猜」，虚高和这句话是打架的。
// 判不出的空留在 total 里（页面上仍显示 1/2），只是整题不进分母。
function settle(blanks) {
  const list = (blanks || []).filter(function (blank) {
    return blank && (blank.ok === true || blank.ok === false || blank.state === "pending");
  });
  if (!list.length) return { hit: 0, total: 0, state: STATE.PENDING };

  const total = list.length;
  let hit = 0;
  let undecided = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].ok === true) hit += 1;
    else if (list[i].ok !== false) undecided += 1;
  }

  if (undecided) return { hit: hit, total: total, state: STATE.PENDING };
  if (hit === total) return { hit: hit, total: total, state: STATE.RIGHT };
  if (hit === 0) return { hit: hit, total: total, state: STATE.WRONG };
  return { hit: hit, total: total, state: STATE.PARTIAL };
}

// 把 settle 结果写回 item，页面只认 item.state
function applySettle(item) {
  const result = settle(item && item.blanks);
  item.hit = result.hit;
  item.total = result.total;
  item.state = item && item.void ? STATE.VOID : result.state;
  return result;
}

function applySettleAll(items) {
  (items || []).forEach(applySettle);
  return items;
}

function isJudged(item) {
  return item && item.state !== STATE.PENDING && item.state !== STATE.VOID;
}

function isWrongish(item) {
  return item && (item.state === STATE.WRONG || item.state === STATE.PARTIAL);
}

// 汇总：同时给题级与空级两套数字
function summarize(items) {
  const list = items || [];
  const live = list.filter(function (item) { return item && item.state !== STATE.VOID; });
  const judged = live.filter(function (item) { return item.state !== STATE.PENDING; });

  const counts = { right: 0, partial: 0, wrong: 0, pending: 0 };
  live.forEach(function (item) {
    if (counts[item.state] === undefined) return;
    counts[item.state] += 1;
  });

  let units = 0;
  let hitUnits = 0;
  judged.forEach(function (item) {
    units += Number(item.total) || 0;
    hitUnits += Number(item.hit) || 0;
  });

  const judgedCount = judged.length;
  const rightCount = counts.right;
  const percent = judgedCount ? Math.round((rightCount / judgedCount) * 100) : 0;
  const unitPercent = units ? Math.round((hitUnits / units) * 100) : 0;

  return {
    total: live.length,
    judged: judgedCount,
    right: rightCount,
    partial: counts.partial,
    wrong: counts.wrong,
    pending: counts.pending,
    void: list.length - live.length,
    units: units,
    hitUnits: hitUnits,
    percent: percent,
    unitPercent: unitPercent
  };
}

// 与 quiz.summarize 同语义的状态档位（拍照不参与关卡，只用来选文案颜色）
function level(summary) {
  const ratio = summary && summary.judged ? summary.right / summary.judged : 0;
  if (ratio >= PASS_RATIO) return { status: "passed", label: "过关", tone: "green" };
  if (ratio >= REVIEW_RATIO) return { status: "review", label: "待巩固", tone: "yellow" };
  return { status: "relearn", label: "再学一遍", tone: "red" };
}

// 副行：按空算
function unitText(summary) {
  if (!summary || !summary.units) return "按空算 —";
  return "按空算 " + summary.hitUnits + "/" + summary.units + " 空";
}

// 三数行：相加永远等于总数
function countText(summary) {
  if (!summary) return "";
  const parts = ["共 " + summary.total + " 题", "对 " + summary.right, "部分对 " + summary.partial, "错 " + summary.wrong];
  if (summary.pending) parts.push("没看清 " + summary.pending);
  if (summary.void) parts.push("作废 " + summary.void);
  return parts.join(" · ");
}

// 错题本分组：与 store.mistakeLevelOf 的语义分开——这里按「错几空」分
function badBlankCount(item) {
  if (!item || !item.blanks) return 0;
  return item.blanks.filter(function (blank) { return blank && blank.ok === false; }).length;
}

module.exports = {
  STATE: STATE,
  PASS_RATIO: PASS_RATIO,
  REVIEW_RATIO: REVIEW_RATIO,
  settle: settle,
  applySettle: applySettle,
  applySettleAll: applySettleAll,
  isJudged: isJudged,
  isWrongish: isWrongish,
  summarize: summarize,
  level: level,
  unitText: unitText,
  countText: countText,
  badBlankCount: badBlankCount
};
