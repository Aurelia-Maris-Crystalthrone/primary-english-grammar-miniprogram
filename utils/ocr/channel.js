// 拍照识题的通道层：唯一碰 wx 的地方。
//
// 分工：这里只负责「把图压小 → 传上去 → 调云函数 → 拿回模型原话」，
// 怎么解析、怎么判对错在 utils/ocr/parse.js（纯函数，node 里能测）。
//
// 云函数 solve 是必须的：小程序不能直接请求第三方域名（要配白名单，且密钥不能放前端），
// 所以模型调用只能走云开发。
//
// 三处花时间的坑，都按参考包的处理来：
//   1. 压图不能拖住流程 —— 量宽高 3 秒、整段压图 8 秒，到点就拿手上的图走人；
//   2. 模型一次写不完几十道题 —— 允许它分段写，最多续两轮；
//   3. 续写、重问、多页叠起来能拖很久，每轮都在计费 —— 总预算 + 硬截止 + 调用次数三道闸。

const cloud = require("../cloud");
const ai = require("./prompt");
const parse = require("./parse");

const cfg = {
  FUNCTION: "solve",
  // 整张卷子给多少时间（含续写、重问、多页）
  BUDGET: 90000,
  // 剩余时间不到这个数就别再发起新一轮
  MIN_ROUND: 8000,
  // 硬性截止：到点中断已经发出去的那一轮
  HARD_STOP: 300000,
  // 一次批改最多问几次模型（单页最坏 4 次：首次 + 两轮续写 + 重问）
  MAX_CALLS: 12,
  // 单次请求超时，不能超过总预算
  TIMEOUT: 25000,
  // 长边压到多少再上传
  SIDE: 1280,
  MAX_UPLOAD: 1.5 * 1024 * 1024
};

const NUDGE =
  "\n\n【重来一次】上一次的输出不合格：没有按上面的 JSON 结构给出题目，或者把示例里的占位文字原样抄了回来。" +
  "请重新看这张图，按上面的 JSON 格式把图里每一道题都列出来，题干、每个空的学生答案和标准答案、解析都填真实内容，" +
  "第一个字符是 {，最后一个字符是 }，不要写任何解释；如果图里确实一道题都没有，就只输出 {\"questions\":[]}。";

const MAX_CONTINUE = 2;

function api() {
  return typeof wx === "undefined" ? null : wx;
}

// 通道就绪：云开发可用 + 环境 ID 配了
function ready() {
  return cloud.enabled();
}

function noChannelMessage() {
  return "这台手机还没接上云端识别。需要先在开发者工具里开通云开发，并在 utils/config.js 里填上环境 ID。";
}

/* ================= 一、压图 ================= */

function fileSize(path) {
  return new Promise(function (resolve) {
    const w = api();
    if (!w || typeof w.getFileInfo !== "function") {
      resolve(0);
      return;
    }
    try {
      w.getFileInfo({
        filePath: path,
        success: function (res) {
          resolve(Number(res && res.size) || 0);
        },
        fail: function () {
          resolve(0);
        }
      });
    } catch (e) {
      resolve(0);
    }
  });
}

/**
 * 压到长边 target 再上传。
 * 压图只是省流量省 token，压不动用原图也能认 —— 绝不该因为它让页面一直转圈，
 * 所以这里量宽高、整段压缩各有超时，到点就交手上最好的一张。
 */
