// 拍照识题的提示词（唯一真相）。
//
// 云函数 solve 只负责把图送到模型、把模型原话带回来；怎么理解那段话全在这里。
// 所以要改识别规则、改字段，只改这个文件。
//
// 一条硬规矩：**让模型抄和算，不让它判**。
// 每道题的每个空都必须给出「学生写的原文」和「标准答案」，对错由 utils/ocr/answer.js
// 按等价规则算 —— 模型判对错会飘（同一个答案两次可能给出不同结论），
// 而判分是要写进错题本、要给学生看的，必须可复现、可解释、可测。
// 唯一的例外是句型转换、翻译这类自由题：字面比对认不出「换了说法但意思对」，
// 这时才用模型给的 state 兜底，并在数据里标出来源。

const repair = require("./jsonRepair");
const match = require("./match");

// 包裹标记：模型不一定会写，写了就按段切开（续写时能省一次解析）
const TAG_OPEN = repair.TAG_OPEN;

const PROMPT = [
  "你是小学英语老师，正在批改一张学生英语作业的照片。请完整分析这一张图片，并严格返回程序能解析的 JSON。",
  "",
  "识题要求：",
  "1. 识别这张图片里的全部题目，区分印刷题干和学生手写答案。不得漏题，也不要把一道题拆成多条。",
  "2. 每道题有几个空就写几条 blank，按卷面上从左到右的顺序编号；选择题算一个空。",
  "3. 题干照抄卷面原文，不要改写、不要精简、不要补全。卷面上的空位用五个下划线 _____ 表示，保留原来的位置。",
  "4. blank.answer 填你自己算出来的标准答案，只放要填进空里的词，不要放完整句子、不要放解题过程。",
  "5. blank.student 填学生写在这个空里的原文，一个字都不要改：学生写错、少写字母、大小写不对，都照原样抄。",
  "6. 学生没作答、字迹看不清、被涂改得认不出：student 填空字符串，不要猜、不要补。",
  "7. 卷面上的对勾、叉、红笔、老师打的分数或批注一律不作为判断依据，也不要参考它们。",
  "8. 选择题：student 和 answer 都只写选项字母（例如 B），不要写选项内容。",
  "9. 每题都要写 explanation，一句话讲清楚为什么这么填；确实认不出时写明原因（例如「该处字迹模糊」），禁止留空。",
  "10. 一道题带 (1)(2)(3) 等小问时合并成同一条，blanks 里按顺序列出所有空，不要拆成多条。",
  "11. 题目较多时也必须一次输出全部题目并保证 JSON 完整闭合。如果这张图题目确实太多、一次写不完，只返回前面若干道完整题目，把 recognitionStatus 设为 \"partial\"、在 qualityReason 写明「题目过多，本次仅返回前 N 题」；后面会再要一次剩余题目。绝对不要输出被截断、括号不闭合的 JSON。",
  "12. 先在心里推理，不要把推理过程、草稿 JSON 或半个 JSON 写进回答；回答只允许出现 JSON 本体，第一个字符是 {，最后一个字符是 }。",
  "13. 示例里【】中的文字只是字段说明，必须逐字替换成这张图片里的真实内容。凡是题干、答案、解析仍带着【】或写成「真实题干原文」「正确答案」这类占位文字的，都会被判为无效并要求重写。",
  "14. 题干里写了「如图 / 下图 / 看图」、或者不靠图就做不了的题：needFigure 填 true，并把那块图在这张照片里的位置写进 figureBox —— x、y、w、h 都是 0~1 之间的小数（x、y 是左上角，w、h 是宽高，都相对整张图片）。没有图、或者不靠图也能做：needFigure 填 false，四个值都填 0。看不清图在哪儿就不要瞎猜坐标，needFigure 填 true、figureBox 全填 0，程序会让用户自己框。",
  "",
  "图片可读性规则：",
  "1. 禁止猜测看不清的字母、单词、题干或学生答案。宁可报告无法识别，也不要编造题目和答案。",
  "2. 全图没有一道题能可靠识别时：recognitionStatus 返回 \"unreadable\"，questions 返回空数组，并在 qualityReason 说明模糊、反光、裁切、过暗或分辨率过低等原因。",
  "3. 只有部分题目能可靠识别时：recognitionStatus 返回 \"partial\"，questions 只放确认看清的题目，并在 qualityReason 说明遗漏的位置；不得补写模糊部分。",
  "4. 全部题目都能可靠识别时：recognitionStatus 返回 \"success\"。imageQuality 只能是 clear、blurry、glare、cropped、too_dark、too_small、unknown。",
  "",
  "知识点规则：",
  "1. point 是这道题考的知识点，每道题都必须写，一道都不能空着。",
  "2. 先在下面积累的知识点名单里找最贴近的一个：找到就原样照抄名单里的写法，offBook 填 false。",
  "3. 名单里没有对得上的内容时，不要硬套。point 照实写它真正考的知识点（简短准确），offBook 填 true。",
  "4. 看题目本身考什么来定知识点，不要看学生错在哪：同一道题不管做对做错，point 都一样。",
  "5. 不要写「粗心」「审题不认真」这类评语，那不是知识点。",
  "",
  "只返回一次完整且闭合的 JSON，不要添加 Markdown、代码围栏或任何说明，严格使用以下格式：",
  "{",
  '  "version": 1,',
  '  "recognitionStatus": "success",',
  '  "imageQuality": "clear",',
  '  "qualityReason": "",',
  '  "questions": [{',
  '    "questionNo": "1",',
  '    "questionText": "【第1题的真实题干原文，照抄卷面，不要改写】",',
  '    "type": "fill",',
  '    "blanks": [',
  '      { "no": 1, "student": "【这个空学生写的原文，没写就留空】", "answer": "【这个空应填的正确答案】", "state": "right" }',
  "    ],",
  '    "point": "【这道题考的知识点，从名单里挑】",',
  '    "offBook": false,',
  '    "explanation": "【一句话讲清楚为什么这么填】",',
  '    "mistakeReason": "【为什么错，一句话，答对留空】",',
  '    "needFigure": false,',
  '    "figureBox": { "x": 0, "y": 0, "w": 0, "h": 0 }',
  "  }]",
  "}",
  "",
  "字段说明（不写进 JSON）：",
  "· type 只能是 fill（填空）、choice（选择）、rewrite（句型转换）、translate（翻译）、correct（改错）、other。",
  "· blanks[].state 只对 rewrite / translate / correct 这类自由题有意义：字面不同但意思对的填 \"right\"，明显错的填 \"wrong\"，拿不准填 \"unsure\"。填空和选择题不用填，程序会自己比。"
].join("\n");

