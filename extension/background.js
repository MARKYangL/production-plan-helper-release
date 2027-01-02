// 共用：displayRange（plan_reader.js）、Excel 生成（xlsx.js）；自动更新（updater.js）；另外两个工具（tools_bg.js）；每个计划走到哪一步、没下成的再试（ledger.js，文字在 lost.js）；给排版工具查漏用的当天清单（plan_list.js）
importScripts("plan_reader.js", "xlsx.js", "updater.js", "lost.js", "ledger.js", "plan_list.js", "tools_bg.js", "ps_pick_bg.js");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const DOWNLOAD_STATE_KEY = "planDownloadState";
const LOG_PATH = "/orders/mutidownloadlog?ref=addtabs";

function isCompanyUrl(url) {
  try { const u = new URL(url); return u.protocol === "https:" && (u.hostname === "haoyipod.com" || u.hostname.endsWith(".haoyipod.com")); }
  catch (_) { return false; }
}

function logUrlFor(sourceUrl) {
  const url = new URL(sourceUrl);
  const entry = url.pathname.match(/^(.*?\.php)/)?.[1] || "/hyadmin.php";
  return `${url.origin}${entry}${LOG_PATH}`;
}
let planDownloadRunning = false;
let printThenRunning = false;       // 「打印并下载」正在点「继续打印」，还没轮到下载
let currentBatch = null;
// 插件自己开的标签页（打包记录页、补图时的计划详情页）。批量“继续打印”会自动关打印窗口，
// 这些页不是打印窗口，绝不能关：按网址和标签页编号两重登记。
const ownTabUrls = new Map(), ownTabIds = new Map();   // 网址 → 开着几个；标签页编号 → 网址
async function openOwnTab(props) {
  ownTabUrls.set(props.url, (ownTabUrls.get(props.url) || 0) + 1);
  let tab;
  try { tab = await chrome.tabs.create(props); }
  catch (e) { const n = ownTabUrls.get(props.url) - 1; if (n > 0) ownTabUrls.set(props.url, n); else ownTabUrls.delete(props.url); throw e; }
  ownTabIds.set(tab.id, props.url);
  return tab;
}
chrome.tabs.onRemoved.addListener(tabId => {
  const url = ownTabIds.get(tabId);
  if (url === undefined) return;
  ownTabIds.delete(tabId);
  const n = (ownTabUrls.get(url) || 1) - 1;
  if (n > 0) ownTabUrls.set(url, n); else ownTabUrls.delete(url);
});
// 对计划页面的操作（点下载、刷新列表）一个一个来，避免刷新时正好在点按钮
let pageQueue = Promise.resolve();
function withPage(fn) { const r = pageQueue.then(fn, fn); pageQueue = r.catch(() => {}); return r; }

// brief：红框里已经写着的不再说一遍，插件窗口只显示这一句（ledger.js 的 allInBox）；briefError：这一句本身也是出错
async function setPlanDownloadState(message, extra = {}) {
  await chrome.storage.local.set({ [DOWNLOAD_STATE_KEY]: { message, updatedAt: Date.now(), running: true, ...extra } });
}

function clickContinueDownloads(planIds) {
  const getId = card => {
    const title = card.querySelector(".title-left")?.innerText?.trim() ?? "未命名计划";
    const code = title.match(/】([^，,]+)[，,]/)?.[1] ?? "";
    return card.getAttribute("data-plan_id") || `${code}|${title}`;
  };
  const clicked = [], skipped = [], missing = [], notReadyList = [];      // clicked 里的 at：几点点的
  const closeBox = async box => {
      // 关掉提示：有“取消”就点取消（绝不点“确定/继续”），只有一个按钮就点它，再不行直接移除
      const btns = [...box.querySelectorAll(".layui-layer-btn a, .modal-footer button, .bootbox button, .sweet-alert button")];
      const cancel = btns.find(b => /取消|关闭|否|知道|好的/.test(b.textContent || "")) || box.querySelector(".layui-layer-btn1");
      if (cancel) cancel.click();
      else if (btns.length === 1 && !/继续|下载|确定要/.test(btns[0].textContent || "")) btns[0].click();
      else box.querySelector(".layui-layer-close, .close")?.click();
      await wait(200);
      if (box.classList.contains("layui-layer")) {
        // 弹框后面的灰色遮罩也去掉，不然网页点不动
        const idx = box.getAttribute("times");
        if (idx) box.ownerDocument.querySelector(`.layui-layer-shade[times="${idx}"]`)?.remove();
        if (box.isConnected) box.remove();
      }
  };

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  return (async () => {
    // 上次点完后才慢慢弹出来的“未生成”提示，先关掉
    { const docs = [document]; try { if (top.document !== document) docs.push(top.document); } catch (_) {}
      for (const box of docs.flatMap(d => [...d.querySelectorAll(".layui-layer, .modal.in, .bootbox, .sweet-alert")]))
        if (/未生成/.test(box.innerText || box.textContent || "")) await closeBox(box); }
    for (const id of planIds) {
      const card = [...document.querySelectorAll(".plan-item")].find(item => getId(item) === id.id);
      if (!card) { missing.push(id); continue; }
      const control = card.querySelector(".download-func");
      const label = (control?.innerText || control?.textContent || "").replace(/\s+/g, "").trim();
      if (!control || !["继续下载", "重新下载"].includes(label) || control.disabled) { skipped.push({ ...id, state: label || "未识别" }); continue; }
      // 点之前记下已有的弹框/提示，点之后只看新出来的
      const docs = [document]; try { if (top.document !== document) docs.push(top.document); } catch (_) {}
      const boxSel = ".layui-layer, #toast-container .toast, .toast-message, .sweet-alert, .modal.in, .bootbox";
      const before = new Set(docs.flatMap(d => [...d.querySelectorAll(boxSel)]));
      const countNotReady = () => docs.reduce((n, d) => n + ((d.body?.innerText || "").match(/未生成/g) || []).length, 0);
      const baseCount = countNotReady();
      const clickedAt = Date.now();
      control.click();
      let notReady = "";
      for (let t = 0; t < 10 && !notReady; t++) {
        await wait(250);
        const native = String(document.documentElement.getAttribute("data-hy-dialog") || "");
        const [nativeMsg, nativeAt] = [native.replace(/\|\d+$/, ""), Number(native.match(/\|(\d+)$/)?.[1] || 0)];
        if (nativeAt >= clickedAt && /未生成/.test(nativeMsg)) { notReady = nativeMsg; break; }
        for (const box of docs.flatMap(d => [...d.querySelectorAll(boxSel)])) {
          const text = (box.innerText || box.textContent || "").trim();
          if (before.has(box) || !/未生成/.test(text)) continue;
          notReady = text;
          await closeBox(box);
          break;
        }
        if (!notReady && countNotReady() > baseCount) notReady = "稿件未生成";
      }
      if (notReady) { notReadyList.push({ ...id, note: notReady.replace(/\s+/g, " ").slice(0, 60) }); continue; }
      clicked.push({ ...id, at: clickedAt });
    }
    return { clicked, skipped, missing, notReady: notReadyList };
  })();
}

// 网页用浏览器自带的 alert/confirm 提示“未生成”时：记下文字，confirm 一律回答“取消”，不会下载不完整的稿件
function installDialogHook() {
  if (window.__hyDialogHook) return true;
  window.__hyDialogHook = true;
  const rec = m => document.documentElement.setAttribute("data-hy-dialog", `${String(m)}|${Date.now()}`);
  const oa = window.alert, oc = window.confirm;
  window.alert = function (m) { rec(m); if (/未生成/.test(String(m))) return; return oa.apply(this, arguments); };
  window.confirm = function (m) { rec(m); if (/未生成/.test(String(m))) return false; return oc.apply(this, arguments); };
  return true;
}

async function preparePackLogTable() {
  const table = /mutidownloadlog/i.test(location.pathname) ? document.querySelector("#table") : null;
  const search = document.querySelector("#common_search");
  const bodyText = document.body?.innerText || "";
  if (!table && /没有权限|无权限|权限不足|No permission/i.test(bodyText)) return { ready: true, denied: true };
  if (!table) return { ready: false };
  // 网站的钟和这台电脑的钟差多少（毫秒）：电脑时间不准，也认得出哪个是刚打包的。问不到就是 null
  const clock = Promise.race([new Promise(resolve => setTimeout(() => resolve(null), 4000)), (async () => {
    try {
      const sent = Date.now(), res = await fetch(location.href, { method: "HEAD", cache: "no-store", credentials: "include" });
      const at = Date.parse(res.headers.get("date") || "");
      return at ? at + 500 - (sent + Date.now()) / 2 : null;
    } catch (_) { return null; }
  })()]);
  // 权限低的账号页面可能没有高级搜索，直接读当前表格。
  if (!search) return { ready: true, offset: await clock };
  for (const [id, value] of [["download_type", "1"], ["origin_type", "2"], ["status", ""]]) {
    const select = document.getElementById(id);
    if (select) { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); }
  }
  const zipName = document.getElementById("zipname");
  if (zipName) zipName.value = "";
  search.click();
  await new Promise(resolve => setTimeout(resolve, 1000));
  const pageSize = document.querySelector(".page-list .page-size");
  if (pageSize?.textContent?.trim() !== "100") {
    document.querySelector(".page-list .dropdown-toggle")?.click();
    const option = [...document.querySelectorAll(".page-list .dropdown-menu a")].find(a => a.textContent.trim() === "100");
    option?.click();
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return { ready: true, offset: await clock };
}

async function collectPackLogRows(refresh = false) {
  const table = document.querySelector("#table");
  if (!table || !/mutidownloadlog/i.test(location.pathname)) return { ready: false, rows: [] };
  // 不同账号看到的列可能不同（例如少了“管理员”列），按表头文字找列，找不到再用原来的位置。
  const clean = text => String(text || "").replace(/\s+/g, "");
  let headers = [...table.querySelectorAll("thead th")].map(th => clean(th.innerText || th.textContent));
  if (!headers.some(Boolean)) headers = [...document.querySelectorAll(".fixed-table-header thead th")].map(th => clean(th.innerText || th.textContent));
  const lower = headers.map(h => h.toLowerCase());
  const column = (names, fallback) => {
    for (const name of names) { const i = lower.indexOf(name.toLowerCase()); if (i >= 0) return i; }
    for (const name of names) { const i = lower.findIndex(h => h.includes(name.toLowerCase())); if (i >= 0) return i; }
    return fallback;
  };
  const col = {
    createdAt: column(["创建时间", "添加时间", "时间"], 1),
    fileName: column(["压缩包名称", "文件名", "压缩包名", "名称"], 2),
    type: column(["Download_type", "下载类型", "类型"], 3),
    origin: column(["来源类型", "来源"], 4),
    status: column(["状态", "打包状态"], 6),
    downloaded: column(["是否下载", "下载状态", "已下载"], 9),
    link: column(["下载链接", "链接"], 7)
  };
  if (refresh) {
    document.querySelector("#toolbar .btn-refresh")?.click();
    await new Promise(resolve => setTimeout(resolve, 700));
    document.querySelector("#common_search")?.click();
    await new Promise(resolve => setTimeout(resolve, 900));
  }
  const rows = [];
  // 新打包记录按时间倒序显示，刷新后只检查第一页，避免翻阅旧记录。
  for (const row of [...document.querySelectorAll("#table tbody tr")]) {
    const cells = [...row.querySelectorAll("td")];
    if (cells.length < 3) continue;
    const link = row.querySelector('a[title="下载"]') || [...row.querySelectorAll("a[href*='/ids/']")].find(a => clean(a.innerText || a.textContent) === "下载");
    const href = link?.getAttribute("href") || "";
    // 还在打包的行可能没有「下载」：别的按钮上也有编号；都没有就先空着，但这一行不能当作不存在
    const id = href.match(/ids\/(\d+)/)?.[1] || [...row.querySelectorAll("a[href*='/ids/']")].map(a => a.getAttribute("href")?.match(/ids\/(\d+)/)?.[1]).find(Boolean) || "";
    const cell = i => cells[i]?.innerText?.trim() || "";
    if (!id && !cell(col.fileName)) continue;
    rows.push({
      id,
      createdAt: cell(col.createdAt),
      fileName: cell(col.fileName),
      type: cell(col.type),
      origin: cell(col.origin),
      status: cell(col.status),
      downloaded: cell(col.downloaded),
      link: cell(col.link),
      href
    });
  }
  // empty：网站明确说没有记录（不是还在加载）
  const loading = !!document.querySelector(".fixed-table-loading")?.getClientRects().length;
  return { ready: true, rows, empty: !rows.length && !loading && !!document.querySelector("#table tbody tr.no-records-found") };
}

// need：{ 编号: { min: 最早可以是哪天打包的, day: 表格里的下载链接写着哪天 } }。最后真正要下的地址再核对一次，
// 比 min 早、或者看不出是哪天的，都不下（refused）
async function clickPackDownloadLinks(ids, need) {
  // 打包记录页是嵌在后台大框架里的；只在真正有打包记录表格的那一层点，其它层返回“没准备好”
  if (!/mutidownloadlog/i.test(location.pathname) || !document.querySelector("#table")) return { ready: false };
  const clicked = [], missing = [], links = [], refused = [];
  for (const id of ids) {
    const link = [...document.querySelectorAll('#table a[title="下载"], #table a[href*="/ids/"]')].find(item => item.getAttribute("href")?.match(/\/ids\/(\d+)/)?.[1] === String(id) && (item.title === "下载" || (item.innerText || item.textContent || "").replace(/\s+/g, "") === "下载"));
    if (!link) { missing.push(id); continue; }
    // 2026-12 起网站的“下载”按钮：先请求这个地址（网站记成“已下载”），再用 window.open 打开返回的 zip_link。
    // 插件替它点时没有真正的鼠标点击，window.open 会被浏览器拦掉，文件下不下来。
    // 所以自己请求这个地址、拿到 zip_link，交给插件用浏览器下载；拿不到时再照老办法点按钮。
    let zip = "";
    try {
      const res = await fetch(link.href, { method: "POST", credentials: "include", headers: { "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }, body: `ids=${encodeURIComponent(id)}` });
      const ret = await res.json();
      const url = ret?.zip_link || ret?.data?.zip_link || ret?.url || "";
      if (Number(ret?.code) === 1 && /^https?:\/\//.test(url)) zip = url;
    } catch (_) {}
    const day = zip ? zip.match(/ziptemp(?:\/|%2F)(\d{8})(?:\/|%2F)/i)?.[1] || "" : need[id].day;
    if (!day || day < need[id].min) { refused.push({ id, day }); continue; }
    if (zip) links.push({ id, url: zip });
    else link.click();
    clicked.push(id);
    await new Promise(resolve => setTimeout(resolve, zip ? 300 : 1200));
  }
  // 刷新一下表格，让“是否下载”显示成“已下载”（和网站自己点下载后一样）
  if (links.length) document.querySelector(".btn-refresh")?.click();
  return { ready: true, clicked, missing, links, refused };
}

// 下载链接 ziptemp/20261228/ 里的日期：打包那一刻的中国日期（不是计划日期）
const packDay = url => String(url || "").match(/ziptemp(?:\/|%2F)(\d{8})(?:\/|%2F)/i)?.[1] || "";
const chinaDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, "");

// 打包文件名 = 计划名 + “-6位随机数” + “【仓库】” + .zip，例如
// “甲-7，示例计划-123456【某某仓库】.zip”。去掉后缀才能和计划名精确比较。
function packBaseName(fileName) {
  return normalizePackName(fileName).replace(/-\d{6}(【[^】]*】)?$/, "");
}

function normalizePackName(value) {
  return String(value || "").replace(/\.zip$/i, "").replace(/\s+/g, "").replace(/^【\d+】/, "").normalize("NFKC");
}

async function executeInPackFrame(tabId, func, args = [], requireRows = false) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args });
    const found = results.find(item => item.result?.ready && (!requireRows || item.result.rows));
    if (found?.result.denied) throw new Error("当前登录账号没有“打包记录”页面的权限，无法自动下载。请换有权限的账号，或请管理员给这个账号开通“打包记录”权限。");
    if (found) return found.result;
    await wait(750);
  }
  throw new Error("打包记录页面未能加载，无法读取新生成的文件。请确认当前账号能手动打开“打包记录”页面。");
}

