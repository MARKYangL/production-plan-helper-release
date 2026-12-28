// 计划台账：每个交给插件下载的计划，从点「下载」到转好 PSD，走到哪一步都记在 storage 里。
// 有了它：下载断了会自己再下；后台重启、浏览器重开也接得上；弄不成的一直留着计划名，直到弄好或者你点「不用管了」。
// 再试不会多打：再下的是同一个压缩包（同名，解压到同一个文件夹，已有的图跳过），也绝不会再点「继续打印」。
const LEDGER_KEY = "planLedger";
const LEDGER_DAYS = 3;                    // 弄好的记录留几天
let RETRY_WAITS = [10, 60, 300];          // 下载断了：隔多少秒再下，一共自动再下 3 次
let NO_START_SECONDS = 120;               // 点了网页的「下载」，这么久浏览器还没开始下，就当没点到
let STUCK_MINUTES = 20;                   // 下载这么久一个字节都没动
let OFFLINE_WAIT_SECONDS = 30;            // 电脑没网：隔这么久看一次有没有网
let GOT_NET_SECONDS = 180;                // 下好了却一直没人整理（比如后台重启过）：到点补一次
let PSD_AGAIN_SECONDS = 120;              // 有图没转成：隔这么久自动再转一次
const RESUME_HOURS = 3;                   // 后台重启后，这么久以内的接着下；更早的只列出来，等你点
const MAX_RESUMES = 3;
const LEDGER_ACTIVE = ["submit", "wait", "pack", "zip", "retry", "got", "psd"];
// submit 刚交出去 → wait 稿件还在制作 → pack 打包中 → zip 正在下载 → got 下好了，等整理 → done
// retry 等着自动再下；psd 等着自动再转；bad 没弄成；dropped 你说不用管了
// clicked 在计划页面上点过「下载」了；rowId / sinceRow 它在打包记录里是哪一行 / 点之前最新的是哪一行；
// clicks 几点点的；sure 这一行核对过是自己点出来的（2.24.0 以前记的没有，不能信，要重新打包）；watchAgain 盯新计划可以过一会儿自己再试
const ledgerKey = (date, id) => `${date || ""}|${id}`;
const readLedger = async () => (await chrome.storage.local.get(LEDGER_KEY))[LEDGER_KEY] || {};

// 一个一个改，免得互相盖掉。fn(all) 直接改 all；别在 fn 里再调 withLedger
let ledgerQueue = Promise.resolve();
function withLedger(fn) {
  const run = ledgerQueue.then(async () => {
    const all = await readLedger(), before = JSON.stringify(all), badBefore = new Map(lostList(all).map(e => [e.key, e.badAt]));
    const out = await fn(all);
    if (JSON.stringify(all) === before) return out;
    const old = Date.now() - LEDGER_DAYS * 86400000;
    for (const k of Object.keys(all)) if (["done", "dropped"].includes(all[k].stage) && all[k].at < old) delete all[k];
    await chrome.storage.local.set({ [LEDGER_KEY]: all });
    planListLedgerChanged();
    if (Object.values(all).some(e => LEDGER_ACTIVE.includes(e.stage))) armLedger();
    const bad = lostList(all);
    if (bad.some(e => badBefore.get(e.key) !== e.badAt)) lostNotice();
    else if (!bad.length && badBefore.size) chrome.notifications.clear("planLost").catch(() => {});
    return out;
  });
  ledgerQueue = run.catch(() => {});
  return run;
}
// 没弄成的计划红框（lost.js）里一个个写着，插件窗口下面那行字就不再说一遍：交给 setPlanDownloadState 的 brief 是去掉这些以后剩下的话，"" 就是没有别的要说。
// 要先看过真的在红框里（或者你点过「不用管了」）才能给 brief；有一个不在，那行字照旧全写，免得两边都看不到
const allInBox = async (date, plans) => { const all = await readLedger(); return plans.every(p => ["bad", "dropped"].includes(all[p.key || ledgerKey(date, p.id)]?.stage)); };
const boxSays = async reason => lostList(await readLedger()).some(e => e.reason === reason);
const setEntry = (key, patch) => withLedger(all => { if (all[key]) Object.assign(all[key], patch, { at: Date.now() }); });
function setBad(e, kind, reason, extra = {}) { Object.assign(e, { stage: "bad", kind, reason, badAt: Date.now(), at: Date.now(), nextAt: 0 }, extra); }
const armLedger = async () => { if (!await chrome.alarms.get("planLedger")) chrome.alarms.create("planLedger", { periodInMinutes: 1 }); };

