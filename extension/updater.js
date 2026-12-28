// 自动更新，全程不用人点。每 10 分钟醒一次：文件夹里的版本变了没有、离上次查成功满一小时没有。
//   1. 用浏览器自己的网络看 GitHub 上的版本号，没有新版就到此为止，不启动本地助手
//   2. 有新版：浏览器把安装包下载好，交给本地助手（local_helper/update.ps1）检查、存好
//   3. 等插件空闲（没有在打印、下载、整理转PS；盯新计划就趁两次检查之间），本地助手换文件，插件重新加载自己
//   4. 新版跑起来后向本地助手报到；一直没报到，本地助手会把旧版换回来
//   先给一台试：发布时写着「先试」的新版，只有在「⋯」里点过「这台先试新版」的电脑马上换，别的电脑晚一天自己换；手动点「检查更新」不用等
// 每一步都有时限，到点就停下、记进日志，10 分钟后自己再试。
const UPDATE_KEY = "autoUpdate";          // { status, text, version, checkedAt, okAt, step, stepAt, staged, unclean, pending: { from, to } }
const UPDATE_LOG_KEY = "updateLog";
const UPDATE_URL = "https://raw.githubusercontent.com/MARKYangL/production-plan-helper-release/main";
const UPDATE_TICK_MINUTES = 10;           // 多久醒一次；没查成的，下次醒来就再试
const UPDATE_EVERY_MS = 55 * 60000;       // 查成功以后，隔多久再问 GitHub
const UPDATE_QUIET_MS = 30000;            // 刚做完事的 30 秒内不换
const UPDATE_WINDOW_IDLE_MS = 10 * 60000; // 插件窗口开着但这么久没人动，就当没人在用
const HELPER_SILENT_MS = 10 * 60000;      // 整理转PS 这么久一点动静都没有，就当它已经卡死
const UPDATE_LIMITS = { disk: 5000, version: 15000, zip: 40000, check: 75000, apply: 75000, confirm: 45000, busy: 70000, page: 5000 };
const UPDATE_BLOCKS = ["downloadOrderManuscript", "runZhuanPS", "reprintDownload", "startReprint", "startGroupWatch", "startPlanDownload", "startPrintThenDownload", "startContinuePrint", "retryPlans"];
// 这几种要人处理一下，第一次出现时右下角说一声；没网之类的不打扰
const UPDATE_TELL = ["denied", "folder", "readonly", "bad"];
const INSTALLER = "安装打印计划插件.bat";    // 装插件和本地助手的安装文件（local_helper/install.ps1）
const NO_HELPER = /not found|not registered|forbidden/i;     // 浏览器说「没有这个本地助手」
const NO_HELPER_TEXT = "本地助手还没装：打开插件，点上面的「安装助手」，照着双击一次就好。";
let updateWorking = false;                // 正在检查或更新
let updateSwapping = false;               // 正在换文件（几秒）