// 稿件还在制作时（网站提示“未生成”）：每分钟重试一次，最多等 90 分钟
let RETRY_SECONDS = 60;
let NO_RECORD_SECONDS = 90;
let RECHECK_SECONDS = 20;
const PACKING_EXTRA_MINUTES = 20;
const MAX_WAIT_MINUTES = 90;
const SILENT_CLICKS = 4;            // 点了「下载」、打包记录里却一直没有它：最多点这么多次（大约 10 分钟），再点只会在网站上多打包
let planDownloadStop = false;
const shortName = title => String(title || "").replace(/^【[^】]*】\s*/, "");
function waitingText(all, silent, done, startedAt) {
  const waiting = all.filter(p => !silent.has(p.id)), quiet = all.filter(p => silent.has(p.id));
  if (quiet.length) {
    const text = `${quiet.length} 个计划点了「下载」，打包记录里还没有它，过一会儿再点一次：${quiet.map(p => `${shortName(p.title)}（点了 ${silent.get(p.id)} 次）`).join("、")}。`;
    return waiting.length ? `${waitingText(waiting, new Map(), done, startedAt)}\n${text}` : `${done ? `已有 ${done} 个计划打包好并开始下载。` : ""}${text}`;
  }
  const mins = Math.floor((Date.now() - startedAt) / 60000);
  return `${done ? `已有 ${done} 个计划打包好并开始下载。` : ""}${waiting.length} 个计划稿件还在制作（网站提示“未生成”），插件每分钟自动再试，好了马上下载（已等 ${mins} 分钟，最多等 ${MAX_WAIT_MINUTES} 分钟）：${waiting.map(p => shortName(p.title)).join("、")}。\n请别关计划页面，也别在那一页换日期。`;
}