// 有新的没弄成：右下角通知，不点不消失。几个一起出问题时只弹一条
let lostTimer = null;
function lostNotice() {
  clearTimeout(lostTimer);
  lostTimer = setTimeout(async () => {
    const list = lostList(await readLedger());
    if (!list.length) return;
    chrome.notifications.create("planLost", { type: "basic", iconUrl: "icon128.png", title: lostTitle(list), message: list.slice(0, 4).map(e => `${lostName(e)}：${e.reason}`).join("\n") + (list.length > 4 ? `\n……等 ${list.length} 个` : ""), requireInteraction: true, priority: 2, buttons: [{ title: "再试一次" }] }).catch(() => {});
    // 别的事都做完了：插件里最后那句话也要是它，不能停在「完成」
    if (!zhuanpsPort) await allDownNote();
    const last = (await chrome.storage.local.get(DOWNLOAD_STATE_KEY))[DOWNLOAD_STATE_KEY] || {};
    if (!planDownloadRunning && !zhuanpsPort && !(last.message || "").includes(lostText(list))) {
      // 插件窗口里红框已经写着：下面那行留着刚才（5 分钟内）那句，只去掉「完成」
      const own = last.brief === undefined, brief = last.running || Date.now() - (last.updatedAt || 0) > 5 * 60000 ? "" : own ? (last.message || "").replace(/^(下载|整理转PS )完成：/, "") : last.brief;
      await setPlanDownloadState(`${lostText(list)}。`, { running: false, error: true, brief, briefError: !!brief && !!(own ? last.error : last.briefError), ...(last.batch ? { batch: last.batch } : {}) });
    }
  }, 1500);
}
chrome.notifications.onButtonClicked.addListener(id => { if (id === "planLost") { chrome.notifications.clear(id); retryPlans(); } });

// ---------- 记录 ----------
// 交给下载的计划先记下来。again：插件自己再试的，次数接着算
function noteStart(date, plans, { again = false, tabId } = {}) {
  return withLedger(all => {
    for (const p of plans) {
      const key = ledgerKey(date, p.id), old = all[key], stage = p.resume ? "pack" : "submit";
      all[key] = again && old ? { ...old, stage, dlId: null, at: Date.now(), nextAt: 0 }
        : { key, date, id: p.id, title: p.title, stage, startedAt: Date.now(), at: Date.now(), tries: 0, resumes: 0, clicked: false, fails: old?.fails || 0 };
      if (tabId) all[key].tabId = tabId;
    }
  });
}
// 这些计划没下成（已经下好的不动）
function markBad(date, plans, reason, extra = {}) {
  return withLedger(all => {
    for (const p of plans) {
      const e = all[ledgerKey(date, p.id)];
      if (e && ["submit", "wait", "pack", "retry"].includes(e.stage)) setBad(e, "batch", typeof reason === "function" ? reason(p) : reason, { relink: true, watchAgain: true, fails: (e.fails || 0) + 1, ...extra });
    }
  });
}

