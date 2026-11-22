// 把模型认出来的东西对回本地数据
// 1) 题干 → 4145 道题库里的原题（命中就能完全复用错题本、重做、同类题）
// 2) 知识点名 → 61 个语法节点（命中就能生成四选一干扰项、接上「练同类题」）

const dataset = require("../dataset");
const answer = require("./answer");

/* ================= 一、题干指纹 ================= */

// 全角转半角 + 小写 + 空白清洗
function normalizeWidth(text) {
  return String(text === null || text === undefined ? "" : text)
    .replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    })
    .replace(/\u3000/g, " ")
    .replace(/[\u2018\u2019\u02BC\u0060\u00B4]/g, "'")
    .replace(/[\u201C\u201D]/g, '"');
}

// 严格指纹：保留括号提示词，空位统一成一个下划线
// 英文原题、中文题干、带选项的题都能对上
function strictKey(prompt) {
  let text = normalizeWidth(prompt).toLowerCase();
  text = text.replace(/[_]{2,}/g, "_");
  text = text.replace(/[^a-z0-9_()'\u4e00-\u9fa5]+/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

// 宽松指纹：去掉括号提示词。只在严格指纹对不上、且结果唯一时才用
function looseKey(prompt) {
  let text = normalizeWidth(prompt).toLowerCase();
  text = text.replace(/\([^)]{0,24}\)/g, " ");
  text = text.replace(/[_]{2,}/g, "_");
  text = text.replace(/[^a-z0-9_'\u4e00-\u9fa5]+/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

function answerKey(question) {
  return answer.canon(String(question.answerText || "").split("\u001f").join(" "));
}

// 判分两端必须用同一套归一化：多空题存成 a\u001fb，比较时按空格拼起来
function answerKeyOf(text) {
  return answer.canon(String(text === null || text === undefined ? "" : text).split("\u001f").join(" "));
}

let index = null;

function buildIndex(questions) {
  const strict = new Map();
  const loose = new Map();

  function push(map, key, question) {
    if (!key) return;
    const bucket = map.get(key);
    if (bucket) bucket.push(question);
    else map.set(key, [question]);
  }

  questions.forEach(function (question) {
    push(strict, strictKey(question.prompt), question);
    push(loose, looseKey(question.prompt), question);
  });

  return { strict: strict, loose: loose, size: questions.length };
}

function ensureIndex() {
  if (!index) index = buildIndex(dataset.QUESTIONS);
  return index;
}

// 同一份题干有多道题时：指定字段全都一致才敢取第一道，不一致就放弃（宁可当新题）
// 题库里同一句话被安排在不同关卡反复练（螺旋式编排），所以 levelId 天然会打架，
// 字段选谁取决于下游拿它干什么，见 find() 里的说明
function signature(question, fields) {
  return fields.map(function (field) {
    const raw = question[field] === null || question[field] === undefined ? "" : question[field];
    // 答案要比等价性，不能比字面：题库里同一个答案有 Open/open、Don't/Don’t 两种写法
    if (field === "answerText") return answerKeyOf(raw);
    return String(raw);
  }).join("\u0001");
}

function pickUnique(bucket, fields) {
  if (!bucket || !bucket.length) return null;
  if (bucket.length === 1) return bucket[0];
  const first = signature(bucket[0], fields);
  for (let i = 1; i < bucket.length; i += 1) {
    if (signature(bucket[i], fields) !== first) return null;
  }
  return bucket[0];
}

// 判分只依赖 answerText：答案打架就绝对不能认，否则会拿错的答案键批改学生
const STRICT_FIELDS = ["answerText"];
// 宽松指纹是弱证据（题干少了括号提示词），所以额外要求 levelId 也一致才认。
// 实测 3134 道带提示词的题，漏抄提示词后：只要答案一致 → 救回 3033 道但 362 道落到别的题上；
// 再要 levelId 一致 → 救回 2340 道，其中 2326 道就是原题（99.4%）。
// 少救回的那 693 道会安全降级成「新题」，判分照样准，只是不接题库的关卡链路。
const LOOSE_FIELDS = ["answerText", "levelId"];

// 找原题。返回 { question, via, candidates } 或 null
function find(prompt) {
  const map = ensureIndex();

  const strictBucket = map.strict.get(strictKey(prompt));
  const strict = pickUnique(strictBucket, STRICT_FIELDS);
  if (strict) return { question: strict, via: "strict", candidates: strictBucket.length };

  const looseBucket = map.loose.get(looseKey(prompt));
  const loose = pickUnique(looseBucket, LOOSE_FIELDS);
  if (loose) return { question: loose, via: "loose", candidates: looseBucket.length };

  return null;
}

function stats() {
  const map = ensureIndex();
  let strictDup = 0;
  let looseDup = 0;
  map.strict.forEach(function (bucket) { if (bucket.length > 1) strictDup += 1; });
  map.loose.forEach(function (bucket) { if (bucket.length > 1) looseDup += 1; });
  return {
    questions: map.size,
    strictKeys: map.strict.size,
    looseKeys: map.loose.size,
    strictDup: strictDup,
    looseDup: looseDup
  };
}

// 只重建索引（题库更新后用）
function resetIndex() {
  index = null;
}

/* ================= 二、知识点归一 ================= */

function normName(text) {
  return normalizeWidth(text)
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[，,。.、;；:：!！?？"'`]/g, "");
}

let nodeByName = null;

function ensureNodeMap() {
  if (nodeByName) return nodeByName;
  nodeByName = new Map();
  dataset.NODES.forEach(function (node) {
    nodeByName.set(normName(node.name), node);
    nodeByName.set(normName(node.id), node);
  });
  return nodeByName;
}

function bigrams(text) {
  const set = new Set();
  for (let i = 0; i < text.length - 1; i += 1) set.add(text.slice(i, i + 2));
  return set;
}

function dice(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;
  const a = bigrams(left);
  const b = bigrams(right);
  let shared = 0;
  a.forEach(function (gram) { if (b.has(gram)) shared += 1; });
  return (2 * shared) / (a.size + b.size);
}

// 模型给的知识点名 → 节点对象。先精确、再包含、最后相似度（阈值高，避免乱认）
function resolveNode(name) {
  const raw = String(name === null || name === undefined ? "" : name).trim();
  if (!raw) return null;

  const map = ensureNodeMap();
  const key = normName(raw);
  if (map.has(key)) return map.get(key);

  let best = null;
  let bestScore = 0;
  dataset.NODES.forEach(function (node) {
    const candidate = normName(node.name);
    if (candidate.length >= 2 && (candidate.indexOf(key) >= 0 || key.indexOf(candidate) >= 0)) {
      const score = 0.9 + Math.min(candidate.length, key.length) / 100;
      if (score > bestScore) { bestScore = score; best = node; }
    }
  });
  if (best) return best;

  dataset.NODES.forEach(function (node) {
    const score = dice(normName(node.name), key);
    if (score > bestScore) { bestScore = score; best = node; }
  });
  return bestScore >= 0.75 ? best : null;
}

// 给提示词用的知识点名单（按分类分组，附上题量，便于模型优先挑有大题库的）
function nodePromptLines() {
  const byCategory = new Map();
  dataset.NODES.forEach(function (node) {
    const category = dataset.CATEGORIES.filter(function (item) {
      return item.id === node.categoryId;
    })[0];
    const title = category ? category.title : "其他";
    if (!byCategory.has(title)) byCategory.set(title, []);
    byCategory.get(title).push(node.name);
  });

  const lines = [];
  byCategory.forEach(function (names, title) {
    lines.push("· " + title + "：" + names.join("、"));
  });
  return lines;
}

function nodeNames() {
  return dataset.NODES.map(function (node) { return node.name; });
}

module.exports = {
  strictKey: strictKey,
  looseKey: looseKey,
  answerKeyOf: answerKeyOf,
  buildIndex: buildIndex,
  find: find,
  stats: stats,
  resetIndex: resetIndex,
  resolveNode: resolveNode,
  nodeNames: nodeNames,
  nodePromptLines: nodePromptLines,
  dice: dice
};
