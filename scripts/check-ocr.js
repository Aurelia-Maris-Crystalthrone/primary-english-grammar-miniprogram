// 拍照识题模块自测（纯逻辑，不依赖小程序运行时）
// 跑法：node scripts/check-ocr.js

const path = require("path");
const root = path.resolve(__dirname, "..");

const answer = require(path.join(root, "utils/ocr/answer.js"));
const score = require(path.join(root, "utils/ocr/score.js"));
const match = require(path.join(root, "utils/ocr/match.js"));
const dataset = require(path.join(root, "utils/dataset.js"));

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail });
  console.log((condition ? "PASS " : "FAIL ") + name + (condition ? "" : "  → " + (detail || "")));
}

/* ================= 一、答案等价 ================= */

console.log("\n— 答案等价（应该算对的） —");

const SAME = [
  ["color", "colour"],
  ["favorite", "favourite"],
  ["realize", "realise"],
  ["traveling", "travelling"],
  ["does not", "doesn't"],
  ["do not", "don't"],
  ["is not", "isn't"],
  ["cannot", "can't"],
  ["can not", "can't"],
  ["will not", "won't"],
  ["has not visited", "hasn't visited"],
  ["I am", "I'm"],
  ["Let us", "let's"],
  ["Two", "2"],
  ["goes", "goes."],
  ["  goes  ", "goes"],
  ["goes", "GOES"],
  ["a lot of", "a  lot   of"]
];

SAME.forEach(function (pair) {
  check("等价：" + pair[0] + " = " + pair[1], answer.sameAnswer(pair[0], pair[1]),
    "canon=" + answer.canon(pair[0]) + " vs " + answer.canon(pair[1]));
});

// 撇号的各种字形（手写识别常出）
check("等价：弯撇号", answer.sameAnswer("doesn\u2019t go", "doesn't go"), answer.canon("doesn\u2019t go"));
check("等价：重音符当撇号", answer.sameAnswer("doesn\u00B4t go", "doesn't go"), answer.canon("doesn\u00B4t go"));
check("等价：全角标点", answer.sameAnswer("goes\u3002", "goes"), answer.canon("goes\u3002"));

console.log("\n— 答案不等价（应该判错的） —");

const DIFF = [
  ["go", "goes"],
  ["is", "are"],
  ["more better", "better"],
  ["have went", "have gone"],
  ["finish", "finished"],
  ["an", "a"],
  ["in", "on"],
  ["he", "she"]
];

DIFF.forEach(function (pair) {
  check("不等价：" + pair[0] + " ≠ " + pair[1], !answer.sameAnswer(pair[0], pair[1]),
    "canon=" + answer.canon(pair[0]) + " vs " + answer.canon(pair[1]));
});

check("空答案不算对", !answer.sameAnswer("", "goes"), "空串被判对");

console.log("\n— 多空比对 —");

check("多空一致", answer.sameBlanks("have\u001fis", "have\u001fis"), "同");
check("多空缩写等价", answer.sameBlanks("hasn't visited\u001fmiss", "has not visited\u001fmiss"), "等价没生效");
check("多空展示格式", answer.sameBlanks("have / is", "have\u001fis"), "分隔符不通用");
check("多空有一空错", !answer.sameBlanks("have\u001fare", "have\u001fis"), "错一空仍判对");
check("空数不同不算对", !answer.sameBlanks("have", "have\u001fis"), "空数不同却判对");
check("分号分隔也认", answer.sameBlanks("of; from", "of\u001ffrom"), "分号没处理");

console.log("\n— 手写误认标记 —");

check("suspect：goes/goos", answer.suspect("goos", "goes"), "相似却未标记");
check("suspect：太短的词不标记", !answer.suspect("1s", "is"), "短词被标记了");
check("suspect：明显不同不标", !answer.suspect("have", "is"), "差异过大仍标记");
check("suspect：完全一致不标", !answer.suspect("goes", "goes"), "相等仍标记");

/* ================= 二、结算口径 ================= */

console.log("\n— 结算口径 —");

const allRight = score.settle([{ i: 1, ok: true }, { i: 2, ok: true }]);
check("两空全对 → right", allRight.state === "right" && allRight.hit === 2 && allRight.total === 2, JSON.stringify(allRight));

const partial = score.settle([{ i: 1, ok: true }, { i: 2, ok: false }, { i: 3, ok: true }]);
check("三空对两空 → partial", partial.state === "partial" && partial.hit === 2 && partial.total === 3, JSON.stringify(partial));

const allWrong = score.settle([{ i: 1, ok: false }]);
check("一空全错 → wrong", allWrong.state === "wrong" && allWrong.hit === 0, JSON.stringify(allWrong));

const pending = score.settle([{ i: 1, ok: null }]);
check("全认不出 → pending", pending.state === "pending" && pending.total === 0, JSON.stringify(pending));

const mixedPending = score.settle([{ i: 1, ok: true }, { i: 2, ok: null }]);
check("有空认不出 → 只算认得出的", mixedPending.state === "right" && mixedPending.total === 1, JSON.stringify(mixedPending));

// 6 题：对 3、部分对 2（2/3 与 1/2）、错 1
const items = [
  { blanks: [{ ok: true }] },
  { blanks: [{ ok: false }] },
  { blanks: [{ ok: true }] },
  { blanks: [{ ok: false }, { ok: true }, { ok: true }] },
  { blanks: [{ ok: true }] },
  { blanks: [{ ok: true }, { ok: false }] }
];
score.applySettleAll(items);
const summary = score.summarize(items);