// ---------- 压缩包下载 ----------
// 这几种再下也没用，要你看一下
const STOP_ERRORS = { USER_CANCELED: "下载被取消了", FILE_NO_SPACE: "电脑磁盘满了", FILE_ACCESS_DENIED: "下载文件夹写不进去", FILE_NAME_TOO_LONG: "文件名太长，存不下", FILE_TOO_LARGE: "文件太大，存不下", FILE_VIRUS_INFECTED: "被杀毒软件拦了", FILE_BLOCKED: "被电脑的安全设置拦了", FILE_SECURITY_CHECK_FAILED: "没通过电脑的安全检查" };
// 这几种是下载地址不行了：回打包记录里重新拿
const LINK_ERRORS = ["SERVER_BAD_CONTENT", "SERVER_FORBIDDEN", "SERVER_UNAUTHORIZED", "SERVER_UNREACHABLE"];
const fileOf = path => String(path || "").split(/[\\/]/).pop();
const zipBase = name => fileOf(name).replace(/\.zip$/i, "").replace(/\s*\(\d+\)$/, "").trim();
const sameZip = (a, b) => !!a && !!b && zipBase(a).replace(/[<>:"|?*_]/g, "_") === zipBase(b).replace(/[<>:"|?*_]/g, "_");
function urlFile(url) { try { return decodeURIComponent(new URL(url).pathname.split("/").pop()); } catch (_) { return ""; } }

// 没下成：还有次数就等一会儿自动再下，用完了就留着计划名
function zipFailed(e, reason, { stop = false, relink = false } = {}) {
  if (!stop && (e.tries || 0) < RETRY_WAITS.length) {
    const n = (e.tries || 0) + 1;
    // 最后一次不用老地址，回打包记录重新拿一个
    Object.assign(e, { stage: "retry", kind: "zip", why: reason, tries: n, relink: relink || !e.url || n === RETRY_WAITS.length, nextAt: Date.now() + RETRY_WAITS[n - 1] * 1000, reason: `${reason}，第 ${n} 次再下`, at: Date.now() });
  } else setBad(e, "zip", reason + (stop ? "" : `，自动再下了 ${RETRY_WAITS.length} 次还不行`), { relink, watchAgain: !stop, fails: (e.fails || 0) + 1 });
}

// 浏览器给了下载编号：记到这个计划上。可能一下子就下完了，所以马上看一次结果
async function noteDownload(key, dlId, more = {}) {
  await setEntry(key, { ...more, stage: "zip", dlId, bytes: 0, bytesAt: Date.now() });
  await settleDownload(dlId);
}

// 一个下载有结果了（下完、断了、不见了），改对应的计划
// live：正在下的时候当场断的。不是当场（后台、浏览器重开以后才看到的），「取消」多半是关浏览器造成的，接着下
async function settleDownload(dlId, live = false) {
  const [item] = await chrome.downloads.search({ id: dlId }).catch(() => []);
  if (item?.state === "in_progress") return;
  const auto = await autoEnabled();
  await withLedger(all => {
    const e = Object.values(all).find(x => x.dlId === dlId && (["zip", "retry"].includes(x.stage) || x.stage === "bad" && x.kind === "zip"));
    if (!e) return;
    if (!item) { if (e.stage === "zip") zipFailed(e, "浏览器里的下载记录没了"); return; }
    if (item.state === "complete") {
      // 登录过期时，网站会给一个网页，也叫 .zip
      if (/^text\/|json/i.test(item.mime || "")) { if (e.stage === "zip") zipFailed(e, "网站给的不是压缩包，可能登录过期了", { relink: true }); return; }
      if (item.totalBytes > 0 && item.bytesReceived < item.totalBytes || !item.bytesReceived) { if (e.stage === "zip") zipFailed(e, "压缩包没下全"); return; }
      Object.assign(e, { stage: auto ? "got" : "done", path: item.filename, gotAt: Date.now(), at: Date.now(), kind: "", reason: "", kicked: 0 });
    } else if (e.stage === "zip") {
      const err = String(item.error || "");
      if (err === "USER_CANCELED" && !live) zipFailed(e, "浏览器关掉时下载断了");
      else if (STOP_ERRORS[err]) zipFailed(e, STOP_ERRORS[err], { stop: true });
      else zipFailed(e, /^NETWORK/.test(err) ? "网络断了" : /^SERVER/.test(err) ? "网站没给文件" : "下载中断", { relink: LINK_ERRORS.includes(err) });
    }
  });
  ledgerSoon();
  allDownNote();
}

