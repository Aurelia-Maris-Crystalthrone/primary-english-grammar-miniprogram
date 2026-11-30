// 模型原话 → 页面能直接用的批改结果。
//
// 分工：模型只负责「抄卷面」和「算标准答案」；对错在这里按 utils/ocr/answer.js 的
// 等价规则算出来。这样判分可复现、可解释、能写断言——同一份识别结果永远得到同一个结论。
//
// 有一处比参考包更强：题干如果能匹配回题库（4145 道），就用题库里的答案当判分依据，
// 而不是模型自己算的。模型算错标准答案会把做对的学生判错，这个风险必须掐掉。
// 只有当题库答案的空数与模型给出的空数一致时才替换，否则保留模型的。

const repair = require("./jsonRepair");
const score = require("./score");
const answer = require("./answer");
const match = require("./match");

// 这几种题型字面对不上不代表错：句型转换、翻译、改错常常换个说法但意思对，
// 只有这类题允许用模型给的判定兜底
const FREE_TYPES = { rewrite: true, translate: true, correct: true };

const TEXT_MAX = 300;
const BLANK_MAX = 60;

function textOf(value, max) {
  const s = String(value === undefined || value === null ? "" : value).trim();
  if (!max) return s;
  return s.length > max ? s.slice(0, max) : s;
}

// 题号：模型写「（2）」「第 3 题」「3.」都能认出来，取里面第一串数字。
// 认不出来、或者跟前面的题撞了号，就按出现顺序补一个 —— 撞号不是小事：
// 两道不同的题都叫「第 1 题」，归档时后一道会把前一道盖掉，错题本里只剩一道。
function takeNo(raw, index, used) {
  const hit = String(raw === undefined || raw === null ? "" : raw).match(/\d+/);
  let n = hit ? Number(hit[0]) : 0;
  if (!n || used[n]) n = index + 1;
  while (used[n]) n += 1;
  used[n] = true;
  return n;
}

function normalizeType(raw) {
  const text = String(raw === undefined || raw === null ? "" : raw).toLowerCase();
  // 判断题必须排在 correct 前面：题型原文常写「judge and correct」，
  // 先撞上 /correct/ 就会被当成自由题走模型兜底，判分就不可复现了。
  if (/judge|tick|判断|正误|对错|true\s*or\s*false/.test(text)) return "judge";
  if (FREE_TYPES[text]) return text;
  if (text === "fill" || text === "choice" || text === "other") return text;
  if (/choice|select|选择/.test(text)) return "choice";
  if (/translate|translation|翻译/.test(text)) return "translate";
  if (/rewrite|conver|转换|改句/.test(text)) return "rewrite";
  if (/correct|改错|纠错/.test(text)) return "correct";
  if (/fill|blank|填空/.test(text)) return "fill";
  return "fill";
}

// 图形题：模型会说「这题有图」并尽量给一块框（0~1 的相对坐标）。
// 框靠谱就直接挂上，用户不用每道图题都手框；框不靠谱就只记「这题有图」，
// 页面上给一个「自己框一块」的入口。
function figureOf(item) {
  const raw = item.figureBox || item.figure || null;
  const box = raw && typeof raw === "object" ? raw : {};
  const need =
    item.needFigure === true || item.hasFigure === true || item.figureNeeded === true || !!raw;
  const n = function (v) {
    const x = Number(v);
    return isFinite(x) ? x : NaN;
  };
  const x = n(box.x);
  const y = n(box.y);
  const w = n(box.w !== undefined ? box.w : box.width);
  const h = n(box.h !== undefined ? box.h : box.height);
  // 模型偶尔会写成 0~100 的百分比，先把这种明显超范围的折回来
  const scale = Math.max(x, y, w, h) > 1 ? 100 : 1;
  const bx = x / scale;
  const by = y / scale;
  const bw = w / scale;
  const bh = h / scale;
  const ok =
    isFinite(bx) && isFinite(by) && isFinite(bw) && isFinite(bh) &&
    bw >= 0.05 && bh >= 0.03 &&
    bx >= 0 && by >= 0 && bx + bw <= 1.02 && by + bh <= 1.02;
  if (!ok) {
    if (!need) return null;
    return { need: true, box: null };
  }
  return {
    need: true,
    // 模型框得偏紧，四周只放一点点，别把旁边那道题也框进来
    box: (function () {
      const pad = 0.02;
      const nx = Math.max(0, bx - pad);
      const ny = Math.max(0, by - pad);
      return {
        x: nx,
        y: ny,
        w: Math.min(1, bx + bw + pad) - nx,
        h: Math.min(1, by + bh + pad) - ny
      };
    })()
  };
}