async function runPlanDownloadBatch(message) {
  const sourceTab = await chrome.tabs.get(message.sourceTabId);
  if (!isCompanyUrl(sourceTab.url)) throw new Error("请先打开公司生产计划页面并搜索好日期。");
  // 计划日期，例如 2026-12-09 → 20261209；下载链接路径里是 /ziptemp/20261209/，可据此排除别的日期的同名文件。
  const planDay = String(message.date || "").replace(/-/g, "");
  const plans = (message.plans || []).map(plan => {
    const planNo = String(plan.title || "").match(/【(\d+)】/)?.[1] || "";
    return { ...plan, alias: normalizePackName(plan.title), planNo, day: /^\d{8}$/.test(planDay) ? planDay : planNo.slice(0, 8) };
  });
  if (!plans.length) throw new Error("没有收到需要下载的已选计划。");
  const date = message.date;
  const enrich = plan => { const planNo = String(plan.title || "").match(/【(\d+)】/)?.[1] || ""; return { ...plan, alias: normalizePackName(plan.title), planNo, day: /^\d{8}$/.test(planDay) ? planDay : planNo.slice(0, 8) }; };
  currentBatch = { tabId: message.sourceTabId, date, add: [] };
  await noteStart(date, plans, { again: message.again, tabId: message.sourceTabId });
  // 从点“下载”这一刻开始盯压缩包：网站打包完成后有时会自己下载，插件点的也算
  await startAutoWatch();

  await setPlanDownloadState(`准备下载 ${plans.length} 个计划，先检查打包记录第一页…`);
  let logTab, clockOffset = null;
  const openLog = async () => {
    logTab = await openOwnTab({ url: logUrlFor(sourceTab.url), active: false, windowId: sourceTab.windowId }).catch(() => openOwnTab({ url: logUrlFor(sourceTab.url), active: false }));
    const prepared = await executeInPackFrame(logTab.id, preparePackLogTable);
    if (!prepared.ready) throw new Error("无法打开打包记录筛选页面。");
    clockOffset = prepared.offset ?? clockOffset;
  };
  // 打包记录页中途被关掉：重新打开接着看，不让整批停在这里
  let reopened = 0;
  const inLog = async (...args) => {
    try { return await executeInPackFrame(logTab.id, ...args); }
    catch (e) {
      if (reopened >= 5 || await chrome.tabs.get(logTab.id).then(() => true, () => false)) throw e;
      reopened++; await openLog();
      return await executeInPackFrame(logTab.id, ...args);
    }
  };
  await openLog();
  // 每天的计划标题经常一样（例如“甲-1，大组1001多件”），压缩包名里没有计划编号和计划日期。
  // 所以每次都由插件自己提交打包，要过两道锁才下，宁可不下也不能下成别的日期的：
  // 1. 这一行的编号比点「下载」之前见过的最大编号还大。只看“刚才表里没有”不行：表格先出一小页，后来才出满 100 行，昨天的就成了“新的”。
  // 2. 下载链接里的打包日期（中国日期）不早于点「下载」那天。它不是计划日期，昨天的计划今天又打包一次也是今天，所以只能当第二道。
  // 再按“去掉随机数和仓库后缀后完全同名”匹配，避免“大组1001多件”误配到“大组1001多件-很多件”。
  let logTop = 0, logPending = new Set(), logReadAt = 0;       // 见过的最大编号；还没有编号的行（按压缩包名记）；几点读的
  const readLog = async refresh => {
    const snap = await inLog(collectPackLogRows, [refresh], true);
    logTop = Math.max(logTop, ...snap.rows.map(row => Number(row.id) || 0));
    logPending = new Set(snap.rows.filter(row => !row.id).map(row => row.fileName));
    logReadAt = Date.now();
    return snap;
  };
  // 一行都没读到：多半还在加载，这时不知道哪些是旧的，不能点。网站明确说没有记录（连着 3 次）才算真的是空的
  let emptyStart = false;
  for (let snap = await readLog(false), n = 0, none = 0; !snap.rows.length; n++) {
    none = snap.empty ? none + 1 : 0;
    if (none >= 3) { emptyStart = true; break; }
    if (n >= 12) throw new Error("打包记录一直没加载出来，认不出哪些是旧的，所以没有下载。看一下网络，再点「再试一次」");
    await wait(1000);
    snap = await readLog(true);
  }
  // 压缩包名里带【计划编号】时（老格式），编号必须对得上；不带编号就按名称认
  const newestMatch = (plan, rows) => {
    const usable = rows.filter(row => {
      const nos = [...String(row.fileName).matchAll(/【(\d+)】/g)].map(m => m[1]);
      return !nos.length || !plan.planNo || nos.includes(plan.planNo);
    });
    return usable.find(row => packBaseName(row.fileName) === plan.alias)
      || usable.find(row => normalizePackName(row.fileName) === plan.alias)
      // 文件名格式对不上时的后备：包含计划名，且计划名后面紧接的不是别的文字（只能是 -6位数字 或 【；“-2件”是另一个计划）
      || usable.find(row => { const n = normalizePackName(row.fileName); const k = n.indexOf(plan.alias); return k >= 0 && /^(-\d{6}(?!\d)|【|$)/.test(n.slice(k + plan.alias.length)); });
  };

  // 打包记录里已有的旧记录一律不用（可能是别的日期的同名计划），每个计划都重新提交一次
  // 插件自己再试的（resume）：上次已经点过「下载」，先找上次之后出来的记录，找不到才重新提交，免得同一个计划打包两份
  const needsSubmit = plans.filter(p => !p.resume);

  const resubmitted = new Set();
  const clickedAt = new Map();
  // 每个计划：点之前打包记录到哪一行（base）、点了几次和几点点的（clicks）、只能是哪一行（only，再下同一个包）、见过的更早打包的同名包（oldSeen）
  const base = new Map(), clicks = new Map(), only = new Map(), oldSeen = new Map();
  const takeResumed = list => { for (const p of list) if (p.resume) {
    resubmitted.add(p.id); clickedAt.set(p.id, Date.now());
    clicks.set(p.id, p.resume.clicks?.length ? p.resume.clicks : [Date.now()]);
    if (p.resume.rowId) only.set(p.id, String(p.resume.rowId)); else base.set(p.id, { top: p.resume.sinceRow, names: new Set() });
  } };
  takeResumed(plans);
  // 最早可以是哪天打包的：第一次点的那一刻的中国日期（留 10 分钟，免得正好在中国半夜前后）
  const minDay = plan => chinaDay(Math.min(...clicks.get(plan.id)) + (clockOffset || 0) - 600000);
  // 创建时间是不是正好在点的那一下。网页写的是哪个时区不知道，所以只比 15 分钟以内的部分；看不出来就是 null
  const madeByClick = (plan, row) => {
    const t = row.createdAt.match(/\d{1,2}:(\d{2}):(\d{2})/);
    if (!t || clockOffset === null) return null;
    return clicks.get(plan.id).some(at => { const late = (((t[1] * 60 + +t[2] - (at + clockOffset) / 1000) % 900) + 900) % 900; return late <= 20 || late >= 895; });
  };
  // 这个计划对应打包记录里的哪一行。unsure：有几份同名的新记录，分不出哪份是这次点的
  const pickRow = (plan, rows, others) => {
    if (only.has(plan.id)) return { row: rows.find(r => r.id === only.get(plan.id)) };
    const from = base.get(plan.id);
    if (!from) return {};
    const fresh = rows.filter(r => (!r.id || Number(r.id) > from.top) && !from.names.has(r.fileName) && !others.has(r.id) && !failedRows.has(r.id));
    const first = newestMatch(plan, fresh);
    if (!first) return {};
    let same = fresh.filter(r => packBaseName(r.fileName) === packBaseName(first.fileName) && newestMatch(plan, [r]));
    const old = same.filter(r => packDay(r.link) && packDay(r.link) < minDay(plan));
    if (old.length) {
      oldSeen.set(plan.id, packDay(old[0].link)); same = same.filter(r => !old.includes(r));
      if (old.some(r => r.id === assigned.get(plan.id))) assigned.delete(plan.id);       // 还在打包时看不到日期，打包好才看出来
    }
    const times = clicks.get(plan.id).length;
    if (same.length > 1) {
      const mine = same.filter(r => madeByClick(plan, r));
      if (mine.length && mine.length <= times) same = mine;
      else if (same.length > times) return { unsure: true };
    }
    return { row: same.find(r => r.id && r.id === assigned.get(plan.id)) || same[0] };
  };
  let waiting = [];
  let recheck = [], recheckAt = 0;          // 按钮没认出来 / 页面上没找到的：可能网页正好在刷新，20 秒后再看一次
  const recheckedOnce = new Set(), packedAgain = new Set();     // packedAgain：分不出哪份是自己的，重新打包过一次
  // 每个计划认定一条打包记录就不再换（同事又打包一次，也不会下出两份）；failedRows：打包失败的那几条不再看
  const assigned = new Map(), matchedBy = new Map(), failedRows = new Set(), repacked = new Set(), packTries = new Map();
  // 没下成、不再等的计划：记下原因，从这一批里拿掉
  const lost = [];
  const forget = p => {
    triedIds.delete(assigned.get(p.id));        // 要再来一次的，同一条打包记录也得能再点
    plans.splice(0, plans.length, ...plans.filter(q => q.id !== p.id));
    waiting = waiting.filter(q => q.id !== p.id); recheck = recheck.filter(q => q.id !== p.id);
    for (const m of [assigned, matchedBy, clickedAt, packTries, base, clicks, only, oldSeen, silent, strange]) m.delete(p.id);
    for (const s of [resubmitted, recheckedOnce, repacked, packedAgain]) s.delete(p.id);
  };
  const giveUp = async (list, reason, extra) => {
    if (!list.length) return;
    await markBad(date, list, reason, extra);
    for (const p of list) { lost.push({ id: p.id, title: p.title, reason: typeof reason === "function" ? reason(p) : reason }); forget(p); }
  };
  const submit = async list => {
    if (message.planFrameId === null) { await giveUp(list, `计划页面没开着：打开生产计划，搜 ${date}，再点「再试一次」`); return { clicked: [], notReady: [] }; }
    // 点之前打包记录到哪一行：刚读过就用刚才的，不然再读一次。点过、只是一直没看到记录的，还从第一次点的时候算起
    if (Date.now() - logReadAt > 5000) await readLog(true);
    for (const p of list) { only.delete(p.id); if (!base.has(p.id) || !clicks.has(p.id)) base.set(p.id, { top: logTop, names: logPending }); }
    // 先记下「点过了」再去点：点到一半后台重启，也知道先去打包记录里找
    await withLedger(all => { for (const p of list) { const e = all[ledgerKey(date, p.id)]; if (e) Object.assign(e, { stage: "pack", clicked: true, rowId: null, sinceRow: base.get(p.id).top, clicks: [...clicks.get(p.id) || [], Date.now()], at: Date.now() }); } });
    try { await chrome.scripting.executeScript({ target: { tabId: message.sourceTabId, frameIds: [...new Set([message.planFrameId, 0])] }, func: installDialogHook, world: "MAIN" }); } catch (_) {}
    let result;
    try {
      result = await withPage(() => chrome.scripting.executeScript({ target: { tabId: message.sourceTabId, frameIds: [message.planFrameId] }, func: clickContinueDownloads, args: [list.map(({ id, title }) => ({ id, title }))] }));
    } catch (_) { result = []; }
    const r = result[0]?.result;
    if (!r) {
      // 只有这几个点不了；已经在打包、在下的照常
      await giveUp(list, `计划页面关掉了或换了页面：重新打开生产计划，搜 ${date}，再点「再试一次」`, { clicked: false });
      return { clicked: [], notReady: [] };
    }
    for (const p of r.clicked) { resubmitted.add(p.id); clickedAt.set(p.id, Date.now()); clicks.set(p.id, [...clicks.get(p.id) || [], p.at || Date.now()]); }
    const has = (items, p) => items.some(x => x.id === p.id);
    waiting = waiting.filter(p => !list.includes(p)).concat(list.filter(p => has(r.notReady, p)));
    recheck = recheck.filter(p => !list.includes(p));
    await withLedger(all => { for (const p of list) { const e = all[ledgerKey(date, p.id)]; if (e) Object.assign(e, has(r.clicked, p) ? { clicks: clicks.get(p.id) } : { clicked: false, stage: has(r.notReady, p) ? "wait" : "pack" }); } });
    const odd = list.filter(p => has(r.skipped, p) || has(r.missing, p));
    const first = odd.filter(p => !recheckedOnce.has(p.id));
    for (const p of first) { recheckedOnce.add(p.id); recheck.push(p); }
    if (first.length) recheckAt = Date.now() + RECHECK_SECONDS * 1000;
    const label = p => r.skipped.find(x => x.id === p.id)?.state;
    await giveUp(odd.filter(p => !first.includes(p)), p => label(p) ? `网页上的下载按钮是「${label(p)}」，点不了` : "网页上找不到这个计划了");
    return r;
  };
  planDownloadStop = false;
  if (needsSubmit.length) {
    await setPlanDownloadState(`正在提交打包：${needsSubmit.length} 个计划…`);
    await submit(needsSubmit);
  }

  await setPlanDownloadState(`正在检查 ${plans.length} 个已选计划的打包状态…`);
  const startedAt = Date.now();
  let timeoutAt = Date.now() + 10 * 60 * 1000;
  let nextRetry = Date.now() + RETRY_SECONDS * 1000;
  let matched = [];
  // 哪个打包完成就马上点它的“下载”，不用等全部打包完
  const downloadAction = { clicked: [], missing: [] };
  const triedIds = new Set();
  // 点了没有记录的：点过几次；打包记录里有同名的、但类型或来源和以前写的不一样的：写的是什么
  const silent = new Map(), strange = new Map();
  const downloadReady = async () => {
    const fresh = matched.map(item => item.row.id).filter(id => !triedIds.has(id));
    if (!fresh.length) return;
    fresh.forEach(id => triedIds.add(id));
    await rememberPackDates(matched.filter(m => fresh.includes(m.row.id)).map(m => m.row.fileName), message.date);
    await addAutoWatchExpected(fresh.length);       // 先记下要等这几个压缩包，再去点
    let r;
    const need = Object.fromEntries(matched.filter(m => fresh.includes(m.row.id)).map(m => [m.row.id, { min: minDay(m.plan), day: packDay(m.row.link) }]));
    try { r = await inLog(clickPackDownloadLinks, [fresh, need]); }
    catch (e) { await addAutoWatchExpected(-fresh.length); throw e; }
    // 网站给的地址是以前打包的，或者看不出是哪天的：不下，说清楚
    for (const { id, day } of r.refused) {
      const m = matched.find(m => m.row.id === id);
      await forgetPackDate(m.row.fileName);
      failedRows.add(id);
      await giveUp([m.plan], day ? `网站给的是 ${Number(day.slice(4, 6))}.${Number(day.slice(6))} 打包的旧文件，没有下` : "下载地址里看不出是哪天打包的，怕下错，没有下", { clicked: false, rowId: null, watchAgain: false });
    }
    if (r.refused.length) { await addAutoWatchExpected(-r.refused.length); matched = [...matchedBy.values()]; }
    // 网站返回的压缩包地址：由插件直接下载（不会被浏览器的弹窗拦截挡掉）
    const entryOf = id => { const m = matched.find(m => m.row.id === id); return { key: ledgerKey(date, m?.plan.id), info: { rowId: id, sure: true, fileName: m?.row.fileName || "", clicked: true } }; };
    for (const { id, url } of r.links || []) {
      const { key, info } = entryOf(id);
      try { await noteDownload(key, await chrome.downloads.download({ url, conflictAction: "uniquify", saveAs: false }), { ...info, url }); }
      catch (_) { r.clicked = r.clicked.filter(x => x !== id); r.missing.push(id); }
    }
    // 没拿到地址、点了网页按钮的：浏览器开始下时按压缩包名认（ledger.js）
    for (const id of r.clicked) if (!(r.links || []).some(l => l.id === id)) { const { key, info } = entryOf(id); await setEntry(key, { ...info, stage: "zip", dlId: null }); }
    // 没点到的：再试两次，还不行就过一会儿重新来
    for (const id of r.missing) {
      const m = matched.find(m => m.row.id === id); if (!m) continue;
      const n = (packTries.get(m.plan.id) || 0) + 1; packTries.set(m.plan.id, n);
      if (n < 3) { triedIds.delete(id); needPoll = true; }
      else await withLedger(all => { const e = all[ledgerKey(date, m.plan.id)]; if (e && e.stage !== "zip") { Object.assign(e, { rowId: id, sure: true, fileName: m.row.fileName }); zipFailed(e, "打包记录里的下载没点到", { relink: true }); } });
    }
    await addAutoWatchExpected(-r.missing.length);  // 没点到的不用等
    downloadAction.clicked.push(...r.clicked); downloadAction.missing.push(...r.missing);
  };
  let stopped = false, needPoll = true;
  while (true) {
    const now = Date.now();
    if (planDownloadStop) { stopped = true; break; }
    // “盯新计划”中途发现的新计划、要再试的计划：加进这一批，直接提交
    if (currentBatch?.add.length) {
      const book = await readLedger();
      // 这一批里已经在下、下好了的不重复；没下成、要再来一次的重新算
      const add = currentBatch.add.splice(0).filter((p, i, a) => a.findIndex(q => q.id === p.id) === i && (!plans.some(q => q.id === p.id) || p.resume || book[ledgerKey(date, p.id)]?.stage === "submit")).map(enrich);
      if (add.length) {
        add.forEach(p => { forget(p); const k = lost.findIndex(q => q.id === p.id); if (k >= 0) lost.splice(k, 1); });
        plans.push(...add);
        takeResumed(add);
        await setPlanDownloadState(`又发现 ${add.length} 个新计划，加进这一批：${add.map(p => shortName(p.title)).join("、")}`, { waiting: waiting.length });
        const fresh = add.filter(p => !p.resume);
        if (fresh.length) await submit(fresh);
        timeoutAt = Math.max(timeoutAt, Date.now() + 10 * 60 * 1000);
        needPoll = true;
      }
    }
    // 还在“打包中”的多等一会儿（最多 30 分钟），不在快打包好的时候走掉
    const packing = plans.some(p => assigned.has(p.id) && !matchedBy.has(p.id));
    if (now >= timeoutAt + (packing ? PACKING_EXTRA_MINUTES * 60000 : 0) && (!waiting.length || now >= startedAt + MAX_WAIT_MINUTES * 60000)) break;
    if (recheck.length && now >= recheckAt) { await submit(recheck.slice()); needPoll = true; }
    // 稿件还在制作的计划：每分钟再点一次“继续下载/重新下载”
    if (waiting.length && now >= nextRetry) {
      const r = await submit(waiting);
      if (r.clicked.length) timeoutAt = Math.max(timeoutAt, Date.now() + 10 * 60 * 1000);
      nextRetry = Date.now() + RETRY_SECONDS * 1000;
    }
    const waitingIds = new Set([...waiting, ...recheck].map(p => p.id));
    const active = plans.filter(p => !waitingIds.has(p.id));
    if (waiting.length && !recheck.length && !needPoll && matched.length === active.length) {
      // 只剩“还在制作”的计划：不用刷新打包记录，隔 20 秒保持后台不睡着
      await setPlanDownloadState(waitingText(waiting, silent, matched.length, startedAt), { waiting: waiting.length });
      await chrome.runtime.getPlatformInfo();
      await wait(Math.min(20000, Math.max(1000, nextRetry - Date.now())));
      continue;
    }
    needPoll = false;
    const snapshot = await readLog(true);
    const currentRows = snapshot.rows.filter(row => row.type === "生产稿件" && row.origin === "生产计划");
    const hasRecord = new Set(matchedBy.keys());
    const again = [], unsure = [];
    // 刚才说一条记录都没有，现在一下子出来很多：刚才其实没读到，分不清新旧
    if (emptyStart && snapshot.rows.length > [...clicks.values()].reduce((n, c) => n + c.length, 0)) {
      emptyStart = false;
      await giveUp(active.filter(p => !matchedBy.has(p.id)), "打包记录刚才没读全，认不准哪份是刚打包的，没有下", { clicked: false, rowId: null });
    }
    const book = await readLedger();
    for (const plan of active) {
      if (matchedBy.has(plan.id) || !plans.includes(plan)) continue;
      // 别的计划（包括别的日期的）已经认定的那几行不算
      const key = ledgerKey(date, plan.id);
      const taken = new Set([...[...assigned].filter(([id]) => id !== plan.id).map(([, row]) => row), ...Object.values(book).filter(e => e.key !== key && e.sure && e.rowId).map(e => String(e.rowId))]);
      const { row, unsure: mixed } = pickRow(plan, currentRows, taken);
      if (!row && !mixed && base.has(plan.id)) {
        const other = newestMatch(plan, snapshot.rows.filter(r => !currentRows.includes(r) && Number(r.id) > base.get(plan.id).top));
        if (other) strange.set(plan.id, `${other.type || "空"}、${other.origin || "空"}`);
      }
      if (mixed) { hasRecord.add(plan.id); unsure.push(plan); continue; }
      if (!row) { if (assigned.has(plan.id)) hasRecord.add(plan.id); continue; }
      hasRecord.add(plan.id); silent.delete(plan.id);
      if (!row.id) continue;          // 正在打包，还没有「下载」按钮
      if (row.status.includes("打包失败")) { failedRows.add(row.id); assigned.delete(plan.id); again.push(plan); continue; }
      if (assigned.get(plan.id) !== row.id) { assigned.set(plan.id, row.id); await setEntry(key, { rowId: row.id, sure: true }); }
      if (row.status.includes("打包完成")) matchedBy.set(plan.id, { plan, row });
    }
    matched = [...matchedBy.values()];
    // 网站打包失败：自动重新打包一次，还失败就不再催
    if (again.length) {
      await giveUp(again.filter(p => repacked.has(p.id)), "网站打包失败了两次", { clicked: false, rowId: null });
      const once = again.filter(p => plans.includes(p));
      once.forEach(p => repacked.add(p.id));
      if (once.length) { await submit(once); timeoutAt = Math.max(timeoutAt, Date.now() + 10 * 60 * 1000); }
    }
    // 有几份同名的新记录（同事正好也在打包同名的，可能是别的日期）：重新打包一次，只认那之后的；还分不出就不下
    if (unsure.length) {
      await giveUp(unsure.filter(p => packedAgain.has(p.id)), "打包记录里同时有几份同名的，认不准哪份是这天的，没有下", { clicked: false, rowId: null });
      const once = unsure.filter(p => plans.includes(p));
      for (const p of once) { packedAgain.add(p.id); assigned.delete(p.id); base.delete(p.id); clicks.delete(p.id); }
      if (once.length) { await submit(once); timeoutAt = Math.max(timeoutAt, Date.now() + 10 * 60 * 1000); }
    }
    // 过了 90 秒，只看到以前打包的同名包：再点也一样，直接说
    await giveUp(active.filter(p => plans.includes(p) && !hasRecord.has(p.id) && oldSeen.has(p.id) && Date.now() - (clickedAt.get(p.id) || Date.now()) > NO_RECORD_SECONDS * 1000), p => `只找到 ${Number(oldSeen.get(p.id).slice(4, 6))}.${Number(oldSeen.get(p.id).slice(6))} 打包的同名旧文件，没有下（电脑日期不对也会这样）`, { clicked: false, rowId: null, watchAgain: false });
    // 点了但 90 秒还一条新记录都没有：多半是网站后来才提示“未生成”，放回等待名单再试。
    // 已经有记录、还在“打包中”的不算（打包慢而已，再点会重复打包）
    // 点了几次都没有，就不再点了：每点一次网站可能都在打包，一直点下去没有尽头
    for (const plan of active) {
      if (!resubmitted.has(plan.id) || hasRecord.has(plan.id)) continue;
      if (Date.now() - (clickedAt.get(plan.id) || Date.now()) > NO_RECORD_SECONDS * 1000 && !waiting.includes(plan) && !recheck.includes(plan) && plans.includes(plan)) {
        const n = (clicks.get(plan.id) || []).length;
        if (n >= SILENT_CLICKS || strange.has(plan.id)) await giveUp([plan], strange.has(plan.id) ? `打包记录里有同名的，但「类型、来源」写的是「${strange.get(plan.id)}」，和以前不一样，没有下。可能网站改过这个页面，要改插件` : `点了 ${n} 次「下载」，打包记录里一直没有它。到「打包记录」看看有没有，再点「再试一次」`, { clicked: false, rowId: null, watchAgain: false });
        else { waiting.push(plan); clickedAt.delete(plan.id); silent.set(plan.id, n); }
      }
    }
    await downloadReady();
    const resolved = matched.length, total = plans.length + lost.length;
    const progress = waiting.length ? waitingText(waiting, silent, matched.length, startedAt) : `打包进度：已找到 ${resolved}/${total} 个计划记录，${matched.length} 个已完成并开始下载。`;
    await setPlanDownloadState(`${progress}${!waiting.length && lost.length ? `\n${lost.length} 个没下成：${lost.map(p => `${shortName(p.title)}（${p.reason}）`).join("、")}` : ""}`, { waiting: waiting.length, error: !!lost.length, ...(lost.length && await allInBox(date, lost) ? { brief: progress } : {}) });
    if (resolved === plans.length && matched.every(m => triedIds.has(m.row.id))) break;
    if (resolved < active.length) needPoll = true;
    await wait(4000);
  }

  await downloadReady();
  // 时间到了还没好的：一个一个写明为什么
  await giveUp(waiting.slice(), stopped ? "稿件还没生成好，你点了停止等待" : `稿件一直没生成好，等了 ${MAX_WAIT_MINUTES} 分钟`, { clicked: false, watchAgain: !stopped });
  await giveUp(plans.filter(p => !matchedBy.has(p.id)), p => stopped ? "你点了停止等待" : assigned.has(p.id) ? "网站一直没打包好" : "打包记录里一直没有它", { watchAgain: !stopped });
  // 这一批要收尾了：之后发现的新计划不再往这批里加；刚加进来还没处理的，ledger.js 会接着下
  currentBatch = null;
  // 告诉“自动整理转PS”这一批不会再点新的压缩包了：点过的都下完就整理
  const autoOn = (await endAutoWatch()) && downloadAction.clicked.length > 0;

  // 现在真的下完了几个（剩下的还在下；断了的 ledger.js 会自动再下）。都下完了才说「完成」
  const book = await readLedger(), entries = matched.map(m => book[ledgerKey(date, m.plan.id)]).filter(Boolean);
  const loading = entries.filter(e => ["zip", "retry", "pack"].includes(e.stage)).length;
  // 下好了的：没解压好、没转成 PSD 的，压缩包也是下好了的
  const loaded = entries.filter(e => ["got", "done", "psd"].includes(e.stage) || e.stage === "bad" && ["unzip", "zhuanps", "psd"].includes(e.kind)).length;
  // 先下好的可能早就整理过了：还有没下完的、下好还没整理的，才说会自动整理
  const willSort = autoOn && (loading || entries.some(e => e.stage === "got"));
  const total = plans.length + lost.length;
  lost.push(...entries.filter(e => e.stage === "bad"));
  const lostNote = lost.length ? `${lost.length} 个计划没下成：${lost.map(p => `${shortName(p.title)}（${p.reason}）`).join("、")}。\n` : "";
  const rest = `${lost.length || loading ? "" : "下载完成："}已选 ${total} 个计划，打包好 ${matched.length} 个${loading ? `，还有 ${loading} 个压缩包正在下载` : `，下好 ${loaded} 个压缩包`}。${stopped ? "你点了停止等待。" : ""}${willSort ? "\n这些压缩包下载完后，会自动整理转PS。" : ""}`;
  const summary = lostNote + rest;
  // 自动再下的只有断了的那几个：前面那一批里别的也接着算，不然不知道它们还在不在下
  batchNote = { date, ids: [...new Set([...(message.again && batchNote?.date === date ? batchNote.ids : []), ...matched.map(m => m.plan.id)])] };
  await setPlanDownloadState(summary, { ...(lost.length && await allInBox(date, lost) ? { brief: rest } : {}), error: !!lost.length, waiting: 0, downloaded: downloadAction.clicked.length, running: false, ...(loading ? { batch: batchNote } : {}) });
  // “盯新计划”自动下载的：不抢你的窗口，几秒后把打包记录页关掉，免得标签越开越多
  if (message.fromWatch) setTimeout(() => chrome.tabs.remove(logTab.id).catch(() => {}), 8000);
  else { try { await chrome.tabs.update(logTab.id, { active: true }); } catch (_) {} }
  return { ok: true, message: summary };
}

// 开始一批下载（弹窗、盯新计划、自动再试都走这里）。中途出错：这一批里还没下成的计划都写上原因，不会不声不响地没了
async function startBatch(message) {
  planDownloadRunning = true;
  try {
    if (message.again) batchNote ||= (await chrome.storage.local.get(DOWNLOAD_STATE_KEY))[DOWNLOAD_STATE_KEY]?.batch || null;
    return await runPlanDownloadBatch(message);
  }
  catch (error) {
    const text = error.message || "一键下载失败，请查看打包记录页面。";
    const more = currentBatch?.add || [];
    await endAutoWatch();
    // 批次还没记账就出错的（比如页面不对）也要记下来
    const book = await readLedger();
    const none = message.plans.filter(p => !book[ledgerKey(message.date, p.id)]);
    if (none.length && message.date) await noteStart(message.date, none);
    await withLedger(all => { for (const e of Object.values(all)) if (e.date === message.date && [...message.plans, ...more].some(p => p.id === e.id) && ["submit", "wait", "pack"].includes(e.stage)) setBad(e, "batch", text, { relink: true, watchAgain: true, fails: (e.fails || 0) + 1 }); });
    const told = await boxSays(text) ? { brief: "" } : {};
    await setPlanDownloadState(text, { error: true, running: false, ...told });
    return { ok: false, message: text, ...told };
  } finally { planDownloadRunning = false; currentBatch = null; ledgerSoon(500); allDownNote(); }
}