// 下载不是插件直接开的（老网站点按钮，或者你自己在网页上点的）：按压缩包名认出是哪个计划
async function adoptDownload(item) {
  if (!item || !isPackZip(item)) return;
  const names = [item.filename, urlFile(item.finalUrl || item.url)].filter(Boolean);
  await withLedger(all => {
    if (Object.values(all).some(e => e.dlId === item.id)) return;
    const e = Object.values(all).find(x => x.fileName && names.some(n => sameZip(n, x.fileName)) && (x.stage === "zip" && !x.dlId || x.stage === "retry" || x.stage === "bad" && x.kind === "zip"));
    if (e) Object.assign(e, { dlId: item.id, at: Date.now(), bytes: 0, bytesAt: Date.now() }, e.stage === "bad" ? {} : { stage: "zip" });
  });
}
chrome.downloads.onCreated.addListener(item => { adoptDownload(item).then(() => settleDownload(item.id)); });
chrome.downloads.onChanged.addListener(async delta => {
  if (delta.filename?.current) { const [item] = await chrome.downloads.search({ id: delta.id }).catch(() => []); await adoptDownload(item); await settleDownload(delta.id); }
  else if (["complete", "interrupted"].includes(delta.state?.current)) settleDownload(delta.id, true);
});

// 没开「下载完自动整理转PS」时，下完了由这里说一声；真的都下完才说「完成」。有没下成的，红框里写着，这里只说其余的
let batchNote = null;    // 最近一批：{ date, ids }。那句「正在下载」里也带着（batch），后台休息过也找得到
async function allDownNote() {
  if (planDownloadRunning || await autoEnabled()) return;
  const batch = batchNote || (await chrome.storage.local.get(DOWNLOAD_STATE_KEY))[DOWNLOAD_STATE_KEY]?.batch;
  if (!batch) return;
  const all = await readLedger(), mine = batch.ids.map(id => all[ledgerKey(batch.date, id)]).filter(Boolean);
  if (mine.some(e => LEDGER_ACTIVE.includes(e.stage))) return;
  const bad = mine.filter(e => e.stage === "bad"), done = mine.filter(e => e.stage === "done").length;
  batchNote = null;
  if (bad.length) await setPlanDownloadState(`${lostText(bad)}。`, { running: false, error: true, brief: done ? `其余 ${done} 个压缩包下好了。` : "" });
  else await setPlanDownloadState(`下载完成：${done} 个压缩包都下好了。`, { running: false });
}

// ---------- 再试 ----------
let ledgerTicking = false, ledgerAgain = false, ledgerTimer = null;
function ledgerSoon(ms = 0) { clearTimeout(ledgerTimer); ledgerTimer = setTimeout(ledgerTick, ms); }
async function ledgerTick() {
  if (updateSwapping) return;
  if (ledgerTicking) { ledgerAgain = true; return; }
  ledgerTicking = true;
  try { do { ledgerAgain = false; await ledgerStep(); } while (ledgerAgain); }
  catch (e) { updateLog(`没下成的再试时出错：${e.message}`); }
  finally { ledgerTicking = false; }
  const all = Object.values(await readLedger());
  if (!all.some(e => LEDGER_ACTIVE.includes(e.stage))) chrome.alarms.clear("planLedger");
  const next = Math.min(...all.filter(e => ["retry", "psd"].includes(e.stage) && e.nextAt).map(e => e.nextAt - Date.now()));
  if (next < 60000) ledgerSoon(Math.max(500, next));      // 更久的由每分钟的闹钟接着
}

