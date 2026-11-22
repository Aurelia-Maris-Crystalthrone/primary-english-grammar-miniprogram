// 云函数 solve：拍照识题在微信端的唯一通道。
//
// 只做搬运，不判题：
//   收 fileID + prompt → 下载图 → 转 base64 → 调视觉模型 → 把模型原文交回去
// 怎么解析、怎么判对错在 utils/ocr/parse.js 里，和小程序共用同一份。
//
// 为什么必须走云函数：小程序不能直接请求第三方域名（要配白名单），模型密钥也不能放前端。
//
// 部署时要改的只有云开发后台的环境变量（云函数 → 配置 → 环境变量）：
//   AI_API_KEY   模型密钥（必填，别写进代码）
//   AI_BASE_URL  默认 https://api.deepseek.com
//   AI_MODEL     默认 deepseek-flash（要能读图）
// 还要把「超时时间」从默认 3 秒改成 60 秒，不然识别必超时。
//
// 两个数和小程序端是对着调的，别单方面改：
//   max_tokens 8000 —— 20 道题的输出实测 5243 token，4000 会写到一半被截断；
//   长边 1280      —— 小程序端压到 1280 再上传，1600 在手机上多出一倍上传量、也慢。

const cloud = require("wx-server-sdk");
const https = require("https");
const { URL } = require("url");

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const API_KEY = process.env.AI_API_KEY || process.env.DEEPSEEK_API_KEY || "";
const BASE_URL = (
  process.env.AI_BASE_URL ||
  process.env.DEEPSEEK_BASE_URL ||
  "https://api.deepseek.com"
)
  .trim()
  .replace(/\/+$/, "");
const MODEL = process.env.AI_MODEL || process.env.DEEPSEEK_VISION_MODEL || "deepseek-flash";
const TIMEOUT = 55000; // 云函数最长 60 秒，留 5 秒余量

const API_URL = BASE_URL.endsWith("/v1")
  ? BASE_URL + "/chat/completions"
  : BASE_URL + "/v1/chat/completions";

const MAX_PROMPT = 8000;

function post(urlStr, headers, body, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const u = new URL(urlStr);
    const payload = JSON.stringify(body);
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method: "POST",
        headers: Object.assign(
          {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload)
          },
          headers
        ),
        timeout: timeoutMs
      },
      function (res) {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", function (chunk) {
          raw += chunk;
        });
        res.on("end", function () {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            if (res.statusCode === 401) {
              reject(new Error("密钥不对或已失效（401）"));
            } else if (res.statusCode === 402) {
              reject(new Error("账户余额不足（402），去后台充值"));
            } else if (res.statusCode === 429) {
              reject(new Error("调用太频繁（429），稍后再试"));
            } else {
              reject(new Error("模型接口返回 " + res.statusCode + "：" + raw.slice(0, 200)));
            }
            return;
          }
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(new Error("模型接口返回的不是 JSON：" + raw.slice(0, 200)));
          }
        });
      }
    );
    req.on("timeout", function () {
      req.destroy(new Error("模型 55 秒没回话，超时了"));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

// 401 可能是鉴权服务短时抖动，不是密钥坏了。401 不计费，重试一次没有成本，
// 但能把「让人跑去后台重新生成密钥」这种白折腾挡掉。
function isAuthError(e) {
  return !!e && /401/.test(String(e.message || ""));
}

async function postWithRetry(urlStr, headers, body, timeoutMs) {
  try {
    return await post(urlStr, headers, body, timeoutMs);
  } catch (e) {
    if (!isAuthError(e)) throw e;
    await new Promise(function (r) {
      setTimeout(r, 1200);
    });
    try {
      return await post(urlStr, headers, body, timeoutMs);
    } catch (e2) {
      if (isAuthError(e2)) {
        throw new Error(
          "密钥被拒（401）。如果这把密钥在后台确认没删，多半是接口一时抖动，过一会儿再试；" +
            "连着几次都这样，再去后台换一把"
        );
      }
      throw e2;
    }
  }
}

exports.main = async function (event) {
  const t0 = Date.now();
  const fileID = event && event.fileID;
  const prompt = (event && event.prompt) || "";

  if (!fileID) return { ok: false, code: "NO_FILE", message: "缺少图片" };
  if (!API_KEY) return { ok: false, code: "NO_KEY", message: "云函数还没配 AI_API_KEY" };
  if (!prompt || prompt.length > MAX_PROMPT) {
    return { ok: false, code: "BAD_PROMPT", message: "提示词长度不对" };
  }

  let buffer = null;
  try {
    const file = await cloud.downloadFile({ fileID: fileID });
    buffer = file.fileContent;
  } catch (e) {
    return { ok: false, code: "DOWNLOAD_FAIL", message: "图片下载失败：" + e.message };
  }
  if (!buffer || !buffer.length) {
    return { ok: false, code: "EMPTY_FILE", message: "图片是空的" };
  }

  const ext = String(fileID).split(".").pop().toLowerCase();
  const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";

  let reply = null;
  try {
    reply = await postWithRetry(
      API_URL,
      { Authorization: "Bearer " + API_KEY },
      {
        model: MODEL,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              {
                type: "image_url",
                image_url: {
                  url: "data:" + mime + ";base64," + buffer.toString("base64")
                }
              }
            ]
          }
        ],
        temperature: 0.1,
        max_tokens: 8000,
        // 关掉「先想一遍再回答」。这段推理用户看不到，却要占掉绝大部分等待时间：
        // 实测同一张 3 道题的照片，开着思考 13~16 秒（其中 2200~2700 token 是思考），
        // 关掉 3 秒，题干、答案、对错完全一致。这台云函数还有 60 秒超时，更需要快。
        thinking: { type: "disabled" },
        response_format: { type: "json_object" }
      },
      TIMEOUT
    );
  } catch (e) {
    return { ok: false, code: "MODEL_FAIL", message: e.message };
  }

  const choice = (reply && reply.choices && reply.choices[0]) || null;
  const text = choice && choice.message && choice.message.content;

  if (!text) return { ok: false, code: "EMPTY_REPLY", message: "模型没有回内容，再试一次" };

  // finish_reason 是 length 说明被 max_tokens 截断了。小程序那边的解析器能从
  // 半个 JSON 里抢救出已写完的题，再按「续写」把剩下的问回来，这里只把标记带回去。
  const finish = (choice && choice.finish_reason) || "";
  console.log(
    "[solve] %d ms, %d KB, tokens=%s, finish=%s",
    Date.now() - t0,
    Math.round(buffer.length / 1024),
    (reply.usage && reply.usage.total_tokens) || "?",
    finish || "-"
  );

  return {
    ok: true,
    text: String(text),
    model: MODEL,
    finish: finish,
    usage: reply.usage || null
  };
};