/**
 * 把一道题上的空摊平。
 * 模型偶尔不用 blanks 而写 studentAnswer / standardAnswer，这里一并认。
 */
function rawBlanksOf(item) {
  const list = Array.isArray(item.blanks) ? item.blanks : [];
  const out = [];
  const usedNo = {};

  function push(blank, index) {
    const student = textOf(blank && (blank.student !== undefined ? blank.student : blank.myAnswer), BLANK_MAX);
    const right = textOf(blank && (blank.answer !== undefined ? blank.answer : blank.correct), BLANK_MAX);
    const state = String((blank && blank.state) || "").toLowerCase();
    out.push({
      no: takeNo(blank && blank.no, index, usedNo),
      student: student,
      answer: right,
      modelState: state === "right" || state === "wrong" || state === "unsure" ? state : ""
    });
  }

  if (list.length) {
    list.forEach(push);
    return out;
  }

  // 退路：老格式把整题当一个空
  const student = textOf(item.studentAnswer || item.myAnswer, TEXT_MAX);
  const right = textOf(item.standardAnswer || item.answer, TEXT_MAX);
  if (!student && !right) return out;
  const answers = answer.splitBlanks(right);
  const students = answer.splitBlanks(student);
  if (answers.length > 1 && students.length === answers.length) {
    answers.forEach(function (one, i) {
      push({ no: i + 1, student: students[i], answer: one }, i);
    });
    return out;
  }
  push({ no: 1, student: student, answer: right }, 0);
  return out;
}

/**
 * 判断改错题（Read, judge and correct：判断划线词对不对，对的打勾、错的写正确词）。
 * 作答处是句子正下方那条横线，学生要么打个勾，要么写一个词。
 *
 * 必须抢在 judgeBlank 的「没写就 pending」「没答案就 pending」两个分支之前：
 *   · 打勾的学生 student 不是空，但 answer 天然为空；
 *   · 划线词本来就对时，标准答案就是「不用改」，没有词可填。
 * 两种情况都会被老分支吃掉，判成「没看清」。
 *
 * 判不出来一律 pending，绝不替学生补一个勾 —— 猜出来的对错不可复现，
 * 而且写进错题本是要给孩子看的。
 */
function judgeTickBlank(blank) {
  const student = blank.student;
  const right = blank.answer;
  const ticked = answer.isTick(student);
  // answer 写成勾也代表「划线词正确」：模型偶尔用 √ 表示不用改
  const mustChange = !!right && !answer.isTick(right);

  if (!student) {
    return Object.assign({}, blank, { ok: null, state: score.STATE.PENDING, why: "empty" });
  }
  // 横线上只有涂改、省略号之类，读不出是什么：算没看清，不能当写错
  if (!ticked && !answer.canon(student)) {
    return Object.assign({}, blank, { ok: null, state: score.STATE.PENDING, why: "unreadable" });
  }
  if (ticked) {
    if (!mustChange) {
      return Object.assign({}, blank, { ok: true, state: score.STATE.RIGHT, via: "code" });
    }
    // 打了勾但这个词其实要改：学生判断错了，把该改成的词带出去给他看
    return Object.assign({}, blank, { ok: false, state: score.STATE.WRONG, via: "code", doubt: false });
  }
  if (mustChange && answer.sameAnswer(student, right)) {
    return Object.assign({}, blank, { ok: true, state: score.STATE.RIGHT, via: "code" });
  }
  // 该改却写错了，或者本来不用改却动了笔，都是错
  return Object.assign({}, blank, {
    ok: false,
    state: score.STATE.WRONG,
    via: "code",
    doubt: mustChange ? answer.suspect(student, right) : false
  });
}

