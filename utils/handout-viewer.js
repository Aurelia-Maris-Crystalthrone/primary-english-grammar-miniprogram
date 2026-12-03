// 讲义分包页面的公共逻辑：六个 viewer 页面只传自己的册 key（b1…b6）
const handout = require("./handout");
const dataset = require("./dataset");

function createPage(bookKey) {
  return {
    data: {
      title: "",
      bookName: "",
      total: 0,
      pages: [],
      zoom: false,
      zoomSrc: ""
    },

    onLoad(options) {
      const levelId = options && options.levelId ? decodeURIComponent(options.levelId) : "";
      const level = dataset.LEVEL_BY_ID[levelId];
      const entry = handout.forLevel(levelId);
      const book = handout.bookOf(bookKey) || {};
      const pages = entry && entry.book === bookKey ? handout.pagesOf(levelId) : [];

      this.levelId = levelId;
      this.setData({
        title: level ? level.name : "",
        bookName: book.name || "",
        total: pages.length,
        pages: pages,
        zoom: false,
        zoomSrc: ""
      });

      if (typeof wx !== "undefined" && wx.setNavigationBarTitle) {
        wx.setNavigationBarTitle({ title: level ? level.name + " · 讲义" : "讲义" });
      }
    },

    // 点图放大：用 movable-view 自己缩放，绕开部分机型 webp/previewImage 的问题
    onPreview(event) {
      const src = event && event.currentTarget && event.currentTarget.dataset
        ? event.currentTarget.dataset.src : "";
      if (!src) return;
      this.setData({ zoom: true, zoomSrc: src });
    },

    onCloseZoom() {
      this.setData({ zoom: false, zoomSrc: "" });
    },

    onImageError() {
      if (typeof wx !== "undefined" && wx.showToast) {
        wx.showToast({ title: "这一页讲义加载失败", icon: "none" });
      }
    },

    onBackToLevel() {
      if (!this.levelId) {
        wx.switchTab({ url: "/pages/map/map" });
        return;
      }
      wx.navigateBack({
        fail: function () {
          wx.redirectTo({ url: "/pages/level/level?id=" + encodeURIComponent(this.levelId) });
        }.bind(this)
      });
    },

    noop() {}
  };
}

module.exports = { createPage: createPage };
