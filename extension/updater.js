// 自动更新：每小时让本地助手看一次 GitHub 上有没有新版（local_helper/update.ps1）。
// 有新版：本地助手先下载、检查好；等插件空闲（没有在打印、下载、整理转PS、盯新计划）再换文件、重新加载自己。
// 新版跑起来后向本地助手报到；一直没报到，本地助手会把旧版换回来。
const UPDATE_KEY = "autoUpdate";          // { status, text, version, checkedAt, pending: { from, to } }
const UPDATE_EVERY_MINUTES = 60;
const UPDATE_QUIET_MS = 30000;            // 刚做完事的 30 秒内不换
const UPDATE_BLOCKS = ["downloadOrderManuscript", "runZhuanPS", "reprintDownload", "startReprint", "startGroupWatch", "startPlanDownload", "startPrintThenDownload", "startContinuePrint"];
// 这几种要人处理一下，第一次出现时右下角说一声；没网之类的不打扰
const UPDATE_TELL = ["denied", "folder", "readonly", "bad"];
const INSTALLER = "安装打印计划插件.bat";    // 装插件和本地助手的安装文件（local_helper/install.ps1）
const NO_HELPER = /not found|not registered|forbidden/i;     // 浏览器说「没有这个本地助手」
const NO_HELPER_TEXT = "本地助手还没装：打开插件，点上面的「安装助手」，照着双击一次就好。";
let updateWorking = false;                // 正在检查或更新
let updateSwapping = false;               // 正在换文件（一两秒）

const runningVersion = () => chrome.runtime.getManifest().version;
const readUpdateState = async () => (await chrome.storage.local.get(UPDATE_KEY))[UPDATE_KEY] || {};
const saveUpdateState = async patch => { await chrome.storage.local.set({ [UPDATE_KEY]: { ...(await readUpdateState()), ...patch } }); };
function updateNotice(title, message) {
  return Promise.resolve(chrome.notifications.create("autoUpdate" + Date.now(), { type: "basic", iconUrl: "icon128.png", title, message, priority: 1 })).catch(() => {});
}

// 记下本地助手装了没有；没装时插件窗口上面会出「安装助手」（popup.js）
const noteHelper = missing => chrome.storage.local.set({ helperMissing: missing }).catch(() => {});

// 本地助手装了没有：叫一声，有回答就是装了
function pingHelper() {
  return new Promise(resolve => {
    let port, timer;
    const finish = missing => { clearTimeout(timer); try { port?.disconnect(); } catch (_) {} if (missing !== undefined) noteHelper(missing); resolve({ ok: missing === false }); };
    try { port = chrome.runtime.connectNative(HELPER); } catch (_) { return finish(true); }
    timer = setTimeout(() => finish(), 30000);
    port.onMessage.addListener(() => finish(false));
    // 装了但中途断开的，不算没装
    port.onDisconnect.addListener(() => finish(NO_HELPER.test(chrome.runtime.lastError?.message || "") ? true : undefined));
    port.postMessage({ type: "ping" });
  });
}

// 「安装助手」按钮：把安装文件存到下载文件夹，再打开文件夹选中它。浏览器不让插件自己运行程序，要人双击。
// 安装文件里写上这个插件的 ID，它才知道该装到正在用的这一份
async function saveInstaller() {
  const text = await (await fetch(chrome.runtime.getURL(INSTALLER))).text();
  const mine = text.replace('set "HY_EXT_ID="', `set "HY_EXT_ID=${chrome.runtime.id}"`);
  const data = btoa(Array.from(new TextEncoder().encode(mine), b => String.fromCharCode(b)).join(""));
  const id = await chrome.downloads.download({ url: `data:application/octet-stream;base64,${data}`, filename: INSTALLER, conflictAction: "overwrite", saveAs: false });
  // 浏览器可能先问要不要保留，等人点
  for (let i = 0; i < 600; i++) {
    const [d] = await chrome.downloads.search({ id });
    if (!d || d.state === "interrupted") return { ok: false, message: `安装文件没存下来。请打开插件所在的文件夹，双击里面的「${INSTALLER}」，是一样的。` };
    if (d.state === "complete") {
      // 文件夹一打开，插件窗口就会关掉，所以下一步怎么做在右下角也说一遍
      await chrome.storage.local.set({ installerSavedAt: Date.now() });
      chrome.downloads.show(id);
      await updateNotice("安装文件下载好了", `双击文件夹里选中的「${INSTALLER}」，Windows 问的话点「运行」。`);
      return { ok: true };
    }
    await new Promise(r => setTimeout(r, 500));
  }
  return { ok: false, message: "浏览器还在等你确认要不要保留安装文件。" };
}