check("汇总：题数 6", summary.total === 6, summary.total);
check("汇总：对 3", summary.right === 3, summary.right);
check("汇总：部分对 2", summary.partial === 2, summary.partial);
check("汇总：错 1", summary.wrong === 1, summary.wrong);
check("主百分比题级 = 50%（3/6）", summary.percent === 50, summary.percent + " ← 题级只认整题对");
check("空级 = 6/9 → 67%", summary.units === 9 && summary.hitUnits === 6 && summary.unitPercent === 67,
  summary.hitUnits + "/" + summary.units + " " + summary.unitPercent + "%");
check("副行文案", score.unitText(summary) === "按空算 6/9 空", score.unitText(summary));
check("三数行相加等于总数", summary.right + summary.partial + summary.wrong + summary.pending === summary.total,
  score.countText(summary));

// 没看清与作废都不进分母
const withPending = [
  { blanks: [{ ok: true }], state: "right", hit: 1, total: 1 },
  { blanks: [{ ok: null }], state: "pending", hit: 0, total: 0 },
  { blanks: [{ ok: false }], state: "wrong", hit: 0, total: 1, void: true }
];
score.applySettleAll(withPending);
const summary2 = score.summarize(withPending);
check("作废不进分母", summary2.total === 2 && summary2.void === 1, JSON.stringify(summary2));
check("没看清不进分母", summary2.judged === 1 && summary2.percent === 100, JSON.stringify(summary2));

check("档位：80% 过关", score.level({ judged: 10, right: 8 }).status === "passed", "阈值不对");
check("档位：70% 待巩固", score.level({ judged: 10, right: 7 }).status === "review", "阈值不对");
check("档位：50% 再学一遍", score.level({ judged: 10, right: 5 }).status === "relearn", "阈值不对");

/* ================= 三、题干匹配题库 ================= */

console.log("\n— 题干匹配 —");

const stats = match.stats();
console.log("   题库 " + stats.questions + " 道，严格指纹 " + stats.strictKeys + " 个，宽松指纹 " +
  stats.looseKeys + " 个，重复组（严格/宽松）" + stats.strictDup + "/" + stats.looseDup);

const sample = dataset.QUESTIONS.filter(function (q) {
  return q.prompt.indexOf("(a)") > 0 && q.answerText === "an";
})[0];
check("找到样例题", Boolean(sample), "样例不存在");
const hit = match.find(sample.prompt);
check("原题题面能匹配回自己", hit && hit.question.id === sample.id, hit && hit.question.id);

// 模型可能把空位写成 3 个下划线、或全角括号
const variant = match.find(sample.prompt.replace(/_{2,}/g, "___").replace("(", "（").replace(")", "）"));
check("空位长度/全角括号不影响匹配", variant && variant.question.id === sample.id, variant && variant.question.id);

check("课外题匹配不到", match.find("My uncle is a doctor from Canada.") === null, "误命中了");

// 回归：题库里同一答案存成 "Open"/"open"、"Don't"/"Don’t" 两种写法，
// 这类重复题不能因为字面不同就被当成「答案打架」拒绝掉
const caseTwin = match.find("_______ the door, please.");
check("答案只差大小写/弯撇号的重复题仍能命中", Boolean(caseTwin), "被当成答案打架拒绝了");

// 先算出「同一题干但答案打架」的组：这些题必须拒绝自动命中，否则答案会张冠李戴
const byKey = new Map();
dataset.QUESTIONS.forEach(function (question) {
  const key = match.strictKey(question.prompt);
  if (!byKey.has(key)) byKey.set(key, []);
  byKey.get(key).push(question);
});

const conflictGroups = [];
const conflictIds = new Set();
byKey.forEach(function (list) {
  if (list.length < 2) return;
  const answers = new Set(list.map(function (q) { return match.answerKeyOf(q.answerText); }));
  if (answers.size > 1) {
    conflictGroups.push(list);
    list.forEach(function (q) { conflictIds.add(q.id); });
  }
});
check("数据里确实存在答案打架的同题干组", conflictGroups.length > 0, conflictGroups.length);

// 全库反查：4145 道题逐条回查，绝不能命中的是答案不同的另一道
let nullCount = 0;
let wrongHit = 0;
let nullNotConflict = 0;
dataset.QUESTIONS.forEach(function (question) {
  const found = match.find(question.prompt);
  if (!found) {
    nullCount += 1;
    if (!conflictIds.has(question.id)) nullNotConflict += 1;
    return;
  }
  const left = match.answerKeyOf(question.answerText);
  const right = match.answerKeyOf(found.question.answerText);
  if (left !== right) wrongHit += 1;
});
check("全库反查没有错配", wrongHit === 0, wrongHit + " 道配到了答案不同的题");
check("被拒绝命中的只有答案打架的那些题", nullNotConflict === 0, nullNotConflict + " 道正常题被无辜拒绝");
check("拒绝命中的题数 = 冲突组里的题数", nullCount === conflictIds.size,
  nullCount + " vs " + conflictIds.size);
console.log("   冲突组 " + conflictGroups.length + " 组 / " + conflictIds.size + " 道题被拒绝自动命中");

const refused = conflictGroups.every(function (list) { return match.find(list[0].prompt) === null; });
check("冲突组一律拒绝自动命中", refused, "有冲突组仍被命中");