async function ledgerStep() {
  // 1. 没人管的（这一批中途没了：后台重启、收尾时才加进来）：接着下
  if (!planDownloadRunning && !printThenRunning) await withLedger(all => {
    for (const e of Object.values(all)) {
      if (!["submit", "wait", "pack"].includes(e.stage)) continue;
      if ((e.resumes || 0) >= MAX_RESUMES || Date.now() - e.startedAt > RESUME_HOURS * 3600000) setBad(e, "batch", "下载到一半插件或浏览器重新启动了", { relink: true, watchAgain: true, fails: (e.fails || 0) + 1 });
      else Object.assign(e, { stage: "retry", kind: "batch", relink: true, resumes: (e.resumes || 0) + 1, nextAt: Date.now(), reason: "", at: Date.now() });
    }
  });
  // 2. 正在下的：停住了、等你点「保留」的，都要说出来
  for (const e of Object.values(await readLedger()).filter(x => x.stage === "zip" || x.stage === "bad" && x.kind === "zip" && x.dlId)) {
    if (!e.dlId) {
      if (Date.now() - e.at < NO_START_SECONDS * 1000) continue;
      const found = (await chrome.downloads.search({ orderBy: ["-startTime"], limit: 200 })).find(d => isPackZip(d) && Date.parse(d.startTime) > e.at - 5000 && sameZip(d.filename || urlFile(d.url), e.fileName));
      if (found) { await noteDownload(e.key, found.id); continue; }
      await withLedger(all => { const x = all[e.key]; if (x?.stage === "zip" && !x.dlId) zipFailed(x, "点了下载，浏览器没有开始下", { relink: true }); });
      continue;
    }
    const [item] = await chrome.downloads.search({ id: e.dlId }).catch(() => []);
    if (!item || item.state !== "in_progress") { if (e.stage === "zip" || item?.state === "complete") await settleDownload(e.dlId); continue; }
    await withLedger(all => {
      const x = all[e.key]; if (!x || x.dlId !== item.id) return;
      const asking = /^(file|url|content|uncommon|host|unwanted)$/.test(item.danger || "");
      if (item.bytesReceived !== x.bytes) { x.bytes = item.bytesReceived; x.bytesAt = Date.now(); if (x.stage === "bad" && !asking && !item.paused) Object.assign(x, { stage: "zip", kind: "", reason: "" }); return; }
      if (x.stage !== "zip") return;
      if (asking) setBad(x, "zip", "浏览器在等你点「保留」");
      else if (item.paused) setBad(x, "zip", "下载被暂停了");
      else if (Date.now() - x.bytesAt > STUCK_MINUTES * 60000) setBad(x, "zip", `下载停住 ${STUCK_MINUTES} 分钟了`);
    });
  }
  // 3. 到时间再下的
  await runRetries();
  // 4. 下好了却没人整理的、有图没转成的
  if (!zhuanpsPort && !updateSwapping && await autoEnabled()) {
    const { [AUTO_KEY]: watching } = await chrome.storage.local.get(AUTO_KEY);
    const now = Date.now(), list = Object.values(await readLedger());
    const got = watching ? [] : list.filter(e => e.stage === "got" && !e.kicked && now - e.gotAt > GOT_NET_SECONDS * 1000);
    const psd = list.filter(e => e.stage === "psd" && e.nextAt <= now);
    if (got.length || psd.length) {
      await withLedger(all => { for (const e of got) if (all[e.key]) all[e.key].kicked = now; });
      runZhuanPS("", false, { again: psd.map(e => e.key) });
    }
  }
}

// 上次点过的，回打包记录里找哪一行：认定过的只能是那一行（之后的同名包可能是别的日期的）；
// 还没认定的，从点之前的最后一行往后找，只限刚点过几小时的。都不是就返回 null：重新打包，只认新的
function resumeOf(e) {
  if (e.rowId && e.sure) return { rowId: e.rowId, clicks: e.clicks };
  if (e.clicked && e.sinceRow && e.clicks?.length && Date.now() - e.clicks.at(-1) < RESUME_HOURS * 3600000) return { sinceRow: e.sinceRow, clicks: e.clicks };
  return null;
}

