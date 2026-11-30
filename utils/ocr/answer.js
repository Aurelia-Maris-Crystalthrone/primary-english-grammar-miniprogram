// 答案等价判定：把「写法不同但对」的答案认成同一个
// 只做确定性归一化，不做语义推断——推断交给模型，这里兜底。

/* ---------- 1. 缩写展开（一律展开成完整形式） ---------- */
const CONTRACTIONS = [
  ["can't", "can not"],
  ["cannot", "can not"],
  ["won't", "will not"],
  ["shan't", "shall not"],
  ["ain't", "is not"],
  ["isn't", "is not"],
  ["aren't", "are not"],
  ["wasn't", "was not"],
  ["weren't", "were not"],
  ["don't", "do not"],
  ["doesn't", "does not"],
  ["didn't", "did not"],
  ["haven't", "have not"],
  ["hasn't", "has not"],
  ["hadn't", "had not"],
  ["mustn't", "must not"],
  ["needn't", "need not"],
  ["couldn't", "could not"],
  ["shouldn't", "should not"],
  ["wouldn't", "would not"],
  ["mightn't", "might not"],
  ["i'm", "i am"],
  ["you're", "you are"],
  ["we're", "we are"],
  ["they're", "they are"],
  ["he's", "he is"],
  ["she's", "she is"],
  ["it's", "it is"],
  ["that's", "that is"],
  ["there's", "there is"],
  ["here's", "here is"],
  ["what's", "what is"],
  ["who's", "who is"],
  ["where's", "where is"],
  ["when's", "when is"],
  ["how's", "how is"],
  ["let's", "let us"],
  ["i've", "i have"],
  ["you've", "you have"],
  ["we've", "we have"],
  ["they've", "they have"],
  ["i'll", "i will"],
  ["you'll", "you will"],
  ["he'll", "he will"],
  ["she'll", "she will"],
  ["we'll", "we will"],
  ["they'll", "they will"],
  ["it'll", "it will"],
  ["i'd", "i would"],
  ["you'd", "you would"],
  ["he'd", "he would"],
  ["she'd", "she would"],
  ["we'd", "we would"],
  ["they'd", "they would"]
];

/* ---------- 2. 英美拼写归一（统一折成美式） ---------- */
const SPELLING_UK_TO_US = [
  ["colour", "color"], ["colours", "colors"], ["coloured", "colored"],
  ["favourite", "favorite"], ["favourites", "favorites"],
  ["neighbour", "neighbor"], ["neighbours", "neighbors"],
  ["behaviour", "behavior"], ["behaviours", "behaviors"],
  ["honour", "honor"], ["honours", "honors"],
  ["labour", "labor"], ["humour", "humor"],
  ["realise", "realize"], ["realised", "realized"], ["realises", "realizes"], ["realising", "realizing"],
  ["organise", "organize"], ["organised", "organized"], ["organises", "organizes"], ["organising", "organizing"],
  ["recognise", "recognize"], ["recognised", "recognized"], ["recognises", "recognizes"],
  ["apologise", "apologize"], ["apologised", "apologized"],
  ["practise", "practice"], ["practised", "practiced"], ["practises", "practices"],
  ["travelling", "traveling"], ["travelled", "traveled"], ["traveller", "traveler"],
  ["cancelled", "canceled"], ["cancelling", "canceling"],
  ["modelling", "modeling"], ["modelled", "modeled"],
  ["dialling", "dialing"], ["dialled", "dialed"],
  ["centre", "center"], ["centres", "centers"],
  ["metre", "meter"], ["metres", "meters"],
  ["litre", "liter"], ["litres", "liters"],
  ["theatre", "theater"], ["theatres", "theaters"],
  ["programme", "program"], ["programmes", "programs"],
  ["catalogue", "catalog"], ["dialogue", "dialog"],
  ["licence", "license"], ["defence", "defense"], ["offence", "offense"],
  ["grey", "gray"], ["storey", "story"], ["storeys", "stories"],
  ["tyre", "tire"], ["tyres", "tires"], ["kerb", "curb"], ["plough", "plow"],
  ["jewellery", "jewelry"], ["judgement", "judgment"],
  ["fulfil", "fulfill"], ["enrol", "enroll"], ["instal", "install"],
  ["learnt", "learned"], ["spelt", "spelled"], ["burnt", "burned"],
  ["dreamt", "dreamed"], ["leant", "leaned"], ["smelt", "smelled"],
  ["spoilt", "spoiled"], ["mum", "mom"], ["mums", "moms"],
  ["maths", "math"], ["aeroplane", "airplane"], ["aluminium", "aluminum"],
  ["moustache", "mustache"], ["analyse", "analyze"], ["analysed", "analyzed"]
];

/* ---------- 3. 数词与数字 ---------- */
const NUMBER_WORDS = [
  ["zero", "0"], ["one", "1"], ["two", "2"], ["three", "3"], ["four", "4"],
  ["five", "5"], ["six", "6"], ["seven", "7"], ["eight", "8"], ["nine", "9"],
  ["ten", "10"], ["eleven", "11"], ["twelve", "12"], ["twenty", "20"],
  ["thirty", "30"], ["forty", "40"], ["fifty", "50"], ["sixty", "60"],
  ["seventy", "70"], ["eighty", "80"], ["ninety", "90"], ["hundred", "100"]
];

/* ---------- 构建查找表 ---------- */
function buildMap(pairs) {
  const map = new Map();
  pairs.forEach(function (pair) { map.set(pair[0], pair[1]); });
  return map;
}