// 宽松指纹真正的用途：模型从图片里抄题时容易漏掉括号里的提示词。
// 这里模拟这种漏抄，看还能不能认回原题、以及认出错的概率有多高。
const hinted = dataset.QUESTIONS.filter(function (q) { return /\([^)]{1,24}\)/.test(q.prompt); });
let rescued = 0;
let rescuedRight = 0;
let rescuedWrong = 0;
hinted.forEach(function (question) {
  const seen = question.prompt.replace(/\s*\([^)]{0,24}\)/g, " ").replace(/\s+/g, " ").trim();
  const found = match.find(seen);
  if (!found || found.via !== "loose") return;
  rescued += 1;
  if (found.question.id === question.id) rescuedRight += 1;
  else rescuedWrong += 1;
});
console.log("   带括号提示词的题 " + hinted.length + " 道，漏抄提示词后靠宽松指纹救回 " +
  rescued + " 道（原题 " + rescuedRight + "，落在同答案同关卡的重复题上 " + rescuedWrong + "）");
check("漏抄提示词仍能认出大部分原题", rescued / hinted.length > 0.6,
  (rescued / hinted.length * 100).toFixed(1) + "% 被救回");
check("救回的题绝大多数是原题本身", rescued && rescuedWrong / rescued < 0.02,
  rescuedWrong + "/" + rescued + " 落在了别的题上");

/* ================= 四、知识点归一 ================= */

console.log("\n— 知识点归一 —");

const node = match.resolveNode("冠词 a / an / the");
check("节点全名能认", node && node.id === "NOUN.ARTICLE", node && node.id);
check("节点 id 能认", (match.resolveNode("MODAL.CAN_COULD") || {}).id === "MODAL.CAN_COULD",
  "id 反查失败");
check("多余空格不影响", (match.resolveNode(" 可数与不可数名词 " ) || {}).id === "NOUN.COUNTABILITY", "空格没处理");
check("模型给近义说法能对上", (match.resolveNode("一般现在时第三人称单数") || {}).id !== undefined,
  "近义说法没对上");
check("乱写的知识点不硬套", match.resolveNode("火星语虚拟语气") === null, "乱认了节点");

const lines = match.nodePromptLines();
check("提示词名单把知识点铺开", lines.length === Math.ceil(match.nodeNames().length / 8) && lines[0].indexOf("·") === 0,
  lines.length + " 行");
const allNames = match.nodeNames();
check("节点名单 61 个", allNames.length === 61, allNames.length);
check("每个节点名都在提示词名单里", allNames.every(function (name) {
  return lines.join("").indexOf(name) >= 0;
}), "有节点没进名单");

/* ================= 五、提示词 ================= */

console.log("\n— 提示词 —");

const prompt = require(path.join(root, "utils/ocr/prompt.js"));
const parse = require(path.join(root, "utils/ocr/parse.js"));
const repair = require(path.join(root, "utils/ocr/jsonRepair.js"));

const built = prompt.buildPrompt();
check("提示词带上了全部知识点", allNames.every(function (name) {
  return built.indexOf(name) >= 0;
}), "有知识点没进提示词");
check("提示词给了空白题的输出结构", built.indexOf('"blanks"') >= 0, "没说清楚怎么给每个空");
check("提示词要求照抄学生原文", built.indexOf("一个字都不要改") >= 0, "没强调照抄");
check("提示词禁止参考老师的批改痕迹", built.indexOf("不作为判断依据") >= 0, "没禁止看老师的勾叉");
check("提示词要求把学生打的勾抄成答案", built.indexOf("作答横线") >= 0 && built.indexOf("抄成") >= 0,
  "没说学生画的勾怎么抄");
check("提示词把印刷单词排除在学生答案外", built.indexOf("都不是学生答案") >= 0, "没说印刷词不是答案");
check("提示词说清了判断题的判分口径", built.indexOf("judge") >= 0 && built.indexOf("answer 留空") >= 0,
  "没加判断题规则");
check("提示词禁止在题干里凭空插空位", built.indexOf("绝不要在句子中间插入") >= 0, "题干还可能被污染");
check("提示词要求知识点从名单里挑", built.indexOf("原样照抄") >= 0, "没要求照抄知识点");
check("续写提示词说清了不要重复", prompt.CONTINUE_PROMPT.indexOf("不要再重复") >= 0, "续写会重复前文");
const oneP = prompt.onePrompt(3, 10);
check("单题重认提示词带上了题号", oneP.indexOf("第 3 题") >= 0 && oneP.indexOf("10") >= 0, "题号没带上");

/* ================= 六、解析与判分 ================= */

console.log("\n— 解析与判分 —");

// 1) 命中题库时，用题库答案判分：模型把标准答案算错也不该让学生背锅
const bankQ = dataset.QUESTIONS.filter(function (x) {
  return x.answerText === "an" && /\(a\)/.test(x.prompt);
})[0];
const bankReply = JSON.stringify({
  recognitionStatus: "success",
  imageQuality: "clear",
  questions: [{
    questionNo: "1",
    questionText: bankQ.prompt,
    type: "fill",
    blanks: [{ no: 1, student: "a", answer: "a" }],
    point: "冠词 a / an / the",
    explanation: "元音音素开头用 an"
  }]
});
const bankResult = parse.parse(bankReply);
const bankCell = bankResult.cells[0];
check("认出原题后接上了题库 id", bankCell.questionId === bankQ.id, bankCell.questionId);
check("判分依据换成题库答案（模型算错不影响判分）", bankCell.answerFrom === "bank",
  bankCell.answerFrom);
check("学生写 a、题库答案 an → 判错", bankCell.state === "wrong", bankCell.state);
check("知识点接上了题库节点", bankCell.nodeIds.indexOf("NOUN.ARTICLE") >= 0, bankCell.nodeIds.join(","));