async function runRetries() {
  const due = Object.values(await readLedger()).filter(e => e.stage === "retry" && e.nextAt <= Date.now());
  if (!due.length) return;
  // 电脑没网：等有网再下，不算次数。最多等 20 分钟（有的电脑有网也报没网）；你自己点的不等
  if (navigator.onLine === false && due.every(e => e.tries > 0 && Date.now() - e.at < 20 * 60000)) {
    await withLedger(all => { for (const e of due) if (all[e.key]?.stage === "retry") all[e.key].nextAt = Date.now() + OFFLINE_WAIT_SECONDS * 1000; });
    return;
  }
  const direct = due.filter(e => !e.relink && e.url && e.sure);
  if (direct.length) {
    await startAutoWatch();
    await addAutoWatchExpected(direct.length);
    for (const e of direct) {
      const oldId = e.dlId;
      await setEntry(e.key, { dlId: null, stage: "zip" });
      if (oldId) await chrome.downloads.cancel(oldId).catch(() => {});      // 旧的那个别留着，免得下出两份
      try { await noteDownload(e.key, await chrome.downloads.download({ url: e.url, conflictAction: "uniquify", saveAs: false })); }
      catch (_) { await addAutoWatchExpected(-1); await withLedger(all => { if (all[e.key]) zipFailed(all[e.key], "浏览器没有开始下", { relink: true }); }); }
      await wait(300);
    }
    if (!planDownloadRunning) await endAutoWatch();
  }
  // 要回打包记录里重新拿的：一天一批，当前这批没结束就等下次
  const rest = due.filter(e => !direct.includes(e));
  if (!rest.length || printThenRunning) return;
  const date = rest[0].date, list = rest.filter(e => e.date === date);
  if (planDownloadRunning && !(currentBatch && currentBatch.date === date)) return;
  const page = await findPlanPage(date, list.map(e => e.tabId));
  if (planDownloadRunning && !(currentBatch && currentBatch.date === date) || printThenRunning) return;    // 找页面的这一下，别的下载开始了
  // 没有压缩包记录的要在计划页面上点，页面不在就点不了
  const stuck = page?.frameId !== undefined && page.frameId !== null ? [] : page ? list.filter(e => !resumeOf(e)?.rowId) : list;
  if (stuck.length) await withLedger(all => {
    for (const e of stuck) if (all[e.key]?.stage === "retry") setBad(all[e.key], "batch", `${e.why ? `${e.why}；` : ""}计划页面没开着：打开生产计划，搜 ${date}，再点「再试一次」`, { relink: true, watchAgain: true });
  });
  const go = list.filter(e => !stuck.includes(e));
  if (!go.length) return;
  const plans = go.map(e => ({ id: e.id, title: e.title, resume: resumeOf(e) }));
  for (const e of go) if (e.dlId) await chrome.downloads.cancel(e.dlId).catch(() => {});
  if (planDownloadRunning && currentBatch) { await noteStart(date, plans, { again: true }); currentBatch?.add.push(...plans); return; }     // 正好收尾了也没关系，下次接着
  startBatch({ sourceTabId: page.tabId, planFrameId: page.frameId ?? null, date, plans, fromWatch: true, again: true });
}

// 找开着的、正好是这个日期的计划页面；没有的话随便一个公司页面也行（只够重新拿下载地址）
async function findPlanPage(date, prefer = []) {
  let any = null;
  const tabs = await chrome.tabs.query({}).catch(() => []);
  for (const tab of tabs.sort((a, b) => prefer.includes(b.id) - prefer.includes(a.id))) {
    if (!isCompanyUrl(tab.url || "") || tab.discarded || ownTabIds.has(tab.id)) continue;
    try {
      const target = { tabId: tab.id, allFrames: true };
      await within(8000, chrome.scripting.executeScript({ target, files: ["plan_reader.js"] }), "看计划页面");
      const got = await within(8000, chrome.scripting.executeScript({ target, func: () => { const r = collectPlanData(); return r && { date: r.date, n: r.planCount, visible: r.visible }; } }), "看计划页面");
      const good = got.filter(r => r.result?.date === date && r.result.n).sort((a, b) => b.result.visible - a.result.visible)[0];
      if (good) return { tabId: tab.id, frameId: good.frameId };
      any = any || { tabId: tab.id, frameId: null };
    } catch (_) {}
  }
  return any;
}