/**
 * 判一个空。
 *  - 学生没写 → 没作答，不算对也不算错
 *  - 字面等价 → 对（这是绝大多数情况，且完全可复现）
 *  - 自由题且模型说对 → 对，但标出来源是模型
 *  - 其余 → 错；若只差一个易混字符，标 doubt（可能是手写识别错了）
 */
function judgeBlank(blank, type, modelState) {
  const student = blank.student;
  const right = blank.answer;

  if (type === "judge") return judgeTickBlank(blank);
  if (!student) {
    return Object.assign({}, blank, { ok: null, state: score.STATE.PENDING, why: "empty" });
  }
  if (!right) {
    return Object.assign({}, blank, { ok: null, state: score.STATE.PENDING, why: "no-answer" });
  }
  if (answer.sameBlanks(student, right)) {
    return Object.assign({}, blank, { ok: true, state: score.STATE.RIGHT, via: "code" });
  }
  if (FREE_TYPES[type] && modelState === "right") {
    return Object.assign({}, blank, { ok: true, state: score.STATE.RIGHT, via: "model" });
  }
  if (modelState === "unsure") {
    return Object.assign({}, blank, { ok: null, state: score.STATE.PENDING, why: "unsure" });
  }
  return Object.assign({}, blank, {
    ok: false,
    state: score.STATE.WRONG,
    via: "code",
    doubt: answer.suspect(student, right)
  });
}

/**
 * 题干匹配回题库后，用题库的答案当判分依据。
 * 只有空数对得上才替换：题库把多空答案存在一个字段里，空数不一致时没法安全对齐。
 */
function bankAnswersOf(question, blanks, type) {
  // 题库 4145 道里没有「判断划线词」这类题，硬套只会把 √ 覆盖成某个单词
  if (type === "judge") return null;
  const raw = String(question.answerText || "");
  if (!raw) return null;
  const parts = answer.splitBlanks(raw);
  if (parts.length !== blanks.length) return null;
  if (parts.some(function (one) { return !one; })) return null;
  return parts;
}

/**
 * 判断题的题干必须是纯印刷句子。
 * 模型在这类卷子上最容易犯两个错：把横线上的手写并进题干、或者在句子中间凭空插一个
 * _____（判断改错的作答横线在句子正下方，根本不在句子里）。所以让它单给一个 sentence
 * 字段，带下划线就不认，退回 questionText 再把下划线抹掉 ——
 * 宁可少一处空位标记，也不给孩子看一句被改写过的题干。
 */
function judgeStemOf(item, fallback) {
  const clean = textOf(item.sentence || item.printedLine || item.printed, TEXT_MAX);
  if (clean && clean.indexOf("_") < 0) return clean;
  return fallback.replace(/_{2,}/g, "");
}