// 2) 多空：一空对一空错 → 部分对；题级 0%，空级 50%
const multiResult = parse.parse(JSON.stringify({
  questions: [{
    questionNo: "1",
    questionText: "I _____ (go) to school and he _____ (go) too.",
    type: "fill",
    blanks: [{ no: 1, student: "go", answer: "go" }, { no: 2, student: "go", answer: "goes" }],
    point: "一般现在时第三人称单数",
    explanation: "主语 he 要加 -es"
  }]
}));
check("多空一错对 → 部分对", multiResult.cells[0].state === "partial", multiResult.cells[0].state);
check("部分对在题级算错", multiResult.percent === 0, multiResult.percent + "%");
check("部分对在空级算半", multiResult.unitPercent === 50, multiResult.unitPercent + "%");

// 3) 学生没写 → 没看清，不进分母
const emptyResult = parse.parse(JSON.stringify({
  questions: [{
    questionNo: "1",
    questionText: "There _____ some milk.",
    type: "fill",
    blanks: [{ no: 1, student: "", answer: "is" }],
    explanation: "milk 不可数"
  }]
}));
check("没作答算没看清，不算错", emptyResult.cells[0].state === "pending", emptyResult.cells[0].state);
check("没看清不进分母", emptyResult.judged === 0, "进分母了");

// 4) 自由题：字面对不上但模型说对 → 认对，并且标出来源是模型
const freeResult = parse.parse(JSON.stringify({
  questions: [{
    questionNo: "1",
    questionText: "He likes apples. (改为否定句)",
    type: "rewrite",
    blanks: [{ no: 1, student: "Apples are not liked by him.", answer: "He doesn't like apples.", state: "right" }],
    explanation: "第三人称单数否定用 does not"
  }]
}));
const freeBlank = freeResult.cells[0].blanks[0];
check("自由题听模型的判定", freeResult.cells[0].state === "right", freeResult.cells[0].state);
check("自由题标出了判定来源", freeBlank.via === "model", freeBlank.via);

// 5) 填空题不听模型的：模型说对但字面不等价，仍然判错
const notFreeResult = parse.parse(JSON.stringify({
  questions: [{
    questionNo: "1",
    questionText: "She _____ (go) to school every day.",
    type: "fill",
    blanks: [{ no: 1, student: "go", answer: "goes", state: "right" }],
    explanation: "第三人称单数"
  }]
}));
check("填空题只认字面等价，不听模型的", notFreeResult.cells[0].state === "wrong",
  notFreeResult.cells[0].state);

// 6) 截断：抢救出已写完的题，并要求续写
const cutReply = '{"recognitionStatus":"partial","questions":[' +
  '{"questionNo":"1","questionText":"She _____ a teacher.","type":"fill",' +
  '"blanks":[{"no":1,"student":"is","answer":"is"}],"explanation":"be 动词"},' +
  '{"questionNo":"2","questionText":"They _____ happy.","blanks":[{"no":1,"stud';
const cutResult = parse.parse(cutReply);
check("截断的 JSON 能救回完整的题", cutResult && cutResult.total === 1, cutResult && cutResult.total);
check("截断后要求续写", cutResult.needMore === true, cutResult.needMore);

// 7) 模型把示例占位文字抄回来 → 标 template，触发重问
const tplResult = parse.parse(JSON.stringify({
  questions: [{
    questionNo: "1",
    questionText: "【第1题的真实题干原文，照抄卷面，不要改写】",
    type: "fill",
    blanks: [{ no: 1, student: "【这个空学生写的原文，没写就留空】", answer: "【这个空应填的正确答案】" }],
    explanation: "【一句话讲清楚为什么这么填】"
  }]
}));
check("抄示例占位文字能被识破", tplResult.template === true, "没识破");

// 8) 续写合并：新题接在后面，重复的题不重复计
const firstPart = parse.parse(JSON.stringify({
  questions: [{ questionNo: "1", questionText: "She is a teacher.", type: "fill",
    blanks: [{ no: 1, student: "is", answer: "is" }], explanation: "be 动词" }]
}));
const morePart = parse.parse(JSON.stringify({
  questions: [
    { questionNo: "1", questionText: "She is a teacher.", type: "fill",
      blanks: [{ no: 1, student: "is", answer: "is" }], explanation: "be 动词" },
    { questionNo: "2", questionText: "They are happy.", type: "fill",
      blanks: [{ no: 1, student: "are", answer: "are" }], explanation: "be 动词复数" }
  ]
}));
const joined = parse.join(firstPart, morePart);
check("续写只并入没见过的题", joined.total === 2, joined.total);

// 9) 多页合并：题号接着往下排，错误不串页
const pageA = parse.parse(JSON.stringify({ questions: [
  { questionNo: "1", questionText: "A1 _____ x.", type: "fill",
    blanks: [{ no: 1, student: "is", answer: "is" }], explanation: "e" }] }));
const pageB = parse.parse(JSON.stringify({ questions: [
  { questionNo: "1", questionText: "B1 _____ y.", type: "fill",
    blanks: [{ no: 1, student: "is", answer: "are" }], explanation: "e" }] }));
const mergedPages = parse.merge([pageA, pageB]);
check("多页题号接着排", mergedPages.cells[0].no === 1 && mergedPages.cells[1].no === 2,
  mergedPages.cells.map(function (c) { return c.no; }).join(","));
check("多页合并后错题数正确", mergedPages.wrongCells.length === 1, mergedPages.wrongCells.length);

// 10) 完全读不出 JSON
check("读不出 JSON 时返回 null", parse.parse("我不太确定这张图") === null, "没返回 null");

/* ================= 六之二、判断题 ================= */