// 「再试一次」（插件里的红框、右下角的通知）。只动没弄成的那些
async function retryPlans(keys) {
  if (updateSwapping) return { ok: false, message: "插件正在换新版，几秒后再点一次。" };
  const zhuan = await withLedger(all => {
    const again = [];
    let organize = false;
    for (const e of lostList(all)) {
      if (keys && !keys.includes(e.key)) continue;
      if (["unzip", "zhuanps"].includes(e.kind)) { Object.assign(e, { stage: "got", kicked: Date.now(), gotAt: Date.now(), reason: "", at: Date.now() }); organize = true; }
      else if (e.kind === "psd") { Object.assign(e, { stage: "psd", reason: "正在再转一次", nextAt: Date.now() + 600000, at: Date.now() }); again.push(e.key); }
      else Object.assign(e, { stage: "retry", tries: 0, resumes: 0, startedAt: Date.now(), nextAt: Date.now(), reason: "你点了再试一次", at: Date.now() });
    }
    return organize || again.length ? again : null;
  });
  if (zhuan) {
    const r = runZhuanPS("", false, { again: zhuan });
    if (!r.ok) await zhuanpsLost(zhuan, r.message);
  }
  ledgerSoon();
  return { ok: true };
}
const dropPlans = keys => withLedger(all => { for (const k of keys || []) if (all[k]?.stage === "bad") Object.assign(all[k], { stage: "dropped", at: Date.now() }); });

// ---------- 整理转PS 的结果记回每个计划 ----------
// 交给本地助手的：这次要整理的压缩包（完整路径）、要数一数转好没有的文件夹
async function zhuanpsWork(again = []) {
  const list = Object.values(await readLedger());
  const got = list.filter(e => e.stage === "got" && e.path), psd = list.filter(e => e.folder && (e.stage === "psd" || e.stage === "bad" && e.kind === "psd"));
  return { keys: got.map(e => e.key), again, expect: got.map(e => e.path), folders: psd.map(e => e.folder), againFolders: psd.filter(e => again.includes(e.key)).map(e => e.folder) };
}
function noteZhuanps(work, plans, text, waitPs = false) {
  const psError = text.match(/Photoshop 转PS 出错：([^\n（]*)/)?.[1] || (/没找到 Photoshop/.test(text) ? "没找到 Photoshop" : "");
  const psWhy = text.match(/Photoshop 记下的原因：([^\n]*)/)?.[1];
  return withLedger(all => {
    const checkPsd = (e, r) => {
      if (!r.left) { delete e.waitPs; Object.assign(e, { stage: "done", kind: "", reason: "", folder: r.folder, at: Date.now() }); return; }
      // odd：重转过一次，存出来的还是查不过。没删、也不再自动转，等人看一眼
      const odd = r.odd || 0, more = r.left - odd, look = odd ? `${odd} 张 PSD 重转过一次，还是像没存完。请在 Photoshop 里打开看一眼：是好的就点「不用管了」，是坏的点「再试一次」` : "";
      const reason = [more && `${more} 张图没转成${psError || psWhy ? `：${psError || psWhy}` : ""}`, look, !more && psError && work.again.includes(e.key) && `这次没转：${psError}`].filter(Boolean).join("；");
      e.folder = r.folder;
      // 还没选用哪个 Photoshop：不算没转成，选好了接着转（ps_pick_bg.js）
      if (waitPs) { Object.assign(e, { stage: "psd", kind: "psd", waitPs: true, nextAt: Date.now() + 30 * 86400000, reason: `${r.left} 张图等你选用哪个 Photoshop`, at: Date.now() }); return; }
      delete e.waitPs;
      if (!odd && !psError && !e.psdTries) Object.assign(e, { stage: "psd", kind: "psd", psdTries: 1, nextAt: Date.now() + PSD_AGAIN_SECONDS * 1000, reason: `${reason}，等一会儿自动再转`, at: Date.now() });
      else if (e.stage !== "bad" || e.reason !== reason) setBad(e, "psd", reason);
    };
    for (const key of work.keys) {
      const e = all[key];
      if (e?.stage !== "got") continue;
      const r = plans.find(x => x.zip && x.zip === fileOf(e.path));
      e.dlId = null;       // 下载这一步已经过去了
      if (!r) zipFailed(e, "压缩包不见了，没整理到");
      else if (r.opened === false) zipFailed(e, "压缩包打不开，没下全");
      else if (r.bad) setBad(e, "unzip", `${r.bad} 张图没解压出来：${r.why || ""}`);
      else if (!r.images) setBad(e, "zip", "压缩包里没有图", { relink: true, watchAgain: false });
      else checkPsd(e, r);
    }
    for (const e of Object.values(all)) {
      if (!e.folder || work.keys.includes(e.key) || !(e.stage === "psd" || e.stage === "bad" && e.kind === "psd")) continue;
      const r = plans.find(x => x.folder === e.folder);
      if (r) checkPsd(e, r);
    }
  });
}
// 整理没做成（本地助手没装、中途断开）：压缩包在，但还没整理
function zhuanpsLost(again, reason, keys) {
  return withLedger(all => {
    for (const e of Object.values(all)) {
      if (e.stage === "got" && (!keys || keys.includes(e.key))) setBad(e, "zhuanps", `压缩包下好了，${reason}`);
      else if (e.stage === "psd" && again.includes(e.key)) setBad(e, "psd", reason);
    }
  });
}