/** 模型吐的题目列表 → 可直接渲染的题格 */
function normalize(items) {
  const list = Array.isArray(items) ? items : [];
  const cells = [];
  const usedNo = {};

  list.forEach(function (item, index) {
    const rawStem = textOf(
      item.questionText || item.question_text || item.stem,
      TEXT_MAX
    );
    // 题干都没有，说明这条是模型写坏的，留着只会污染分母
    if (!rawStem) return;

    const no = takeNo(item.questionNo !== undefined ? item.questionNo : item.no, index, usedNo);
    let type = normalizeType(item.type || item.questionType);
    const blanks = rawBlanksOf(item);
    // 模型常把判断改错标成 fill 或 correct。只要有一个空是勾，就按判断题判：
    // √ 会被 canon 洗成空串，不这么做，学生明明打了勾却会被判成「没作答」。
    if (type !== "judge" && blanks.some(function (b) {
      return answer.isTick(b.student) || answer.isTick(b.answer);
    })) {
      type = "judge";
    }
    const stem = type === "judge" ? judgeStemOf(item, rawStem) : rawStem;
    // 判断题不挂题库：题库里没有这类题，挂错 id 会把 √ 当学生答案写进原生错题本
    const found = type === "judge" ? null : match.find(stem);
    const node = match.resolveNode(item.point || "");

    let basis = blanks;
    let answerFrom = "model";
    if (found) {
      const bank = bankAnswersOf(found.question, blanks, type);
      if (bank) {
        basis = blanks.map(function (blank, i) {
          return Object.assign({}, blank, { answer: bank[i], bankAnswer: bank[i] });
        });
        answerFrom = "bank";
      }
    }

    const judged = basis.map(function (blank) {
      return judgeBlank(blank, type, blank.modelState);
    });

    const cell = {
      no: no,
      stem: stem,
      type: type,
      blanks: judged,
      point: textOf(item.point, 40) || (node ? node.name : ""),
      offBook: item.offBook === true || !node,
      // 接上题库：命中就用题库的 id / 关卡 / 知识点，错题本、重做、同类题全都能复用
      questionId: found ? found.question.id : "",
      matchVia: found ? found.via : "",
      levelId: found ? found.question.levelId : "",
      nodeIds: found ? found.question.nodeIds || [] : (node ? [node.id] : []),
      answerFrom: answerFrom,
      answerText: answer.joinBlanks(judged.map(function (b) { return b.answer; })),
      studentText: answer.joinBlanks(judged.map(function (b) { return b.student; })),
      explanation: textOf(item.explanation || item.analysis, 400),
      mistakeReason: textOf(item.mistakeReason || item.reason, 120),
      needFigure: false,
      figureBox: null
    };

    const fig = figureOf(item);
    // 只认两种「有图」：模型给了能用的框，或者题干自己写着「如图」。
    // 光凭模型说一句 needFigure=true 不算——实测它会把没图的题也标成 true
    const saysFigure = /如图|见图|图中|下图|上图|右图|左图|看图/.test(stem);
    cell.needFigure = !!(fig && fig.box) || saysFigure;
    cell.figureBox = (fig && fig.box) || null;

    // 一个空都没有的题（模型只抄了题干）判不了，但也不该算错
    score.applySettle(cell);
    if (!cell.total) cell.state = score.STATE.PENDING;
    cells.push(cell);
  });

  cells.sort(function (a, b) { return a.no - b.no; });
  return cells;
}

function tryParse(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    return undefined;
  }
}

// 旧的 items 格式还得认：模型偶尔会照老提示词回话，或者直接吐数组
function itemsOf(parsed) {
  if (!parsed) return null;
  if (Array.isArray(parsed)) return parsed;
  const keys = ["questions", "items", "list", "rows", "data", "result"];
  for (let i = 0; i < keys.length; i += 1) {
    if (Array.isArray(parsed[keys[i]])) return parsed[keys[i]];
  }
  if (parsed.questionText !== undefined || parsed.stem !== undefined) return [parsed];
  return null;
}

/**
 * 读一段模型原话，尽量把 JSON 和题目拿出来。
 * 顺序：先按标记分段 → 每段轻度修复后 parse → 失败就抢救已闭合的题目。
 * 返回 { payload, questions, truncated } 或 null（压根没有 JSON）。
 */
function readJson(text) {
  const raw = String(text === undefined || text === null ? "" : text);
  if (!raw.trim()) return null;

  const regions = repair.splitJsonRegions(raw);
  let payload = null;
  let questions = null;
  let truncated = false;

  for (let i = 0; i < regions.length; i += 1) {
    const region = regions[i];
    if (!String(region).trim()) continue;

    const direct = tryParse(repair.repairJsonText(region));
    if (direct && typeof direct === "object") {
      payload = direct;
      questions = itemsOf(direct);
      if (questions) break;
      continue;
    }

    // 被截断：把已经写完的题先抢出来，剩下的靠续写
    const saved = repair.salvageTruncatedJson(region);
    if (saved) {
      payload = saved.payload;
      questions = saved.questions;
      truncated = true;
      break;
    }
  }

  if (!payload && !questions) {
    const fallback = tryParse(repair.repairJsonText(raw));
    if (fallback && typeof fallback === "object") {
      payload = fallback;
      questions = itemsOf(fallback);
    } else {
      const as = raw.indexOf("[");
      const ae = raw.lastIndexOf("]");
      if (as >= 0 && ae > as) {
        const arr = tryParse(raw.slice(as, ae + 1));
        if (Array.isArray(arr)) {
          payload = { questions: arr };
          questions = arr;
        }
      }
    }
  }

  if (!questions) return null;
  if (!payload) payload = { questions: questions };
  return { payload: payload, questions: questions, truncated: truncated };
}