// Read, judge and correct 这类题：学生对的打勾、错的在句子下方的横线上写正确词。
// 这张卷子（2026-11 实测）6 题全对，却被判成「2 题没看清 + 2 题错」，
// 根因是这类题没有题型语义，被打勾的学生填成空答案、被印刷词冒充了学生答案。

console.log("\n— 判断题 —");

["√", "✓", "✔", "☑", "✅", "✓\uFE0F"].forEach(function (t) {
  check("认得出勾：" + t, answer.isTick(t), "没认出");
});
["v", "V", "bored", "", "√ bored", "x", "……"].forEach(function (t) {
  check("不把「" + t + "」当勾", !answer.isTick(t), "误认成勾");
});

function judgeOne(student, right, type, extra) {
  const q = {
    questionNo: "1",
    questionText: "The news about the hybrid rice was very exciting.",
    type: type || "judge",
    blanks: [{ no: 1, student: student, answer: right }],
    point: "形容词",
    explanation: "e"
  };
  if (extra) Object.assign(q, extra);
  return parse.parse(JSON.stringify({ questions: [q] }));
}
function judgeCell(student, right, type, extra) {
  return judgeOne(student, right, type, extra).cells[0];
}

const tickOK = judgeCell("√", "");
check("打勾、划线词本来就对 → 对", tickOK.state === "right" && tickOK.hit === 1 && tickOK.total === 1,
  tickOK.state + " " + tickOK.hit + "/" + tickOK.total);

const tickBad = judgeCell("√", "boring");
check("打勾、其实该改词 → 错", tickBad.state === "wrong" && tickBad.blanks[0].answer === "boring",
  tickBad.state);

check("answer 也写成勾 → 对", judgeCell("√", "√").state === "right", judgeCell("√", "√").state);
check("学生写对词 → 对", judgeCell("interesting", "interesting").state === "right",
  judgeCell("interesting", "interesting").state);
check("学生写错词 → 错", judgeCell("boryng", "boring").state === "wrong",
  judgeCell("boryng", "boring").state);
check("本来不用改却动了笔 → 错", judgeCell("boring", "").state === "wrong",
  judgeCell("boring", "").state);
check("勾和词写在一起 → 按写词判", judgeCell("√ bored", "boring").state === "wrong",
  judgeCell("√ bored", "boring").state);

const tickEmpty = judgeOne("", "boring");
check("没打勾也没写字 → 没看清，不猜",
  tickEmpty.cells[0].state === "pending" && tickEmpty.cells[0].blanks[0].why === "empty",
  tickEmpty.cells[0].state);
check("判断题没看清不进分母", tickEmpty.judged === 0 && tickEmpty.total === 1,
  tickEmpty.judged + "/" + tickEmpty.total);
check("没有标准答案也不替学生补勾", judgeCell("", "").state === "pending",
  judgeCell("", "").state);

const garbled = judgeCell("……", "boring");
check("横线上只有涂改乱码 → 没看清",
  garbled.state === "pending" && garbled.blanks[0].why === "unreadable", garbled.state);

// 模型经常把这类题标成 fill / correct：只要有勾就必须按判断题走，
// 否则 √ 会被 canon 洗成空串，学生明明的作答变成「没作答」
check("题型标成 fill 但有勾 → 仍按判断题判", judgeCell("√", "", "fill").type === "judge" &&
  judgeCell("√", "", "fill").state === "right", judgeCell("√", "", "fill").type);
check("题型标成 correct 但有勾 → 仍按判断题判", judgeCell("√", "", "correct").type === "judge" &&
  judgeCell("√", "", "correct").state === "right", judgeCell("√", "", "correct").type);

check("题型词 judge and correct 归到 judge", parse.normalizeType("judge and correct") === "judge",
  parse.normalizeType("judge and correct"));
check("题型词 判断对错 归到 judge", parse.normalizeType("判断对错") === "judge",
  parse.normalizeType("判断对错"));
check("普通改错题不被判断题抢走", parse.normalizeType("correct") === "correct",
  parse.normalizeType("correct"));

// 题干污染：模型把表头那条作答横线当成了句中填空，写成 science is int_____ and interested
const dirtyStem = parse.parse(JSON.stringify({ questions: [{
  questionNo: "1", questionText: "Actually, science is int_____ and interested.", type: "judge",
  blanks: [{ no: 1, student: "interesting", answer: "interesting" }], explanation: "e"
}] })).cells[0];
check("判断题题干里的下划线会被抹掉", dirtyStem.stem.indexOf("_") < 0, dirtyStem.stem);
const cleanStem = parse.parse(JSON.stringify({ questions: [{
  questionNo: "1", questionText: "Actually, science is int_____ and interested.", type: "judge",
  sentence: "Actually, science is cool and interested.",
  blanks: [{ no: 1, student: "interesting", answer: "interesting" }], explanation: "e"
}] })).cells[0];
check("有干净句子就用干净句子当题干", cleanStem.stem === "Actually, science is cool and interested.",
  cleanStem.stem);

// 判断题不挂题库：挂错 id 会把 √ 当学生答案写进原生错题本
const judgeBank = parse.parse(JSON.stringify({ questions: [{
  questionNo: "1", questionText: bankQ.prompt, type: "judge",
  blanks: [{ no: 1, student: "√", answer: "" }], explanation: "e"
}] })).cells[0];
check("判断题不挂题库 id", judgeBank.questionId === "", judgeBank.questionId);
check("判断题的判定不来自题库", judgeBank.answerFrom === "model", judgeBank.answerFrom);

