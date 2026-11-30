// 拍照错题：认不出是题库原题的那些错题。
//
// 认出原题的错题已经写进原生错题本（utils/store.js 的 addMistake），
// 在那里能重做、能练同类题。这里只放题库里没有的题 —— 它们没有 id 可挂，
// 所以只能做「回看 + 订正」：看题干、看自己写的、看正确答案、看完移出。

const ocrStore = require("../../utils/ocr/store");
const score = require("../../utils/ocr/score");
const answer = require("../../utils/ocr/answer");

Page({
  data: {
    total: 0,
    items: [],
    matched: 0
  },

  onShow() {
    this.refresh();
  },

  refresh() {
    const self = this;
    const list = ocrStore.mistakesOf();
    const records = ocrStore.listRecords();
    let matched = 0;
    records.forEach(function (record) {
      (record.cells || []).forEach(function (cell) {
        if (cell && cell.questionId && score.isWrongish(cell)) matched += 1;
      });
    });

    this.setData({
      total: list.length,
      matched: matched,
      items: list.map(function (cell) {
        return {
          key: cell.recordId + "-" + cell.no,
          no: cell.no,
          recordId: cell.recordId,
          stem: cell.stem,
          point: cell.point || "",
          stateLabel: cell.state === "partial" ? "部分对" : "错",
          stateCls: cell.state === "partial" ? "half" : "bad",
          at: self.stampOf(cell.at),
          unitLabel: (cell.total || 0) > 1 ? (cell.hit || 0) + "/" + cell.total + " 空" : "",
          blanks: (cell.blanks || []).map(function (blank) {
            return {
              no: blank.no,
              student: blank.student
                ? (answer.isTick(blank.student) ? "✓" : blank.student)
                : "（没写）",
              answer: blank.answer || "",
              ok: blank.ok === true
            };
          }),
          reason: cell.mistakeReason || ""
        };
      })
    });
  },

  stampOf(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    return (date.getMonth() + 1) + "月" + date.getDate() + "日";
  },

  // 订正完就移出：这一题算过了，别再占着列表
  onDone(e) {
    const recordId = String(e.currentTarget.dataset.record || "");
    const no = Number(e.currentTarget.dataset.no);
    const self = this;
    wx.showModal({
      title: "订正好了？",
      content: "这一题会从拍照错题里移出。",
      confirmText: "移出",
      success(res) {
        if (!res.confirm) return;
        ocrStore.setCellState(recordId, no, "right");
        self.refresh();
        wx.showToast({ title: "已移出", icon: "none" });
      }
    });
  },

  onOpenMistakes() {
    wx.switchTab({ url: "/pages/mistakes/mistakes" });
  },

  onOpenScan() {
    wx.navigateTo({ url: "/pages/scan/scan" });
  }
});