// 压缩包名 → 网页上的计划日期（M.D），整理转PS 用它来定“提前打印几月几日”。
// 下载链接里的 ziptemp/日期 是打包那一刻的中国日期，过了中国半夜打包就会差一天，不准。只留 4 天。
async function rememberPackDates(fileNames, date) {
  const m = String(date || "").match(/^\d{4}-(\d{2})-(\d{2})$/);
  if (!m || !fileNames.length) return;
  const d = `${Number(m[1])}.${Number(m[2])}`;
  const all = (await chrome.storage.local.get("packDates")).packDates || {};
  const now = Date.now();
  for (const k of Object.keys(all)) if (now - all[k].at > 4 * 86400000) delete all[k];
  for (const f of fileNames) all[String(f).trim().replace(/\.zip$/i, "")] = { d, at: now };
  await chrome.storage.local.set({ packDates: all });
}

async function forgetPackDate(fileName) {
  const all = (await chrome.storage.local.get("packDates")).packDates || {};
  delete all[String(fileName).trim().replace(/\.zip$/i, "")];
  await chrome.storage.local.set({ packDates: all });
}

// ---------- 下载完自动整理转PS ----------
// 盯着计划压缩包的下载：已经点了“下载”的压缩包都下完，就自动运行“整理转PS”。
// 不等整批结束——一批里有的计划稿件还在制作（可能要等很久）时，先下好的先整理；后面的下完再整理一次。
// 状态存在 storage 里。最后一次点“下载”之后 10 分钟还有没下完的，就先整理已经下完的。
const AUTO_KEY = "autoZhuanpsWatch";
const AUTO_WAIT_MINUTES = 10;
let AUTO_SETTLE_MS = 60000;       // 这一批还在进行时：都下完后再等这么久，没有新的压缩包才整理（把前后脚打包好的凑成一次）
let AUTO_SETTLE_DONE_MS = 300;    // 这一批已经结束：点过的压缩包都下完就整理
let settleTimer = null;
let autoQueue = Promise.resolve();
const withWatch = fn => (autoQueue = autoQueue.then(async () => {
  const w = (await chrome.storage.local.get(AUTO_KEY))[AUTO_KEY] || null;
  const next = await fn(w);
  if (next === null) await chrome.storage.local.remove(AUTO_KEY);
  else if (next) await chrome.storage.local.set({ [AUTO_KEY]: next });
}).catch(() => {}));
const armAutoTimeout = () => chrome.alarms.create("autoZhuanpsTimeout", { delayInMinutes: AUTO_WAIT_MINUTES });
// expected：已经点了“下载”的压缩包数；ids/done/failed：出现的、下完的、失败的下载；late：超时那次还没下完的（下完后再补整理）
const newWatch = running => ({ expected: 0, ids: [], done: [], failed: [], late: [], startedAt: Date.now(), running });

async function autoEnabled() { return (await chrome.storage.local.get("autoZhuanps")).autoZhuanps !== false; }

// 一批下载开始：开始盯（上一批还有没下完的压缩包就接着一起盯）
async function startAutoWatch() {
  if (!(await autoEnabled())) { await withWatch(() => null); return; }
  await withWatch(w => w ? { ...w, running: true } : newWatch(true));
  armAutoTimeout();
}
// 马上要点 n 个压缩包的“下载”了（n 可以是负数：有的按钮没点到）
async function addAutoWatchExpected(n) {
  if (!n) return;
  await withWatch(w => w ? { ...w, expected: Math.max(0, w.expected + n) } : undefined);
  if (n > 0) armAutoTimeout(); else checkAutoWatch();
}
// 这一批结束了（不会再点新的压缩包）。返回是否在盯。
async function endAutoWatch() {
  let on = false;
  await withWatch(w => { if (!w) return undefined; on = true; return { ...w, running: false }; });
  if (on) await checkAutoWatch();
  return on;
}

// 计划压缩包：公司网站 …/ziptemp/日期/…zip
const isPackZip = item => /haoyipod\.com\/.*ziptemp\//i.test(item.finalUrl || item.url || "") || (/haoyipod\.com/i.test(item.url || "") && /\.zip$/i.test(item.filename || ""));

// 点过“下载”的压缩包是不是都出现并且都下完（或失败）了
const allSettled = w => w.ids.length >= w.expected && w.done.length + w.failed.length >= w.ids.length;

// 正在自动再下的、没下成的，写出是哪个计划
async function tryingText() {
  const all = await readLedger(), trying = lostTrying(all).filter(e => e.stage === "retry"), bad = lostList(all);
  return (trying.length ? `\n正在自动再下：${trying.map(e => `${lostName(e)}（${e.reason}）`).join("、")}。` : "") + (bad.length ? `\n${lostText(bad)}。` : "");
}

async function finishAutoWatch(w, timedOut) {
  if (!w.done.length) {
    if (w.failed.length) {
      const all = await readLedger(), bad = lostList(all);
      const failed = `压缩包没有下载成功（${w.failed.length} 个下载失败），没有自动整理转PS。`;
      await setPlanDownloadState(bad.length ? `${lostText(bad)}。` : failed + await tryingText(), { running: false, error: true, brief: bad.length ? "" : failed, briefError: !bad.length });
    }
    return;
  }
  const missing = Math.max(0, w.expected, w.ids.length) - w.done.length;
  const brief = missing > 0
    ? `已下完 ${w.done.length} 个压缩包，还有 ${missing} 个没下完${w.failed.length ? `（${w.failed.length} 个下载失败）` : ""}，先整理已下完的；剩下的下完后会自动再整理一次。`
    : `${w.done.length} 个压缩包都下载完了，自动开始整理转PS…`;
  const note = brief + (missing > 0 ? await tryingText() : "");
  await setPlanDownloadState(note, { brief });
  await new Promise(r => setTimeout(r, 1500)); // 等浏览器把文件改好名、写完
  const r = runZhuanPS();
  if (!r.ok) await setPlanDownloadState(`${note}\n${r.message}`, { running: false, error: true, brief: `${brief}\n${r.message}`, briefError: true });
}

// 到时候了：真的都下完就整理。这一批还在进行就清零接着盯后面的；已经结束就不盯了。
async function flushAutoWatch(timedOut) {
  let finished = null;
  await withWatch(w => {
    if (!w) return undefined;
    if (!timedOut && !allSettled(w)) return undefined;     // 等的这会儿又来了新的压缩包，接着等
    if (!timedOut && !w.done.length && w.running) return undefined;
    finished = w;
    // 超时了还在下的：不再等它们，但记着，等它们下完再补整理一次
    const late = [...(w.late || []), ...w.ids.filter(id => !w.done.includes(id) && !w.failed.includes(id))];
    if (w.running || late.length) return { ...newWatch(w.running), late, startedAt: w.startedAt };
    return null;
  });
  if (!finished) return;
  if (!timedOut) chrome.alarms.clear("autoZhuanpsTimeout");
  await finishAutoWatch(finished, timedOut);
}

async function checkAutoWatch(timedOut = false) {
  clearTimeout(settleTimer); settleTimer = null;
  if (timedOut) return flushAutoWatch(true);
  let w = null;
  await withWatch(cur => {
    // 没有压缩包要等、这一批也结束了：不盯了
    if (cur && !cur.running && !cur.ids.length && !cur.expected && !(cur.late || []).length) return null;
    w = cur; return undefined;
  });
  if (!w || !allSettled(w) || !w.ids.length) return;
  if (!w.done.length && w.running) return;                 // 只有失败的：等这一批结束再说
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => { settleTimer = null; flushAutoWatch(false); }, w.running ? AUTO_SETTLE_MS : AUTO_SETTLE_DONE_MS);
}

chrome.downloads.onCreated.addListener(item => {
  if (!isPackZip(item)) return;
  withWatch(w => {
    if (!w || item.startTime && Date.parse(item.startTime) < w.startedAt - 5000 || w.ids.includes(item.id)) return undefined;
    const next = { ...w, ids: [...w.ids, item.id] };
    if (item.state === "complete") next.done = [...w.done, item.id];
    return next;
  }).then(() => checkAutoWatch());
});

chrome.downloads.onChanged.addListener(delta => {
  // 刚开始下载时可能还不知道文件名；文件名出来后如果是公司网站的 .zip，也算这一批的压缩包
  if (delta.filename?.current && /\.zip$/i.test(delta.filename.current)) {
    chrome.downloads.search({ id: delta.id }).then(([item]) => {
      if (!item || !isPackZip(item)) return;
      withWatch(w => (!w || w.ids.includes(item.id) || Date.parse(item.startTime) < w.startedAt - 5000) ? undefined : { ...w, ids: [...w.ids, item.id], done: item.state === "complete" ? [...w.done, item.id] : w.done }).then(() => checkAutoWatch());
    });
  }
  const state = delta.state?.current;
  if (state !== "complete" && state !== "interrupted") return;
  withWatch(w => {
    if (!w) return undefined;
    if ((w.late || []).includes(delta.id)) {
      // 上次超时没等到的压缩包现在有结果了：下完的算进来（会补整理一次），失败的不管了
      const late = w.late.filter(id => id !== delta.id);
      return state === "complete" ? { ...w, late, ids: [...w.ids, delta.id], done: [...w.done, delta.id] } : { ...w, late };
    }
    if (!w.ids.includes(delta.id) || w.done.includes(delta.id) || w.failed.includes(delta.id)) return undefined;
    return state === "complete" ? { ...w, done: [...w.done, delta.id] } : { ...w, failed: [...w.failed, delta.id] };
  }).then(() => checkAutoWatch());
});

// 后台刚启动时不可能有下载批次在进行：上次留下的“进行中”改成“已结束”，该整理的整理掉
// 后台停着的时候下完、断掉的，也补记上；点了却还没开始下的不再等（ledger.js 会重新下）
withWatch(async w => {
  if (!w) return undefined;
  const next = { ...w, running: false, done: [...w.done], failed: [...w.failed], expected: w.running ? w.ids.length : w.expected };
  for (const id of w.ids) {
    if (w.done.includes(id) || w.failed.includes(id)) continue;
    const [item] = await chrome.downloads.search({ id }).catch(() => []);
    if (item?.state === "in_progress") continue;
    (item?.state === "complete" ? next.done : next.failed).push(id);
  }
  return next;
}).then(() => checkAutoWatch());

chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === "autoZhuanpsTimeout") checkAutoWatch(true); if (alarm.name === "groupWatch") groupWatchTick(); });

// ---------- 盯新计划 ----------
// 选好组后，每分钟点一次计划页面自己的“搜索”刷新列表；这些组里出现“继续下载”的计划就自动下载
// （稿件还没生成好会自动重试）。开始盯以后才出现的计划，就算显示“重新下载”（同事点过）也下。
const GROUP_WATCH_KEY = "groupWatch";
const GROUP_WATCH_MAX_HOURS = 8;
let watchTicking = false;

// 在网页里运行：刷新计划列表并读取。别的日期的页面不刷新。
// 点了搜索、列表却没换成新的（断网、登录过期）：返回 { stale }，不能把旧列表当成“没有新的”。
function refreshPlanList(date) {
  if (/\/login\b/i.test(location.pathname)) return { stale: true, login: true, plans: [] };
  if (!/produceplans/i.test(location.pathname) || /plandetail|manuscript/i.test(location.pathname)) return null;
  if (typeof collectPlanData !== "function") return null;
  const readDate = () => (document.querySelector(".datetitle")?.innerText || "").match(/\d{4}-\d{2}-\d{2}/)?.[0]
    || (document.querySelector('input[name*="plan_date"], input[name*="date"]')?.value || "").match(/\d{4}-\d{2}-\d{2}/)?.[0] || "";
  return (async () => {
    const shown = readDate();
    if (date && shown && shown !== date) return { date: shown, plans: [], wrongDate: true };
    const search = document.querySelector("#common_search");
    if (search) {
      const cards = [...document.querySelectorAll(".plan-item")];
      cards.forEach(c => c.setAttribute("data-hy-old", "1"));
      // 一个计划都没有的页面没有旧卡片可看：看点了以后网页有没有向网站要过东西
      let asked = 0, bad = 0, eye = null;
      try {
        eye = new PerformanceObserver(l => l.getEntries().forEach(e => { if (new URL(e.name).origin !== location.origin) return; asked++; if (e.responseStatus === 0 || e.responseStatus >= 400) bad++; }));
        eye.observe({ type: "resource" });
      } catch (_) { eye = null; }
      search.click();
      const old = () => document.querySelector(".plan-item[data-hy-old]");
      // 按时间算，不按次数算：这一页藏在后面时，浏览器会让它的定时器一分钟才走一次
      for (const at = Date.now(); Date.now() - at < 20000;) {
        await new Promise(r => setTimeout(r, 250));
        if (Date.now() - at >= 900 && !old() && (cards.length || !eye || asked)) break;
      }
      await new Promise(r => setTimeout(r, 400));
      eye?.disconnect();
      const now = document.querySelectorAll(".plan-item").length;
      if (old() || !now && eye && asked <= bad) {
        // 没刷新成：问一下网站，分清是登录过期还是网络不通
        let login = false, offline = false;
        try {
          const r = await fetch(location.href, { credentials: "same-origin", cache: "no-store" });
          const page = await r.text();
          login = /\/login\b/i.test(new URL(r.url).pathname) || r.status === 401 || !page.includes("common_search") && /请.{0,6}登录|index\/login/.test(page);
        } catch (_) { offline = true; }
        // 网站好好地回了话、登录也还在，只是网页没换卡片：内容没变，照常看
        if (login || offline || !eye || asked <= bad) return { date: shown, plans: [], stale: true, login, offline };
      }
    }
    const r = collectPlanData();
    return r ? { ...r, groups: undefined } : { date: readDate(), plans: [], visible: true };
  })();
}

async function groupWatchNotify(id, title, lines) {
  try { await chrome.notifications.create(id + Date.now(), { type: "basic", iconUrl: "icon128.png", title, message: lines.slice(0, 5).join("\n") + (lines.length > 5 ? `\n……等 ${lines.length} 个` : ""), priority: 1 }); } catch (_) {}
}

async function stopGroupWatch(note, notify = false) {
  chrome.alarms.clear("groupWatch");
  await chrome.storage.local.remove(GROUP_WATCH_KEY);
  await chrome.storage.local.set({ groupWatchEnded: { note, at: Date.now() } });
  if (notify) await groupWatchNotify("groupWatchStop", "盯新计划已停止", [note]);
}

async function startGroupWatch(message) {
  const groups = (message.groups || []).filter(Boolean);
  if (!groups.length) return { ok: false, message: "请至少选一个组。" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(message.date || "")) return { ok: false, message: "没有识别到网页上的日期，请先搜索日期并统计。" };
  await chrome.storage.local.set({ [GROUP_WATCH_KEY]: { tabId: message.tabId, date: message.date, groups, includeRedownload: !!message.includeRedownload, autoPrint: message.autoPrint !== false, autoExcel: message.autoExcel !== false, startedAt: Date.now(), handed: [], printed: [], excels: 0, initial: null, found: 0, note: "正在第一次检查…" } });
  await chrome.storage.local.remove("groupWatchEnded");
  chrome.alarms.create("groupWatch", { periodInMinutes: 1 });
  groupWatchTick();
  return { ok: true };
}

// 后台重新启动（插件自动更新、浏览器重开）以后：盯新计划还开着，就接着盯
async function resumeGroupWatch() {
  const w = (await chrome.storage.local.get(GROUP_WATCH_KEY))[GROUP_WATCH_KEY];
  if (!w || await chrome.alarms.get("groupWatch")) return;
  chrome.alarms.create("groupWatch", { periodInMinutes: 1 });
  groupWatchTick();
}

