// 模型回话的 JSON 修复工具（照搬「伴随数学」网页版跑了很久的那套，逻辑未改）。
//
// 模型回的话有三种常见毛病：字符串里夹真换行、对象末尾多逗号、题目多到写不完被截断。
// 这三种都会让 JSON.parse 直接失败。这里的顺序是：先轻度修复 → 失败就抢救已闭合的题目 →
// 还不够就靠「续写」把剩下的问回来。三个函数各管一步。
//
// 与数学版唯一的差别：占位符清单换成了语法提示词里的说法。

/** 把 JSON 字符串字面量内部的真实控制字符换成合法转义（只在字符串内生效）。 */
function escapeControlCharactersInsideStrings(raw) {
  const source = String(raw === undefined || raw === null ? "" : raw);
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (!inString) {
      out += character;
      if (character === '"') inString = true;
      continue;
    }
    if (escaped) {
      out += character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      out += character;
      escaped = true;
      continue;
    }
    if (character === '"') {
      out += character;
      inString = false;
      continue;
    }
    if (character === "\n") {
      out += "\\n";
      continue;
    }
    if (character === "\r") {
      out += "\\r";
      continue;
    }
    if (character === "\t") {
      out += "\\t";
      continue;
    }
    if (character < " ") {
      out += " ";
      continue;
    }
    out += character;
  }
  return out;
}

/** 删掉 } 或 ] 之前多出来的逗号（字符串内部的逗号不受影响）。 */
function stripTrailingCommas(raw) {
  const source = String(raw === undefined || raw === null ? "" : raw);
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (inString) {
      out += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      out += character;
      continue;
    }
    if (character === ",") {
      let next = index + 1;
      while (next < source.length && /\s/.test(source[next])) next += 1;
      if (source[next] === "}" || source[next] === "]") continue;
    }
    out += character;
  }
  return out;
}

/** 轻度修复：剥掉 Markdown 围栏、取第一个 { 到最后一个 }，再去掉控制字符与尾逗号。 */
function repairJsonText(raw) {
  const source = escapeControlCharactersInsideStrings(String(raw === undefined || raw === null ? "" : raw));
  const trimmed = source
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  const body = start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
  return stripTrailingCommas(body);
}

/**
 * 截断抢救：扫括号栈，找到最后一个「完整闭合的题目对象」，截到这里再补上 ]}。
 * 返回 { payload, questions } 或 null（无法抢救时）。
 */
function salvageTruncatedJson(raw) {
  const source = escapeControlCharactersInsideStrings(String(raw === undefined || raw === null ? "" : raw));
  const start = source.indexOf("{");
  if (start < 0) return null;
  const text = stripTrailingCommas(source.slice(start));
  const stack = [];
  let inString = false;
  let escaped = false;
  let lastQuestionEnd = -1;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      continue;
    }
    if (character === "{" || character === "[") {
      stack.push(character);
      continue;
    }
    if (character !== "}" && character !== "]") continue;
    if (!stack.length) continue;
    const opened = stack.pop();
    const depth = stack.length + 1;
    // 根对象 depth=1，questions 数组 depth=2，数组里的题目对象 depth=3
    if (character === "}" && opened === "{" && depth === 3) lastQuestionEnd = index;
  }
  if (lastQuestionEnd < 0) return null;
  const head = text.slice(0, lastQuestionEnd + 1);
  const suffixes = ["]}", "]}\n"];
  for (let i = 0; i < suffixes.length; i += 1) {
    try {
      const payload = JSON.parse(head + suffixes[i]);
      if (!payload || typeof payload !== "object") continue;
      const questions = Array.isArray(payload.questions) ? payload.questions : [];
      if (!questions.length) continue;
      return { payload: payload, questions: questions };
    } catch (e) {
      // 换一种补齐方式继续试
    }
  }
  return null;
}

// 包裹标记。提示词不要求模型写它，但旧版提示词会写，留着兼容。
const TAG_OPEN = "<OCR_JSON>";
const TAG_OPEN_LEGACY = "<ZHIJI_JSON>";

/**
 * 按标记把整页文本切成「一段段单轮回答」。
 * 续写时同一段文本里可能同时有上一轮没写完的和这一轮新的，先分段再各自解析。
 */
function splitJsonRegions(text) {
  const source = String(text === undefined || text === null ? "" : text).replace(/[\u200B-\u200D\uFEFF]/g, "");
  let tag = TAG_OPEN;
  let index = source.indexOf(tag);
  if (index < 0) {
    tag = TAG_OPEN_LEGACY;
    index = source.indexOf(tag);
  }
  if (index < 0) return [source];
  const regions = [];
  while (index >= 0) {
    const bodyStart = index + tag.length;
    const next = source.indexOf(tag, bodyStart);
    regions.push(source.slice(bodyStart, next >= 0 ? next : source.length));
    index = next;
  }
  return regions;
}