// ---------- 盯新计划、自动更新要问的 ----------
// 盯新计划：这个计划还用不用交给下载。真的下完才算处理好；没下成的过一会儿再交，越隔越久（2、5、15、30 分钟），不会一直催网站
const WATCH_AGAIN_MINUTES = [2, 5, 15, 30];
function ledgerHandled(e, since) {
  if (!e) return false;
  if (LEDGER_ACTIVE.includes(e.stage)) return true;
  if (e.startedAt < since) return false;
  if (e.stage !== "bad" || !e.watchAgain) return true;      // 你取消的、磁盘满的、没转好的：等你
  return Date.now() - e.badAt < WATCH_AGAIN_MINUTES[Math.min(e.fails || 1, WATCH_AGAIN_MINUTES.length) - 1] * 60000;
}
const ledgerBusy = async () => Object.values(await readLedger()).some(e => LEDGER_ACTIVE.includes(e.stage) && Date.now() - e.at < 30 * 60000);

chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === "planLedger") ledgerTick(); });
// 后台刚启动（background.js 最后调用）：上次说到一半的「正在…」不能一直挂着；没弄完的接着弄
async function startLedger() {
  const all = Object.values(await readLedger());
  const st = (await chrome.storage.local.get(DOWNLOAD_STATE_KEY))[DOWNLOAD_STATE_KEY];
  const going = all.filter(e => ["submit", "wait", "pack"].includes(e.stage));
  if (st?.running && !planDownloadRunning && !zhuanpsPort) {
    const bad = lostList(all);
    await setPlanDownloadState(going.length ? `插件重新启动过，接着下还没下完的 ${going.length} 个计划…` : bad.length ? `${lostText(bad)}。` : "插件重新启动过，刚才那一步没有做完。", { running: going.length > 0, error: !going.length, ...(!going.length && bad.length ? { brief: "" } : {}) });
  }
  if (all.some(e => LEDGER_ACTIVE.includes(e.stage))) { armLedger(); ledgerSoon(3000); }
}
