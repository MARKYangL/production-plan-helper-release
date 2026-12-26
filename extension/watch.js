// 盯新计划页面：选组开始盯；正在盯时显示状态和已自动下载的计划。
const $ = id => document.getElementById(id);
// 能选的组：一组到十组、其他固定组名，再加网页上出现的别的组（如十一组），最后是“其他（未分组）”
const NUMBERED = ["一组", "二组", "三组", "四组", "五组", "六组", "七组", "八组", "九组", "十组"];
const NAMED = ["小组", "大组", "甲组", "丙组", "丁组", "红组", "白组", "特殊组"];
const DEFAULT_GROUPS = ["红组", "白组", "八组", "九组", "十组", "丁组", "丙组", "大组"];
const OTHER = "其他计划（未标组名）";
const label = key => key === OTHER ? "其他（未分组）" : key;
let pageInfo = null; // { tabId, date, counts: {组名: 计划数} }

$("back").addEventListener("click", () => { location.href = "popup.html"; });

function showMsg(text, warn = false) {
  $("msg").hidden = !text;
  $("msg").textContent = text || "";
  $("msg").className = warn ? "hint warning" : "hint";
}

const isCompanyUrl = url => { try { const u = new URL(url); return u.protocol === "https:" && (u.hostname === "haoyipod.com" || u.hostname.endsWith(".haoyipod.com")); } catch (_) { return false; } };
const hm = t => new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });

// 读当前标签页上的计划列表：日期和各组的计划数
async function readPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !isCompanyUrl(tab.url)) return { error: "请先打开公司后台的「生产计划」页面，搜索要等的日期（比如明天），再点「盯新计划」。" };
  if (!(await chrome.permissions.contains({ origins: [`${new URL(tab.url).origin}/*`] }))) return { error: "插件还没有这个网站的权限：先回主页面点一次「统计当前日期」。" };
  const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: collectPlanData });
  // 计划数为 0 的也算：这个日期还没有计划，正是要盯的情况
  const found = results.filter(r => r.result)
    .sort((a, b) => (b.result.visible - a.result.visible) || (Boolean(b.result.planCount) - Boolean(a.result.planCount))
      || (b.result.dateHeaderHasDate - a.result.dateHeaderHasDate) || (b.result.planCount - a.result.planCount));
  const r = found[0]?.result;
  if (!r) return { error: "当前页面不是「生产计划」页面，找不到计划列表。打开「生产计划」，搜索要等的日期（比如明天），再点「盯新计划」。", tabId: tab.id };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return { error: r.planCount ? "没有识别到网页上的日期，请在网页上搜索日期后再来。" : "网页上没有计划，也没识别到日期。请在「生产计划日期」里选好要等的日期，点「搜索」后再来。" };
  const counts = {};
  for (const p of r.plans) if (p.group) counts[p.group] = (counts[p.group] || 0) + 1;
  return { tabId: tab.id, date: r.date, counts, empty: !r.planCount };
}

async function renderSetup(ended) {
  $("running").hidden = true; $("setup").hidden = false;
  showMsg(ended && Date.now() - ended.at < 30 * 60 * 1000 ? `上次盯新计划已停止：${ended.note}` : "");
  let info;
  try { info = await readPage(); } catch (_) { info = { error: "读不到计划页面，请刷新官网页面后再试。" }; }
  if (info.error) {
    $("dateLine").textContent = "还没有选好日期";
    $("groups").replaceChildren(); $("start").disabled = true;
    showMsg(info.error, true);
    return;
  }
  pageInfo = info;
  $("dateLine").textContent = `盯 ${info.date} 的新计划（网页上现在搜索的日期）`;
  const saved = (await chrome.storage.local.get("watchGroups")).watchGroups;
  const extra = [...Object.keys(info.counts), ...(saved || [])].filter(k => k !== OTHER && !NUMBERED.includes(k) && !NAMED.includes(k));
  const all = [...new Set([...NUMBERED, ...NAMED, ...extra, OTHER])];
  const picked = new Set(saved || DEFAULT_GROUPS);
  $("groups").replaceChildren(...all.map(key => {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.group = key; b.textContent = label(key);
    if (key === OTHER) b.title = "标题里没写组名的计划（比如杂-5、特价）";
    if (info.counts[key]) { const n = document.createElement("small"); n.textContent = info.counts[key]; b.append(n); }
    b.classList.toggle("on", picked.has(key));
    b.addEventListener("click", () => b.classList.toggle("on"));
    return b;
  }));
  const opts = (await chrome.storage.local.get("watchOpts")).watchOpts || {};
  $("autoPrint").checked = opts.autoPrint !== false;
  $("autoExcel").checked = opts.autoExcel !== false;
  $("start").disabled = false;
  if (info.empty && !$("msg").textContent) showMsg(`网页上 ${info.date} 现在还没有计划（列表是空的），可以直接开始盯：出现新计划就会自动下载。`);
}