const runningVersion = () => chrome.runtime.getManifest().version;
const readUpdateState = async () => (await chrome.storage.local.get(UPDATE_KEY))[UPDATE_KEY] || {};
// 一个一个写，免得两处同时写互相盖掉
let updateWrites = Promise.resolve();
const queued = fn => (updateWrites = updateWrites.then(fn, fn).catch(() => {}));
const saveUpdateState = patch => queued(async () => { await chrome.storage.local.set({ [UPDATE_KEY]: { ...(await readUpdateState()), ...patch } }); });
// 更新日志：「⋯」→「保存更新日志」导出来的就是它
const updateLog = text => queued(async () => {
  const list = (await chrome.storage.local.get(UPDATE_LOG_KEY))[UPDATE_LOG_KEY] || [];
  list.push(`${new Date().toLocaleString("sv-SE")} [${runningVersion()}] ${text}`);
  await chrome.storage.local.set({ [UPDATE_LOG_KEY]: list.slice(-400) });
});
// 正在做哪一步：插件窗口会照着显示
const setStep = text => { updateLog(text); return saveUpdateState({ step: text, stepAt: Date.now() }); };
// 最多等这么久；到点就报「停在哪一步」
function within(ms, promise, what) {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(`${what}超过 ${Math.round(ms / 1000)} 秒没有结果`), { slow: true })), ms); })]).finally(() => clearTimeout(timer));
}
// 版本号按数字比："2.9.1" < "2.18.0"
function compareVersion(a, b) {
  const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return Math.sign(d); }
  return 0;
}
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
  const r = await saveBat(INSTALLER, mine, () => chrome.storage.local.set({ installerSavedAt: Date.now() }));
  return r.ok ? r : { ok: false, message: r.waiting ? "浏览器还在等你确认要不要保留安装文件。" : `安装文件没存下来。请打开插件所在的文件夹，双击里面的「${INSTALLER}」，是一样的。` };
}
// 把一个安装文件存到下载文件夹，打开文件夹选中它
async function saveBat(name, text, saved = async () => {}) {
  const data = btoa(Array.from(new TextEncoder().encode(text), b => String.fromCharCode(b)).join(""));
  const id = await chrome.downloads.download({ url: `data:application/octet-stream;base64,${data}`, filename: name, conflictAction: "overwrite", saveAs: false });
  // 浏览器可能先问要不要保留，等人点
  for (let i = 0; i < 600; i++) {
    const [d] = await chrome.downloads.search({ id });
    if (!d || d.state === "interrupted") return { ok: false };
    if (d.state === "complete") {
      // 文件夹一打开，插件窗口就会关掉，所以下一步怎么做在右下角也说一遍
      await saved();
      chrome.downloads.show(id);
      await updateNotice("安装文件下载好了", `双击文件夹里选中的「${name}」，Windows 问的话点「运行」。`);
      return { ok: true };
    }
    await new Promise(r => setTimeout(r, 500));
  }
  return { ok: false, waiting: true };
}

// 问本地助手一件事，等它答完。它做到哪一步会报上来
function askUpdater(message, timeoutMs) {
  return new Promise(resolve => {
    let port, timer, done = false, step = "启动本地助手";
    const finish = r => { if (done) return; done = true; clearTimeout(timer); try { port?.disconnect(); } catch (_) {} updateLog(`本地助手 ${message.type}：${r.status || ""} ${r.text || ""}`); resolve(r); };
    try { port = chrome.runtime.connectNative(HELPER); }
    catch (e) { return finish({ ok: false, status: "nohelper", text: `本地助手启动失败：${e.message}` }); }
    // 本地助手自己也有时限（host.ps1），这里是它连话都说不出来时的最后一道
    timer = setTimeout(() => finish({ ok: false, status: "slow", text: `本地助手停在「${step}」，${Math.round(timeoutMs / 1000)} 秒没有结果。插件照常用，10 分钟后自己再试。` }), timeoutMs);
    port.onMessage.addListener(m => {
      if (m?.type === "progress" && m.text) { step = m.text; setStep(m.text); }
      if (m?.type === "done") { noteHelper(false); finish(m); }
    });
    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message || "";
      const missing = !done && NO_HELPER.test(err);
      if (missing) noteHelper(true);
      finish(missing
        ? { ok: false, status: "nohelper", text: NO_HELPER_TEXT }
        : { ok: false, status: "error", text: `本地助手停在「${step}」就退出了${err ? `（${err}）` : ""}。插件照常用，10 分钟后自己再试。` });
    });
    port.postMessage(message);
  });
}