// 这张卷子的整卷回归：6 题全对就该 100%
const paper = parse.parse(JSON.stringify({ questions: [
  ["Newton was interested in how things move.", "√", ""],
  ["The news about the hybrid rice was very exciting.", "√", ""],
  ["It's not bored for scientists to explore the unknown.", "boring", "boring"],
  ["Actually, science is cool and interested.", "interesting", "interesting"],
  ["We were surprised to know that Einstein loved music.", "√", ""],
  ["The young scientist felt very exciting when his rocket finally went into the sky.", "excited", "excited"]
].map(function (row, i) {
  return { questionNo: String(i + 1), questionText: row[0], type: "judge",
    blanks: [{ no: 1, student: row[1], answer: row[2] }], explanation: "e" };
}) }));
check("这张卷子 6 题全对应判 100%", paper.percent === 100 && paper.judged === 6,
  paper.percent + "% · judged " + paper.judged);

/* ================= 七、修复工具 ================= */

console.log("\n— 修复工具 —");

check("能剥掉 Markdown 围栏", (function () {
  const got = parse.parse("```json\n{\"questions\":[{\"questionText\":\"She _____ a.\",\"blanks\":[{\"student\":\"is\",\"answer\":\"is\"}],\"explanation\":\"e\"}]}\n```");
  return got && got.total === 1;
})(), "围栏没处理");

check("能修掉多余的尾逗号", (function () {
  const got = parse.parse('{"questions":[{"questionText":"She _____ a.","blanks":[{"student":"is","answer":"is",},],"explanation":"e",}],}');
  return got && got.total === 1;
})(), "尾逗号没处理");

check("能修掉字符串里的真换行", (function () {
  const got = parse.parse('{"questions":[{"questionText":"She\n_____ a.","blanks":[{"student":"is","answer":"is"}],"explanation":"e"}]}');
  return got && got.total === 1;
})(), "真换行没处理");

check("占位符判定只认语法版的写法", repair.looksLikePromptTemplate({
  questions: [{ questionText: "【第1题的真实题干原文，照抄卷面，不要改写】" }]
}) === true, "没认出语法版占位符");

/* ================= 九、拍照记录存储 ================= */

console.log("\n— 拍照记录 —");

const ocrStore = require(path.join(root, "utils/ocr/store.js"));
ocrStore.clearAll();

const savedResult = parse.parse(JSON.stringify({ questions: [
  { questionNo: "1", questionText: "She _____ a teacher.", type: "fill",
    blanks: [{ no: 1, student: "is", answer: "is" }], explanation: "be 动词" },
  { questionNo: "2", questionText: "They _____ happy.", type: "fill",
    blanks: [{ no: 1, student: "is", answer: "are" }], explanation: "复数用 are" },
  { questionNo: "3", questionText: "课外题 _____ here.", type: "fill",
    blanks: [{ no: 1, student: "x", answer: "y" }], explanation: "e" }
] }));
const savedRecord = ocrStore.addRecord(savedResult);

check("存下来的记录能读回来", ocrStore.listRecords().length === 1, ocrStore.listRecords().length);
check("记录里带上了所有题格", savedRecord.cells.length === 3, savedRecord.cells.length);

// 人工把第 2 题改判成对 → 百分比要跟着变
const beforeFix = ocrStore.recount(savedRecord.cells);
const afterRecord = ocrStore.setCellState(savedRecord.id, 2, "right");
const afterFix = ocrStore.recount(afterRecord.cells);
check("改判前主百分比 33%", beforeFix.percent === 33, beforeFix.percent + "%");
check("改判后主百分比 67%", afterFix.percent === 67, afterFix.percent + "%");
check("改判后在题格上留下痕迹", afterRecord.cells[1].edited === true, "没标 edited");
check("改判只动了那一题", afterRecord.cells[0].state === "right" && afterRecord.cells[1].state === "right",
  afterRecord.cells.map(function (c) { return c.state; }).join(","));

// 单空改判：多空题只改一个空 → 变成部分对
ocrStore.clearAll();
const multiSaved = ocrStore.addRecord(parse.parse(JSON.stringify({ questions: [
  { questionNo: "1", questionText: "He _____ and she _____.", type: "fill",
    blanks: [{ no: 1, student: "went", answer: "goes" }, { no: 2, student: "went", answer: "go" }],
    explanation: "e" }
] })));
const oneFixed = ocrStore.setBlankState(multiSaved.id, 1, 1, "right");
check("只改一个空 → 部分对", oneFixed.cells[0].state === "partial", oneFixed.cells[0].state);
check("只改一个空 → 2 空对 1 空", oneFixed.cells[0].hit === 1 && oneFixed.cells[0].total === 2,
  oneFixed.cells[0].hit + "/" + oneFixed.cells[0].total);

// 错题归集：认出原题的走原生错题本，这里不重复出现；课外题才进拍照错题
ocrStore.clearAll();
ocrStore.addRecord(parse.parse(JSON.stringify({ questions: [
  { questionNo: "1", questionText: bankQ.prompt, type: "fill",
    blanks: [{ no: 1, student: "a", answer: "a" }], explanation: "e" },
  { questionNo: "2", questionText: "课外题 _____ here.", type: "fill",
    blanks: [{ no: 1, student: "x", answer: "y" }], explanation: "e" }
] })));
const photoMistakes = ocrStore.mistakesOf();
check("拍照错题只收题库里没有的", photoMistakes.length === 1, photoMistakes.length);
check("拍照错题记的是课外那道", photoMistakes[0] && photoMistakes[0].no === 2,
  photoMistakes[0] && photoMistakes[0].no);