function renderRunning(w) {
  $("setup").hidden = true; $("running").hidden = false; showMsg("");
  $("liveTitle").textContent = `正在盯 ${w.date}${w.found ? ` · 已自动下载 ${w.found} 个` : ""}`;
  $("liveGroups").textContent = `${w.groups.map(label).join("、")} · ${hm(w.startedAt)} 开始${w.includeRedownload ? " · 已显示「重新下载」的也下" : ""}`;
  $("note").textContent = w.note || "";
  const done = [];
  if (w.autoPrint !== false) done.push(`已点「继续打印」${w.printedOk || 0} 个`); else done.push("不自动点「继续打印」");
  if (w.autoExcel !== false) done.push(w.excels ? `汇总 Excel 已更新 ${w.excels} 次` : "汇总 Excel 还没有"); else done.push("不自动导出 Excel");
  $("liveDone").textContent = done.join(" · ");
  const items = (w.history || []).slice().reverse();
  $("historyEmpty").hidden = items.length > 0;
  $("history").replaceChildren(...items.map(h => {
    const li = document.createElement("li");
    const t = document.createElement("span"); t.className = "time"; t.textContent = hm(h.at);
    const g = document.createElement("span"); g.className = "grp"; g.textContent = h.group ? label(h.group) : "";
    const n = document.createElement("span"); n.textContent = h.title;
    li.append(t, g, n); return li;
  }));
}

async function render() {
  const { groupWatch: w, groupWatchEnded: ended } = await chrome.storage.local.get(["groupWatch", "groupWatchEnded"]);
  if (w) renderRunning(w); else await renderSetup(ended);
}

$("start").addEventListener("click", async () => {
  const groups = [...$("groups").querySelectorAll("button.on")].map(b => b.dataset.group);
  if (!groups.length) { showMsg("请至少选一个组。", true); return; }
  if (!pageInfo) return;
  $("start").disabled = true;
  const autoPrint = $("autoPrint").checked, autoExcel = $("autoExcel").checked;
  await chrome.storage.local.set({ watchGroups: groups, watchOpts: { autoPrint, autoExcel } });
  const r = await chrome.runtime.sendMessage({ type: "startGroupWatch", tabId: pageInfo.tabId, date: pageInfo.date, groups, includeRedownload: $("redownload").checked, autoPrint, autoExcel });
  if (!r?.ok) { showMsg(r?.message || "没能开始盯新计划。", true); $("start").disabled = false; return; }
  render();
});

$("pickAll").addEventListener("click", () => $("groups").querySelectorAll("button").forEach(b => b.classList.add("on")));
$("pickNone").addEventListener("click", () => $("groups").querySelectorAll("button").forEach(b => b.classList.remove("on")));
$("pickPage").addEventListener("click", () => $("groups").querySelectorAll("button").forEach(b => b.classList.toggle("on", !!pageInfo?.counts[b.dataset.group])));

$("stop").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "stopGroupWatch" });
  render();
});

chrome.storage.onChanged.addListener((c, area) => {
  if (area !== "local" || !c.groupWatch) return;
  const w = c.groupWatch.newValue;
  if (w) renderRunning(w); else if (!$("running").hidden) render();
});

render();

// 这个窗口有人在用，就不自动换新版（updater.js）；开着没人动不算
let usedAt = 0;
function noteUsed() { if (Date.now() - usedAt > 15000) { usedAt = Date.now(); chrome.storage.session?.set({ windowUsedAt: usedAt }).catch(() => {}); } }
for (const type of ["pointerdown", "pointermove", "keydown", "wheel"]) document.addEventListener(type, noteUsed, { passive: true });
noteUsed();