function compress(filePath, longSide) {
  const target = Number(longSide) || cfg.SIDE;
  return new Promise(function (resolve) {
    const w = api();
    if (!w || typeof w.compressImage !== "function") {
      resolve(filePath);
      return;
    }

    let done = false;
    let stage = 0; // 0=还在量宽高，1=已经进压缩流程
    let best = filePath;
    let watch = null;

    function finish(path) {
      if (done) return;
      done = true;
      if (watch) clearTimeout(watch);
      resolve(path || best || filePath);
    }

    // 缩完还可能偏大（iOS 上 compressImage 有时不认 compressedWidth，原图原样返回），
    // 量一下体积，超了就再压一道质量
    function shrink(path) {
      best = path || best;
      fileSize(path)
        .then(function (size) {
          if (!size || size <= cfg.MAX_UPLOAD) {
            finish(path);
            return;
          }
          w.compressImage({
            src: path,
            quality: 55,
            success: function (res) {
              finish(res.tempFilePath || path);
            },
            fail: function () {
              finish(path);
            }
          });
        })
        .then(null, function () {
          finish(path);
        });
    }

    function qualityOnly() {
      if (stage) return;
      stage = 1;
      w.compressImage({
        src: filePath,
        quality: 72,
        success: function (res) {
          shrink(res.tempFilePath);
        },
        fail: function () {
          finish(filePath);
        }
      });
    }

    function afterInfo(info) {
      if (done || stage) return;
      stage = 1;
      const width = Number(info && info.width) || 0;
      const height = Number(info && info.height) || 0;
      const longest = Math.max(width, height);
      if (!longest || longest <= target) {
        stage = 0;
        qualityOnly();
        return;
      }
      const scale = target / longest;
      w.compressImage({
        src: filePath,
        quality: 85,
        compressedWidth: Math.max(1, Math.round(width * scale)),
        compressedHeight: Math.max(1, Math.round(height * scale)),
        success: function (res) {
          shrink(res.tempFilePath);
        },
        // 老基础库不认这两个参数，会走到这里：退回只压质量
        fail: function () {
          stage = 0;
          qualityOnly();
        }
      });
    }

    // 量宽高要成功、失败、超时三条路都通。
    // 以前这段写在 complete 里，可桌面运行时只回 success/fail、从不回 complete，
    // 于是整条识别卡在「量宽高」这一步 —— 这就是那个等 127 秒的真相。
    if (typeof w.getImageInfo === "function") {
      try {
        w.getImageInfo({
          src: filePath,
          success: function (res) {
            afterInfo(res);
          },
          fail: function () {
            afterInfo(null);
          },
          complete: function (res) {
            afterInfo(res && res.width ? res : null);
          }
        });
      } catch (e) {
        afterInfo(null);
      }
    } else {
      afterInfo(null);
    }

    // 两道保险：量宽高 3 秒、整段压图 8 秒
    setTimeout(function () {
      if (!stage && !done) afterInfo(null);
    }, 3000);
    watch = setTimeout(function () {
      finish(best);
    }, 8000);
  });
}

/* ================= 二、上传 ================= */

function uploadFile(path) {
  return new Promise(function (resolve, reject) {
    const w = api();
    if (!w || !w.cloud || typeof w.cloud.uploadFile !== "function") {
      reject(new Error(noChannelMessage()));
      return;
    }
    const ext = String(path || "").split(".").pop().toLowerCase();
    const safe = ["jpg", "jpeg", "png", "webp"].indexOf(ext) >= 0 ? ext : "jpg";
    const cloudPath = "ocr/" + Date.now() + "-" + Math.floor(Math.random() * 1e6) + "." + safe;
    try {
      w.cloud.uploadFile({
        cloudPath: cloudPath,
        filePath: path,
        success: function (res) {
          if (res && res.fileID) resolve(res.fileID);
          else reject(new Error("图没传上去，看看网络再试"));
        },
        fail: function (err) {
          const raw = String((err && (err.errMsg || err.message)) || "");
          if (raw.indexOf("timeout") >= 0) reject(new Error("图传上去超时了，看看网络再试"));
          else if (raw.indexOf("exceed") >= 0) reject(new Error("这张图太大了，换张清楚点的"));
          else reject(new Error("图没传上去，看看网络再试"));
        }
      });
    } catch (e) {
      reject(new Error("图没传上去，看看网络再试"));
    }
  });
}

// 云端这张图用完就删：每认一页传一张，不删的话免费 5G 迟早被自己撑满
function cleanup(fileID) {
  const w = api();
  if (!w || !w.cloud || typeof w.cloud.deleteFile !== "function") return;
  try {
    w.cloud.deleteFile({ fileList: [fileID], fail: function () {} });
  } catch (e) {
    // 删不掉不影响识别结果，只是多占点空间
  }
}

/* ================= 三、预算与硬停 ================= */

let hardTimer = null;
let hardStopped = false;
let calls = 0;
let deadline = 0;
let lastRaw = "";

function hardStopMessage() {
  const min = Math.max(1, Math.round(cfg.HARD_STOP / 60000));
  return "认了 " + min + " 分钟还没出结果，已经强行停下来了 —— 再等下去只会一直产生调用。" +
    "先把照片拍小一点、一页一页来，或者过一会儿再试。";
}

function callLimitMessage() {
  return "这次批改已经问了 " + cfg.MAX_CALLS + " 次模型还没问完，先停下来。一页一页来会稳一些。";
}

