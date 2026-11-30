// 微信云开发适配层（可选）
const config = require("./config");

let inited = false;

function hasApi() {
  return typeof wx !== "undefined" && wx && typeof wx.cloud === "object" && wx.cloud;
}

function enabled() {
  return Boolean(config.cloudEnv) && hasApi();
}

function init() {
  if (!enabled()) return false;
  if (inited) return true;
  try {
    wx.cloud.init({ env: config.cloudEnv, traceUser: true });
    inited = true;
    return true;
  } catch (error) {
    console.warn("[云开发] 初始化失败", error);
    return false;
  }
}

function call(name, data) {
  return new Promise(function (resolve, reject) {
    if (!init()) {
      reject(new Error("cloud-disabled"));
      return;
    }
    wx.cloud.callFunction({
      name: name,
      data: data || {},
      success: function (res) {
        resolve(res && res.result ? res.result : null);
      },
      fail: function (error) {
        reject(error);
      }
    });
  });
}

// 旧 rank 云函数（积分流水 / 榜单快照）的前端调用已全部移除

// 微信静默登录：云函数自带 OPENID，不需要任何授权弹窗
function wxLogin(nickName) {
  if (!init()) return Promise.reject(new Error("cloud-disabled"));
  return call("login", { action: "wx", nickName: nickName || "" });
}

function updateProfile(patch) {
  if (!init()) return Promise.reject(new Error("cloud-disabled"));
  const payload = Object.assign({ action: "profile" }, patch || {});
  return call("login", payload);
}

function loginPhone(code) {
  if (!init()) return Promise.reject(new Error("cloud-disabled"));
  return call("login", { action: "phone", code: code });
}

function ensureSession() {
  if (!init()) return Promise.reject(new Error("cloud-disabled"));
  return call("login", { action: "session" });
}

function logoutRemote() {
  if (!init()) return Promise.resolve(null);
  return Promise.resolve(null);
}

// 头像上云：chooseAvatar 给的是本机路径，云函数白名单只认 cloud:// 与 https://，
// 所以必须先传云存储换 fileID。
// 路径里用 openid 不用 account.id —— 后者恒为 u1，会让所有用户互相覆盖头像。
function uploadAvatar(filePath, ext) {
  if (!init()) return Promise.reject(new Error("cloud-disabled"));
  return ensureSession().then(function (result) {
    if (!result || !result.ok || !result.user || !result.user.openid) {
      throw new Error("no-openid");
    }
    const openid = result.user.openid;
    const safe = /^(jpe?g|png|webp)$/i.test(ext || "") ? String(ext).toLowerCase() : "jpg";
    // 带时间戳：image 组件按 fileID 缓存，覆盖同名文件容易还显示旧图
    const cloudPath = "avatars/" + openid + "-" + Date.now() + "." + safe;
    return new Promise(function (resolve, reject) {
      wx.cloud.uploadFile({
        cloudPath: cloudPath,
        filePath: filePath,
        success: function (res) {
          if (!res || !res.fileID) {
            reject(new Error("no-file-id"));
            return;
          }
          resolve({ fileID: res.fileID, openid: openid });
        },
        fail: reject
      });
    });
  });
}

module.exports = {
  enabled: enabled,
  init: init,
  wxLogin: wxLogin,
  updateProfile: updateProfile,
  loginPhone: loginPhone,
  ensureSession: ensureSession,
  logoutRemote: logoutRemote,
  uploadAvatar: uploadAvatar
};