// 问本地助手一件事，等它答完
function askUpdater(message, timeoutMs) {
  return new Promise(resolve => {
    let port, timer, done = false;
    const finish = r => { if (done) return; done = true; clearTimeout(timer); try { port?.disconnect(); } catch (_) {} resolve(r); };
    try { port = chrome.runtime.connectNative(HELPER); }
    catch (e) { return finish({ ok: false, status: "nohelper", text: `本地助手启动失败：${e.message}` }); }
    timer = setTimeout(() => finish({ ok: false, status: "offline", text: "检查更新太久没有结果，过一会儿再试。" }), timeoutMs);
    port.onMessage.addListener(m => { if (m?.type === "done") { noteHelper(false); finish(m); } });
    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message || "";
      const missing = !done && NO_HELPER.test(err);
      if (missing) noteHelper(true);
      finish(missing
        ? { ok: false, status: "nohelper", text: NO_HELPER_TEXT }
        : { ok: false, status: "error", text: `本地助手没有回应${err ? `（${err}）` : ""}。` });
    });
    port.postMessage(message);
  });
}

// 现在能不能换：返回正在忙什么，"" 表示空闲
async function updateBusyReason(ignorePopup) {
  if (planDownloadRunning || currentBatch) return "正在下载计划";
  if (printSession || closingPrintTabs) return "正在继续打印";
  if (reprintRunning || orderDownloads) return "正在补图";
  if (zhuanpsPort || zhuanpsAgain) return "正在整理转PS";
  const st = await chrome.storage.local.get([GROUP_WATCH_KEY, AUTO_KEY, DOWNLOAD_STATE_KEY]);
  if (st[GROUP_WATCH_KEY]) return "正在盯新计划";
  if (st[AUTO_KEY] && Date.now() - st[AUTO_KEY].startedAt < 3 * 3600000) return "还在等压缩包下完";
  const ds = st[DOWNLOAD_STATE_KEY];
  if (ds?.pending && Date.now() - ds.updatedAt < 10 * 60000) return "补图在等你确认";
  if (ds && Date.now() - ds.updatedAt < UPDATE_QUIET_MS) return "刚做完事";
  if ((await chrome.downloads.search({ state: "in_progress" })).some(d => !d.paused)) return "还有文件在下载";
  if (!ignorePopup && (await chrome.runtime.getContexts({ contextTypes: ["POPUP", "TAB"] })).length) return "插件窗口开着";
  return "";
}

// 本地助手管的文件夹，是不是浏览器正在用的这个（它放了一个随机记号，这里读读看）
async function sameFolder(probe) {
  try { return !!probe && (await (await fetch(chrome.runtime.getURL("local_helper/update_probe.txt"), { cache: "no-store" })).text()).trim() === probe; }
  catch (_) { return false; }
}

async function reportUpdate(status, text, extra = {}) {
  const before = await readUpdateState();
  await saveUpdateState({ status, text, checkedAt: Date.now(), ...extra });
  if (UPDATE_TELL.includes(status) && before.status !== status) await updateNotice("插件没能自动更新", text);
  return { ok: !["error", "nohelper", "offline", "download", "apply", ...UPDATE_TELL].includes(status), status, message: text };
}