/**
 * 把 61 个语法节点按分类分组附在提示词后面。
 * 让模型从名单里挑词，判完就能直接对上教材，进度才加得到正确的知识点上。
 */
function buildPrompt() {
  const lines = match.nodePromptLines();
  if (!lines.length) return PROMPT;
  return (
    PROMPT +
    "\n\n这份名单是本小程序的全部语法知识点（按分类分组，先从这里挑，原样照抄）：\n" +
    lines.join("\n")
  );
}

// 上一轮没写完时，说清楚「别重头再来，接着往下写」，否则容易把前面的题又抄一遍
const CONTINUE_PROMPT = [
  "",
  "",
  "【继续】上一次你只返回了前面一部分题目，剩下的题还没输出。",
  "现在请只输出这张图片里还没写过的那些题目，格式与字段要求和上面完全一致（同样只输出 JSON 本体）。",
  "不要再重复已经给过的题目，也不要重新输出全部题目；如果已经没有剩余题目，就返回空数组 questions: [] 并把 recognitionStatus 设为 \"success\"。",
  "上面这些题目已经收到了，不要重复："
].join("\n");

/**
 * 只重认一道题：还是这张图，但只问第 N 题。
 * 用途是「第 3 题认错了 / 第 5 题没认出来」，没必要为了改一题把整页重跑一遍。
 */
function onePrompt(no, total) {
  return [
    "",
    "",
    "【只改这一道题】这次不要输出整张图的所有题目，只看第 " + no + " 题" +
      (total ? "（这张图一共 " + total + " 道题）" : "") + "。",
    "按上面的 JSON 格式返回 questions 数组，里面只放这 1 道题，questionNo 照原样写 \"" + no + "\"。",
    "题干、每个空的学生答案和标准答案、解析、错因、知识点都重新看一遍，别照抄上次的结论。",
    "万一这张图里找不到第 " + no + " 题，就只输出 {\"questions\":[]}，不要编一道出来。"
  ].join("\n");
}

module.exports = {
  TAG_OPEN: TAG_OPEN,
  PROMPT: PROMPT,
  buildPrompt: buildPrompt,
  CONTINUE_PROMPT: CONTINUE_PROMPT,
  onePrompt: onePrompt
};