// 现在能不能换：返回正在忙什么，"" 表示空闲。每一种「忙」都有尽头，不会一直拦着更新
async function updateBusyReason(ignorePopup) {
  if (planDownloadRunning || currentBatch) return "正在下载计划";
  if (printSession || closingPrintTabs) return "正在继续打印";
  if (reprintRunning || orderDownloads) return "正在补图";
  if ((zhuanpsPort || zhuanpsAgain) && Date.now() - zhuanpsSeenAt < HELPER_SILENT_MS) return "正在整理转PS";
  if (await ledgerBusy()) return "有计划还在下";
  if (watchTicking) return "盯新计划正在检查";       // 盯新计划开着没关系：趁两次检查之间换，换完接着盯
  const st = await chrome.storage.local.get([AUTO_KEY, DOWNLOAD_STATE_KEY]);
  if (st[AUTO_KEY] && Date.now() - st[AUTO_KEY].startedAt < 3 * 3600000) return "还在等压缩包下完";
  const ds = st[DOWNLOAD_STATE_KEY];
  if (ds?.pending && Date.now() - ds.updatedAt < 10 * 60000) return "补图在等你确认";
  if (ds && Date.now() - ds.updatedAt < UPDATE_QUIET_MS) return "刚做完事";
  // 等人点「保留」的、挂了两小时以上的下载不算（重新加载插件也不会打断浏览器的下载）
  if ((await chrome.downloads.search({ state: "in_progress" })).some(d => !d.paused && !/^(file|url|content|uncommon|host|unwanted)$/.test(d.danger || "") && Date.now() - Date.parse(d.startTime) < 2 * 3600000)) return "还有文件在下载";
  if (!ignorePopup && (await chrome.runtime.getContexts({ contextTypes: ["POPUP", "TAB"] })).length) {
    const used = (await chrome.storage.session.get("windowUsedAt")).windowUsedAt || 0;
    if (Date.now() - used < UPDATE_WINDOW_IDLE_MS) return "插件窗口开着";
  }
  return "";
}

// 盯新计划每分钟查几秒：正好撞上就等它查完，不然两个一分钟的闹钟可能次次撞在一起
async function updateBusyNow(ignorePopup) {
  let reason = "";
  for (let i = 0; i < 40; i++) {
    reason = await updateBusyReason(ignorePopup);
    if (!watchTicking) return reason;
    await new Promise(r => setTimeout(r, 1500));
  }
  return reason;
}

// 插件文件夹里现在是什么版本（另一个浏览器换过、或者重新装过，就和正在跑的不一样）
const diskVersion = async () => (await (await fetch(chrome.runtime.getURL("manifest.json"), { cache: "no-store" })).json()).version;

// 本地助手管的文件夹，是不是浏览器正在用的这个（它放了一个随机记号，这里读读看）
async function sameFolder(probe) {
  try { return !!probe && (await (await fetch(chrome.runtime.getURL("local_helper/update_probe.txt"), { cache: "no-store" })).text()).trim() === probe; }
  catch (_) { return false; }
}

// GitHub 上的版本号。返回 { version } 或 { problem }
async function remoteVersion() {
  const stop = new AbortController();
  try {
    const res = await within(UPDATE_LIMITS.version, fetch(`${UPDATE_URL}/extension/manifest.json`, { cache: "no-store", signal: stop.signal }), "连 GitHub ");
    if (res.status === 404) return { problem: { status: "denied", text: "取不到新版：放安装包的仓库找不到，或者不是公开的。插件照常用。" } };
    if (!res.ok) return { problem: { status: "offline", text: `GitHub 暂时有问题（${res.status}）。插件照常用，10 分钟后自己再试。` } };
    const version = String((await within(UPDATE_LIMITS.version, res.json(), "读版本号")).version || "");
    if (!/^\d+(\.\d+){1,3}$/.test(version)) throw new Error("没读到版本号");
    return { version };
  } catch (e) {
    stop.abort();
    updateLog(`浏览器没连上 GitHub：${e.message}`);
    return {};
  }
}
// 这个新版现在轮到这台电脑了吗：rollout.json 写着哪个版本、几点发布、是不是所有电脑都给。返回 "" 或要等的原因
const TRY_FIRST_HOURS = 24;
async function rolloutHold(version, st) {
  if ((await chrome.storage.local.get("firstPc")).firstPc) return "";
  const stop = new AbortController();
  let r;
  try {
    const res = await within(UPDATE_LIMITS.version, fetch(`${UPDATE_URL}/rollout.json`, { cache: "no-store", signal: stop.signal }), "看新版给不给这台");
    if (res.status === 404) return "";
    r = res.ok ? await within(UPDATE_LIMITS.version, res.json(), "看新版给不给这台") : null;
  } catch (e) { stop.abort(); updateLog(e.message); }
  // 读到的还是上一版的（网站有几分钟缓存）：先等等，最多一小时。根本没读到：不知道是不是只给一台，按晚一天算。都不会一直卡着
  if (!r || r.version !== version) {
    const since = st.holdFor === version && st.holdAt ? st.holdAt : Date.now();
    await saveUpdateState({ holdFor: version, holdAt: since });
    return Date.now() - since < (r ? 1 : TRY_FIRST_HOURS) * 3600000 ? `新版 ${version} 出来了，还没看到这台能不能换，过一会儿再看。` : "";
  }
  const at = Date.parse(r.at);
  if (r.all !== false || !Number.isFinite(at) || Date.now() - at >= TRY_FIRST_HOURS * 3600000) return "";
  const t = new Date(at + TRY_FIRST_HOURS * 3600000);
  return `新版 ${version} 正在一台电脑上先试，这台 ${t.getMonth() + 1}月${t.getDate()}日 ${t.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} 以后自己换上。现在就要的话，点「检查更新」。`;
}