// 看有没有新版，有就换上。manual：在「⋯」菜单里点的
async function checkForUpdate({ manual = false } = {}) {
  if (updateWorking) return { ok: true, message: "正在检查更新，请稍等。" };
  updateWorking = true;
  chrome.alarms.clear("autoUpdateSwap");      // 还要等空闲的话，下面会重新定上；免得没事也每分钟去问 GitHub
  try {
    const running = runningVersion();
    let r = await askUpdater({ type: "update-check", running, force: manual }, 180000);
    if (r.status !== "ready" && r.status !== "reload") return await reportUpdate(r.status || "error", r.text || "检查更新没有结果。", { version: r.version || "" });
    if (!await sameFolder(r.probe)) return await reportUpdate("folder", "插件文件夹换过位置，自动更新找不到它。打开插件，点上面的「安装助手」，照着双击一次就好。");
    const busy = await updateBusyReason(manual);
    if (busy) {
      chrome.alarms.create("autoUpdateSwap", { periodInMinutes: 1 });
      return await reportUpdate("waiting", `新版 ${r.version} 已经准备好（${busy}），等插件空闲时自动换上。`, { version: r.version });
    }
    updateSwapping = true;
    await saveUpdateState({ pending: { from: running, to: r.version } });
    if (r.status === "ready") {
      const a = await askUpdater({ type: "update-apply", running, version: r.version }, 60000);
      if (a.status !== "applied") { await saveUpdateState({ pending: null }); return await reportUpdate(a.status || "error", a.text || "新版没换成，过一会儿自动再试。"); }
    }
    await saveUpdateState({ status: "reloading", text: `正在换成 ${r.version}…`, checkedAt: Date.now() });
    chrome.runtime.reload();
    return { ok: true, message: `正在换成新版 ${r.version}…` };
  } catch (e) {
    return await reportUpdate("error", `自动更新出错：${e.message || e}`);
  } finally { updateWorking = false; updateSwapping = false; }
}

// 后台启动时：如果是刚换完重新加载的，向本地助手报到
async function finishUpdate() {
  const { pending } = await readUpdateState();
  if (!pending || updateWorking) return;
  const running = runningVersion();
  if (running === pending.to) {
    const r = await askUpdater({ type: "update-confirm", running }, 60000);
    // 报到晚了，本地助手已经把旧版换回来：再加载一次，和文件夹里的一致
    if (r.status === "confirmed" && r.version !== running) { await saveUpdateState({ pending: null, status: "bad", text: `新版 ${running} 启动太慢，已换回 ${r.version}。` }); chrome.runtime.reload(); return; }
    await saveUpdateState({ pending: null, status: "latest", text: `已经是最新版 ${running}。`, version: running });
    await updateNotice(`插件已自动更新到 ${running}`, "公司网页开着的话，按 F5 刷新一次再用。");
  } else await saveUpdateState({ pending: null, status: "bad", text: `新版 ${pending.to} 没能启动，现在用的是 ${running}。` });
}

function scheduleUpdate(restart) {
  const make = () => chrome.alarms.create("autoUpdate", { delayInMinutes: 1, periodInMinutes: UPDATE_EVERY_MINUTES });
  if (restart) make(); else Promise.resolve(chrome.alarms.get("autoUpdate")).then(a => { if (!a) make(); }).catch(() => {});
}
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === "autoUpdate") checkForUpdate();
  // 新版已经准备好、在等空闲：每分钟只看忙不忙，空闲了才真的去换
  if (alarm.name === "autoUpdateSwap" && !updateWorking && !await updateBusyReason(false)) checkForUpdate();
});
chrome.runtime.onStartup.addListener(() => scheduleUpdate(true));
chrome.runtime.onInstalled.addListener(() => { scheduleUpdate(true); pingHelper(); });
scheduleUpdate(false);
// background.js 剩下的部分执行完再报到
setTimeout(finishUpdate, 0);