function countCall() {
  if (calls >= cfg.MAX_CALLS) return false;
  calls += 1;
  return true;
}

function armHardStop(ms, onFire) {
  disarmHardStop();
  hardStopped = false;
  hardTimer = setTimeout(function () {
    hardTimer = null;
    hardStopped = true;
    if (typeof onFire === "function") onFire();
  }, Math.max(1000, Number(ms) || cfg.HARD_STOP));
}

function disarmHardStop() {
  if (hardTimer) clearTimeout(hardTimer);
  hardTimer = null;
}

function leftTime() {
  if (!deadline) return cfg.BUDGET;
  return Math.max(0, deadline - Date.now());
}

function canAsk() {
  return !hardStopped && leftTime() >= cfg.MIN_ROUND && calls < cfg.MAX_CALLS;
}

function beginBudget() {
  deadline = Date.now() + cfg.BUDGET;
  calls = 0;
  hardStopped = false;
}

function endBudget() {
  deadline = 0;
}

/* ================= 四、问模型 ================= */

// 模型说「只返回了一部分」、或者 JSON 被截断时，接着往下要剩余题目。
// 这是最管用的一招：与其指望一次吐完几十道题，不如允许它分段写完。
function fillMore(ask, result, rounds) {
  if (!result || !result.needMore || rounds <= 0) return Promise.resolve(result);
  if (!canAsk()) {
    result.needMore = false;
    return Promise.resolve(result);
  }
  return ask(ai.CONTINUE_PROMPT).then(
    function (text) {
      const next = parse.parse(text);
      if (!next || !next.total) {
        result.needMore = false;
        return result;
      }
      return fillMore(ask, parse.join(result, next), rounds - 1);
    },
    function () {
      // 续写失败不算整张失败：手上这几道先给用户看
      result.needMore = false;
      return result;
    }
  );
}

function askOnce(ask) {
  return ask("").then(function (text) {
    const first = parse.parse(text);
    if (first && first.total && !first.template) {
      lastRaw = "";
      return fillMore(ask, first, MAX_CONTINUE);
    }
    // 图确实看不清：重问也没用，直接说清楚，别让人反复点重试
    if (first && first.unreadable) {
      lastRaw = String(text || "");
      throw new Error(first.qualityReason ? "这张图看不清：" + first.qualityReason : "这张图里看不出题目");
    }
    lastRaw = String(text || "");
    // 一句话都没读懂、或者压根没列出题：换个说法再要一次
    if (!canAsk()) throw new Error("等了太久没认出题，先自己标对错");
    return ask(NUDGE).then(function (text2) {
      const second = parse.parse(text2);
      lastRaw = String(text2 || "");
      if (second && second.total && !second.template) {
        lastRaw = "";
        return fillMore(ask, second, MAX_CONTINUE);
      }
      if (!second) throw new Error("模型没按格式回话");
      if (second.unreadable) {
        throw new Error(second.qualityReason ? "这张图看不清：" + second.qualityReason : "这张图里看不出题目");
      }
      throw new Error("这张图里没认出题");
    });
  });
}

// 调云函数。utils/cloud.js 里的 call 是内部函数没导出，这里自己包一层，
// 只复用它的 init()（它负责按 config.cloudEnv 做 wx.cloud.init）。
function callFunction(name, data) {
  return new Promise(function (resolve, reject) {
    const w = api();
    if (!cloud.init() || !w || !w.cloud || typeof w.cloud.callFunction !== "function") {
      reject(new Error("cloud-disabled"));
      return;
    }
    try {
      w.cloud.callFunction({
        name: name,
        data: data || {},
        success: function (res) {
          resolve(res && res.result ? res.result : null);
        },
        fail: function (err) {
          reject(err);
        }
      });
    } catch (e) {
      reject(e);
    }
  });
}