const CONTRACTION_MAP = buildMap(CONTRACTIONS);
const SPELLING_MAP = buildMap(SPELLING_UK_TO_US);
const NUMBER_MAP = buildMap(NUMBER_WORDS);

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 撇号有好几种字形，手写识别常出这几种，统一成直撇号
function normalizeApostrophe(text) {
  return text.replace(/[\u2018\u2019\u02BC\u0060\u00B4\u2032]/g, "'");
}

// 全角转半角（照相机/模型常给全角括号和标点）
function normalizeWidth(text) {
  return text
    .replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    })
    .replace(/\u3000/g, " ");
}

function expandContractions(text) {
  CONTRACTION_MAP.forEach(function (long, short) {
    const pattern = new RegExp("(^|[^a-z])" + escapeRegExp(short) + "(?![a-z])", "g");
    text = text.replace(pattern, function (match, prefix) {
      return prefix + long;
    });
  });
  return text;
}

function foldSpelling(text) {
  return text
    .split(" ")
    .map(function (word) {
      return SPELLING_MAP.has(word) ? SPELLING_MAP.get(word) : word;
    })
    .join(" ");
}

function foldNumbers(text) {
  return text
    .split(" ")
    .map(function (word) {
      return NUMBER_MAP.has(word) ? NUMBER_MAP.get(word) : word;
    })
    .join(" ");
}

// 归一化到可比较形式
function canon(text) {
  let out = String(text === null || text === undefined ? "" : text);
  out = normalizeWidth(out);
  out = normalizeApostrophe(out);
  out = out.toLowerCase();
  out = expandContractions(out);
  out = out.replace(/[^a-z0-9' ]+/g, " ");
  out = out.replace(/'/g, "");
  out = foldSpelling(out);
  out = foldNumbers(out);
  out = out.replace(/\s+/g, " ").trim();
  return out;
}

// 题库答案的多空分隔：数据里是 \u001f，展示时是 " / "，少数条目用 "; "
function splitBlanks(text) {
  const raw = String(text === null || text === undefined ? "" : text);
  if (raw.indexOf("\u001f") >= 0) return raw.split("\u001f").map(function (s) { return s.trim(); });
  if (raw.indexOf(" / ") >= 0) return raw.split(" / ").map(function (s) { return s.trim(); });
  if (raw.indexOf("; ") >= 0) return raw.split("; ").map(function (s) { return s.trim(); });
  return [raw.trim()];
}

function joinBlanks(list) {
  return (list || []).join(" / ");
}

// 学生打的勾有各种字形：手写 √、印刷 ✓、粗 ✔、方框 ☑、emoji ✅，还常跟一个
// 变体选择符（U+FE0E/FE0F），先剥掉再判。
// 故意不认 v / V：学生真写单词时 v 就是字母，认了会把答案判成勾。
const TICK_CHARS = "\u221a\u2713\u2714\u2611\u2705";
const TICK_ONE = new RegExp("[" + TICK_CHARS + "]");
const TICK_ALL = new RegExp("[" + TICK_CHARS + "]", "g");

// 只有「整个格子就是一个勾」才算勾。「√ bored」这种勾+词要按写了词处理，
// 否则学生明明写了错的词，也会被当成打了个勾。
function isTick(text) {
  const raw = String(text === null || text === undefined ? "" : text)
    .replace(/[\uFE0E\uFE0F]/g, "")
    .trim();
  if (!raw || !TICK_ONE.test(raw)) return false;
  return raw.replace(TICK_ALL, "").replace(/[\s.,;:!?，。；：！？、"']/g, "") === "";
}

// 单个答案是否等价（大小写、缩写、英美拼写、标点、空格、数词）
function sameAnswer(student, answer) {
  const a = canon(student);
  const b = canon(answer);
  if (!a || !b) return false;
  return a === b;
}

// 多空答案逐空比对；空数不一致直接判不同
// 先用整串比一次：同一个字符串整体等价就不用切，避免把答案里的标点当分隔符切坏
function sameBlanks(studentText, answerText) {
  if (sameAnswer(studentText, answerText)) return true;
  const left = splitBlanks(studentText);
  const right = splitBlanks(answerText);
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (!sameAnswer(left[i], right[i])) return false;
  }
  return true;
}

/* ---------- 手写误认判定 ---------- */
// 只用来打「疑似认错」标，不参与判分
const CONFUSABLE = [
  ["rn", "m"], ["cl", "d"], ["li", "h"], ["nn", "m"], ["ii", "u"],
  ["0", "o"], ["1", "l"], ["5", "s"], ["2", "z"], ["a", "o"],
  ["e", "c"], ["u", "v"], ["g", "q"], ["n", "h"], ["t", "f"]
];

function foldHandwriting(text) {
  let out = text;
  CONFUSABLE.forEach(function (pair) {
    out = out.split(pair[0]).join(pair[1]);
  });
  return out;
}

function editDistance(left, right) {
  const a = left || "";
  const b = right || "";
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = [];
  let curr = [];
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[b.length];
}

// 差一个易混字符 → 很像手写认错了，提示用户看一眼
function suspect(student, answer) {
  const a = canon(student);
  const b = canon(answer);
  if (!a || !b || a === b) return false;
  if (a.length < 4 || b.length < 4) return false;
  const gap = Math.abs(a.length - b.length);
  if (gap > 1) return false;
  if (editDistance(a, b) === 1) return true;
  return editDistance(foldHandwriting(a), foldHandwriting(b)) === 0;
}

module.exports = {
  canon: canon,
  sameAnswer: sameAnswer,
  sameBlanks: sameBlanks,
  splitBlanks: splitBlanks,
  joinBlanks: joinBlanks,
  suspect: suspect,
  isTick: isTick,
  editDistance: editDistance,
  foldHandwriting: foldHandwriting,
  normalizeApostrophe: normalizeApostrophe,
  normalizeWidth: normalizeWidth
};