async function groupWatchTick() {
  if (watchTicking || updateSwapping) return;     // 正在换新版：换好以后 resumeGroupWatch 会接着盯
  watchTicking = true;
  try {
    const w = (await chrome.storage.local.get(GROUP_WATCH_KEY))[GROUP_WATCH_KEY];
    if (!w) { chrome.alarms.clear("groupWatch"); return; }
    const save = async patch => {
      const cur = (await chrome.storage.local.get(GROUP_WATCH_KEY))[GROUP_WATCH_KEY];
      if (cur && cur.startedAt === w.startedAt) await chrome.storage.local.set({ [GROUP_WATCH_KEY]: { ...cur, ...patch, checkedAt: Date.now() } });
    };
    if (Date.now() - w.startedAt > GROUP_WATCH_MAX_HOURS * 3600 * 1000) { await stopGroupWatch(`已经盯了 ${GROUP_WATCH_MAX_HOURS} 小时，自动停止。需要的话再点“盯新计划”。`, true); return; }
    let tab = null; try { tab = await chrome.tabs.get(w.tabId); } catch (_) {}
    if (!tab || !isCompanyUrl(tab.url)) { await stopGroupWatch("计划页面关掉了，盯新计划已停止。", true); return; }
    // 这一分钟没看成：一直写着；连着几分钟都看不成就弹一次通知，看成了再重新算
    const missed = async (why, minutes) => {
      const cur = (await chrome.storage.local.get(GROUP_WATCH_KEY))[GROUP_WATCH_KEY] || w;
      const since = cur.missedSince || Date.now(), tell = !cur.missedTold && Date.now() - since >= minutes * 60000 - 5000;
      const from = new Date(since).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
      await save({ note: `${why}（${from} 起没看到新计划）`, missedSince: since, missedTold: cur.missedTold || tell });
      if (tell) await groupWatchNotify("groupWatchMissed", "盯新计划现在看不到新计划", [why]);
    };
    if (printSession?.active) { await save({ note: "正在批量“继续打印”，等它点完再检查（不打断打印）。" }); return; }
    if (planDownloadRunning && !(currentBatch && currentBatch.tabId === w.tabId && currentBatch.date === w.date)) { await save({ note: currentBatch ? "正在进行别的下载，等它结束再检查。" : "上一批下载正在收尾，下一分钟再检查。" }); return; }
    let results;
    try {
      results = await withPage(async () => {
        await chrome.scripting.executeScript({ target: { tabId: w.tabId, allFrames: true }, files: ["plan_reader.js"] });
        return chrome.scripting.executeScript({ target: { tabId: w.tabId, allFrames: true }, func: refreshPlanList, args: [w.date] });
      });
    } catch (_) { await missed("读不到计划页面。看看那一页是不是打不开了，刷新一下就会接着盯。", 5); return; }
    const frames = results.filter(r => r.result);
    const good = frames.filter(r => r.result.date === w.date && !r.result.wrongDate && !r.result.stale)
      .sort((a, b) => (b.result.visible - a.result.visible) || (b.result.plans.length - a.result.plans.length));
    if (!good.length) {
      const other = frames.find(r => r.result.wrongDate), stale = frames.find(r => r.result.stale)?.result;
      if (other) await missed(`计划页面现在是 ${other.result.date}，不是 ${w.date}，先暂停；换回 ${w.date} 并搜索后会自动继续。`, 10);
      else if (stale?.login) await missed("公司网站的登录过期了。重新登录，打开“生产计划”并搜索，就会接着盯。", 0);
      else if (stale) await missed(stale.offline ? "连不上公司网站，计划列表没有刷新。网络好了会自己接着盯。" : "计划列表没有刷新成功，看到的还是旧的。刷新一下计划页面试试。", 5);
      else await missed("没找到计划列表，请让计划页面停在“生产计划”。", 5);
      return;
    }
    const { frameId, result } = good[0];
    // 刚才还有计划，刷新完一个都没有了：多半是没读全，不当成“没有新的”
    if (!result.plans.length && w.lastCount) { await missed("计划列表刷新后是空的，刚才还有计划。看看计划页面是不是正常。", 5); return; }
    if (w.missedSince || w.lastCount !== result.plans.length) await save({ missedSince: 0, missedTold: false, lastCount: result.plans.length });
    const listed = notePlanList(result).catch(() => null);       // 查漏清单跟着更新，不等它
    const mine = result.plans.filter(p => w.groups.includes(p.group));
    const initial = w.initial || mine.map(p => p.id);
    const handed = new Set(w.handed || []);       // 交给过下载的；下没下成看台账（ledger.js），没下成的会再交
    const book = await readLedger();
    const settled = p => { const e = book[ledgerKey(w.date, p.id)]; return e ? ledgerHandled(e, w.startedAt) : handed.has(p.id); };
    const redo = mine.filter(p => handed.has(p.id) && book[ledgerKey(w.date, p.id)]?.stage === "bad" && !settled(p));
    if (redo.length) await retryPlans(redo.map(p => ledgerKey(w.date, p.id)));
    const todo = mine.filter(p => !settled(p) && !redo.includes(p)
      && (p.downloadState === "continue" || (p.downloadState === "redownload" && (w.includeRedownload || !initial.includes(p.id)))));
    const time = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    let note = `${time} 检查：这些组共 ${mine.length} 个计划，`;
    // 汇总表里已有的计划，件数在网页上改过：表也跟着改
    const recounted = w.autoExcel !== false ? await recountWatchExcel(w.date, mine) : null;
    if (todo.length) {
      todo.forEach(p => handed.add(p.id));
      const plans = todo.map(p => ({ id: p.id, title: p.title }));
      note += `发现 ${todo.length} 个要下载：${todo.map(p => shortName(p.title)).join("、")}，已开始下载。`;
      const cur = (await chrome.storage.local.get(GROUP_WATCH_KEY))[GROUP_WATCH_KEY] || w;
      // 下载没成功、再交一次的计划：不重复记录、不重复算进 Excel
      const counted = new Set(cur.counted || []);
      const fresh = todo.filter(p => !counted.has(p.id));
      fresh.forEach(p => counted.add(p.id));
      const history = [...(cur.history || []), ...fresh.map(p => ({ at: Date.now(), group: p.group, title: shortName(p.title) }))].slice(-50);
      // 件数 Excel（和“导出Excel”一样的表）：这一天盯到的所有组汇总在同一份表里，每来一批就更新（覆盖）这份表
      let excelName = "";
      if (w.autoExcel !== false && (fresh.length || recounted)) {
        const total = await addWatchExcelPlans(w.date, fresh);
        excelName = await exportWatchExcel(w.date, total).catch(() => "");
        if (excelName) note += `汇总 Excel 已更新（共 ${total.length} 个计划）：${excelName}。`;
      }
      await save({ initial, handed: [...handed], counted: [...counted], note, found: (cur.found || 0) + fresh.length, frameId, history, excels: (cur.excels || 0) + (excelName ? 1 : 0) });
      // 只有第一次发现时通知；上次没下成、这次再试的不重复通知
      if (fresh.length) await groupWatchNotify("groupWatchFound", `发现 ${fresh.length} 个新计划，开始下载${w.autoPrint !== false ? "、继续打印" : ""}`, fresh.map(p => shortName(p.title)));
      if (planDownloadRunning) {
        await noteStart(w.date, plans, { tabId: w.tabId });
        if (currentBatch) currentBatch.add.push(...plans); else ledgerSoon(500);
      } else startBatch({ sourceTabId: w.tabId, planFrameId: frameId, date: w.date, plans, fromWatch: true });
    } else {
      const lostHere = mine.filter(p => book[ledgerKey(w.date, p.id)]?.stage === "bad");
      note += lostHere.length ? `没有新的要下载，${lostHere.length} 个没弄好（见上面的红框）。` : "没有新的要下载。";
      const noButton = mine.filter(p => p.downloadState === "unknown" && !settled(p));
      if (noButton.length) note += `${noButton.length} 个认不出下载按钮，没有下：${noButton.map(p => shortName(p.title)).join("、")}。`;
      if (recounted) { const name = await exportWatchExcel(w.date, recounted).catch(() => ""); if (name) note += `有计划的件数变了，汇总 Excel 已更新：${name}。`; }
      await save({ initial, note, frameId, ...(recounted ? { excels: (w.excels || 0) + 1 } : {}) });
    }
    const grown = ((await listed)?.grown || []).filter(g => mine.some(p => p.id === g.id));
    if (grown.length) {
      const after = (await chrome.storage.local.get(GROUP_WATCH_KEY))[GROUP_WATCH_KEY];
      if (after) await save({ note: `${after.note || ""}${grown.length} 个下载过的计划又加了件数，后加的没有下：${grown.map(g => `${shortName(g.title)}（${g.from} 件变成 ${g.to} 件）`).join("、")}。` });
    }
    // 下载的同时点“继续打印”：只点这次要下载的、以及之前交给下载的计划里还显示“继续打印”的；点过的不会再点第二次
    if (w.autoPrint !== false && !printSession?.active) {
      const cur = (await chrome.storage.local.get(GROUP_WATCH_KEY))[GROUP_WATCH_KEY] || w;
      const printed = new Set(cur.printed || []);
      const toPrint = mine.filter(p => p.printState === "continue" && handed.has(p.id) && !printed.has(p.id));
      if (toPrint.length) {
        toPrint.forEach(p => printed.add(p.id));
        await save({ printed: [...printed] });   // 先记下，万一中途出错也不会重复点
        let r = null;
        try { r = await withPage(() => runContinuePrint({ sourceTabId: w.tabId, planFrameId: frameId, planIds: toPrint.map(p => p.id) })); } catch (_) {}
        const ok = r ? r.confirmed.length : 0, bad = toPrint.length - ok;
        const after = (await chrome.storage.local.get(GROUP_WATCH_KEY))[GROUP_WATCH_KEY];
        if (after) await save({ note: `${after.note || ""}已点「继续打印」${ok} 个${bad ? `，${bad} 个没确认成功（请在网页上看一下）` : ""}。`, printedOk: (after.printedOk || 0) + ok });
      }
      // 下过、但打印没点成或看不出来的：一直写着，第一次出现时通知，免得少打
      const tried = new Set(cur.printed || []);
      const left = mine.filter(p => handed.has(p.id) && (p.printState === "unknown" || (p.printState === "continue" && tried.has(p.id))));
      const told = new Set(cur.printTold || []), news = left.filter(p => !told.has(p.id));
      if (left.length) {
        const after = (await chrome.storage.local.get(GROUP_WATCH_KEY))[GROUP_WATCH_KEY];
        if (after) await save({ note: `${after.note || ""}${left.length} 个不确定有没有打印，请到网页上看：${left.map(p => shortName(p.title)).join("、")}。`, printTold: [...told, ...news.map(p => p.id)] });
        if (news.length) await groupWatchNotify("groupWatchPrint", `${news.length} 个计划不确定有没有点“继续打印”`, news.map(p => shortName(p.title)));
      }
    }
  } finally { watchTicking = false; }
}

// 盯新计划下载过的计划，按日期累计（停了再盯同一天也接着算），用来出汇总 Excel
async function addWatchExcelPlans(date, plans) {
  const key = `watchExcelPlans:${date}`;
  const list = (await chrome.storage.local.get(key))[key] || [];
  const ids = new Set(list.map(p => p.id));
  for (const p of plans) if (!ids.has(p.id)) { ids.add(p.id); list.push({ id: p.id, group: p.group, number: p.number, qty: p.qty }); }
  await chrome.storage.local.set({ [key]: list });
  // 只留最近 7 天的累计记录
  const all = await chrome.storage.local.get(null);
  const old = Object.keys(all).filter(k => k.startsWith("watchExcelPlans:") && k < `watchExcelPlans:${new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)}`);
  if (old.length) await chrome.storage.local.remove(old);
  return list;
}

// 汇总表里已有的计划，件数和网页上不一样了：改过来，返回整份表；都一样就返回 null
async function recountWatchExcel(date, plans) {
  const key = `watchExcelPlans:${date}`, list = (await chrome.storage.local.get(key))[key] || [];
  const now = new Map(plans.filter(p => Number.isFinite(p.qty)).map(p => [p.id, p.qty]));
  let changed = false;
  for (const p of list) if (now.has(p.id) && now.get(p.id) !== p.qty) { p.qty = now.get(p.id); changed = true; }
  if (!changed) return null;
  await chrome.storage.local.set({ [key]: list });
  return list;
}

