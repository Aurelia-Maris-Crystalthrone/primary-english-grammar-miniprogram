// 拍照批改页
//
// 三个状态：pick（选图）→ scanning（识别中）→ result（结果）。
// 判分不在这里做，全部来自 utils/ocr/parse.js；这里只管流程和呈现。

const dataset = require("../../utils/dataset");
const store = require("../../utils/store");
const channel = require("../../utils/ocr/channel");
const ocrStore = require("../../utils/ocr/store");
const score = require("../../utils/ocr/score");
const answer = require("../../utils/ocr/answer");

const STATE_VIEW = {
  right: { label: "对", cls: "ok" },
  partial: { label: "部分对", cls: "half" },
  wrong: { label: "错", cls: "bad" },
  pending: { label: "没看清", cls: "skip" },
  void: { label: "已作废", cls: "skip" }
};

const PHASE_TEXT = {
  compress: "正在处理照片",
  upload: "正在上传",
  ask: "正在认题",
  continue: "题目较多，接着认"
};

// 整题只在三个状态之间循环。
// 「部分对」不在里面：它是由每个空的对错推导出来的，不能整题直接设成它 ——
// 想表达部分对，就单独点那一个空。
const CYCLE = ["right", "wrong", "pending"];

Page({
  data: {
    phase: "pick",
    ready: true,
    phaseText: "正在认题",
    progress: "",
    error: "",
    result: null,
    cells: [],
    head: {
      percent: 0,
      unitText: "",
      countText: "",
      tone: "gray",
      label: ""
    },
    lastAt: "",
    hasRecord: false
  },

  onLoad() {
    this.setData({ ready: channel.ready() });
    const records = ocrStore.listRecords();
    if (records.length) {
      this.setData({ lastAt: this.stampOf(records[0].at), hasRecord: true });
    }
  },

  stampOf(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    const pad = function (n) { return n < 10 ? "0" + n : "" + n; };
    return (date.getMonth() + 1) + "月" + date.getDate() + "日 " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  },

  /* ---------- 选图 ---------- */

  onPick() {
    if (!this.data.ready) {
      this.toast(channel.noChannelMessage());
      return;
    }
    const self = this;

    if (typeof wx.chooseMedia === "function") {
      wx.chooseMedia({
        count: 1,
        mediaType: ["image"],
        sourceType: ["camera", "album"],
        sizeType: ["compressed"],
        camera: "back",
        success(res) {
          const file = (res.tempFiles || [])[0];
          if (file && file.tempFilePath) self.start([file.tempFilePath]);
        },
        fail(err) {
          self.pickFailed(err);
        }
      });
      return;
    }

    wx.chooseImage({
      count: 1,
      sizeType: ["compressed"],
      sourceType: ["camera", "album"],
      success(res) {
        const list = res.tempFilePaths || [];
        if (list.length) self.start(list);
      },
      fail(err) {
        self.pickFailed(err);
      }
    });
  },

  pickFailed(err) {
    const raw = String((err && (err.errMsg || err.message)) || "");
    if (raw.indexOf("cancel") >= 0) return;
    // 112 = 用户没同意隐私协议（相机 / 相册没在小程序后台声明）
    if (raw.indexOf("112") >= 0 || raw.indexOf("privacy") >= 0) {
      this.toast("还没同意隐私协议，去「我的 → 设置」里打开相机和相册权限");
      return;
    }
    this.toast("没能打开相机，换相册里的照片试试");
  },

  /* ---------- 识别 ---------- */

  start(paths) {
    const self = this;
    // 单题重认要回到这张原图，先把路径留住（临时路径本次会话内有效）
    this.lastPath = paths && paths[0] ? paths[0] : "";
    this.setData({ phase: "scanning", phaseText: PHASE_TEXT.ask, progress: "", error: "" });

    channel
      .scan(paths, function (info) {
        self.setData({
          phaseText: PHASE_TEXT[info.phase] || "正在认题",
          progress: info.pages > 1 ? info.page + " / " + info.pages + " 张" : ""
        });
      })
      .then(function (result) {
        self.show(result);
      })
      .catch(function (err) {
        self.setData({
          phase: "pick",
          error: (err && err.message) || "识别没跑通，稍后再试"
        });
      });
  },

  show(result) {
    const record = ocrStore.addRecord(result);
    this.paint(record);
    this.archive(record);
    this.setData({ phase: "result", hasRecord: true, lastAt: this.stampOf(record.at), error: "" });
  },

  // 把记录铺到页面上：所有百分比都从 cells 现算，人工改判后要立刻跟着变
  paint(record) {
    this.record = record;
    const counted = ocrStore.recount(record.cells);
    const head = {
      percent: counted.percent,
      unitText: score.unitText(counted),
      countText: score.countText(counted),
      tone: counted.level.tone,
      label: counted.level.label
    };

    this.setData({
      result: {
        id: record.id,
        judged: counted.judged,
        total: counted.total,
        right: counted.right,
        partial: counted.partial,
        wrong: counted.wrong,
        pending: counted.pending,
        qualityReason: record.qualityReason || ""
      },
      head: head,
      cells: (record.cells || []).map(function (cell) { return viewOf(cell); })
    });
  },

  // 认出原题又做错的，直接写进原生错题本：刷题错题和拍照错题最后汇总在一处
  archive(record) {
    if (record.archived) return;
    const book = store.getMistakes();
    let archived = 0;

    (record.cells || []).forEach(function (cell) {
      if (!cell.questionId || !score.isWrongish(cell)) return;
      if (book.entries[cell.questionId]) return; // 已经在错题本里，别重复加次数
      const question = dataset.getQuestion(cell.questionId);
      if (!question) return;
      store.addMistake(question, cell.studentText || "", "ocr");
      archived += 1;
    });

    ocrStore.updateRecord(record.id, { archived: true, archivedCount: archived });
  },

  /* ---------- 结果页操作 ---------- */

  // 点状态胶囊：对 → 错 → 没看清 → 对
  // 「部分对」不在循环里：它是每个空推导出来的，要让某题变成部分对，去点具体的那一个空
  onCycle(e) {
    const no = Number(e.currentTarget.dataset.no);
    const state = String(e.currentTarget.dataset.state || "");
    const next = CYCLE[(CYCLE.indexOf(state) + 1) % CYCLE.length];
    this.judge(no, next);
  },

  judge(no, state) {
    const result = this.data.result;
    if (!result) return;
    const record = ocrStore.setCellState(result.id, no, state);
    if (!record) return;
    this.paint(record);
    if (state === "right" || state === "pending") {
      this.toast("已按你的判定重算");
    }
  },

  // 单独改一个空：多空题的正确用法就是点具体那一空，而不是整题改判
  onToggleBlank(e) {
    const no = Number(e.currentTarget.dataset.no);
    const blankNo = Number(e.currentTarget.dataset.blank);
    const cls = String(e.currentTarget.dataset.cls || "");
    // 点一个空时，用户最常想说的是「这空其实对」：所以错 → 对只要一下。
    // 「没看清」是程序判出来的结果，用户点它通常也是想改成对。
    const next = cls === "ok" ? "wrong" : "right";
    const result = this.data.result;
    if (!result) return;
    const record = ocrStore.setBlankState(result.id, no, blankNo, next);
    if (!record) return;
    this.paint(record);
  },

  // 只重认这一道：整页重跑太贵，改一道题不该等一次全量识别
  onRetryOne(e) {
    const no = Number(e.currentTarget.dataset.no);
    const result = this.data.result;
    if (!result || !this.lastPath) {
      this.toast("这张照片没留在本地了，重新拍一张吧");
      return;
    }
    const self = this;
    this.setData({ phase: "scanning", phaseText: "正在重认第 " + no + " 题", progress: "" });

    channel
      .scanOne(this.lastPath, no, result.total)
      .then(function (fresh) {
        const cell = (fresh.cells || [])[0];
        if (!cell) throw new Error("这一道没认出来");
        const base = self.record && self.record.cells ? self.record.cells : [];
        const record = ocrStore.updateRecord(result.id, {
          cells: base.map(function (item) {
            return item.no === no ? Object.assign({}, cell, { no: no }) : item;
          })
        });
        self.paint(record || result);
        self.setData({ phase: "result" });
      })
      .catch(function (err) {
        self.setData({ phase: "result" });
        self.toast((err && err.message) || "这一道没认出来，可以自己点一下改判");
      });
  },

  onRescan() {
    this.setData({ phase: "pick", result: null, cells: [], error: "" });
  },

  onOpenMistakes() {
    wx.switchTab({ url: "/pages/mistakes/mistakes" });
  },

  onOpenOcrMistakes() {
    wx.navigateTo({ url: "/pages/ocr-mistakes/ocr-mistakes" });
  },

  toast(title) {
    if (typeof wx !== "undefined" && wx.showToast) {
      wx.showToast({ title: String(title || "").slice(0, 40), icon: "none" });
    }
  }
});

