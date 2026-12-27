// 另外两个工具（后台这一半，窗口里的按钮在 tools.js）。蒙泰批量排版工具由本地助手装和打开（local_helper/tools.ps1）；
// 本地助手没装时，把安装文件存到下载文件夹，要人双击。统计网页不用装，窗口里直接打开。
const LAYOUT_INSTALLER = "安装蒙泰批量排版.bat";
const LAYOUT_INSTALLER_URL = "https://raw.githubusercontent.com/MARKYangL/mengtai-batch-layout/main/" + encodeURIComponent(LAYOUT_INSTALLER);

async function saveLayoutInstaller() {
  let text = "";
  try { const r = await within(UPDATE_LIMITS.version, fetch(LAYOUT_INSTALLER_URL, { cache: "no-store" }), "下载安装文件"); if (r.ok) text = await r.text(); } catch (_) {}
  if (!text.startsWith("@echo off") || !text.includes("# ==== setup ====")) return { ok: false, message: "排版工具的安装文件没下载下来。看看网络，过一会儿再点一次。" };
  const r = await saveBat(LAYOUT_INSTALLER, text);
  return r.ok ? { ok: true, message: `双击下载文件夹里的「${LAYOUT_INSTALLER}」，Windows 问的话点「运行」，装好会自己打开。` } : { ok: false, message: r.waiting ? "浏览器还在等你确认要不要保留安装文件。" : "安装文件没存下来，再点一次。" };
}

let layoutOpening = null;       // 连点几下只做一次
async function openLayoutTool() {
  const r = await askUpdater({ type: "tool-open" }, 60000);
  if (r.status === "nohelper") return await saveLayoutInstaller();
  const ok = r.status === "installed" || r.status === "installing";
  return { ok, message: ok || r.status === "offline" ? r.text : "排版工具没打开。再点一次；还不行就点桌面上的「蒙泰批量排版」。" };
}
let layoutSeenAt = 0;           // 看到装好了，10 分钟内不再叫本地助手
async function layoutToolStatus() {
  if (Date.now() - layoutSeenAt < 600000) return { ok: true };
  const r = await askUpdater({ type: "tool-status" }, 30000);
  if (r.status !== "installed" && r.status !== "none") return { ok: false };
  if (r.status === "installed") layoutSeenAt = Date.now();
  await chrome.storage.local.set({ layoutTool: r.status === "installed" ? r.version || "?" : "" });
  return { ok: true };
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "layoutToolStatus") { layoutToolStatus().then(sendResponse, () => sendResponse({ ok: false })); return true; }
  if (message?.type !== "openLayoutTool") return false;
  layoutOpening = layoutOpening || openLayoutTool().finally(() => { layoutOpening = null; });
  layoutOpening.then(sendResponse, e => sendResponse({ ok: false, message: `排版工具没打开：${e.message}` }));
  return true;
});