// 同题干拍两次只留一条
ocrStore.addRecord(parse.parse(JSON.stringify({ questions: [
  { questionNo: "1", questionText: "课外题 _____ here.", type: "fill",
    blanks: [{ no: 1, student: "x", answer: "y" }], explanation: "e" }
] })));
check("同题拍两次不重复计数", ocrStore.mistakesOf().length === 1, ocrStore.mistakesOf().length);

// 记录只留最近若干份，别把本地存储撑大
ocrStore.clearAll();
for (let i = 0; i < ocrStore.MAX_RECORDS + 4; i += 1) {
  ocrStore.addRecord(parse.parse(JSON.stringify({ questions: [
    { questionNo: "1", questionText: "题 " + i + " _____ x.", type: "fill",
      blanks: [{ no: 1, student: "a", answer: "b" }], explanation: "e" }
  ] })));
}
check("记录数量有上限", ocrStore.listRecords().length === ocrStore.MAX_RECORDS,
  ocrStore.listRecords().length + " / " + ocrStore.MAX_RECORDS);
check("留下的是最近的几份", ocrStore.listRecords()[0].cells[0].stem.indexOf("题 " +
  (ocrStore.MAX_RECORDS + 3) + " ") === 0, ocrStore.listRecords()[0].cells[0].stem);
ocrStore.clearAll();

/* ================= 十、通道（wx 桩） ================= */

console.log("\n— 通道 —");

const channel = require(path.join(root, "utils/ocr/channel.js"));

function stubWx(options) {
  const opt = options || {};
  global.wx = {
    getImageInfo: function (o) {
      if (opt.noImageInfo) { o.fail && o.fail(); return; }
      o.success && o.success({ width: 2000, height: 3000 });
    },
    compressImage: function (o) {
      if (opt.noCompress) { o.fail && o.fail(); return; }
      o.success && o.success({ tempFilePath: o.src + ".small.jpg" });
    },
    getFileInfo: function (o) {
      o.success && o.success({ size: 200000 });
    },
    cloud: {
      init: function () {},
      uploadFile: function (o) {
        if (opt.uploadFail) { o.fail && o.fail({ errMsg: "uploadFile:fail timeout" }); return; }
        o.success && o.success({ fileID: "cloud://env/" + o.cloudPath });
      },
      deleteFile: function () {},
      callFunction: function (o) {
        if (opt.callFail) { o.fail && o.fail({ errMsg: opt.callFail }); return; }
        o.success && o.success({ result: opt.call ? opt.call(o.data) : { ok: true, text: "" } });
      }
    }
  };
}

const goodReply = JSON.stringify({ recognitionStatus: "success", questions: [
  { questionNo: "1", questionText: "It _____ a cat.", type: "fill",
    blanks: [{ no: 1, student: "is", answer: "is" }], explanation: "单数用 is" },
  { questionNo: "2", questionText: "They _____ dogs.", type: "fill",
    blanks: [{ no: 1, student: "is", answer: "are" }], explanation: "复数用 are" }
] });

async function channelChecks() {
  // 没有 wx 时要说人话，而不是抛 TypeError
  delete global.wx;
  check("没有 wx 时通道不可用", channel.ready() === false, "居然说可用");
  try {
    await channel.scan(["/tmp/a.jpg"]);
    check("没有 wx 时 scan 应该拒绝", false, "居然跑通了");
  } catch (e) {
    check("没有 wx 时报的是可操作的话", /云开发|环境 ID/.test(e.message), e.message);
  }

  // 正常一页：能认出两题
  stubWx({ call: function () { return { ok: true, text: goodReply }; } });
  const okResult = await channel.scan(["/tmp/a.jpg"]);
  check("通道能认出一页的题", okResult.total === 2, okResult.total);
  check("通道结果里判分是对的", okResult.right === 1 && okResult.wrong === 1,
    okResult.right + " 对 / " + okResult.wrong + " 错");
  check("上层拿得到主百分比", okResult.percent === 50, okResult.percent);

  // 上传超时 → 说人话
  stubWx({ uploadFail: true });
  try {
    await channel.scan(["/tmp/a.jpg"]);
    check("上传失败应该拒绝", false, "居然跑通了");
  } catch (e) {
    check("上传超时说人话", /网络|超时/.test(e.message), e.message);
  }

  // 云函数没部署 → 指路
  stubWx({ callFail: "cloud.callFunction:fail FunctionName not found" });
  try {
    await channel.scan(["/tmp/a.jpg"]);
    check("云函数没部署应该拒绝", false, "居然跑通了");
  } catch (e) {
    check("云函数没部署时指路", /上传 solve|云函数/.test(e.message), e.message);
  }

  // 模型没按格式回话 → 会用 NUDGE 再问一次，第二次成功就算成功
  let attempts = 0;
  stubWx({
    call: function () {
      attempts += 1;
      if (attempts === 1) return { ok: true, text: "我看不清这张图" };
      return { ok: true, text: goodReply };
    }
  });
  const retried = await channel.scan(["/tmp/a.jpg"]);
  check("第一次没读懂会再问一次", attempts === 2 && retried.total === 2,
    attempts + " 次调用 / " + retried.total + " 题");

  // 模型说图看不清 → 直接把原因给用户，不重试
  let seeTimes = 0;
  stubWx({
    call: function () {
      seeTimes += 1;
      return { ok: true, text: JSON.stringify({
        recognitionStatus: "unreadable", imageQuality: "blurry",
        qualityReason: "整体失焦", questions: []
      }) };
    }
  });
  try {
    await channel.scan(["/tmp/a.jpg"]);
    check("看不清应该拒绝", false, "居然跑通了");
  } catch (e) {
    check("看不清时把原因说出来", /看不清/.test(e.message) && /失焦/.test(e.message), e.message);
    check("看不清时不做无用的重问", seeTimes === 1, seeTimes + " 次调用");
  }

  delete global.wx;
}