/* ---------- 视图映射 ---------- */

function viewOf(cell) {
  const view = STATE_VIEW[cell.state] || STATE_VIEW.pending;
  const blanks = (cell.blanks || [])
    .filter(function (blank) { return blank && (blank.student || blank.answer); })
    .map(function (blank) {
      return {
        no: blank.no,
        // 判断题学生是打勾作答的，√ 直接显示成 ✓ 更像卷面，也不至于被当成乱码
        student: blank.student
          ? (answer.isTick(blank.student) ? "✓" : blank.student)
          : "（没写）",
        answer: blank.answer || "",
        cls: blank.ok === true ? "ok" : (blank.ok === false ? "bad" : "skip"),
        // 只差一个易混字符：多半是手写认错了，提示用户看一眼，别直接记成错题
        doubt: blank.doubt === true,
        byModel: blank.via === "model",
        edited: blank.edited === true
      };
    });

  return {
    no: cell.no,
    stem: cell.stem,
    state: cell.state,
    stateLabel: view.label,
    stateCls: view.cls,
    point: cell.point || "",
    offBook: cell.offBook === true,
    blanks: blanks,
    hit: cell.hit || 0,
    total: cell.total || 0,
    // 多空题要让人一眼看出错在哪一空
    unitLabel: (cell.total || 0) > 1 ? (cell.hit || 0) + "/" + cell.total + " 空" : "",
    edited: cell.edited === true,
    matched: Boolean(cell.questionId),
    reason: cell.mistakeReason || ""
  };
}