// 调云函数 solve。图只传一次，重问复用同一个 fileID
function solver(fileID) {
  return function ask(more) {
    if (hardStopped) return Promise.reject(new Error(hardStopMessage()));
    if (!countCall()) return Promise.reject(new Error(callLimitMessage()));
    return callFunction(cfg.FUNCTION, { fileID: fileID, prompt: ai.buildPrompt() + (more || "") }).then(
      function (payload) {
        if (!payload) throw new Error("识别没跑通，稍后再试");
        if (!payload.ok) throw new Error(payload.message || "识别失败");
        return payload.text || "";
      },
      function (err) {
        const raw = String((err && (err.errMsg || err.message)) || "");
        if (raw.indexOf("cloud-disabled") >= 0) throw new Error(noChannelMessage());
        if (raw.indexOf("timeout") >= 0) throw new Error("识别超时了：题多时先把一页拍少一点");
        if (raw.indexOf("FunctionName") >= 0 || raw.indexOf("not found") >= 0) {
          throw new Error("云函数还没传上去，先在开发者工具里右键上传 solve");
        }
        throw new Error("识别没跑通，稍后再试");
      }
    );
  };
}

/* ================= 五、对外入口 ================= */

/**
 * 认一张图。
 * onProgress({ phase, page, pages }) —— phase: compress / upload / ask / continue
 */
function page(filePath, index, pages, onProgress) {
  const report = function (phase) {
    if (typeof onProgress === "function") {
      onProgress({ phase: phase, page: (index || 0) + 1, pages: pages || 1 });
    }
  };

  if (!ready()) return Promise.reject(new Error(noChannelMessage()));

  report("compress");
  return compress(filePath, cfg.SIDE)
    .then(function (path) {
      report("upload");
      return uploadFile(path);
    })
    .then(function (fileID) {
      report("ask");
      const run = askOnce(solver(fileID));
      return run.then(
        function (result) {
          cleanup(fileID);
          return result;
        },
        function (err) {
          cleanup(fileID);
          throw err;
        }
      );
    });
}

/**
 * 认多张图（一页一张或多页整本）。
 * 单页失败不拖垮整次：已经认出来的先给，把没认出来的页码报回去。
 */
function scan(filePaths, onProgress) {
  const list = (Array.isArray(filePaths) ? filePaths : [filePaths]).filter(Boolean);
  if (!list.length) return Promise.reject(new Error("没有可识别的照片"));

  beginBudget();
  armHardStop(cfg.HARD_STOP, null);

  const results = [];
  const failed = [];

  function step(i) {
    if (i >= list.length) return Promise.resolve();
    if (!canAsk()) {
      failed.push(i);
      return step(i + 1);
    }
    return page(list[i], i, list.length, onProgress).then(
      function (result) {
        results.push(result);
        return step(i + 1);
      },
      function (err) {
        // 第一页就失败，说明不是「某一页拍糊了」，而是通道/权限问题，直接把原因抛出去
        if (!results.length && i === 0) throw err;
        failed.push(i);
        return step(i + 1);
      }
    );
  }

  return step(0)
    .then(function () {
      if (!results.length) throw new Error("这些照片都没认出来，重拍一张清楚点的试试");
      const merged = parse.merge(results);
      merged.failedPages = failed;
      return merged;
    })
    .then(
      function (result) {
        disarmHardStop();
        endBudget();
        return result;
      },
      function (err) {
        disarmHardStop();
        endBudget();
        throw err;
      }
    );
}

/**
 * 只重认一道题：还是那张图，但只问第 N 题。
 * 用途是「第 3 题认错了 / 第 5 题没认出来」，没必要为了改一题把整页重跑一遍。
 */
function scanOne(filePath, no, total) {
  if (!ready()) return Promise.reject(new Error(noChannelMessage()));
  beginBudget();
  armHardStop(Math.min(cfg.HARD_STOP, 90000), null);

  const extra = ai.onePrompt(no, total);
  let uploaded = "";

  return compress(filePath, cfg.SIDE)
    .then(function (path) {
      return uploadFile(path);
    })
    .then(function (fileID) {
      uploaded = fileID;
      return solver(fileID)(extra);
    })
    .then(function (text) {
      const result = parse.parse(text);
      if (!result || !result.total) throw new Error("这一道题没认出来，可以自己标对错");
      return result;
    })
    .then(
      function (result) {
        if (uploaded) cleanup(uploaded);
        disarmHardStop();
        endBudget();
        return result;
      },
      function (err) {
        if (uploaded) cleanup(uploaded);
        disarmHardStop();
        endBudget();
        throw err;
      }
    );
}

module.exports = {
  cfg: cfg,
  ready: ready,
  noChannelMessage: noChannelMessage,
  compress: compress,
  uploadFile: uploadFile,
  page: page,
  scan: scan,
  scanOne: scanOne,
  // 排错用：最近一次模型原话，只留本机
  lastRaw: function () {
    return lastRaw;
  }
};