/* ================= 十一、结果页数据装配 ================= */

// scan 页只管流程和呈现，判分全在 parse.js。这里把页面实例跑一遍，
// 确认它从结果里取到的百分比 / 题格 / 状态色是对的 —— 页面里算错一次，
// 学生看到的就是错的分数，而单测跑不到 wxml，只能卡在这一层。

console.log("\n— 结果页 —");

let pageConfig = null;
global.Page = function (config) { pageConfig = config; };
delete global.wx;
require(path.join(root, "pages/scan/scan.js"));
global.Page = undefined;

function makePage() {
  const config = pageConfig;
  const page = Object.create(config);
  page.data = JSON.parse(JSON.stringify(config.data));
  page.setData = function (patch) {
    Object.keys(patch).forEach(function (key) { page.data[key] = patch[key]; });
  };
  return page;
}

const page = makePage();
const pageSource = parse.parse(JSON.stringify({ questions: [
  { questionNo: "1", questionText: "She _____ a teacher.", type: "fill",
    blanks: [{ no: 1, student: "is", answer: "is" }], explanation: "be 动词", point: "be 动词" },
  { questionNo: "2", questionText: "They _____ happy.", type: "fill",
    blanks: [{ no: 1, student: "is", answer: "are" }], explanation: "复数用 are" },
  { questionNo: "3", questionText: "He _____ and she _____.", type: "fill",
    blanks: [{ no: 1, student: "go", answer: "goes" }, { no: 2, student: "go", answer: "go" }],
    explanation: "三单" }
] }));

ocrStore.clearAll();
page.show(pageSource);

check("结果页进入 result 状态", page.data.phase === "result", page.data.phase);
check("结果页铺出了全部题格", page.data.cells.length === 3, page.data.cells.length);
check("结果页主百分比对", page.data.head.percent === 33, page.data.head.percent + "%");
check("结果页副行是空级", page.data.head.unitText === "按空算 2/4 空", page.data.head.unitText);
check("结果页三数行带上没看清/作废", page.data.head.countText.indexOf("共 3 题") === 0,
  page.data.head.countText);
check("题格带上了状态色", page.data.cells[0].stateCls === "ok" && page.data.cells[1].stateCls === "bad",
  page.data.cells.map(function (c) { return c.stateCls; }).join(","));
check("多空题显示了 n/m 空", page.data.cells[2].unitLabel === "1/2 空", page.data.cells[2].unitLabel);
check("做错的空显示了正确答案", page.data.cells[1].blanks[0].answer === "are",
  page.data.cells[1].blanks[0].answer);

// 点状态胶囊改判 → 百分比立刻变
const recordId = page.data.result.id;
page.onCycle({ currentTarget: { dataset: { no: 2, state: "wrong" } } });
check("整题改判：错 → 没看清，不算进分母", page.data.head.percent === 50, page.data.head.percent + "%");
page.onCycle({ currentTarget: { dataset: { no: 2, state: "pending" } } });
check("再点一下变对，百分比跟着变", page.data.head.percent === 67, page.data.head.percent + "%");
check("改判写回了存储", ocrStore.getRecord(recordId).cells[1].state === "right",
  ocrStore.getRecord(recordId).cells[1].state);

// 单空改判：多空题点具体那一空
const beforeBlank = page.data.head.percent;
page.onToggleBlank({ currentTarget: { dataset: { no: 3, blank: 1, cls: "bad" } } });
check("单独点一个空能改成对", page.data.cells[2].hit === 2,
  page.data.cells[2].hit + "/" + page.data.cells[2].total);
check("整题随之变全对", page.data.cells[2].state === "right", page.data.cells[2].state);
check("整题变对后百分比上升", page.data.head.percent === 100,
  beforeBlank + "% → " + page.data.head.percent + "%");

// 判断题：学生打的勾要显示成 ✓（不是原样的 √，也不能是「（没写）」）
const judgePage = makePage();
ocrStore.clearAll();
judgePage.show(parse.parse(JSON.stringify({ questions: [
  { questionNo: "1", questionText: "He is a teacher.", type: "judge",
    blanks: [{ no: 1, student: "√", answer: "" }], explanation: "e" },
  { questionNo: "2", questionText: "The news was very exciting.", type: "judge",
    blanks: [{ no: 1, student: "√", answer: "exciting" }], explanation: "e" }
] })));
check("结果页把学生打的勾显示成 ✓", judgePage.data.cells[0].blanks[0].student === "✓",
  judgePage.data.cells[0].blanks[0].student);
check("判对的判断题不显示正确答案", judgePage.data.cells[0].blanks[0].answer === "",
  judgePage.data.cells[0].blanks[0].answer);
check("打勾判错的题带出该改成的词", judgePage.data.cells[1].blanks[0].answer === "exciting",
  judgePage.data.cells[1].blanks[0].answer);

ocrStore.clearAll();

/* ================= 汇总 ================= */

function finish() {
  const failed = results.filter(function (item) { return !item.ok; });
  console.log("\n" + (failed.length ? "FAILED " + failed.length : "ALL PASS") + " / " + results.length);
  if (failed.length) {
    failed.forEach(function (item) { console.log("  - " + item.name + "：" + (item.detail || "")); });
  }
  process.exit(failed.length ? 1 : 0);
}

channelChecks().then(finish, function (err) {
  check("通道自测本身没崩", false, err && err.message);
  finish();
});