/** 一道题的指纹：优先用题干，退而求其次用题号+答案，用于跨轮去重。 */
function questionFingerprint(question) {
  const text = String(
    (question && (question.questionText || question.question_text || question.stem)) || ""
  )
    .replace(/[\s_]+/g, "")
    .trim();
  if (text) return "t:" + text.slice(0, 80);
  const no = String((question && (question.questionNo || question.no)) || "").replace(/\s+/g, "");
  const answer = String((question && (question.standardAnswer || question.answer)) || "")
    .replace(/\s+/g, "")
    .slice(0, 32);
  return "n:" + no + "|" + answer;
}

function answerTextOf(question) {
  const blanks = (question && question.blanks) || [];
  const fromBlanks = (Array.isArray(blanks) ? blanks : [])
    .map(function (blank) { return String((blank && blank.answer) || "").trim(); })
    .filter(Boolean)
    .join(" / ");
  return fromBlanks || String((question && (question.standardAnswer || question.answer)) || "").trim();
}

/** 题干非空、且至少有一个空有标准答案，才算「可用」。 */
function usableQuestions(questions) {
  return (Array.isArray(questions) ? questions : []).filter(function (question) {
    return (
      String((question && (question.questionText || question.question_text)) || "").trim() &&
      Boolean(answerTextOf(question))
    );
  });
}

/**
 * 提示词示例里的占位文字。模型偶尔会把示例骨架原样抄回来：题干是「真实题干原文」、
 * 答案是「正确答案」，各字段都非空，于是骗过「字段非空」的校验。
 */
const TEMPLATE_PLACEHOLDER_TEXTS = [
  "完整题目",
  "学生答案",
  "最终标准答案",
  "简明解题过程",
  "错误原因，正确时为空",
  "此处换成图片里第1题的真实题干原文，本示例文字不是答案",
  "图片中学生手写的作答原文，没有作答就留空",
  "本题算出来的最终答案",
  "本题的简明解题过程",
  "答错原因，答对留空",
  "这道题考的知识点",
  "学生的答案",
  // 语法版提示词里的说法
  "第1题的真实题干原文，照抄卷面，不要改写",
  "这个空学生写的原文，没写就留空",
  "这个空应填的正确答案",
  "为什么错，一句话，答对留空",
  "这道题考的知识点，从名单里挑"
];

function normalizePlaceholder(value) {
  return String(value === undefined || value === null ? "" : value)
    .replace(/[【】\[\]（）()\s]/g, "")
    .trim();
}

const PLACEHOLDER_SET = {};
TEMPLATE_PLACEHOLDER_TEXTS.forEach(function (text) {
  PLACEHOLDER_SET[normalizePlaceholder(text)] = true;
});

/** 判断一份回答是不是「只把提示词示例抄了回来」。必须所有题目都像占位文字才算。 */
function looksLikePromptTemplate(payload) {
  const questions = Array.isArray(payload && payload.questions) ? payload.questions : [];
  if (!questions.length) return false;
  return questions.every(function (question) {
    const values = [
      question && (question.questionText || question.question_text),
      question && (question.studentAnswer || question.student_answer),
      question && question.analysis,
      question && question.explanation
    ]
      .map(normalizePlaceholder)
      .filter(Boolean);

    const blanks = Array.isArray(question && question.blanks) ? question.blanks : [];
    blanks.forEach(function (blank) {
      values.push(normalizePlaceholder(blank && blank.student));
      values.push(normalizePlaceholder(blank && blank.answer));
    });

    return values.length > 0 && values.some(function (value) {
      return PLACEHOLDER_SET[value] === true;
    });
  });
}

/** 把 incoming 里尚未出现过的题目并入 target，返回新增条数（续写合并用）。 */
function mergeQuestionSets(target, incoming) {
  const list = Array.isArray(target) ? target : [];
  const seen = {};
  list.forEach(function (question) {
    seen[questionFingerprint(question)] = true;
  });
  let added = 0;
  usableQuestions(incoming).forEach(function (question) {
    const key = questionFingerprint(question);
    if (!key || seen[key]) return;
    seen[key] = true;
    list.push(question);
    added += 1;
  });
  return added;
}

module.exports = {
  TAG_OPEN: TAG_OPEN,
  escapeControlCharactersInsideStrings: escapeControlCharactersInsideStrings,
  stripTrailingCommas: stripTrailingCommas,
  repairJsonText: repairJsonText,
  salvageTruncatedJson: salvageTruncatedJson,
  splitJsonRegions: splitJsonRegions,
  questionFingerprint: questionFingerprint,
  answerTextOf: answerTextOf,
  usableQuestions: usableQuestions,
  looksLikePromptTemplate: looksLikePromptTemplate,
  mergeQuestionSets: mergeQuestionSets,
  TEMPLATE_PLACEHOLDER_TEXTS: TEMPLATE_PLACEHOLDER_TEXTS
};