/** 批改结果汇总。页面只认这一层的字段。 */
function buildResult(cells) {
  const summary = score.summarize(cells);
  // 注意别覆盖 summary 里的同名计数：wrong / pending 都是「几道」，
  // 题格数组另起名字，免得页面渲染出「错 [object Object]」
  const wrongCells = cells.filter(function (cell) { return score.isWrongish(cell); });
  const pendingCells = cells.filter(function (cell) { return cell.state === score.STATE.PENDING; });
  return Object.assign({}, summary, {
    level: score.level(summary),
    cells: cells,
    wrongCells: wrongCells,
    pendingCells: pendingCells
  });
}

/**
 * 模型原话 → 批改结果。
 * 读不出 JSON 才是 null；读出来了但一道题都没有，返回空结果（由页面说「没认出题」）。
 */
function parse(text) {
  const got = readJson(text);
  if (!got) return null;

  const payload = got.payload || {};
  const cells = normalize(got.questions);
  const result = buildResult(cells);

  // 模型把提示词示例抄回来：当没读到，触发重问
  if (repair.looksLikePromptTemplate({ questions: got.questions })) {
    result.template = true;
  }

  const status = String(payload.recognitionStatus || "").toLowerCase();
  result.status = status || "unknown";
  result.imageQuality = String(payload.imageQuality || "");
  result.qualityReason = String(payload.qualityReason || "");
  result.truncated = got.truncated === true;
  result.questions = got.questions;

  // 该续写的情况：明确说只返回了部分，或者 JSON 被截断但我们抢救出了一些题
  result.needMore = result.status === "partial" || (result.truncated && result.total > 0);
  result.unreadable = result.status === "unreadable";

  return result;
}

/** 两段结果合起来：续写时用，题目按指纹去重 */
function join(first, more) {
  if (!first) return more;
  if (!more || !more.total) {
    const same = Object.assign({}, first);
    same.needMore = false;
    return same;
  }

  const seen = {};
  (first.questions || []).forEach(function (q) {
    seen[repair.questionFingerprint(q)] = true;
  });

  const extra = [];
  (more.questions || []).forEach(function (q) {
    const key = repair.questionFingerprint(q);
    if (!key || seen[key]) return;
    seen[key] = true;
    extra.push(q);
  });

  if (!extra.length) {
    const same = Object.assign({}, first);
    same.needMore = false;
    return same;
  }

  const all = (first.questions || []).concat(extra);
  const merged = buildResult(normalize(all));
  merged.status = "success";
  merged.imageQuality = first.imageQuality;
  merged.qualityReason = first.qualityReason;
  merged.truncated = false;
  merged.needMore = false;
  merged.questions = all;
  return merged;
}

/** 多页卷子合到一张结果里：题号接着往下排，别每页都从 1 开始 */
function merge(pages) {
  const cells = [];
  let offset = 0;
  let unreadablePages = 0;
  let partialPages = 0;

  (pages || []).forEach(function (page, pageIndex) {
    const list = (page && page.cells) || [];
    list.forEach(function (cell) {
      cells.push(Object.assign({}, cell, { no: cell.no + offset, page: pageIndex }));
    });
    if (page && page.unreadable) unreadablePages += 1;
    else if (page && page.status === "partial") partialPages += 1;
    offset += list.length;
  });

  const result = buildResult(cells);
  result.unreadablePages = unreadablePages;
  result.partialPages = partialPages;
  return result;
}

module.exports = {
  FREE_TYPES: FREE_TYPES,
  normalizeType: normalizeType,
  rawBlanksOf: rawBlanksOf,
  judgeBlank: judgeBlank,
  bankAnswersOf: bankAnswersOf,
  normalize: normalize,
  readJson: readJson,
  parse: parse,
  join: join,
  merge: merge,
  buildResult: buildResult
};