// 把计划按组汇总成“ONT件数记录表”Excel，存到下载文件夹，同一天用同一个文件名并覆盖；返回文件名。
// 文件被 Excel 打开着、覆盖不了时，另存一份带编号的。
async function exportWatchExcel(date, plans) {
  const byGroup = new Map();
  for (const p of plans) {
    if (!byGroup.has(p.group)) byGroup.set(p.group, []);
    byGroup.get(p.group).push({ number: p.number, qty: Number.isFinite(p.qty) ? p.qty : 0 });
  }
  const { excelExact } = await chrome.storage.local.get("excelExact");
  const groups = [...byGroup.entries()].map(([key, files]) => ({ label: displayRange(key, files) + (excelExact ? exactNumbers(displayRange(key, files), files) : ""), qty: files.reduce((n, f) => n + f.qty, 0) }));
  const total = groups.reduce((n, g) => n + g.qty, 0);
  const bytes = makeWorkbookBytes(groups, total, date);
  let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const url = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${btoa(bin)}`;
  const name = `生产计划件数_${date}_汇总.xlsx`;
  const id = await chrome.downloads.download({ url, filename: name, conflictAction: "overwrite", saveAs: false });
  for (let t = 0; t < 40; t++) {
    const [item] = await chrome.downloads.search({ id }).catch(() => []);
    if (!item || item.state === "complete") return name;
    if (item.state === "interrupted") {
      const id2 = await chrome.downloads.download({ url, filename: name, conflictAction: "uniquify", saveAs: false });
      await new Promise(r => setTimeout(r, 500));
      const [it2] = await chrome.downloads.search({ id: id2 }).catch(() => []);
      return (it2?.filename || name).split(/[\\/]/).pop();
    }
    await new Promise(r => setTimeout(r, 250));
  }
  return name;
}

// ---------- 一键补图 ----------
// 在计划详情页里运行：切到“生产中”，翻完所有页，收集每个订单的“下载生产稿件”地址。
async function collectProducingOrders() {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const clean = t => String(t || "").replace(/\s+/g, "");
  const STATUS = ["待确认", "生产中", "待出厂", "已出厂", "待质检", "已质检", "已完成", "已取消"];
  const table = () => document.querySelector("#table");
  const tabLink = v => document.querySelector(`ul.nav-tabs[data-field="status"] a[data-value="${v}"]`);
  for (let i = 0; i < 60 && !(table() && tabLink("1")); i++) await wait(500);
  if (!table()) {
    const text = document.body?.innerText || "";
    return { ready: false, reason: /登录|login/i.test(text) ? "login" : "noTable" };
  }
  if (!tabLink("1")) return { ready: false, reason: "noTab" };

  const loadingShown = () => { const el = document.querySelector(".fixed-table-loading"); return !!el && getComputedStyle(el).display !== "none"; };
  const dataRows = () => [...table().querySelectorAll("tbody tr")].filter(r => r.querySelector('a[href*="/manuscript/ids/"]'));
  const noRecords = () => !!table().querySelector("tbody tr.no-records-found") || (!dataRows().length && /没有找到匹配的记录/.test(table().querySelector("tbody")?.textContent || ""));
  const statusOf = row => [...row.querySelectorAll(":scope > td")].map(td => clean(td.textContent)).find(t => STATUS.includes(t)) || "";
  const numbers = () => {
    const info = document.querySelector(".pagination-info")?.textContent || "";
    const m = info.match(/到第\s*(\d+)\s*条.*?总共\s*(\d+)\s*条/);
    const counterEl = document.querySelector("#orders-total");
    const counter = counterEl ? Number(clean(counterEl.textContent)) : NaN;
    return { shown: m ? Number(m[1]) : null, pageTotal: m ? Number(m[2]) : null, counter: Number.isFinite(counter) ? counter : null };
  };
  const signature = () => [document.querySelector(".pagination-info")?.textContent || "", dataRows().map(r => r.querySelector('a[href*="/manuscript/ids/"]').getAttribute("href")).join(",")].join("|");
  // 表格确实是“生产中”的结果：不在加载；每一行都是“生产中”（或没有记录）；页面“订单数”和“总共 N 条”一致；连续 3 次检查都不变
  const isProducing = () => {
    if (loadingShown()) return false;
    const n = numbers();
    if (n.counter !== null && n.pageTotal !== null && n.counter !== n.pageTotal) return false;
    if (noRecords()) return n.counter === null || n.counter === 0;
    const rows = dataRows();
    return rows.length > 0 && rows.every(r => statusOf(r) === "生产中");
  };
  const waitUntil = async (ok, ms) => {
    const end = Date.now() + ms; let last = "", stable = 0;
    while (Date.now() < end) {
      const sig = signature();
      if (ok() && sig === last) { if (++stable >= 2) return true; } else stable = 0;
      last = sig; await wait(250);
    }
    return false;
  };

  // 切到“生产中”，并等表格真的刷新成“生产中”的结果（网站慢时最多等 15 秒）。
  // 标签显示已选中但表格没刷新时，先点“全部”再点回“生产中”，最多试 3 次。
  let switched = false;
  for (let attempt = 0; attempt < 3 && !switched; attempt++) {
    if (attempt > 0) { tabLink("")?.click(); await wait(1000); }
    if (!tabLink("1").parentElement.classList.contains("active") || attempt > 0) tabLink("1").click();
    await wait(300);
    switched = await waitUntil(isProducing, attempt === 0 ? 15000 : 8000); // 第一次给慢网站多点时间，重试时短一些
  }
  if (!switched) return { ready: false, reason: "filter" };

  // 每页显示条数选最大的，减少翻页
  const sizes = [...document.querySelectorAll(".page-list .dropdown-menu a")].map(a => ({ a, n: Number(clean(a.textContent)) })).filter(x => x.n);
  const biggest = sizes.sort((x, y) => y.n - x.n)[0];
  if (biggest && clean(document.querySelector(".page-list .page-size")?.textContent) !== String(biggest.n) && (numbers().pageTotal || 0) > (numbers().shown || 0)) {
    const before = signature(); biggest.a.click(); await wait(300);
    await waitUntil(() => isProducing() && signature() !== before, 15000);
  }

  const orders = new Map();
  for (let page = 0; page < 100; page++) {
    for (const row of dataRows()) {
      if (statusOf(row) !== "生产中") continue;
      const link = row.querySelector('a[href*="/manuscript/ids/"]');
      const href = link.getAttribute("href");
      const id = href.match(/\/manuscript\/ids\/(\d+)/)?.[1];
      const cells = [...row.querySelectorAll(":scope > td")];
      if (id && !orders.has(id)) orders.set(id, { id, no: clean(cells[1]?.textContent), href });
    }
    // 是否还有下一页：看“显示第 1 到第 10 条记录，总共 12 条记录”
    const n = numbers();
    if (n.shown === null || n.shown >= n.pageTotal) break;
    const next = document.querySelector(".pagination .page-next a");
    if (!next) break;
    const before = signature(); next.click(); await wait(300);
    if (!await waitUntil(() => isProducing() && signature() !== before, 15000)) break;
  }
  const n = numbers();
  return { ready: true, title: (document.querySelector(".title-left")?.innerText || "").trim(), orders: [...orders.values()],
    pageTotal: n.pageTotal, counter: n.counter };
}

// 在计划详情页里运行：逐个读取订单的“下载生产稿件”窗口内容，取出所有图片的下载地址和文件名。
async function collectManuscriptFiles(orders) {
  const per = new Array(orders.length);
  const readOne = async (order) => {
    const out = { files: [], empty: false, failed: false, mismatched: [] };
    try {
      let html = "";
      for (const href of [order.href, order.alt].filter(Boolean)) {
        const url = new URL(href + (href.includes("?") ? "&" : "?") + "dialog=1", location.origin).href;
        let page = "";
        for (let attempt = 0; attempt < 2 && !page; attempt++) {
          try { const res = await fetch(url, { credentials: "same-origin" }); if (res.ok) { const t = await res.text(); if (/image-item|img-downbox|download-btn/.test(t) || attempt === 1) page = t; } } catch (_) {}
          if (!page) await new Promise(r => setTimeout(r, 400));
        }
        // 第一个地址打得开但里面没有图时，第二个地址也要读
        if (/image-item|img-downbox|download-btn/.test(page)) { html = page; break; }
        html = html || page;
      }
      if (!html) { out.failed = true; return out; }
      const doc = new DOMParser().parseFromString(html, "text/html");
      const links = [...doc.querySelectorAll(".image-item a[download], .img-downbox a[href*='downloadimg']")];
      // “线路二下载”：地址和文件名写在 data-url / data-name 里。有的单只有这一种
      const second = [...doc.querySelectorAll(".download-btn[data-url]")];
      if (!links.length && !second.length) { if (/登录|login/i.test(doc.body?.innerText || "")) out.failed = true; else out.empty = true; return out; }
      const names = new Set();
      for (const a of [...links, ...second]) {
        const two = a.getAttribute("data-url");
        const href = new URL(two || a.getAttribute("href"), location.origin).href;
        let src = ""; try { src = decodeURIComponent(two ? new URL(href).pathname : new URL(href).searchParams.get("src") || ""); } catch (_) {}
        const name = (two ? a.getAttribute("data-name") : a.getAttribute("download")) || src.split("?")[0].split("/").pop() || "";
        if (two && names.has(name)) continue;   // 线路一已经有这张，不下两遍
        // 核对：图的文件名或地址里要有这一单的订单号，对不上的图不下载
        if (order.no && !name.includes(order.no) && !src.includes(order.no)) { out.mismatched.push(`${order.no}：${name || "（无文件名）"}`); continue; }
        names.add(name);
        if (out.files.some(f => f.url === href)) continue;
        out.files.push({ order: order.no || order.id, url: href, name: name || `${order.id}.png` });
      }
    } catch (_) { out.failed = true; }
    return out;
  };
  // 同时读 6 单，比一单一单读快很多；结果按原来的订单顺序整理
  let next = 0;
  const worker = async () => { while (next < orders.length) { const k = next++; per[k] = await readOne(orders[k]); } };
  await Promise.all(Array.from({ length: Math.min(6, orders.length) }, worker));
  const files = [], empty = [], failed = [], mismatched = [];
  per.forEach((r, k) => {
    const no = orders[k].no || orders[k].id;
    if (r.failed) failed.push(no); else if (r.empty) empty.push(no);
    mismatched.push(...r.mismatched);
    for (const f of r.files) if (!files.some(x => x.url === f.url)) files.push(f);
  });
  return { files, empty, failed, mismatched };
}

const safeAscii = s => String(s || "x").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
const safeName = s => String(s || "").replace(/[\\/:*?"<>|\r\n\t]/g, "_").replace(/[. ]+$/g, "").slice(0, 80) || "未命名";
let reprintRunning = false;

// 核对：详情页标题里的计划编号和名称必须和所选计划一致，否则不下载这个计划。
// 列表标题“【20260101001】甲-9，九组多件”，详情标题“【某某仓库 20260101001】甲-9，九组多件”。
function samePlan(listTitle, detailTitle) {
  const norm = t => String(t || "").replace(/\s+/g, "").normalize("NFKC");
  const no = String(listTitle || "").match(/【[^】]*?(\d{6,})】/)?.[1];
  const head = String(detailTitle || "").match(/^【([^】]*)】/)?.[1] || "";
  const nameOf = t => norm(String(t || "").replace(/^【[^】]*】/, ""));
  return !!no && head.replace(/\s+/g, "").includes(no) && nameOf(listTitle) === nameOf(detailTitle) && nameOf(listTitle) !== "";
}

const BIG_PLAN_FILES = 20; // 单个计划补图超过这么多张，要你确认
let reprintScan = null; // 核对通过的结果，下载时只按它下载（不会重新读、也不会多下）

// 第一步：只读取不下载。打开每个计划详情 → 核对标题 → 收集“生产中”订单和每单的图。
async function scanReprint(message) {
  const sourceTab = await chrome.tabs.get(message.sourceTabId);
  if (!isCompanyUrl(sourceTab.url)) throw new Error("请先打开公司生产计划页面。");
  const url = new URL(sourceTab.url);
  const entry = url.pathname.match(/^(.*?\.php)/)?.[1] || "/hyadmin.php";
  const plans = (message.plans || []).filter(p => /^\d+$/.test(String(p.id)));
  if (!plans.length) throw new Error("勾选的计划里没有可识别的计划编号。");
  const result = plans.map(plan => ({ id: plan.id, title: plan.title, name: safeName(String(plan.title || "").replace(/^【[^】]*】\s*/, "")), ok: false, reason: "", detailTitle: "", orders: [], files: [], empty: [], failed: [], mismatched: [] }));
  let done = 0;
  const progress = () => setPlanDownloadState(`补图核对中：${done}/${plans.length} 个计划已核对…`);
  await progress();
  const scanOne = async (plan, item) => {
    const tab = await openOwnTab({ url: `${url.origin}${entry}/orders/produceplans/plandetail?plan_id=${plan.id}&dialog=1`, active: false, windowId: sourceTab.windowId });
    try {
      for (let i = 0; i < 120; i++) { const t = await chrome.tabs.get(tab.id); if (t.status === "complete") break; await wait(250); }
      let got;
      try { const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: collectProducingOrders }); got = r?.result; }
      catch (_) { got = { ready: false, reason: "noPage" }; }
      if (!got?.ready) { item.reason = got?.reason === "login" ? "登录已失效" : got?.reason === "filter" ? "详情页没能切到“生产中”（网站太慢或没响应），已跳过，可稍后再补" : "详情页没打开"; return; }
      item.detailTitle = got.title;
      if (!samePlan(plan.title, got.title)) { item.reason = `详情页是“${got.title || "（没读到标题）"}”，和所选计划对不上，已跳过`; return; }
      if (!got.orders.length) { item.reason = "没有生产中的订单"; return; }
      // 核对：收集到的生产中订单数，要等于页面上的“订单数”和“总共 N 条”，不一致就整个计划不下，避免漏单或多单
      const counts = [got.counter, got.pageTotal].filter(n => n !== null);
      if (counts.some(n => n !== got.orders.length)) { item.reason = `读到 ${got.orders.length} 单，页面显示${got.counter !== null ? `订单数 ${got.counter}` : ""}${got.pageTotal !== null ? ` 总共 ${got.pageTotal} 条` : ""}，数量对不上，已跳过`; return; }
      let m;
      try { [m] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: collectManuscriptFiles, args: [got.orders] }); } catch (_) {}
      const { files, empty, failed, mismatched } = m?.result || { files: [], empty: [], failed: got.orders.map(o => o.no), mismatched: [] };
      Object.assign(item, { ok: true, orders: got.orders.map(o => o.no || o.id), files, empty, failed, mismatched });
    } finally {
      try { await chrome.tabs.remove(tab.id); } catch (_) {}
      done++; await progress();
    }
  };
  let next = 0;
  const worker = async () => { while (next < plans.length) { const k = next++; await scanOne(plans[k], result[k]); } };
  await Promise.all(Array.from({ length: Math.min(3, plans.length) }, worker));
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  reprintScan = { token, date: message.date, sourceTabId: message.sourceTabId, plans: result };
  const totalFiles = result.reduce((n, p) => n + p.files.length, 0);
  await setPlanDownloadState(`补图核对完成：${totalFiles} 张图通过核对，开始下载…`);
  return { ok: true, token, plans: result.map(({ id, title, name, ok, reason, detailTitle, orders, files, empty, failed }) => ({ id, title, name, ok, reason, detailTitle, orders, fileCount: files.length, perOrder: orders.map(no => ({ no, count: files.filter(f => f.order === no).length })), empty, failed })) };
}

// 第二步：你确认后，只下载第一步核对过的那些图。
async function downloadReprint(message) {
  const scan = reprintScan;
  if (!scan || scan.token !== message.token) throw new Error("核对结果已过期，请重新点“补图”。");
  reprintScan = null; // 一次核对只能下载一次，防止重复下载
  const skip = new Set((message.skipIds || []).map(String));
  for (const plan of scan.plans) if (plan.ok && skip.has(String(plan.id))) { plan.ok = false; plan.reason = `图比较多（${plan.files.length} 张），你选择了不下载`; }
  const folder = `补图/${safeName(scan.date || "未知日期")}`;
  const summary = [];
  let totalFiles = 0, totalAscii = 0;
  for (const plan of scan.plans.filter(p => p.ok && p.files.length)) {
    await setPlanDownloadState(`补图下载中：“${plan.name}” ${plan.files.length} 张…`);
    let dlFailed = 0, asciiNames = 0;
    for (const [k, f] of plan.files.entries()) {
      const opts = { url: f.url, conflictAction: "uniquify", saveAs: false };
      try { await chrome.downloads.download({ ...opts, filename: `${folder}/${plan.name}/${safeName(f.name)}` }); }
      catch (_) {
        // 个别系统不接受中文文件名时，改用英文路径再下一次，保证图能下下来
        try { await chrome.downloads.download({ ...opts, filename: `butu/${safeAscii(scan.date)}/plan_${plan.id}/${safeAscii(f.order)}_${k + 1}.png` }); asciiNames++; }
        catch (_) { dlFailed++; }
      }
      await wait(50);
    }
    totalFiles += plan.files.length - dlFailed; totalAscii += asciiNames;
    const parts = [`${plan.orders.length} 单`, `下载 ${plan.files.length - dlFailed} 张图`];
    if (dlFailed) parts.push(`${dlFailed} 张下载失败`);
    if (asciiNames) parts.push(`${asciiNames} 张因系统不支持中文文件名，存在“下载/butu”文件夹`);
    summary.push(`${plan.name}：${parts.join("，")}`);
  }
  for (const plan of scan.plans.filter(p => !p.ok)) summary.push(`${plan.name}：没有下载（${plan.reason}）`);
  for (const plan of scan.plans.filter(p => p.ok)) {
    if (plan.empty.length) summary.push(`${plan.name}：${plan.empty.length} 单没有稿件（${plan.empty.slice(0, 3).join("、")}）`);
    if (plan.failed.length) summary.push(`${plan.name}：${plan.failed.length} 单稿件读取失败，没下载（${plan.failed.slice(0, 3).join("、")}）`);
    if (plan.mismatched.length) summary.push(`${plan.name}：${plan.mismatched.length} 张图和订单号对不上，没下载（${plan.mismatched.slice(0, 2).join("；")}）`);
  }
  const skipped = scan.plans.filter(p => !p.ok).length;
  const text = `补图完成：下载 ${totalFiles} 张图，保存在“下载/${folder}”${totalAscii ? `（其中 ${totalAscii} 张在“下载/butu”）` : ""}。${skipped ? `有 ${skipped} 个计划核对没通过，没有下载。` : "所有计划核对都通过。"}\n${summary.join("\n")}`;
  await setPlanDownloadState(text, { running: false, error: summary.some(s => /失败|没有下载|没下载/.test(s)) });
  return { ok: true, message: text };
}

// ---------- 订单列表里直接下载一单的生产稿件 ----------
// 订单列表“生产订单号”的候选里点“下载稿件”：读这一单的“下载生产稿件”窗口，只下文件名里带这个单号的图
let orderDownloads = 0;            // 正在下的单（自动更新要等它下完）
// 选中一单时先把它的“下载生产稿件”窗口读好（只读，不下载），点“下载稿件”时就不用再等网站。只留一分钟。
const orderReady = new Map();      // 标签页|单号|id → { at, job }
function readOrderManuscript(message, sender) {
  const tab = sender.tab;
  if (!tab || !isCompanyUrl(tab.url)) throw new Error("只能在公司后台页面里用。");
  const no = String(message.no || "").trim().toUpperCase(), id = String(message.id || "");
  if (!/^[A-Z]{1,2}\d{12,20}$/.test(no) || !/^\d+$/.test(id)) throw new Error("单号不对，没有下载。");
  const entry = new URL(tab.url).pathname.match(/^(.*?\.php)/)?.[1] || "/hyadmin.php";
  const order = { no, id, href: `${entry}/orders/orders/manuscript/ids/${id}`, alt: `${entry}/orders/produceplans/manuscript/ids/${id}` };
  const key = `${tab.id}|${no}|${id}`;
  for (const [k, r] of orderReady) if (Date.now() - r.at > 60000) orderReady.delete(k);
  const job = orderReady.get(key)?.job || chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, func: collectManuscriptFiles, args: [[order]] }).then(([m]) => m?.result);
  orderReady.set(key, { at: orderReady.get(key)?.at || Date.now(), job });
  // 没读到、还没有稿件的不留着：点的时候重新读
  job.then(r => { if (!r?.files.length) orderReady.delete(key); }, () => orderReady.delete(key));
  return { no, job };
}
async function downloadOrderManuscript(message, sender) {
  const { no, job } = readOrderManuscript(message, sender);
  const { files, empty, failed, mismatched } = await job || { files: [], empty: [], failed: [no], mismatched: [] };
  if (failed.length) return { ok: false, message: `${no}：稿件没读到（可能登录失效或网站没响应），没有下载。` };
  if (!files.length) return { ok: true, count: 0, message: mismatched.length ? `稿件的文件名里没有这个单号（${mismatched.length} 张），为了不补错图没有下载。` : "这一单还没有生产稿件。" };
  const day = new Date().toLocaleDateString("sv-SE");
  const folder = `补图/按生产单号_${day}`;
  const names = [];
  for (const [k, f] of files.entries()) {
    const opts = { url: f.url, conflictAction: "uniquify", saveAs: false };
    try { await chrome.downloads.download({ ...opts, filename: `${folder}/${safeName(f.name)}` }); names.push(safeName(f.name)); }
    catch (_) {
      try { await chrome.downloads.download({ ...opts, filename: `butu/order_${safeAscii(day)}/${safeAscii(no)}_${k + 1}.png` }); names.push(`butu/order_${safeAscii(day)}/${safeAscii(no)}_${k + 1}.png`); }
      catch (_) {}
    }
  }
  if (!names.length) return { ok: false, message: `${no}：${files.length} 张稿件都没下载下来。` };
  return { ok: true, count: names.length, names, folder, mismatched: mismatched.length };
}

// ---------- 整理转PS（通过本地助手） ----------
// 本地助手在插件文件夹的 local_helper 里，由“安装打印计划插件.bat”登记；没装时插件窗口里有“安装助手”（updater.js）。
const HELPER = "com.haoyipod.zhuanps";
let zhuanpsPort = null;
let zhuanpsSeenAt = 0;      // 本地助手上次有动静的时间（卡死了的不能一直拦着自动更新）
let zhuanpsAgain = null;    // 正在整理时又有新的压缩包下完了：记下来，这一次结束后马上再整理一次
// 有计划在红框里时，下面那行字怎么说：这次没弄好的都在红框里，就只说做好了多少；有不在红框里的（不是插件下的压缩包），原样写出来
async function zhuanpsBrief({ m, text, first, problem, made, converted }) {
  const all = Object.values(await readLedger()), wrong = (m.plans || []).filter(r => r.opened === false || r.bad || r.left);
  const psd = text.match(/转好 (\d+)\/(\d+) 张/), left = wrong.reduce((sum, r) => sum + (r.left || 0), 0);
  const boxed = r => all.some(e => e.stage === "bad" && (r.folder && e.folder === r.folder || r.zip && r.zip === fileOf(e.path)));
  const outside = wrong.filter(r => !boxed(r)), more = Math.max(psd ? psd[2] - psd[1] - left : 0, 0) + outside.reduce((sum, r) => sum + (r.left || 0), 0);
  // 不在红框里的只是没转成、出的错又和红框里的一样：错误不说两遍，说还有几张、是哪个
  const why = text.match(/Photoshop 转PS 出错：([^\n（]*)/)?.[1], same = why && outside.every(r => r.opened !== false && !r.bad) && all.some(e => e.stage === "bad" && e.kind === "psd" && e.reason.includes(why));
  if (!problem || !m.ok || !wrong.length || (outside.length || more) && !same) return { brief: `${first}\n${text}`, briefError: problem };
  const done = (psd || converted)?.[1], good = made ? `整理转PS，做好的：${made}${done ? `，转好 PSD ${done} 张` : ""}` : "整理转PS 做完了";
  const names = outside.map(r => fileOf(r.folder || r.zip)).filter(Boolean);
  const rest = more ? `；另有 ${more} 张没转成，不在红框里${names.length ? `：${names.slice(0, 3).join("、")}${names.length > 3 ? " 等" : ""}` : ""}` : "";
  return { brief: `${good}${rest}\n${text}`, briefError: !!more };
}
// again：要重新转PS 的计划（台账里的 key）。结果按计划记回台账（ledger.js）
function runZhuanPS(downloads, check = false, { again = [] } = {}) {
  const title = check ? "本地助手自检" : "整理转PS";
  if (zhuanpsPort) {
    if (check) return { ok: false, message: "整理转PS 正在进行，请等它结束再自检。" };
    zhuanpsAgain = { downloads, again: [...(zhuanpsAgain?.again || []), ...again] };
    return { ok: true, queued: true, message: "整理转PS 正在进行（Photoshop 可能还在转），等它结束后会自动再整理一次。" };
  }
  let port;
  try { port = chrome.runtime.connectNative(HELPER); }
  catch (e) { return { ok: false, message: `本地助手启动失败：${e.message}` }; }
  zhuanpsPort = port; zhuanpsSeenAt = Date.now();
  const lines = [];
  let finished = false;
  setPlanDownloadState(check ? "本地助手自检中…" : "整理转PS：正在找压缩包、解压分组…");
  // 这一次结束后：如果期间又有压缩包下完，接着再整理一次
  const next = ok => {
    zhuanpsPort = null;
    const more = zhuanpsAgain; zhuanpsAgain = null;
    if (more && ok) setTimeout(() => runZhuanPS(more.downloads, false, { again: more.again }), 1500);
    else if (!check) ledgerSoon(1000);
  };
  // 这一次要整理的计划（要从 storage 读，本地助手可能先断开，所以用到时等它）
  const workReady = check ? Promise.resolve({ keys: [], again: [] }) : zhuanpsWork(again).catch(() => ({ keys: [], again }));
  port.onMessage.addListener(async m => {
    zhuanpsSeenAt = Date.now();
    if (m?.type === "log") {
      if (m.text) lines.push(m.text);
      setPlanDownloadState(`${title} 进行中：${(lines.at(-1) || "").trim()}\n${lines.slice(-8).join("\n")}`);
    } else if (m?.type === "progress") {
      // 转PS 的进度：只显示，不记进结果
      setPlanDownloadState(`${title} 进行中：${String(m.text || "").trim()}\n${lines.slice(-8).join("\n")}`);
    } else if (m?.type === "done") {
      finished = true;
      const text = m.text || "";
      // 要人选用哪个 Photoshop：记下来去问，这次先结束
      const askPs = m.ok && m.needPs?.need && await notePsNeed(m.needPs, check || !m.needPs.waiting);
      if (m.ok && !askPs && m.needPs) await notePsNeed(null);
      // 先按计划记账，再说结果：有计划没弄好时，不能说「完成」
      let lost = [];
      if (!check) {
        const work = await workReady;
        await (m.ok && Array.isArray(m.plans) ? noteZhuanps(work, m.plans, text, !!m.needPs?.need) : zhuanpsLost(work.again, "整理转PS 出错了，还没整理", work.keys));
        lost = lostList(await readLedger());
      }
      let problem = !m.ok || /有问题的压缩包|没找到 Photoshop|Photoshop：没找到|不存在！|Photoshop 转PS 出错|没有转出新的 PSD|没转成|不再自动重试|也不再自动转/.test(text);
      let head, notify = "", brief = {};
      if (check) {
        const issues = [];
        if (!/本地助手：正常/.test(text)) issues.push("本地助手异常");
        if (/不存在！/.test(text)) issues.push("下载文件夹不存在");
        if (/Photoshop：没找到/.test(text)) issues.push("没找到 Photoshop");
        else if (askPs) issues.push("要你选用哪个 Photoshop");
        if (/读不到下载地址/.test(text)) issues.push("日期读不到下载地址，会用北京时间");
        head = issues.length ? `本地助手自检：发现问题（${issues.join("、")}）` : "本地助手自检：全部正常";
      } else {
        const fresh = [...text.matchAll(/新解压 (\d+) 张/g)].reduce((n, x) => n + Number(x[1]), 0);
        const badZips = (text.match(/张没解压出来，压缩包留在原处/g) || []).length;
        const sent = text.match(/正在用 Photoshop 转PS：(\d+) 张/);
        const converted = text.match(/转PS 完成：(\d+) 张/) || text.match(/Photoshop 转完了 (\d+) 张/);
        const psError = text.match(/Photoshop 转PS 出错：([^\n]*)/);
        const stuck = text.match(/没有转出新的 PSD（转好 (\d+)\/(\d+) 张）/);
        let ps;
        if (psError) ps = `，Photoshop 转PS 出错：${psError[1]}`;
        else if (stuck) ps = `，Photoshop 没转完（转好 ${stuck[1]}/${stuck[2]} 张，没转好的下次整理时再试）`;
        else if (converted) ps = `，转好 PSD ${converted[1]} 张${/另有 \d+ 张没转成/.test(text) ? "（有的没转成，下次整理时再试）" : ""}`;
        else if (sent) ps = `，${sent[1]} 张送去转PS`;
        else if (askPs && m.needPs.waiting) ps = `，${m.needPs.waiting} 张图等你选用哪个 Photoshop，在上面的框里选`;
        else if (/没找到 Photoshop/.test(text)) ps = "，没找到 Photoshop（需手动转PS）";
        else ps = "，没有新图片要转PS";
        if (!m.ok) head = "整理转PS 出错";
        else if (/没有找到最近/.test(text) && !sent) head = "整理转PS：没有新的压缩包要整理";
        else head = `整理转PS 完成：新解压 ${fresh} 张${ps}${badZips ? `；${badZips} 个压缩包有图没解压出来` : ""}`;
        const trying = await tryingText(), first = head.replace(/^整理转PS 完成：/, "整理转PS，做好的：");
        if (lost.length) brief = await zhuanpsBrief({ m, text, first, problem, made: fresh || sent ? `新解压 ${fresh} 张` : "", converted });
        else if (trying) brief = { brief: `${head.replace(/^整理转PS 完成：/, "整理转PS，先做好的：")}\n${text}`, briefError: problem || !!askPs };
        if (lost.length) { problem = true; head = `${lostText(lost)}。\n其余的：${head.replace(/^整理转PS 完成：/, "")}`; }
        else if (trying) head = `${head.replace(/^整理转PS 完成：/, "整理转PS，先做好的：")}${trying}`;
        // 转了图（或出了问题）就在右下角说一声，不用盯着 Photoshop 看
        if (askPs && !lost.length) { problem = true; notify = ""; }      // 已经单独通知过要选了
        else if (sent || problem) notify = lost.length ? lostTitle(lost) : head.split("\n")[0];
      }
      setPlanDownloadState(`${head}\n${text}`, { running: false, error: problem, ...brief });
      if (notify) {
        const where = [...text.matchAll(/^\s+(提前打印[^：\n]*)：(\d+) 张$/gm)].slice(0, 4).map(x => `${x[1]}：${x[2]} 张`);
        chrome.notifications.create("zhuanps" + Date.now(), { type: "basic", iconUrl: "icon128.png", title: notify.slice(0, 60), message: where.join("\n") || "详情打开插件看。", priority: problem ? 2 : 1 }).catch(() => {});
      }
      try { port.disconnect(); } catch (_) {}
      next(true);
    }
  });
  port.onDisconnect.addListener(() => {
    const err = chrome.runtime.lastError?.message || "";
    if (finished) return;
    next(false);
    const notInstalled = NO_HELPER.test(err);
    if (notInstalled) noteHelper(true);
    const why = notInstalled ? "本地助手没装，还没整理" : "本地助手中途断开了，还没整理完", said = notInstalled
      ? "还没安装本地助手：打开插件，点上面的「安装助手」，照着双击一次，装好后在“⋯”菜单里点“手动整理转PS”。"
      : `本地助手中途断开${err ? `（${err}）` : ""}。已经解压好的文件不受影响，可以在“⋯”菜单里点“手动整理转PS”继续。`;
    // 有计划因为这个没整理的，红框里写着了
    (check ? Promise.resolve() : workReady.then(work => zhuanpsLost(work.again, why, work.keys))).catch(() => {})
      .then(async () => setPlanDownloadState(said, { running: false, error: true, ...(!check && (await boxSays(why) || await boxSays(`压缩包下好了，${why}`)) ? { brief: "" } : {}) }));
  });
  // quiet：Photoshop 转完不弹“完成”提示框（不点掉会卡住下一批）；wait：等 Photoshop 转完再算结束，并报进度
  // 压缩包对应的计划日期一起交过去（本地助手用它定“提前打印几月几日”）
  const ask = more => { try { port.postMessage({ type: "run", downloads: downloads || "", check: !!check, quiet: !check, wait: !check, ...more }); } catch (_) {} };      // 已经断开了：onDisconnect 会说
  Promise.all([chrome.storage.local.get("packDates"), workReady]).then(([st, w]) => {
    const dates = {};
    for (const [k, v] of Object.entries(st.packDates || {})) dates[k] = v.d;
    ask({ dates: JSON.stringify(dates), expect: JSON.stringify(w.expect || []), folders: JSON.stringify(w.folders || []), again: JSON.stringify(w.againFolders || []) });
  }).catch(() => ask({}));
  return { ok: true };
}

// 关网页提醒：在公司后台页面注册 leave_guard.js（有网站权限后才会真正运行）
// 订单列表“生产订单号”框的尾号补全：order_no_helper.js（订单列表在后台标签的框架里，所以所有框架都要）
const PAGE_SCRIPTS = [
  { id: "leaveGuard", matches: ["https://*.haoyipod.com/*"], js: ["leave_guard.js"], runAt: "document_idle", allFrames: false, persistAcrossSessions: true },
  // 在网页自己的环境里、页面一开始加载就运行：这样能记下页面“搜索”发的请求，照着去查
  { id: "orderNoHelper2", matches: ["https://*.haoyipod.com/*orders/orders*", "https://*.haoyipod.com/*manufacture/orders*", "https://*.haoyipod.com/*orders/produce*"], js: ["order_lookup.js", "order_no_helper.js"], runAt: "document_start", allFrames: true, world: "MAIN", persistAcrossSessions: true },
  // 开着公司网页时，提前在后台把最近几天计划里的订单读好（只在用过“输尾号找单”的电脑上读）
  { id: "orderWarm", matches: ["https://*.haoyipod.com/*"], js: ["order_lookup.js", "order_warm.js"], runAt: "document_idle", allFrames: false, persistAcrossSessions: true },
];
const OLD_PAGE_SCRIPTS = ["orderNoHelper"]; // 2.10.0 注册的旧版，换掉
async function registerLeaveGuard() {
  try { const old = await chrome.scripting.getRegisteredContentScripts({ ids: OLD_PAGE_SCRIPTS }); if (old.length) await chrome.scripting.unregisterContentScripts({ ids: old.map(x => x.id) }); } catch (_) {}
  // 每个脚本单独检查、单独注册：老版本已注册过 leaveGuard 时，新加的脚本也能注册上
  for (const script of PAGE_SCRIPTS) {
    try {
      const has = await chrome.scripting.getRegisteredContentScripts({ ids: [script.id] });
      if (!has.length) await chrome.scripting.registerContentScripts([script]);
    } catch (_) {}
  }
}
registerLeaveGuard();
chrome.runtime.onInstalled.addListener(registerLeaveGuard);
chrome.runtime.onStartup.addListener(registerLeaveGuard);
chrome.permissions.onAdded.addListener(registerLeaveGuard);

async function showLeaveNotice(plans) {
  const list = plans.slice(0, 5).map(p => "· " + p.title).join("\n") + (plans.length > 5 ? `\n……等 ${plans.length} 个` : "");
  await chrome.storage.local.set({ lastLeaveReminder: { at: Date.now(), plans } });
  try {
    await chrome.notifications.clear("leaveUnprinted");
    await chrome.notifications.create("leaveUnprinted", { type: "basic", iconUrl: "icon128.png", title: `还有 ${plans.length} 个计划没点“继续打印”`, message: list, requireInteraction: true, priority: 2 });
  } catch (_) {}
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "pingHelper") { pingHelper().then(sendResponse); return true; }
  if (message?.type === "saveInstaller") { saveInstaller().then(sendResponse).catch(e => sendResponse({ ok: false, message: `安装文件没存下来（${e.message}）。请打开插件所在的文件夹，双击里面的「${INSTALLER}」，是一样的。` })); return true; }
  if (message?.type === "updatePing") { sendResponse({ ok: true }); return false; }
  if (message?.type === "checkUpdate") { checkForUpdate({ manual: true }).then(sendResponse); return true; }
  // 正在换新版的一两秒里，不开始新的打印、下载、整理
  if (updateSwapping && UPDATE_BLOCKS.includes(message?.type)) { sendResponse({ ok: false, message: "插件正在换新版，几秒后再点一次。" }); return false; }
  if (message?.type === "prepareOrderManuscript") { try { readOrderManuscript(message, sender); } catch (_) {} return false; }
  if (message?.type === "downloadOrderManuscript") {
    orderDownloads++;
    downloadOrderManuscript(message, sender).then(sendResponse).catch(e => sendResponse({ ok: false, message: e.message || "下载没有成功。" })).finally(() => { orderDownloads--; });
    return true;
  }
  if (message?.type === "isWatchedTab") {
    chrome.storage.local.get(GROUP_WATCH_KEY).then(s => sendResponse({ watched: !!s[GROUP_WATCH_KEY] && s[GROUP_WATCH_KEY].tabId === sender.tab?.id }));
    return true;
  }
  if (message?.type === "leaveWatched") {
    chrome.notifications.create("leaveWatched", { type: "basic", iconUrl: "icon128.png", title: "正在盯新计划", message: "关掉或刷新这个页面，盯新计划会停止（刷新后要重新搜索日期才会继续）。要继续盯请点“取消/留下”。", requireInteraction: true, priority: 2 }).catch(() => {});
    return false;
  }
  if (message?.type === "leaveUnprinted") { showLeaveNotice(Array.isArray(message.plans) ? message.plans : []); return false; }
  if (message?.type === "runZhuanPS") { sendResponse(runZhuanPS(message.downloads, !!message.check)); return false; }
  if (message?.type === "reprintDownload") {
    if (reprintRunning) { sendResponse({ ok: false, message: "补图正在进行，请等它结束。" }); return false; }
    reprintRunning = true;
    downloadReprint(message).then(sendResponse).catch(async error => {
      const text = error.message || "补图失败。";
      await setPlanDownloadState(text, { error: true, running: false });
      sendResponse({ ok: false, message: text });
    }).finally(() => { reprintRunning = false; });
    return true;
  }
  if (message?.type === "startReprint") {
    if (reprintRunning) { sendResponse({ ok: false, message: "补图正在进行，请等它结束。" }); return false; }
    reprintRunning = true;
    scanReprint(message).then(async scan => {
      // 单个计划要下的图超过 20 张，多半是点错了计划：先停下来问你，一张都不下
      const big = scan.plans.filter(p => p.ok && p.fileCount > BIG_PLAN_FILES).map(p => ({ id: p.id, name: p.name, orders: p.orders.length, fileCount: p.fileCount }));
      if (!big.length) return downloadReprint({ token: scan.token });
      await setPlanDownloadState(`补图等你确认：${big.map(p => `“${p.name}”${p.fileCount} 张`).join("、")}，图比较多，还没有下载。请打开扩展确认。`, { running: false, pending: { token: scan.token, big } });
      return { ok: true, needConfirm: true, token: scan.token, big };
    }).then(sendResponse).catch(async error => {
      const text = error.message || "补图失败，请检查公司网页。";
      await setPlanDownloadState(text, { error: true, running: false });
      sendResponse({ ok: false, message: text });
    }).finally(() => { reprintRunning = false; });
    return true;
  }
  if (message?.type === "startGroupWatch") { startGroupWatch(message).then(sendResponse); return true; }
  if (message?.type === "notePlanList") { notePlanList(message.read, { now: true }).then(sendResponse).catch(e => sendResponse({ ok: false, text: e.message || "" })); return true; }
  if (message?.type === "stopGroupWatch") { stopGroupWatch("你点了停止。").then(() => sendResponse({ ok: true })); return true; }
  if (message?.type === "stopPlanDownload") { planDownloadStop = true; sendResponse({ ok: planDownloadRunning }); return false; }
  if (message?.type === "startPlanDownload") { noteUnknown(message).then(() => launchPlanDownload(message)).then(sendResponse); return true; }
  if (message?.type === "retryPlans") { retryPlans(message.keys).then(sendResponse); return true; }
  if (message?.type === "dropPlans") { dropPlans(message.keys).then(() => sendResponse({ ok: true })); return true; }
  // 打印并下载：先逐个“继续打印”，点完再下载。弹窗关掉也会做完（打印窗口一弹出，弹窗就会被关掉）。
  if (message?.type === "startPrintThenDownload") {
    if (printSession) { sendResponse({ ok: false, message: "已有批量打印正在进行，请等它结束。" }); return false; }
    if (planDownloadRunning && !(currentBatch && currentBatch.tabId === message.sourceTabId && currentBatch.date === message.date)) {
      sendResponse({ ok: false, message: "已有一键下载任务正在进行（别的页面或别的日期），请等它结束。" }); return false;
    }
    printThenRunning = true;
    (async () => {
      let print = null, note = "";
      // 先记下要下的，打印这一步出了问题也不会漏掉下载
      const book = await readLedger();
      await noteStart(message.date, (message.plans || []).filter(p => !LEDGER_ACTIVE.includes(book[ledgerKey(message.date, p.id)]?.stage)));
      await noteUnknown(message);
      if (message.planIds?.length) {
        await setPlanDownloadState(`打印并下载：正在逐个点击“继续打印”（${message.planIds.length} 个），点完自动开始下载…`, { running: true });
        try { print = await runContinuePrint(message); }
        catch (error) {
          const text = `打印并下载：${error.message || "继续打印没有完成"}，没有开始下载。`;
          await markBad(message.date, message.plans || [], "「继续打印」没做完，还没有下载");
          await setPlanDownloadState(text, { error: true, running: false });
          return { ok: false, message: text };
        }
        note = `已点“继续打印”${print.confirmed.length} 个${print.unconfirmed.length ? `，${print.unconfirmed.length} 个点了还没确认（稍后重新统计补点）` : ""}。`;
      }
      // 没点成的、看不出有没有打印的：下载完的提示会盖掉上面那句，所以单独弹一条不会自己消失的通知
      const unsure = [...(message.printUnknown || []), ...(print ? [...print.missing, ...print.skipped.filter(x => x.state === "unknown").map(x => x.id)] : [])];
      if (unsure.length) note += `${unsure.length} 个看不出有没有打印，没有点，请到网页上看。`;
      await printLeftNotice(message, [...(print?.unconfirmed || []), ...unsure]);
      if (!message.plans?.length) {
        await setPlanDownloadState(`打印并下载：${note}勾选的计划没有可下载的。`, { running: false });
        return { ok: true, print, message: note };
      }
      await setPlanDownloadState(`打印并下载：${note}正在开始下载…`, { running: true });
      const dl = await launchPlanDownload(message);
      if (!dl.ok) await markBad(message.date, message.plans || [], dl.message || "没有开始下载");
      const told = !dl.ok && await boxSays(dl.message || "没有开始下载");
      return { ...dl, print, message: `${note}${dl.message || ""}`, ...(told ? { brief: note } : {}) };
    })().catch(e => ({ ok: false, message: e.message || "打印并下载没有完成。" })).then(r => { printThenRunning = false; ledgerSoon(500); sendResponse(r); });
    return true;
  }
  if (message?.type === "startContinuePrint") {
    if (printSession) { sendResponse({ ok: false, message: "已有批量打印正在进行，请等它结束。" }); return false; }
    runContinuePrint(message).then(result => sendResponse({ ok: true, ...result })).catch(error => {
      sendResponse({ ok: false, message: error.message || "继续打印操作失败，请检查公司网页。" });
    });
    return true;
  }
});

// 勾了但下载按钮认不出来、弹窗没有交下来的计划：也记成没下成
async function noteUnknown(message) {
  if (!message.unknown?.length || !message.plans?.length) return;      // 一个都认不出：这个账号多半没有下载按钮，不算漏
  await noteStart(message.date, message.unknown);
  await markBad(message.date, message.unknown, "网页上的下载按钮认不出来，没有下", { watchAgain: false });
}

// 一键下载（弹窗的“下载”和“打印并下载”共用）。返回给弹窗的结果。
async function launchPlanDownload(message) {
  if (planDownloadRunning && !(currentBatch && currentBatch.tabId === message.sourceTabId && currentBatch.date === message.date))
    return { ok: false, message: "已有一键下载任务正在进行（别的页面或别的日期），请等它结束。" };
  const joining = planDownloadRunning, all = message.plans || [];
  planDownloadRunning = true;
  // 正在下、正在打包的不再交一次，不然同一个计划会下出两份
  const book = await readLedger().catch(() => ({}));
  const busy = all.filter(p => (joining ? ["wait", "pack", "zip"] : ["zip"]).includes(book[ledgerKey(message.date, p.id)]?.stage) || currentBatch?.add.some(q => q.id === p.id));
  const plans = all.filter(p => !busy.includes(p));
  const note = busy.length ? `${busy.length} 个已经在下了，没有重复下。` : "";
  if (!plans.length && busy.length) { if (!joining) planDownloadRunning = false; return { ok: true, message: `已经加进这一批了：${note}` }; }
  // 正在下载的是同一个页面、同一天（比如“盯新计划”自动下载中）：手动选的计划直接加进这一批
  if (joining) {
    await noteStart(message.date, plans);
    // 等记账的这一下，那一批可能正好收尾：ledger.js 会接着下
    if (currentBatch) currentBatch.add.push(...plans); else ledgerSoon(500);
    return { ok: true, message: `正在下载中，已把你选的 ${plans.length} 个计划加进这一批。${note}` };
  }
  return await startBatch({ ...message, plans });
}

// ---------- 批量“继续打印” ----------
// 由后台逐个点击，弹窗关掉也不会中断；自动关闭打印窗口只在这期间生效，结束后立即停止。
let printSession = null;
let closingPrintTabs = 0;           // 正等着自动关掉的打印窗口
const CLOSE_WINDOW_MS = 6000;     // 计划页打开的窗口：点击后 6 秒内
const QUICK_WINDOW_MS = 1200;     // 浏览器没给出打开者时的后备判断：点击后 1.2 秒内新开的公司页面
const AFTER_LAST_CLICK_MS = 10000; // 最后一次点击后再等 10 秒就停止检测

// 在网页里运行：看一个计划的打印按钮；click 为真、还是“继续打印”就点它。返回看到的状态。
function printButton(id, click) {
  const getId = card => {
    const title = card.querySelector(".title-left")?.innerText?.trim() ?? "未命名计划";
    const code = title.match(/】([^，,]+)[，,]/)?.[1] ?? "";
    return card.getAttribute("data-plan_id") || `${code}|${title}`;
  };
  const labelOf = el => (el?.innerText || el?.value || el?.textContent || "").replace(/\s+/g, "").trim();
  // 按钮看不看得见。公司后台切到别的标签（比如订单列表）时，生产计划那一页整个藏着，里面什么都“看不见”，
  // 这时只看按钮在自己的卡片里有没有被藏起来，和 plan_reader.js 里一样。
  const pageHidden = !document.documentElement.getClientRects().length;
  const canSee = (el, card) => {
    if (!pageHidden) return el.getClientRects().length > 0;
    for (let e = el; e && e !== card.parentElement; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === "none" || s.visibility === "hidden") return false; }
    return true;
  };
  const card = [...document.querySelectorAll(".plan-item")].find(item => getId(item) === id);
  if (!card) return { state: "missing" };
  const control = [...card.querySelectorAll("button,a,[role=button],[onclick],input[type=button],input[type=submit],.btn,[class*=btn],span,div")]
    .filter(el => ["继续打印", "重新打印"].includes(labelOf(el)) && canSee(el, card)).at(-1);
  const label = labelOf(control);
  if (label === "重新打印") return { state: "reprint" };
  if (label !== "继续打印" || control.disabled) return { state: "unknown" };
  if (!click) return { state: "continue" };
  control.click();
  return { state: "clicked" };
}

async function printLeftNotice(message, ids) {
  if (!ids.length) return;
  const names = new Map([...(message.plans || []), ...(message.unknown || [])].map(p => [p.id, shortName(p.title)]));
  await chrome.notifications.create("printLeft", { type: "basic", iconUrl: "icon128.png", title: `${ids.length} 个计划不确定有没有点“继续打印”`, message: `请到网页上看一眼：${ids.map(id => names.get(id) || id).join("、")}`.slice(0, 240), requireInteraction: true, priority: 2 }).catch(() => {});
}

async function runContinuePrint(message) {
  const sourceTab = await chrome.tabs.get(message.sourceTabId);
  if (!isCompanyUrl(sourceTab.url)) throw new Error("公司生产计划页面已关闭或切换，请重新统计后再操作。");
  const target = { tabId: message.sourceTabId, frameIds: [message.planFrameId] };
  const existing = await chrome.tabs.query({});
  const session = { sourceTabId: sourceTab.id, existingTabIds: new Set(existing.map(t => t.id)), lastClickAt: 0, active: true };
  printSession = session;
  const result = { clicked: [], confirmed: [], unconfirmed: [], skipped: [], missing: [] };
  try {
    for (const id of message.planIds) {
      // 网页在点击的瞬间就会打开打印窗口，所以要在点击前记下时间。
      const before = session.lastClickAt;
      session.lastClickAt = Date.now();
      const [r] = await chrome.scripting.executeScript({ target, func: printButton, args: [id, true] });
      const state = r?.result?.state;
      if (state !== "clicked") session.lastClickAt = before;
      if (state === "missing" || !state) { result.missing.push(id); continue; }
      if (state !== "clicked") { result.skipped.push({ id, state }); continue; }
      result.clicked.push(id);
      await wait(2000);
      const [check] = await chrome.scripting.executeScript({ target, func: printButton, args: [id, false] });
      (check?.result?.state === "reprint" ? result.confirmed : result.unconfirmed).push(id);
    }
  } finally {
    session.active = false;   // 点完了（后面只是等打印窗口关掉）
    // 给最后一个打印窗口留一点时间，然后彻底停止检测。
    const remaining = session.lastClickAt ? Math.max(0, session.lastClickAt + AFTER_LAST_CLICK_MS - Date.now()) : 0;
    setTimeout(() => { if (printSession === session) printSession = null; }, remaining);
  }
  const left = result.unconfirmed.length;
  chrome.action.setBadgeText({ tabId: sourceTab.id, text: left ? String(left) : "" }).catch(() => {});
  return result;
}

async function closeIfPrintTab(tabId, session, quick) {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const tab = await chrome.tabs.get(tabId);
      const url = tab.pendingUrl || tab.url || "";
      // 插件自己开的打包记录页 / 计划详情页不是打印窗口
      if (ownTabIds.has(tabId) || ownTabUrls.has(url)) return;
      const openedByPlanPage = tab.openerTabId === session.sourceTabId;
      const isPrintPreview = url.startsWith("chrome://print") || url.startsWith("edge://print");
      // 只关计划页打开的窗口、打印预览，或紧贴着点击新开的公司页面；批量结束后一律不关。
      if (openedByPlanPage || isPrintPreview || (quick && isCompanyUrl(url))) {
        await wait(8000);
        if (ownTabIds.has(tabId)) return;   // 等的这 8 秒里确认了是插件自己开的页
        try { await chrome.tabs.remove(tabId); } catch (_) {}
        return;
      }
      if (url && url !== "about:blank" && tab.status === "complete") return;
    } catch (_) { return; }
    await wait(500);
  }
}

chrome.tabs.onCreated.addListener(tab => {
  const session = printSession;
  if (!session || !session.lastClickAt) return;
  const ago = Date.now() - session.lastClickAt;
  if (ago > CLOSE_WINDOW_MS) return;
  if (tab.id === session.sourceTabId || session.existingTabIds.has(tab.id) || ownTabIds.has(tab.id)) return;
  closingPrintTabs++;
  closeIfPrintTab(tab.id, session, ago <= QUICK_WINDOW_MS).finally(() => { closingPrintTabs--; });
});

// 接着弄后台重启前没弄完的计划（ledger.js）。放在最后：上面的都准备好了才开始
startLedger();
