const dataset = require("../../utils/dataset");
const account = require("../../utils/account");
const store = require("../../utils/store");
const cloud = require("../../utils/cloud");
const session = require("../../utils/session");
const leaderboard = require("../../utils/leaderboard");
const stageGuard = require("../../utils/stage-guard");

// 云端档案的昵称上限是 20（cloudfunctions/login 里 slice(0,20)）。
// 本机先按同一个上限截断，否则本机存 30 字、榜单显示 20 字，家长会以为没保存上。
const NAME_MAX = 20;

Page({
  data: {
    user: { id: "", name: "", avatar: "", avatarCloud: "", avatarSrc: "", emoji: account.DEFAULT_AVATAR },
    card: { points: 0, cleared: 0, mistakes: 0, answered: 0 },
    totalLevels: dataset.LEVELS.length,
    cloudEnabled: false,
    loggedIn: false,
    accountText: "本机模式",
    accountDesc: "还没开通云开发，学习记录只保存在这台手机",
    stageAvailable: true,
    stageLabel: "",
    // 空 / saving / cloud / pending / local，决定头像下面那行小字说什么
    avatarStatus: "",
    canChooseAvatar: true,
    needPrivacy: false
  },

  onShow() {
    if (!stageGuard.apply(this)) return;
    this.refresh();
    this.checkPrivacy();
  },

  refresh() {
    const user = account.current() || {};
    const card = store.scoreCard();
    const login = session.current();
    const logged = session.isValid(login);
    this.setData({
      user: {
        id: user.id || "",
        name: user.name || "",
        avatar: user.avatar || "",
        avatarCloud: user.avatarCloud || "",
        // 本机图优先（离线也能显示），没有就退回云端 fileID —— 换设备后只剩云端那份
        avatarSrc: user.avatar || user.avatarCloud || "",
        emoji: user.emoji || account.DEFAULT_AVATAR
      },
      card: card,
      cloudEnabled: cloud.enabled(),
      loggedIn: logged,
      canChooseAvatar: this.supportsChooseAvatar(),
      accountText: logged ? "微信登录 · 已同步" : (cloud.enabled() ? "正在登录…" : "本机模式"),
      accountDesc: logged
        ? "进度和这个微信号绑定，换设备用同一个微信也能找回"
        : "还没开通云开发，学习记录只保存在这台手机"
    });
  },

  // 老基础库没有 chooseAvatar，留着按钮就是个死按钮：直接降级成「点一下走相册」
  supportsChooseAvatar() {
    if (typeof wx === "undefined" || typeof wx.canIUse !== "function") return true;
    try {
      return Boolean(wx.canIUse("button.open-type.chooseAvatar"));
    } catch (e) {
      return true;
    }
  },

  onChooseAvatar(event) {
    this.applyAvatar(event && event.detail && event.detail.avatarUrl);
  },

  /**
   * 第二条通道。微信头像选择器在「隐私声明没勾」的环境里会被直接禁用，而且不报错，
   * 表现就是点了没反应 —— 这时只有相册这条路能走。
   * pages/scan 已经在用同一套相册能力（还处理过 errno 112），是验证过的通路。
   */
  onChooseFromAlbum() {
    if (typeof wx === "undefined" || typeof wx.chooseMedia !== "function") {
      this.toast("这个环境用不了相册，试试微信头像");
      return;
    }
    const self = this;
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album"],
      sizeType: ["compressed"],
      success: function (res) {
        const file = res && res.tempFiles && res.tempFiles[0];
        self.applyAvatar(file && file.tempFilePath);
      },
      fail: function (err) {
        const msg = String((err && err.errMsg) || "");
        // 用户自己取消不算失败，别弹提示打扰
        if (msg.indexOf("cancel") >= 0) return;
        if (msg.indexOf("112") >= 0 || msg.indexOf("privacy") >= 0) {
          self.setData({ needPrivacy: true });
          self.toast("还没同意隐私协议，先点上面的「去同意」");
          return;
        }
        self.toast("没能打开相册，检查微信的相册权限");
      }
    });
  },

  /**
   * 选完图统一走这里：先落本机（离线可用），再试着上云（决定能不能上榜）。
   * 上云失败绝不能影响本地保存 —— 孩子换个头像不该被网络卡住。
   */
  applyAvatar(tempPath) {
    const url = String(tempPath || "");
    if (!url) {
      this.toast("没拿到图片，再试一次");
      return;
    }
    const self = this;
    // saveFile 会「移动」临时文件，所以扩展名必须在保存前取好，上传也用 savedFilePath
    const ext = this.extOf(url);
    this.saveLocal(url, function (localPath, saved) {
      const prev = self.data.user.avatar;
      account.update({ avatar: localPath });
      self.refresh();
      self.toast(saved ? "头像已保存" : "头像只临时生效，重启可能丢失");
      if (saved) self.dropOld(prev, localPath);
      self.syncToCloud(localPath, ext);
    });
  },

  extOf(path) {
    const hit = String(path || "").match(/\.([a-z0-9]+)(?:\?|$)/i);
    return hit ? hit[1] : "jpg";
  },

  saveLocal(tempPath, done) {
    if (typeof wx === "undefined" || typeof wx.getFileSystemManager !== "function") {
      done(tempPath, false);
      return;
    }
    wx.getFileSystemManager().saveFile({
      tempFilePath: tempPath,
      success: function (res) { done(res.savedFilePath, true); },
      fail: function () { done(tempPath, false); }
    });
  },

  // 换头像不留垃圾：只删上一个落在用户目录里的文件，删失败也不影响换头像
  dropOld(prev, next) {
    if (!prev || prev === next) return;
    if (typeof wx === "undefined" || !wx.env || !wx.env.USER_DATA_PATH) return;
    if (String(prev).indexOf(wx.env.USER_DATA_PATH) !== 0) return;
    if (typeof wx.getFileSystemManager !== "function") return;
    wx.getFileSystemManager().unlink({ filePath: prev, fail: function () {} });
  },

  syncToCloud(localPath, ext) {
    const app = typeof getApp === "function" ? getApp() : null;
    if (!cloud.enabled() || !app || typeof app.syncAvatar !== "function") {
      this.setData({ avatarStatus: "local" });
      return;
    }
    const self = this;
    this.setData({ avatarStatus: "saving" });
    app.syncAvatar(localPath, ext).then(function (res) {
      if (!res || !res.fileID) {
        self.setData({ avatarStatus: "local" });
        return;
      }
      self.pushBoard(res.fileID);
    }).catch(function () {
      self.setData({ avatarStatus: "local" });
    });
  },

  // 上榜要立刻可见：等下一轮练习结算才更新，用户会认定「换了没用」
  pushBoard(fileID) {
    const points = store.scoreCard().points;
    if (!(points > 0)) {
      // 0 分不建空档；第一轮练习结算时 uploadScore 会自然带上 avatarUrl
      this.setData({ avatarStatus: "pending" });
      return;
    }
    const self = this;
    leaderboard.uploadScore(points, { avatarUrl: fileID }).then(function (res) {
      const ok = Boolean(res && res.ok);
      self.setData({ avatarStatus: ok ? "cloud" : "pending" });
      self.toast(ok ? "头像已上榜" : "头像已保存，稍后自动同步");
    }).catch(function () {
      self.setData({ avatarStatus: "pending" });
    });
  },

  onRetryAvatar() {
    const user = this.data.user;
    if (user.avatar) {
      this.syncToCloud(user.avatar, this.extOf(user.avatar));
      return;
    }
    if (user.avatarCloud) this.pushBoard(user.avatarCloud);
  },

  // 本机文件被系统清掉时 image 会报错：把死路径清掉，以后一律走云端那份
  onAvatarError() {
    const user = this.data.user;
    if (!user.avatar) return;
    account.update({ avatar: "" });
    this.refresh();
    if (!user.avatarCloud) this.toast("头像文件失效了，请重新选一张");
  },

  checkPrivacy() {
    if (typeof wx === "undefined" || typeof wx.getPrivacySetting !== "function") return;
    const self = this;
    wx.getPrivacySetting({
      success: function (res) {
        if (res && res.needAuthorization) self.setData({ needPrivacy: true });
      },
      fail: function () {}
    });
  },

  onAgreePrivacy() {
    this.setData({ needPrivacy: false });
  },

  onNameBlur(event) {
    const raw = String((event.detail && event.detail.value) || "").trim();
    // 清空就静默丢掉会让人一头雾水（输入框自己弹回旧值），所以明说一句
    if (!raw) {
      this.refresh();
      this.toast("昵称不能为空");
      return;
    }
    const cut = raw.length > NAME_MAX;
    const value = cut ? raw.slice(0, NAME_MAX) : raw;
    if (value === this.data.user.name) {
      if (cut) this.refresh();
      return;
    }

    account.update({ name: value });
    this.refresh();
    this.toast(cut ? "昵称最多 " + NAME_MAX + " 个字" : "已保存");

    const app = typeof getApp === "function" ? getApp() : null;
    if (app && typeof app.syncName === "function") {
      app.syncName(value).then(() => this.refresh()).catch(function () {});
    }
  },

  toast(title) {
    if (typeof wx === "undefined" || !wx.showToast) return;
    wx.showToast({ title: String(title || "").slice(0, 40), icon: "none" });
  },

  onRetryLogin() {
    const app = typeof getApp === "function" ? getApp() : null;
    if (!app || typeof app.silentLogin !== "function" || !cloud.enabled()) return;
    wx.showLoading({ title: "登录中", mask: true });
    const self = this;
    app.silentLogin().then(function () {
      wx.hideLoading();
      self.refresh();
    }).catch(function () {
      wx.hideLoading();
      wx.showToast({ title: "还是连不上云服务", icon: "none" });
    });
  },

  onBackToPrimary() {
    stageGuard.backToPrimary(this);
  },

  onGoRank() {
    wx.switchTab({ url: "/pages/rank/rank" });
  },

  onGoGrowth() {
    wx.navigateTo({ url: "/pages/growth/growth" });
  },

  onAboutData() {
    wx.showModal({
      title: "数据存在哪",
      content: "题库随小程序包一起下发，不联网也能刷。学习档案、错题本都存在这台手机上。开启云开发后会用微信登录（openid）建档，只上报积分事件参与全站排行榜：积分以服务端流水为准，不上传本地积分值，也不包含题目作答明细。",
      showCancel: false,
      confirmText: "知道了"
    });
  }
});