// 把安装包下载好，交给本地助手（它不用自己上网）。没下成返回 ""，本地助手会自己去下
async function remotePackage(version) {
  const stop = new AbortController();
  try {
    return await within(UPDATE_LIMITS.zip, (async () => {
      const res = await fetch(`${UPDATE_URL}/packages/${version}.zip`, { cache: "no-store", signal: stop.signal });
      if (!res.ok) throw new Error(`网站返回 ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    })(), "下载安装包");
  } catch (e) { stop.abort(); updateLog(`浏览器没下成安装包，改由本地助手下：${e.message}`); return ""; }
}

const UPDATE_FAILED = ["error", "nohelper", "offline", "download", "apply", "slow"];     // 没查成 / 没换成：10 分钟后再试
async function reportUpdate(status, text, extra = {}) {
  const before = await readUpdateState();
  updateLog(`结果：${status}，${text}`);
  await saveUpdateState({ status, text, step: "", checkedAt: Date.now(), ...(UPDATE_FAILED.includes(status) ? {} : { okAt: Date.now() }), ...extra });
  if (UPDATE_TELL.includes(status) && before.status !== status) await updateNotice("插件没能自动更新", text);
  return { ok: ![...UPDATE_FAILED, ...UPDATE_TELL].includes(status), status, message: text };
}

// 看有没有新版，有就换上。manual：在「⋯」菜单里点的。不管哪里出问题，一定会有一句结果
async function checkForUpdate({ manual = false } = {}) {
  if (updateWorking) return { ok: true, status: "working", message: "正在检查更新，请稍等。" };
  updateWorking = true;
  try { return await runUpdate(manual); }
  catch (e) { return await reportUpdate(e.slow ? "slow" : "error", `检查更新没做完（${e.message || e}）。插件照常用，10 分钟后自己再试。`, updateSwapping ? { unclean: true, pending: null } : {}); }
  finally { updateWorking = false; updateSwapping = false; }
}

async function runUpdate(manual) {
  chrome.alarms.clear("autoUpdateSwap");      // 还要等空闲的话，下面会重新定上
  const running = runningVersion(), st = await readUpdateState();
  await setStep("正在看有没有新版…");
  // 文件夹里已经是别的版本：不用下载，重新加载就行（上次没换完的除外，先让本地助手收拾好）
  let disk = running;
  try { disk = await within(UPDATE_LIMITS.disk, diskVersion(), "读插件文件夹"); } catch (e) { updateLog(e.message); }
  if (disk !== running && !st.unclean) return await swapVersion({ status: "reload", version: disk }, manual);

  const remote = await remoteVersion();
  if (remote.problem) return await reportUpdate(remote.problem.status, remote.problem.text);
  // 上次换文件没有善终：先让本地助手收拾好，别的以后再说
  if (!st.unclean && remote.version) {
    if (compareVersion(remote.version, running) <= 0) return await reportUpdate("latest", `已经是最新版 ${running}。`, { version: running });
    if (!manual && st.status === "bad" && st.version === remote.version) return await reportUpdate("bad", st.text, { version: st.version });
    if (!manual) { const hold = await rolloutHold(remote.version, st); if (hold) return await reportUpdate("held", hold, { version: remote.version, staged: "" }); }
  }
  let zip = "";
  if (remote.version && compareVersion(remote.version, running) > 0 && st.staged !== remote.version) { await setStep(`正在下载新版 ${remote.version}…`); zip = await remotePackage(remote.version); }
  await setStep(remote.version ? `正在把新版 ${remote.version} 交给本地助手…` : "正在让本地助手看有没有新版…");
  const r = await askUpdater({ type: "update-check", running, force: manual, version: remote.version || "", zip }, UPDATE_LIMITS.check);
  if (!UPDATE_FAILED.includes(r.status)) await saveUpdateState({ unclean: false });
  if (r.status !== "ready" && r.status !== "reload") return await reportUpdate(r.status || "error", r.text || "检查更新没有结果。", { version: r.version || "", staged: "" });
  // 刚才浏览器没连上 GitHub，新版是本地助手自己找到的：一样要看轮到这台没有
  if (r.status === "ready" && !manual && r.version !== remote.version) { const hold = await rolloutHold(r.version, await readUpdateState()); if (hold) return await reportUpdate("held", hold, { version: r.version, staged: "" }); }
  if (!await within(UPDATE_LIMITS.disk, sameFolder(r.probe), "核对插件文件夹")) return await reportUpdate("folder", "插件文件夹换过位置，自动更新找不到它。打开插件，点上面的「安装助手」，照着双击一次就好。");
  await saveUpdateState({ staged: r.version });
  return await swapVersion(r, manual);
}

// 空闲就换上 r.version；忙就每分钟看一次，空了马上换
async function swapVersion(r, manual) {
  const running = runningVersion();
  const busy = await within(UPDATE_LIMITS.busy, updateBusyNow(manual), "看插件忙不忙");
  if (busy) {
    chrome.alarms.create("autoUpdateSwap", { periodInMinutes: 1 });
    return await reportUpdate("waiting", `新版 ${r.version} 已经准备好（${busy}），等插件空闲时自动换上。`, { version: r.version });
  }
  updateSwapping = true;
  await saveUpdateState({ pending: { from: running, to: r.version } });
  if (r.status === "ready") {
    await setStep(`正在换成 ${r.version}…`);
    const a = await askUpdater({ type: "update-apply", running, version: r.version }, UPDATE_LIMITS.apply);
    if (a.status !== "applied") {
      // 停在半路的（slow / error）可能只换了一部分：一分钟后就让本地助手去收拾
      const unclean = ["slow", "error"].includes(a.status);
      if (unclean) chrome.alarms.create("autoUpdateSwap", { periodInMinutes: 1 });
      return await reportUpdate(a.status || "error", a.text || "新版没换成，10 分钟后自己再试。", { pending: null, unclean, staged: "" });
    }
  }
  // 插件窗口开着的话，先记下勾选
  await within(1500, chrome.runtime.sendMessage({ type: "saveSelection" }), "记下勾选").catch(() => {});
  await reportUpdate("reloading", `正在换成 ${r.version}…`, { staged: "" });
  chrome.runtime.reload();
  return { ok: true, status: "reloading", message: `正在换成新版 ${r.version}…` };
}

// 后台启动时：如果是刚换完重新加载的，向本地助手报到
async function finishUpdate() {
  const { pending } = await readUpdateState();
  if (!pending || updateWorking) return;
  updateWorking = true;
  try {
    const running = runningVersion();
    // 还是旧版：新版没起来被换回来了，或者换到一半后台被关掉了。一分钟后让本地助手看看是哪种、收拾好
    if (running !== pending.to) {
      chrome.alarms.create("autoUpdateSwap", { delayInMinutes: 1, periodInMinutes: 1 });
      await reportUpdate("error", `新版 ${pending.to} 没能启动，现在用的是 ${running}。`, { pending: null, unclean: true, staged: "" });
      return;
    }
    await saveUpdateState({ pending: null });
    let r = {};
    for (let i = 0; i < 3 && r.status !== "confirmed"; i++) r = await askUpdater({ type: "update-confirm", running }, UPDATE_LIMITS.confirm);
    // 报到晚了，本地助手已经把旧版换回来：再加载一次，和文件夹里的一致；这个版本其实没坏，以后还会再装
    if (r.status === "confirmed" && r.version !== running) { await reportUpdate("late", `新版 ${running} 启动太慢，先换回 ${r.version}，过一会儿再试。`, { okAt: 0 }); chrome.runtime.reload(); return; }
    await reportUpdate("latest", `已经是最新版 ${running}。`, { version: running });
    await updateNotice(`插件已自动更新到 ${running}`, "什么都不用点，接着用就行。");
  } finally { updateWorking = false; }
}

// 插件重新加载以后，已经开着的公司网页里还是旧的「关网页提醒」，和插件断开了。
// 把新的放进去接手，网页不用刷新，打到一半的字、勾选都还在。
async function takeOverPages() {
  for (const tab of await chrome.tabs.query({}).catch(() => [])) {
    if (!isCompanyUrl(tab.url || "") || tab.discarded) continue;
    try {
      const target = { tabId: tab.id };
      await within(UPDATE_LIMITS.page, chrome.scripting.executeScript({ target, injectImmediately: true, func: () => { window.__planLeaveTakeover = !window.__planLeaveGuard; } }), "接手网页");
      await within(UPDATE_LIMITS.page, chrome.scripting.executeScript({ target, injectImmediately: true, files: ["leave_guard.js"] }), "接手网页");
      // 更新完不用等刷新网页，就在后台把最近几天的单先读好（用过找单的电脑才读）
      await within(UPDATE_LIMITS.page, chrome.scripting.executeScript({ target, files: ["order_lookup.js", "order_warm.js"] }), "接手网页").catch(e => updateLog(`提前读单没放进去：${e.message}`));
      // 2.19.1 以前的提醒还会抢着回答「请刷新」：订单列表里把它的回话丢掉，只听新版的（v: 2）
      await within(UPDATE_LIMITS.page, chrome.scripting.executeScript({ target: { ...target, allFrames: true }, world: "MAIN", injectImmediately: true, func: () => {
        if (window.__hyOldReplies) return;
        window.__hyOldReplies = true;
        window.addEventListener("message", e => { if (e.data?.__hyExt === "orderDownloadResult" && e.data.reqId !== "hy-probe" && e.data.v !== 2) e.stopImmediatePropagation(); });
      } }), "接手网页");
    } catch (e) { updateLog(`有一个公司网页没接上：${e.message}`); }
  }
}

function scheduleUpdate(restart) {
  const make = () => chrome.alarms.create("autoUpdate", { delayInMinutes: 1, periodInMinutes: UPDATE_TICK_MINUTES });
  if (restart) make(); else Promise.resolve(chrome.alarms.get("autoUpdate")).then(a => { if (!a || a.periodInMinutes !== UPDATE_TICK_MINUTES) make(); }).catch(() => {});
}
async function updateTick() {
  if (updateWorking) return;
  const st = await readUpdateState();
  const disk = await within(UPDATE_LIMITS.disk, diskVersion(), "读插件文件夹").catch(() => "");
  if ((disk && disk !== runningVersion()) || st.unclean || Date.now() - (st.okAt || 0) > UPDATE_EVERY_MS || st.okAt > Date.now()) await checkForUpdate();
}
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === "autoUpdate") updateTick();
  // 新版已经准备好、在等空闲：每分钟只看忙不忙，空闲了才真的去换
  if (alarm.name === "autoUpdateSwap" && !updateWorking && !await updateBusyNow(false)) checkForUpdate();
});
chrome.runtime.onStartup.addListener(() => scheduleUpdate(true));
chrome.runtime.onInstalled.addListener(() => { scheduleUpdate(true); pingHelper(); takeOverPages(); });
scheduleUpdate(false);
// 每次打开浏览器（会话存储是空的）都重新看一次，不管上次是什么时候看的
async function freshStart() {
  const { updateAwake } = await chrome.storage.session.get("updateAwake");
  if (updateAwake) return;
  await chrome.storage.session.set({ updateAwake: Date.now() });
  if (!(await readUpdateState()).pending) await saveUpdateState({ okAt: 0 });
}
// background.js 剩下的部分执行完再报到；盯新计划开着就接着盯
setTimeout(async () => { resumeGroupWatch(); await freshStart().catch(() => {}); finishUpdate(); }, 0);
