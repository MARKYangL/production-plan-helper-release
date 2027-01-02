const $ = (id) => document.getElementById(id);
let groupData = [];
let pagePlanData = [];
let selectedDate = "";
let saveKey = "";
let planFrameId = 0;
let lastResult = null;
let currentTabId = null;

// 列表里不显示开头的【编号】，鼠标停在上面可看到完整标题。
const shortTitle = title => String(title || "").replace(/^【[^】]*】\s*/, "");

// collectPlanData() 在 plan_reader.js 里（弹窗和后台“盯新计划”共用）


function selectedGroups() {
  return groupData.map(group => {
    const files = group.files.filter(file => $("groups").querySelector(`[data-file-id="${CSS.escape(file.id)}"]`)?.checked);
    return { label: displayRange(group.key, files), exact: exactNumbers(displayRange(group.key, files), files), qty: files.reduce((s,f)=>s+f.qty,0), count:files.length };
  }).filter(group => group.count > 0);
}

// 在网页里运行：滚动到指定计划卡片并闪烁红框，方便找到。
function locatePlanCard(id) {
  const getId = card => {
    const title = card.querySelector(".title-left")?.innerText?.trim() ?? "未命名计划";
    const code = title.match(/】([^，,]+)[，,]/)?.[1] ?? "";
    return card.getAttribute("data-plan_id") || `${code}|${title}`;
  };
  const card = [...document.querySelectorAll(".plan-item")].find(item => getId(item) === id);
  if (!card) return false;
  if (!document.documentElement.getClientRects().length) return "hidden";   // 网页上开着的是别的标签，滚过去也看不见
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  const old = card.style.outline;
  card.style.outline = "3px solid #e53935";
  card.style.outlineOffset = "2px";
  setTimeout(() => { card.style.outline = old; }, 4000);
  return true;
}

// “一组”→1、“十一组”→11、“二十组”→20、“3组”→3；不是序号组返回 null。
function groupOrdinal(key) {
  const m = String(key).match(/^([一二三四五六七八九十]+|\d+)组$/);
  if (!m) return null;
  if (/^\d+$/.test(m[1])) return Number(m[1]);
  const digits = "一二三四五六七八九";
  const [tens, ones] = m[1].includes("十") ? m[1].split("十") : ["", m[1]];
  const t = m[1].includes("十") ? (tens ? digits.indexOf(tens) + 1 : 1) : 0;
  const o = ones ? digits.indexOf(ones) + 1 : 0;
  return t * 10 + o;
}

// 红框整体默认收起，只显示一行数量；展开/收起会记住，下次打开弹窗保持一样。
let todoPanelOpen = false;
chrome.storage.local.get("todoPanelOpen").then(stored => { todoPanelOpen = !!stored.todoPanelOpen; if (groupData.length) refreshUnprinted(); });
$("unprintedTitle").addEventListener("click", () => {
  if (!pagePlanData.some(file => file.printState !== "reprint")) return;
  todoPanelOpen = !todoPanelOpen;
  chrome.storage.local.set({ todoPanelOpen });
  refreshUnprinted();
});

const OTHER_TAB = "网页上现在开着的是别的标签，先点开“生产计划”标签，再来点这个计划。";
// 记住用户手动展开/收起的分类，勾选文件时列表刷新也不会弹回去。
const openTodoGroups = new Set(), closedTodoGroups = new Set();
const PRINT_MARK = { continue: ["未打印", "mark-todo"], reprint: ["已打印", "mark-done"], unknown: ["打印状态未识别", "mark-unknown"] };

// 汇总本页还显示“继续打印”的计划，列在弹窗顶部，并在组名和文件上标出来。
// 看不出有没有打印的也列出来：只有每个计划都确实显示“重新打印”，才说“都已点过”。
function refreshUnprinted() {
  const todo = pagePlanData.filter(file => file.printState === "continue");
  const unsure = pagePlanData.filter(file => !["continue", "reprint"].includes(file.printState));
  const listed = [...todo, ...unsure];
  const groupOf = new Map(groupData.flatMap(group => group.files.map(file => [file.id, group.key])));
  $("unprinted").hidden = !pagePlanData.length;
  $("unprinted").className = listed.length ? `todo${todoPanelOpen ? " open" : ""}` : "todo done";
  const title = $("unprintedTitle");
  title.replaceChildren();
  if (listed.length) {
    const text = document.createElement("span");
    text.textContent = !unsure.length ? `还没点“继续打印”：${todo.length} 个` : todo.length ? `还没点“继续打印”：${todo.length} 个，另有 ${unsure.length} 个看不出` : `${unsure.length} 个计划看不出有没有打印，请看网页`;
    const toggle = document.createElement("span"); toggle.className = "toggle";
    toggle.textContent = todoPanelOpen ? "收起 ▾" : "展开 ▸";
    title.append(text, toggle);
    title.title = todoPanelOpen ? "点击收起" : "点击展开：按组列出，点计划可跳到网页上的位置";
  } else {
    title.textContent = "本页计划都已点过“继续打印”。";
    title.title = "";
  }
  const list = $("unprintedList");
  list.replaceChildren();
  // 按组名分类：一组、二组……按数字顺序排在前面，其他组按网页顺序排在后面。
  const buckets = new Map();
  for (const file of listed) {
    const key = groupOf.get(file.id) || "未读到件数的计划";
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(file);
  }
  const order = [...buckets.keys()].map((key, i) => {
    const n = groupOrdinal(key);
    return { key, rank: n !== null ? n : 1000 + i };
  }).sort((a, b) => a.rank - b.rank).map(x => x.key);
  if (unsure.length) {
    const why = document.createElement("div"); why.className = "hint";
    why.textContent = unsure.length === pagePlanData.length
      ? "网页上一个“继续打印”“重新打印”按钮都没找到：可能是这个账号没有打印权限，也可能是网页改了。插件不会去点这些计划。"
      : "标着“看不出”的，网页上没找到“继续打印”或“重新打印”按钮，插件不会去点，请到网页上看一眼。";
    list.append(why);
  }
  const autoOpen = listed.length <= 8;
  for (const key of order) {
    const files = buckets.get(key);
    const open = openTodoGroups.has(key) || (autoOpen && !closedTodoGroups.has(key));
    const head = document.createElement("button");
    head.type = "button"; head.className = "todo-group";
    head.textContent = `${open ? "▾" : "▸"} ${key}`;
    const count = document.createElement("span"); count.className = "todo-count";
    count.textContent = `${files.length}个 · ${files.reduce((sum, f) => sum + (Number.isFinite(f.qty) ? f.qty : 0), 0)}件`;
    head.append(count);
    head.addEventListener("click", () => {
      if (open) { openTodoGroups.delete(key); closedTodoGroups.add(key); }
      else { openTodoGroups.add(key); closedTodoGroups.delete(key); }
      refreshUnprinted();
    });
    list.append(head);
    if (!open) continue;
    const box = document.createElement("div"); box.className = "todo-files";
    for (const file of files) {
      const item = document.createElement("button");
      item.type = "button"; item.className = "todo-item";
      item.textContent = `${shortTitle(file.title)}${Number.isFinite(file.qty) ? `（${file.qty}件）` : ""}${todo.length && unsure.includes(file) ? "　看不出" : ""}`;
      item.title = `${file.title}\n点击在网页上定位这个计划`;
      item.addEventListener("click", async () => {
        try {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [planFrameId] }, func: locatePlanCard, args: [file.id] });
          if (res?.result !== true) { $("status").textContent = res?.result === "hidden" ? OTHER_TAB : "网页上找不到这个计划了，请重新统计。"; $("status").className = "warning"; }
        } catch (_) { $("status").textContent = "无法定位，请确认官网页面还开着并重新统计。"; $("status").className = "warning"; }
      });
      box.append(item);
    }
    list.append(box);
  }
  if (todo.length) {
    const all = document.createElement("button");
    all.type = "button"; all.className = "todo-all";
    all.textContent = `本页全部继续打印（${todo.length}）`;
    all.title = "不看勾选，对本页所有还显示“继续打印”的计划逐个点击";
    all.addEventListener("click", () => startPrint(pagePlanData.filter(file => file.printState === "continue"), "本页全部"));
    list.append(all);
  }
  for (const group of groupData) {
    const n = group.files.filter(file => file.printState === "continue").length;
    const badge = $("groups").querySelector(`[data-group-unprinted="${CSS.escape(group.key)}"]`);
    const m = group.files.filter(file => unsure.some(x => x.id === file.id)).length;
    if (badge) { badge.textContent = [n && `${n} 未打印`, m && `${m} 看不出`].filter(Boolean).join("，"); badge.style.display = n || m ? "inline-block" : "none"; }
    for (const file of group.files) {
      const mark = $("groups").querySelector(`[data-print-mark="${CSS.escape(file.id)}"]`);
      if (!mark) continue;
      const [text, cls] = PRINT_MARK[file.printState] || PRINT_MARK.unknown;
      mark.textContent = text; mark.className = `print-mark ${cls}`;
    }
  }
}

const dateKnown = () => /^\d{4}-\d{2}-\d{2}$/.test(selectedDate);

function updateTotal() {
  refreshUnprinted();
  $("pickedCount").textContent = $("groups").querySelectorAll(".file-check:checked").length;
  const groups = selectedGroups();
  const total = groups.reduce((s,g)=>s+g.qty,0);
  $("total").textContent = total.toLocaleString("zh-CN");
  $("export").disabled = groups.length === 0;
  const hasUnsavedSelection = groupData.some(group => group.files.some(file => !file.saved && $("groups").querySelector(`[data-file-id="${CSS.escape(file.id)}"]`)?.checked));
  const unsavedPicked = groupData.reduce((n, group) => n + group.files.filter(file => !file.saved && $("groups").querySelector(`[data-file-id="${CSS.escape(file.id)}"]`)?.checked).length, 0);
  $("save").textContent = unsavedPicked ? `保存本轮（${unsavedPicked}）` : "保存本轮";
  $("rounds").disabled = !dateKnown();
  updateBadge();
  $("save").disabled = !hasUnsavedSelection || !dateKnown();
  $("save").title = dateKnown() ? "" : "没有识别到网页上的日期，不能保存轮次";
  const pickedIds = new Set([...$("groups").querySelectorAll(".file-check:checked")].map(box => box.dataset.fileId));
  const readyToContinue = pagePlanData.filter(file => file.printState === "continue" && pickedIds.has(file.id));
  $("continuePrint").disabled = readyToContinue.length === 0;
  $("continuePrint").textContent = `继续打印（${readyToContinue.length}）`;
  $("continuePrint").title = "只对勾选的、还显示“继续打印”的计划逐个点击；已打印的会自动跳过";
  const readyToDownload = pagePlanData.filter(file => ["continue", "redownload"].includes(file.downloadState));
  const unknownDownloadState = pagePlanData.filter(file => file.downloadState === "unknown").length;
  const selectedIds = new Set([...$("groups").querySelectorAll(".file-check:checked")].map(box => box.dataset.fileId));
  const selectedDownloads = readyToDownload.filter(file => selectedIds.has(file.id));
  const reprintCount = pagePlanData.filter(file => selectedIds.has(file.id) && /^\d+$/.test(file.id)).length;
  $("reprint").disabled = reprintCount === 0;
  $("reprint").textContent = `补图（${reprintCount}）`;
  $("downloadPlans").disabled = selectedDownloads.length === 0;
  $("downloadPlans").textContent = `下载（${selectedDownloads.length}）`;
  const both = printAndDownloadPlan();
  $("printAndDownload").disabled = printAndDownloadBusy || (!both.print.length && !both.download.length);
  if (!printAndDownloadBusy) $("printAndDownload").textContent = `打印并下载（${both.picked.length}）`;
  $("downloadPlans").title = unknownDownloadState ? `${unknownDownloadState} 个计划的下载状态未识别` : "下载组别列表中已勾选且显示“继续下载”或“重新下载”的计划文件";
  for (const group of groupData) {
    const boxes = [...$("groups").querySelectorAll(`[data-group-key="${CSS.escape(group.key)}"] .file-check`)];
    const activeBoxes = boxes;
    const picked = activeBoxes.filter(box=>box.checked).length;
    const selectedFiles = group.files.filter(file => $("groups").querySelector(`[data-file-id="${CSS.escape(file.id)}"]`)?.checked);
    const parent = $("groups").querySelector(`[data-group-parent="${CSS.escape(group.key)}"]`);
    if (parent) { parent.checked = activeBoxes.length > 0 && picked === activeBoxes.length; parent.indeterminate = picked > 0 && picked < activeBoxes.length; parent.disabled = activeBoxes.length === 0; }
    const name = $("groups").querySelector(`[data-group-name="${CSS.escape(group.key)}"]`);
    if (name) name.textContent = displayRange(group.key, selectedFiles);
    const stat = $("groups").querySelector(`[data-group-stat="${CSS.escape(group.key)}"]`);
    if (stat) stat.textContent = `${picked}/${boxes.length}个文件`;
    const subtotal = $("groups").querySelector(`[data-group-total="${CSS.escape(group.key)}"]`);
    if (subtotal) subtotal.textContent = boxes.filter(x=>x.checked).reduce((s,x)=>s+Number(x.dataset.qty),0).toLocaleString("zh-CN") + " 件";
  }
  globalThis.lookDraw?.();      // 选了外观时：把组名、件数排成那一套的样子（looks.js），字不变
}

// 把插件读到的件数和网页顶部的“总件数”核对，结果一直显示在件数栏下面。
// 对不上只提醒，不改数字：差的可能就是漏掉的计划。
function showPageCheck(result) {
  const box = $("pageCheck"), num = n => n.toLocaleString("zh-CN");
  const names = (list, text) => list.slice(0, 5).map(text).join("、") + (list.length > 5 ? " 等" : "");
  const code = f => f.code || shortTitle(f.title);
  const files = result.groups.flatMap(g => g.files), sum = files.reduce((s, f) => s + f.qty, 0);
  const total = Number.isFinite(result.pageTotal) ? result.pageTotal : null;
  const off = total !== null && total !== sum;
  const parts = [];
  if (off) parts.push(`网页总件数 ${num(total)} 件，插件读到 ${num(sum)} 件，差 ${num(Math.abs(total - sum))} 件。${total > sum ? "可能有计划没读到（比如在下一页），打印前先对一下。" : "网页可能刚更新过，点“重新统计”再看。"}`);
  if (result.missing.length) parts.push(`没读到、没算进去的计划：${names(result.missing, shortTitle)}。`);
  const guessed = files.filter(f => f.pieces === null);
  if (guessed.length) parts.push(`${guessed.length} 个计划没读到件数，先按订单数算：${names(guessed, code)}。`);
  const both = files.filter(f => Number.isFinite(f.pieces) && Number.isFinite(f.orders)), counts = f => `${code(f)}（${f.pieces} 件、${f.orders} 单）`;
  // 件数比订单数少：不该有，直接写出来。比订单数多很正常（有的订单不止 1 件），不用说
  const fewer = both.filter(f => f.pieces < f.orders);
  if (fewer.length) parts.push(`${fewer.length} 个计划的件数比订单数还少，打印前看一下：${names(fewer, counts)}。`);
  // 没有问题就只写这一句
  box.className = parts.length ? "warning" : "hint";
  box.textContent = parts.join("") || "按件数统计";
  box.hidden = false;
  globalThis.lookDraw?.();
}

function render(result, savedRecord = {}) {
  lastResult = result;
  lastSplit = null; $("splitPanel").hidden = true;
  $("read").textContent = "重新统计";
  selectedDate = result.date;
  saveKey = `savedPlanRounds:${selectedDate}`;
  groupData = result.groups;
  pagePlanData = result.plans || result.groups.flatMap(group=>group.files);
  const savedIds = new Set(savedRecord.planIds || []);
  let excludedFromPage = 0;
  for (const group of groupData) for (const file of group.files) {
    file.saved = savedIds.has(file.id);
    if (file.saved) excludedFromPage++;
  }
  $("date").textContent = result.date;
  $("summary").style.display = "block";
  const container = $("groups");
  container.replaceChildren();

  for (const group of groupData) {
    const block = document.createElement("div");
    block.className = "group";
    block.dataset.groupKey = group.key;
    const head = document.createElement("div");
    head.className = "group-head";
    const label = document.createElement("label");
    const parent = document.createElement("input");
    parent.type = "checkbox"; parent.checked = true; parent.dataset.groupParent = group.key;
    parent.addEventListener("change",()=>{
      const boxes=[...block.querySelectorAll(".file-check")];
      if (boxes.some(box=>box.checked)) {
        boxes.forEach(box=>box.checked=false);
        $("status").textContent=`已取消“${group.key}”的勾选。`; $("status").className="";
      } else {
        const ids=new Set(group.files.filter(inScope).map(file=>file.id));
        boxes.forEach(box=>box.checked=ids.has(box.dataset.fileId));
        $("status").textContent=ids.size?`已勾选“${group.key}”里${SCOPE_NAME[pickScope]}的 ${ids.size} 个计划。`:`“${group.key}”里没有${SCOPE_NAME[pickScope]}的计划${unsureNote(group.files)}；要勾这个组的其它计划，把范围换成“全部”或展开手动勾。`;
        $("status").className=ids.size?"":"warning";
      }
      updateTotal();
    });
    const name = document.createElement("span"); name.dataset.groupName=group.key; name.textContent = displayRange(group.key, group.files);
    const badge=document.createElement("span"); badge.dataset.groupUnprinted=group.key; badge.className="badge";
    label.append(parent,name,badge);
    const tools = document.createElement("div"); tools.className="group-tools";
    const stat=document.createElement("span"); stat.dataset.groupStat=group.key; stat.className="hint";
    const subtotal=document.createElement("span"); subtotal.dataset.groupTotal=group.key; subtotal.className="qty";
    const expand=document.createElement("button"); expand.type="button"; expand.className="secondary expand"; expand.textContent="展开"; expand.title=`展开这个组的 ${group.files.length} 个计划，可单独勾选`;
    expand.addEventListener("click",()=>{ list.style.display=list.style.display==="block"?"none":"block"; });
    tools.append(stat,subtotal,expand); head.append(label,tools);
    const list=document.createElement("div"); list.className="file-list"; list.dataset.groupList=group.key;
    for (const file of group.files) {
      const row=document.createElement("div"); row.className="file-row";
      const fileLabel=document.createElement("label");
      const box=document.createElement("input"); box.type="checkbox"; box.checked=false; box.className="file-check"; box.dataset.fileId=file.id; box.dataset.qty=String(file.qty);
      box.addEventListener("change",updateTotal);
      const text=document.createElement("span");
      text.className="file-title";
      text.textContent=file.saved?`${shortTitle(file.title)}（已保存）`:shortTitle(file.title);
      row.title=`${file.title}\n双击跳到网页上的这个计划`;
      row.addEventListener("dblclick",event=>{ event.preventDefault(); jumpToPlan(file); });
      const mark=document.createElement("span"); mark.className="print-mark"; mark.dataset.printMark=file.id;
      if (file.saved) row.classList.add("saved");
      fileLabel.append(box,text,mark);
      const qty=document.createElement("span"); qty.className="qty"; qty.textContent=`${file.qty}件`;
      row.append(fileLabel,qty); list.append(row);
    }
    block.append(head,list); container.append(block);
  }

  updateTotal();
  showPageCheck(result);
  const sum=result.groups.flatMap(g=>g.files).reduce((s,f)=>s+f.qty,0);
  const rounds=(savedRecord.rounds||[]).length;
  const savedTotal=(savedRecord.planIds||[]).length;
  const historyMsg=savedTotal?`已自动排除之前保存的 ${excludedFromPage} 份计划（历史累计 ${savedTotal} 份，${rounds} 轮）。`:"";
  const canContinue=pagePlanData.filter(plan=>plan.printState==="continue").length;
  const unknownPrint=pagePlanData.filter(plan=>plan.printState==="unknown").length;
  const printMsg=unknownPrint?`当前页识别到 ${canContinue} 个可继续打印计划，另有 ${unknownPrint} 个看不出有没有打印。`:`当前页识别到 ${canContinue} 个可继续打印计划。`;
  const otherTab=result.visible===false?"网页上现在开着的是别的标签，这里是“生产计划”标签里的计划。":"";
  const msg=`${otherTab}已读取 ${result.planCount} 个计划，共 ${sum.toLocaleString("zh-CN")} 件。${historyMsg}${printMsg}`;
  const missingMsg=(result.missing.length?`有 ${result.missing.length} 个计划没读到件数（没算进去）：${result.missing.slice(0,3).map(shortTitle).join("、")}${result.missing.length>3?" 等":""}。`:"")
    +(dateKnown()?"":"没有识别到网页上的日期，本次不能保存轮次。");
  $("status").textContent=`${msg}${missingMsg}现在没有勾选，点“全选”或组名前的勾选框来勾。`;
  $("status").className=missingMsg?"warning":"";
}

$("read").addEventListener("click", () => readPlans(false));

// 双击计划：网页滚到这个计划并闪红框，然后关掉弹窗让你看到网页。
// 关之前记下勾选和展开的组，30 分钟内重新打开弹窗（同一页面、同一日期）会恢复。
async function jumpToPlan(file) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [planFrameId] }, func: locatePlanCard, args: [file.id] });
    if (res?.result === "hidden") { $("status").textContent = OTHER_TAB; $("status").className = "warning"; return; }
    if (!res?.result) { $("status").textContent = `网页上找不到“${shortTitle(file.title)}”了，请点右上角“重新统计”。`; $("status").className = "warning"; return; }
    await saveSelection(tab.id);
    window.close();
  } catch (_) { $("status").textContent = "无法跳转，请确认官网页面还开着并重新统计。"; $("status").className = "warning"; }
}

async function saveSelection(tabId = currentTabId) {
  if (!lastResult) return;
  const ids = [...$("groups").querySelectorAll(".file-check:checked")].map(box => box.dataset.fileId);
  const open = [...$("groups").querySelectorAll(".file-list")].filter(list => list.style.display === "block").map(list => list.dataset.groupList);
  await chrome.storage.local.set({ jumpRestore: { tabId, date: selectedDate, ids, open, at: Date.now() } });
}

async function restoreAfterJump(tabId) {
  const { jumpRestore: r } = await chrome.storage.local.get("jumpRestore");
  if (!r) return;
  await chrome.storage.local.remove("jumpRestore");
  if (r.tabId !== tabId || r.date !== selectedDate || Date.now() - r.at > 30 * 60 * 1000) return;
  let n = 0;
  for (const id of r.ids) { const box = $("groups").querySelector(`.file-check[data-file-id="${CSS.escape(id)}"]`); if (box) { box.checked = true; n++; } }
  for (const key of r.open) { const list = $("groups").querySelector(`.file-list[data-group-list="${CSS.escape(key)}"]`); if (list) list.style.display = "block"; }
  updateTotal();
  if (n) { $("status").textContent = `已恢复刚才勾选的 ${n} 个计划。`; $("status").className = ""; }
}

// auto=true：打开弹窗时自动统计。只在已授权的公司页面运行，找不到计划时只给一句提示，不报错。
async function readPlans(auto) {
  $("read").disabled=true; $("status").className=""; $("status").textContent=auto?"正在自动统计当前页面…":"正在读取当前日期的计划…";
  try {
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    checkSiteTab(tab);
    currentTabId=tab.id;
    if (!auto) await ensureSiteAccess(tab);
    const results=await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},func:collectPlanData});
    const frameResult=pickPlanFrame(results);
    const result=frameResult?.result;
    // 是计划页面但列表是空的（这个日期没有计划），和“根本不是计划页面”分开说
    const emptyPage=!result && results.filter(item=>item.result && !item.result.planCount).sort((a,b)=>b.result.visible-a.result.visible)[0]?.result;
    if (emptyPage) { const d=/^\d{4}-\d{2}-\d{2}$/.test(emptyPage.date)?emptyPage.date:"这个日期"; $("status").textContent=`网页上 ${d} 没有计划（列表是空的）。换个日期搜索；要等这天的新计划，用“盯新计划”。`; $("status").className=auto?"":"warning"; return; }
    if (!result && auto) { $("status").textContent="当前页面没有计划列表。打开“生产计划”并搜索日期后，点“统计当前日期”。"; return; }
    if (!result) throw new Error("当前页面里没有找到计划卡片。请确认显示的是“生产计划”页面，并已选择日期点“搜索”，计划列表出来后再统计。");
    if (!result.groups.length) throw new Error(`找到了 ${result.planCount} 个计划，但一个件数都没读出来（页面上件数的位置可能和平时不一样）。请把计划卡片截图发给维护人员。`);
    planFrameId=frameResult.frameId;
    chrome.scripting.executeScript({target:{tabId:tab.id},files:["leave_guard.js"]}).catch(()=>{});
    const key=`savedPlanRounds:${result.date}`;
    const stored=await chrome.storage.local.get(key);
    render(result,stored[key]||{});
    savePlanList(result);
    if (!$("roundsPanel").hidden) renderRounds();
  } catch(error) {
    $("status").textContent=error.message||"统计失败，请检查页面后重试。"; $("status").className="warning";
  } finally { $("read").disabled=false; }
}

// 顺手把读到的计划存成查漏清单（plan_list.js），给排版工具的「查漏单」用。存好了不出声；没存成要说，不然查漏会照着旧清单查。
// 本地助手没装时，上面已经有「安装助手」的提示，不再说一遍。
async function savePlanList(result) {
  const { date, plans, pageTotal, dayTotals, filters } = result;
  const r = await chrome.runtime.sendMessage({ type: "notePlanList", read: { date, plans, pageTotal, dayTotals, filters } }).catch(e => ({ ok: false, text: e.message }));
  const bad = r && !r.ok && !r.nohelper;
  showPlanNews(r);
  $("planListNote").hidden = !bad;
  $("planListNote").textContent = bad ? `查漏清单没存成（${r.text || "没有回应"}），排版工具的「查漏单」还是旧的。点“重新统计”再存一次。` : "";
}

// 比上次统计多出来的计划（同一组的第二波）、下载过又加了件数的计划
function showPlanNews(r) {
  const parts = [], byGroup = new Map();
  for (const p of r?.news || []) { const k = p.group || "没写组名的"; if (!byGroup.has(k)) byGroup.set(k, []); byGroup.get(k).push(p); }
  if (byGroup.size) {
    const at = new Date(r.since).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    parts.push(`比 ${at} 统计时多了 ${r.news.length} 个计划：${[...byGroup].map(([g, list]) => `${displayRange(g, list)}（${list.reduce((n, p) => n + (p.qty || 0), 0)} 件）`).join("、")}。`);
  }
  const grown = r?.grown || [];
  if (grown.length) parts.push(`${grown.length} 个下载过的计划又加了件数，后加的没有下：${grown.slice(0, 5).map(g => `${shortTitle(g.title)}（${g.from} 件变成 ${g.to} 件）`).join("、")}${grown.length > 5 ? " 等" : ""}。`);
  $("planNews").hidden = !parts.length;
  $("planNews").textContent = parts.join("");
}

// 从所有框架里选出用户正在看的计划页：优先可见的，其次计划最多的。
function pickPlanFrame(results) {
  const found = results.filter(item => item.result?.planCount);
  found.sort((a, b) => (b.result.visible - a.result.visible) || (b.result.dateHeaderHasDate - a.result.dateHeaderHasDate) || (b.result.planCount - a.result.planCount));
  return found[0];
}

// 公司后台有多个地址，凡是 haoyipod.com 的 https 地址都支持。
function isCompanyUrl(url) {
  try { const u = new URL(url); return u.protocol === "https:" && (u.hostname === "haoyipod.com" || u.hostname.endsWith(".haoyipod.com")); }
  catch (_) { return false; }
}

function checkSiteTab(tab) {
  if (!tab?.url) throw new Error("请先打开公司生产计划页面，并搜索好日期。");
  if (!isCompanyUrl(tab.url)) {
    let host = tab.url; try { host = new URL(tab.url).origin; } catch (_) {}
    throw new Error(`当前标签页地址是 ${host}，不是公司后台（haoyipod.com）的页面。请先打开生产计划页面。`);
  }
}

// 只申请当前这个后台地址的访问权限；每个地址第一次使用时浏览器会询问一次。
async function ensureSiteAccess(tab) {
  const origin = `${new URL(tab.url).origin}/*`;
  if (await chrome.permissions.contains({ origins: [origin] })) return;
  const granted = await chrome.permissions.request({ origins: [origin] });
  if (!granted) throw new Error(`需要允许扩展访问 ${new URL(tab.url).hostname} 才能使用。`);
}

// 网页上的日期或计划列表在统计之后变了（重新搜索了别的日期），就要求重新统计，避免按旧列表操作。
async function checkPageStillSame(tab) {
  const results=await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},func:collectPlanData});
  const now=pickPlanFrame(results)?.result;
  if (!now) throw new Error("网页上已经找不到计划列表了，请重新搜索并统计。");
  if (now.date!==selectedDate) throw new Error(`网页上的日期已经变成 ${now.date}（统计时是 ${selectedDate}），请先点右上角“重新统计”。`);
  return now;
}

$("continuePrint").addEventListener("click", () => {
  const picked=new Set([...$("groups").querySelectorAll(".file-check:checked")].map(box=>box.dataset.fileId));
  startPrint(pagePlanData.filter(file => file.printState === "continue" && picked.has(file.id)), "勾选的");
});

// 逐个点击“继续打印”。scope 只用于确认框里的说明：“勾选的”或“本页全部”。
async function startPrint(selected, scope) {
  if (!selected.length) return;
  const planIds=selected.map(file=>file.id);
  const knownQty=selected.reduce((sum,file)=>sum+(Number.isFinite(file.qty)?file.qty:0),0);
  const unknownQty=selected.filter(file=>!Number.isFinite(file.qty)).length;
  const qtyText=`共 ${knownQty.toLocaleString("zh-CN")} 件${unknownQty ? `，另有 ${unknownQty} 个计划件数未识别` : ""}`;
  const names=selected.slice(0,5).map(file=>shortTitle(file.title)).join("\n");
  const confirmed=window.confirm(`将对${scope} ${selected.length} 个计划（${qtyText}）逐个点击“继续打印”：\n${names}${selected.length>5?`\n……等 ${selected.length} 个`:""}\n\n确定继续吗？`);
  if (!confirmed) return;
  const button=$("continuePrint"); button.disabled=true; button.textContent="正在点击…";
  $("status").textContent=`正在逐个点击“继续打印”（约 ${selected.length*2} 秒）。期间请不要在这个窗口里点网页；弹窗关掉也会继续。`; $("status").className="";
  try {
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    if (!tab?.id || !isCompanyUrl(tab.url)) throw new Error("公司生产计划页面已关闭或切换，请重新统计后再操作。");
    await checkPageStillSame(tab);
    const action=await chrome.runtime.sendMessage({type:"startContinuePrint",sourceTabId:tab.id,planFrameId,planIds});
    if (!action?.ok) throw new Error(action?.message||"没有收到网页的操作结果，请重新统计后检查。");
    const note=`${scope}计划：逐个点击 ${action.clicked.length} 个，其中 ${action.confirmed.length} 个已显示“重新打印”；${action.unconfirmed.length} 个点击后仍未确认；跳过 ${action.skipped.length} 个；${action.missing.length} 个已不在页面上。${action.unconfirmed.length?"请稍等几秒后重新统计，再补点仍显示“继续打印”的计划。":""}`;
    $("status").textContent=note; $("status").className=action.unconfirmed.length||action.skipped.length||action.missing.length?"warning":"";
    for (const file of pagePlanData) {
      if (action.confirmed.includes(file.id)) file.printState="reprint";
      if (action.unconfirmed.includes(file.id)) file.printState="continue";
      const skipped=action.skipped.find(item=>item.id===file.id); if (skipped) file.printState=skipped.state;
      if (action.missing.includes(file.id)) file.printState="unknown";
    }
    const updatedState=new Map(pagePlanData.map(file=>[file.id,file.printState]));
    for (const group of groupData) for (const file of group.files) file.printState=updatedState.get(file.id) || file.printState;
    for (const group of groupData) for (const file of group.files) {
      const box=$("groups").querySelector(`[data-file-id="${CSS.escape(file.id)}"]`);
      const text=box?.parentElement?.querySelector(".file-title");
      if (text && !file.saved) text.textContent=shortTitle(file.title);
    }
  } catch(error) {
    $("status").textContent=error.message||"继续打印操作失败，请检查公司网页。"; $("status").className="warning";
  } finally {
    updateTotal();
  }
}

$("downloadPlans").addEventListener("click", async()=>{
  const button=$("downloadPlans"); button.disabled=true;
  try {
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  checkSiteTab(tab);
  if (!groupData.length || !pagePlanData.length) throw new Error("请先点“统计当前日期”，再从组别列表里勾选需要下载的文件。");
  const selectedIds=new Set([...$("groups").querySelectorAll(".file-check:checked")].map(box=>box.dataset.fileId));
  if (!selectedIds.size) throw new Error("请先在组别列表里勾选需要下载的文件。");
  await ensureSiteAccess(tab);
  const results=await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},func:collectPlanData});
  const frameResult=pickPlanFrame(results);
  if (!frameResult?.result) throw new Error("当前页面里没有找到计划卡片。请确认显示的是“生产计划”页面，并已选择日期点“搜索”。");
  if (frameResult.result.date!==selectedDate) throw new Error(`网页上的日期已经变成 ${frameResult.result.date}（统计时是 ${selectedDate}），请先点右上角“重新统计”再下载。`);
  if (!dateKnown()) throw new Error("没有识别到网页上的日期，为避免下载到别的日期的文件，请确认网页显示了日期后重新统计。");
  planFrameId=frameResult.frameId;
  pagePlanData=frameResult.result.plans;
  const selectedOnPage=pagePlanData.filter(file=>selectedIds.has(file.id));
  const plans=selectedOnPage.filter(file=>["continue","redownload"].includes(file.downloadState)).map(file=>({id:file.id,title:file.title}));
  const skipped=selectedOnPage.length-plans.length;
  const unknown=selectedOnPage.filter(file=>!["continue","redownload"].includes(file.downloadState)).map(file=>({id:file.id,title:file.title}));
  if (!plans.length) throw new Error("勾选文件的下载按钮状态都无法识别，请重新搜索日期后再试。");
  const confirmed=window.confirm(`将下载你勾选的 ${plans.length} 个计划文件。打包记录第一页已有完成文件时会直接点击“下载”；找不到或打包失败时才重新生成。${skipped ? `另有 ${skipped} 个勾选文件状态未识别，将跳过，并记进红框。` : ""}确定开始吗？`);
  if (!confirmed) { button.disabled=false; return; }
  $("status").textContent="正在启动下载流程…"; $("status").className="";
  chrome.runtime.sendMessage({type:"startPlanDownload",sourceTabId:tab.id,planFrameId,plans,unknown,date:selectedDate}).then(result=>{
    if (!result?.ok) sayState({ message: "下载流程未能启动。", error: true, ...(result || {}) });
    else if (/加进这一批/.test(result.message||"")) { $("status").textContent=result.message; $("status").className=""; }
    button.disabled=false;
  }).catch(error=>{ $("status").textContent=error.message||"下载流程未能启动。"; $("status").className="warning"; button.disabled=false; });
  } catch(error) {
    $("status").textContent=error.message||"一键下载未能启动。"; $("status").className="warning";
    button.disabled=false;
  }
});

// ---------- 打印并下载：对勾选的计划先逐个“继续打印”，再下载（下完照常自动整理转PS） ----------
// 整个流程交给后台按顺序做：打印时会弹出打印窗口、弹窗会被关掉，后台照样接着下载。
let printAndDownloadBusy = false;
function printAndDownloadPlan(plans = pagePlanData) {
  const picked = new Set([...$("groups").querySelectorAll(".file-check:checked")].map(box => box.dataset.fileId));
  const onPage = plans.filter(file => picked.has(file.id));
  return {
    picked: onPage,
    print: onPage.filter(file => file.printState === "continue"),
    download: onPage.filter(file => ["continue", "redownload"].includes(file.downloadState))
  };
}
$("printAndDownload").addEventListener("click", async () => {
  const button = $("printAndDownload");
  printAndDownloadBusy = true; button.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    checkSiteTab(tab);
    if (!groupData.length) throw new Error("请先点“统计当前日期”，再勾选计划。");
    if (!dateKnown()) throw new Error("没有识别到网页上的日期，为避免下载到别的日期的文件，请确认网页显示了日期后重新统计。");
    await ensureSiteAccess(tab);
    // 按网页现在的样子算（统计之后可能有计划已经点过打印）
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: collectPlanData });
    const frame = pickPlanFrame(results);
    if (!frame?.result) throw new Error("网页上已经找不到计划列表了，请重新搜索并统计。");
    if (frame.result.date !== selectedDate) throw new Error(`网页上的日期已经变成 ${frame.result.date}（统计时是 ${selectedDate}），请先点右上角“重新统计”。`);
    planFrameId = frame.frameId;
    pagePlanData = frame.result.plans;
    const plan = printAndDownloadPlan(pagePlanData);
    if (!plan.picked.length) throw new Error("请先勾选计划（例如先选“未打印”再点“全选”）。");
    const unsure = plan.picked.filter(file => !["continue", "reprint"].includes(file.printState));
    if (!plan.print.length && !plan.download.length) throw new Error(unsure.length ? `勾选的计划里有 ${unsure.length} 个看不出有没有打印，下载按钮状态也没识别到，什么都没做。请到网页上看。` : "勾选的计划都已打印过，下载按钮状态也没识别到，没有要做的。");
    const qty = plan.picked.reduce((sum, file) => sum + (Number.isFinite(file.qty) ? file.qty : 0), 0);
    const names = plan.picked.slice(0, 5).map(file => shortTitle(file.title)).join("\n");
    const auto = (await chrome.storage.local.get("autoZhuanps")).autoZhuanps !== false;
    const steps = [
      plan.print.length ? `1. 对其中 ${plan.print.length} 个还显示“继续打印”的计划逐个点“继续打印”` : unsure.length ? "1. 没有可以点“继续打印”的" : "1. 都已打印过，跳过“继续打印”",
      ...(unsure.length ? [`注意：${unsure.length} 个看不出有没有打印，不会点“继续打印”，请到网页上看`] : []),
      plan.download.length ? `2. 下载 ${plan.download.length} 个计划文件${plan.download.length < plan.picked.length ? `（另 ${plan.picked.length - plan.download.length} 个下载状态未识别，跳过）` : ""}` : "2. 下载按钮状态都没识别到，跳过下载",
      auto ? "3. 压缩包下完自动整理转PS" : "3. 自动整理转PS 已关，下完后请在“⋯”菜单里点“手动整理转PS”"
    ];
    if (!window.confirm(`打印并下载：勾选的 ${plan.picked.length} 个计划，共 ${qty.toLocaleString("zh-CN")} 件\n${names}${plan.picked.length > 5 ? `\n……等 ${plan.picked.length} 个` : ""}\n\n会依次自动完成：\n${steps.join("\n")}\n\n确定开始吗？`)) return;
    button.textContent = "正在打印并下载…";
    $("status").textContent = plan.print.length ? `正在逐个点击“继续打印”（约 ${plan.print.length * 2} 秒），点完自动开始下载。期间请不要在这个窗口里点网页；弹窗关掉也会继续。` : "正在启动下载流程…";
    $("status").className = "";
    const r = await chrome.runtime.sendMessage({ type: "startPrintThenDownload", sourceTabId: tab.id, planFrameId, date: selectedDate,
      planIds: plan.print.map(file => file.id), printUnknown: unsure.map(file => file.id), plans: plan.download.map(file => ({ id: file.id, title: file.title })),
      unknown: plan.picked.filter(file => !plan.download.includes(file)).map(file => ({ id: file.id, title: file.title })) });
    if (!r?.ok && r?.brief === undefined) throw new Error(r?.message || "打印并下载没有完成。");
    if (!r.ok) sayState(r);
    const p = r.print;
    if (p) for (const file of pagePlanData) {
      if (p.confirmed.includes(file.id)) file.printState = "reprint";
      const skipped = p.skipped.find(item => item.id === file.id); if (skipped) file.printState = skipped.state;
      if (p.missing.includes(file.id)) file.printState = "unknown";
    }
    const state = new Map(pagePlanData.map(file => [file.id, file.printState]));
    for (const group of groupData) for (const file of group.files) file.printState = state.get(file.id) || file.printState;
  } catch (error) {
    $("status").textContent = error.message || "打印并下载没有完成。"; $("status").className = "warning";
  } finally { printAndDownloadBusy = false; updateTotal(); }
});

(async()=>{
  const stored=await chrome.storage.local.get("planDownloadState");
  const state=stored.planDownloadState;
  // 要说的都在红框里了：留着刚统计出来的那句
  const showState=()=>{ if (state.brief!=="") sayState(state); showStopWait(state); };
  try {
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    if (tab?.url && isCompanyUrl(tab.url) && await chrome.permissions.contains({origins:[`${new URL(tab.url).origin}/*`]})) { await readPlans(true); if (lastResult) await restoreAfterJump(tab.id); }
  } catch (_) {}
  // 下载还在进行时，优先显示下载进度；刚结束的（5 分钟内）也显示一下结果。
  if (state?.message && (state.running ? Date.now()-state.updatedAt<15*60*1000 : Date.now()-state.updatedAt<5*60*1000)) showState();
  // 上次补图有图很多的计划在等你确认（10 分钟内有效）
  if (state?.pending && Date.now()-state.updatedAt<10*60*1000) {
    try { await confirmBigReprint(state.pending.token, state.pending.big); }
    catch (error) { $("status").textContent=error.message||"补图没有完成。"; $("status").className="warning"; }
  }
})();
chrome.storage.onChanged.addListener((changes,area)=>{
  const state=changes.planDownloadState?.newValue;
  if (area==="local"&&state?.message) {
    sayState(state);
    showStopWait(state);
  }
});
// 没弄成的计划红框（lost.js）里已经写着，下面这行只说剩下的：后台把它放在 brief 里（ledger.js 的 allInBox）；没有 brief 就全写
function sayState({ message, error, brief, briefError }) {
  const own = brief === undefined;
  $("status").textContent = own ? message : brief;
  $("status").className = (own ? error : briefError) ? "warning" : "";
}
// 稿件还在制作、插件在自动重试时，显示“停止等待”
function showStopWait(state) { $("stopWait").hidden = !(state?.running && state.waiting > 0); }
$("stopWait").addEventListener("click", async () => {
  $("stopWait").hidden = true;
  await chrome.runtime.sendMessage({ type: "stopPlanDownload" });
  $("status").textContent = "正在停止等待，已经打包好的照常下载…"; $("status").className = "";
});

// ---------- 勾选范围 ----------
// 范围说明见 inScope。
// 点组名前的勾选框、点“全选”时，只勾这个范围里的计划。范围会记住。
const SCOPE_NAME = { todo: "未打印", unsaved: "未保存", all: "" };
let pickScope = "todo";
// 未打印：还显示“继续打印”的计划（保存过的也算）；未保存：没保存过的；全部：所有计划。
function inScope(file) {
  if (pickScope === "all") return true;
  if (pickScope === "todo") return file.printState === "continue";
  return !file.saved;
}
// 范围是“未打印”时：看不出有没有打印的不会勾上，要说一声
function unsureNote(files) {
  const n = pickScope === "todo" ? files.filter(file => !["continue", "reprint"].includes(file.printState)).length : 0;
  return n ? `，${n} 个看不出有没有打印，没有勾` : "";
}
function showScope() { document.querySelectorAll(".scope button").forEach(b => b.classList.toggle("on", b.dataset.scope === pickScope)); }
chrome.storage.local.get("pickScope").then(stored => { if (SCOPE_NAME[stored.pickScope] !== undefined) pickScope = stored.pickScope; showScope(); });
showScope();
document.querySelectorAll(".scope button").forEach(b => b.addEventListener("click", () => {
  pickScope = b.dataset.scope; showScope(); chrome.storage.local.set({ pickScope });
  $("status").textContent = `范围：${b.textContent}。点组名前的勾选框或“全选”时只勾${pickScope === "all" ? "所有" : SCOPE_NAME[pickScope]}的计划。`; $("status").className = "";
}));
$("all").addEventListener("click",()=>{
  const ids=new Set(groupData.flatMap(group=>group.files.filter(inScope).map(file=>file.id)));
  $("groups").querySelectorAll(".file-check").forEach(box=>{ box.checked=ids.has(box.dataset.fileId); });
  updateTotal();
  const noQty=pickScope==="todo"?pagePlanData.filter(file=>file.printState==="continue" && !Number.isFinite(file.qty)).length:0;
  $("status").textContent=`已全选${pickScope==="all"?"":SCOPE_NAME[pickScope]}的计划：${ids.size} 个，共 ${$("total").textContent} 件。`
    +(noQty?`${noQty} 个未打印计划没读到件数，不在列表里。`:"")
    +(ids.size?"":"本页没有符合范围的计划。")
    +(unsureNote(pagePlanData)?`${unsureNote(pagePlanData).slice(1)}。`:"");
  $("status").className=noQty||!ids.size||unsureNote(pagePlanData)?"warning":"";
});

// ---------- 一键分给两人 ----------
// 0/1 背包：从 items（件数）中选出一部分，使总和尽量接近 target。返回所有能凑出的总和及回溯表。
function subsetSums(weights) {
  const total = weights.reduce((s, w) => s + w, 0);
  const from = new Int32Array(total + 1).fill(-1); // 第一次凑出该总和时用到的物品下标
  const reach = new Uint8Array(total + 1); reach[0] = 1;
  weights.forEach((w, i) => {
    if (w <= 0) return;
    for (let s = total; s >= w; s--) if (!reach[s] && reach[s - w]) { reach[s] = 1; from[s] = i; }
  });
  const pick = s => { const set = new Set(); while (s > 0) { const i = from[s]; set.add(i); s -= weights[i]; } return set; };
  return { total, reach, pick };
}
function nearest(reach, target) {
  const t = Math.round(target);
  for (let d = 0; d <= reach.length; d++) {
    if (t - d >= 0 && t - d < reach.length && reach[t - d]) return t - d;
    if (t + d >= 0 && t + d < reach.length && reach[t + d]) return t + d;
  }
  return 0;
}

// groups: [{key, files:[{id, number, qty, title}]}]，只含要分配的文件。
// 先只按整组分；两人相差超过总件数 3% 时，再试“拆一个组、按编号连续切一刀”，取更均衡的。
function planSplit(groups) {
  const total = groups.reduce((s, g) => s + g.files.reduce((t, f) => t + f.qty, 0), 0);
  const gq = groups.map(g => g.files.reduce((t, f) => t + f.qty, 0));
  const whole = subsetSums(gq);
  const sA = nearest(whole.reach, total / 2);
  const aSet = whole.pick(sA);
  let best = { diff: Math.abs(total - 2 * sA), a: groups.filter((_, i) => aSet.has(i)), b: groups.filter((_, i) => !aSet.has(i)), cut: null };
  const tolerance = total * 0.03;
  if (best.diff > tolerance) {
    groups.forEach((g, gi) => {
      if (g.files.length < 2) return;
      const files = [...g.files].sort((x, y) => (x.number ?? Infinity) - (y.number ?? Infinity));
      const others = groups.filter((_, i) => i !== gi);
      const sums = subsetSums(others.map(o => o.files.reduce((t, f) => t + f.qty, 0)));
      let prefix = 0;
      for (let k = 1; k < files.length; k++) {
        prefix += files[k - 1].qty;
        const s = nearest(sums.reach, total / 2 - prefix);
        const diff = Math.abs(total - 2 * (s + prefix));
        if (diff < best.diff) {
          const set = sums.pick(s);
          best = {
            diff,
            a: [...others.filter((_, i) => set.has(i)), { key: g.key, files: files.slice(0, k), cut: true }],
            b: [...others.filter((_, i) => !set.has(i)), { key: g.key, files: files.slice(k), cut: true }],
            cut: g.key
          };
        }
      }
    });
  }
  const order = list => [...list].sort((x, y) => (groupOrdinal(x.key) ?? 1000 + groups.findIndex(g => g.key === x.key)) - (groupOrdinal(y.key) ?? 1000 + groups.findIndex(g => g.key === y.key)));
  const sum = list => list.reduce((s, g) => s + g.files.reduce((t, f) => t + f.qty, 0), 0);
  return { total, diff: best.diff, cut: best.cut, people: [order(best.a), order(best.b)].map(list => ({ groups: list, qty: sum(list) })) };
}

// 多人分配（3 人及以上）。目标：件数最多和最少的人相差尽量小，并尽量不拆组。
// 1) 整组：大组先分给当前件数最少的人，再反复尝试“移走一个组”“两人互换一组”直到不能更均衡；
// 2) 相差仍超过平均每人件数的 6%（两人时即总数的 3%）才拆组：从件数最多的人手里取一个组，
//    按编号连续切下一段给件数最少的人，最多切“人数-1”次。
function planSplitN(groups, n) {
  const qtyOf = g => g.files.reduce((t, f) => t + f.qty, 0);
  const total = groups.reduce((s, g) => s + qtyOf(g), 0);
  const bins = [...Array(n)].map(() => ({ groups: [], qty: 0 }));
  for (const g of [...groups].sort((a, b) => qtyOf(b) - qtyOf(a))) {
    const bin = bins.reduce((m, b) => b.qty < m.qty ? b : m);
    bin.groups.push({ key: g.key, files: [...g.files] }); bin.qty += qtyOf(g);
  }
  const spread = () => Math.max(...bins.map(b => b.qty)) - Math.min(...bins.map(b => b.qty));
  // 整组“移动 / 互换”调整，直到不能更均衡。对方手里已有同组的一段时不移过去，保证每人每组只有一段连续编号。
  const hasKey = (bin, key) => bin.groups.some(g => g.key === key);
  const rebalance = () => {
  for (let improved = true, guard = 0; improved && guard < 500; guard++) {
    improved = false;
    let best = { gain: 0 };
    const cur = spread();
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) {
      if (x === y) continue;
      for (let i = 0; i < bins[x].groups.length; i++) {
        const qi = qtyOf(bins[x].groups[i]);
        if (hasKey(bins[y], bins[x].groups[i].key)) continue;
        // 移动一个组 x→y
        let loads = bins.map(b => b.qty); loads[x] -= qi; loads[y] += qi;
        let gain = cur - (Math.max(...loads) - Math.min(...loads));
        if (gain > best.gain) best = { gain, type: "move", x, y, i };
        // 交换 x 的组 i 和 y 的组 j
        for (let j = 0; j < bins[y].groups.length; j++) {
          if (hasKey(bins[x], bins[y].groups[j].key) && bins[y].groups[j].key !== bins[x].groups[i].key) continue;
          if (bins[y].groups[j].key === bins[x].groups[i].key) continue;
          const qj = qtyOf(bins[y].groups[j]);
          loads = bins.map(b => b.qty); loads[x] += qj - qi; loads[y] += qi - qj;
          gain = cur - (Math.max(...loads) - Math.min(...loads));
          if (gain > best.gain) best = { gain, type: "swap", x, y, i, j };
        }
      }
    }
    if (best.gain > 0) {
      const { x, y, i, j } = best;
      const gi = bins[x].groups.splice(i, 1)[0];
      if (best.type === "swap") { const gj = bins[y].groups.splice(j, 1)[0]; bins[x].groups.push(gj); bins[x].qty += qtyOf(gj); bins[y].qty -= qtyOf(gj); }
      bins[y].groups.push(gi); bins[x].qty -= qtyOf(gi); bins[y].qty += qtyOf(gi);
      improved = true;
    }
  }
  };
  rebalance();
  const tolerance = (total / n) * 0.06;
  const cuts = new Set();
  for (let step = 0; step < n - 1 && spread() > tolerance; step++) {
    const hi = bins.reduce((m, b) => b.qty > m.qty ? b : m), lo = bins.reduce((m, b) => b.qty < m.qty ? b : m);
    let best = null;
    hi.groups.forEach((g, gi) => {
      const files = [...g.files].sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity));
      // 接收的人手里如果已有这个组的一段，只能接紧挨着的那一段，保证每人每组始终是连续编号
      const there = lo.groups.find(x => x.key === g.key);
      const adjacent = move => {
        if (!there) return true;
        const a = move[0].number, z = move.at(-1).number;
        const ta = Math.min(...there.files.map(f => f.number)), tz = Math.max(...there.files.map(f => f.number));
        return Number.isFinite(a) && Number.isFinite(z) && (z + 1 === ta || tz + 1 === a);
      };
      for (let k = 1; k < files.length; k++) for (const [stay, move] of [[files.slice(0, k), files.slice(k)], [files.slice(k), files.slice(0, k)]]) {
        if (!adjacent(move)) continue;
        const m = move.reduce((t, f) => t + f.qty, 0);
        const loads = bins.map(b => b === hi ? b.qty - m : b === lo ? b.qty + m : b.qty);
        const s = Math.max(...loads) - Math.min(...loads);
        if (!best || s < best.s) best = { s, gi, stay, move, m };
      }
    });
    if (!best || best.s >= spread()) break;
    const key = hi.groups[best.gi].key;
    hi.groups[best.gi] = { key, files: best.stay, cut: true };
    const there = lo.groups.find(x => x.key === key);
    if (there) { there.files.push(...best.move); there.files.sort((a, c) => (a.number ?? Infinity) - (c.number ?? Infinity)); there.cut = true; }
    else lo.groups.push({ key, files: best.move, cut: true });
    hi.qty -= best.m; lo.qty += best.m; cuts.add(key);
    rebalance();
  }
  // 同一个人手里同组的几段合并显示
  for (const b of bins) {
    const merged = new Map();
    for (const g of b.groups) {
      if (merged.has(g.key)) { const m = merged.get(g.key); m.files.push(...g.files); m.cut = m.cut || g.cut; }
      else merged.set(g.key, { key: g.key, files: [...g.files], cut: !!g.cut });
    }
    b.groups = [...merged.values()];
    for (const g of b.groups) g.files.sort((a, c) => (a.number ?? Infinity) - (c.number ?? Infinity));
  }
  const pos = key => { const o = groupOrdinal(key); return o ?? 1000 + groups.findIndex(g => g.key === key); };
  for (const b of bins) b.groups.sort((a, c) => pos(a.key) - pos(c.key));
  return { total, diff: spread(), cuts: [...cuts], people: bins };
}

function planSplitAny(groups, n) {
  if (n === 2) { const r = planSplit(groups); return { ...r, cuts: r.cut ? [r.cut] : [] }; }
  return planSplitN(groups, n);
}

let lastSplit = null;
const PEOPLE = ["A", "B", "C"];
chrome.storage.local.get("splitN").then(stored => { if (stored.splitN === 2 || stored.splitN === 3) $("splitN").value = String(stored.splitN); });
$("splitN").addEventListener("change", () => { chrome.storage.local.set({ splitN: Number($("splitN").value) }); if (lastSplit) $("split").click(); });
$("split").addEventListener("click", () => {
  const picked = new Set([...$("groups").querySelectorAll(".file-check:checked")].map(box => box.dataset.fileId));
  const groups = groupData.map(g => ({ key: g.key, files: g.files.filter(f => picked.has(f.id) && Number.isFinite(f.qty)) })).filter(g => g.files.length);
  if (!groups.length) { $("status").textContent = "请先勾选要分配的计划（例如先点“只选未打印”），再点“分配”。"; $("status").className = "warning"; return; }
  lastSplit = planSplitAny(groups, Number($("splitN").value) === 3 ? 3 : 2);
  renderSplit();
});

function splitText() {
  const s = lastSplit;
  const lines = [`${selectedDate} 分给 ${s.people.length} 人（共 ${s.total.toLocaleString("zh-CN")} 件，${s.people.length === 2 ? "相差" : "最多与最少相差"} ${s.diff} 件）`];
  s.people.forEach((p, i) => {
    lines.push(`人员${PEOPLE[i]}：${p.qty.toLocaleString("zh-CN")} 件`);
    for (const g of p.groups) lines.push(`  ${displayRange(g.key, g.files)}  ${g.files.reduce((t, f) => t + f.qty, 0)}件${g.cut ? "（拆组）" : ""}`);
  });
  return lines.join("\n");
}

function renderSplit() {
  const panel = $("splitPanel"), s = lastSplit, n = s.people.length;
  panel.replaceChildren(); panel.hidden = false;
  const title = document.createElement("div"); title.className = "split-title";
  const t = document.createElement("span");
  t.textContent = `分给 ${n} 人：共 ${s.total.toLocaleString("zh-CN")} 件，${n === 2 ? "相差" : "最多与最少相差"} ${s.diff} 件`;
  const tools = document.createElement("span");
  const copy = document.createElement("button"); copy.type = "button"; copy.className = "secondary"; copy.textContent = "复制";
  copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(splitText()); copy.textContent = "已复制"; } catch (_) { copy.textContent = "复制失败"; } setTimeout(() => { copy.textContent = "复制"; }, 1500); });
  const close = document.createElement("button"); close.type = "button"; close.className = "secondary"; close.textContent = "关闭"; close.style.marginLeft = "4px";
  close.addEventListener("click", () => { panel.hidden = true; });
  tools.append(copy, close); title.append(t, tools); panel.append(title);
  const people = document.createElement("div"); people.className = "people";
  s.people.forEach((p, i) => {
    const box = document.createElement("div"); box.className = "person";
    const h = document.createElement("h3");
    const hn = document.createElement("span"); hn.textContent = `人员${PEOPLE[i]}`;
    const hq = document.createElement("span"); hq.textContent = `${p.qty.toLocaleString("zh-CN")} 件`;
    h.append(hn, hq); box.append(h);
    if (!p.groups.length) { const e = document.createElement("div"); e.className = "hint"; e.textContent = "计划太少，没有分到"; box.append(e); }
    for (const g of p.groups) {
      const line = document.createElement("div"); line.className = "line";
      const name = document.createElement("span"); name.textContent = displayRange(g.key, g.files);
      if (g.cut) { const c = document.createElement("span"); c.className = "cut"; c.textContent = " 拆"; name.append(c); }
      name.title = g.files.map(f => shortTitle(f.title)).join("\n");
      const q = document.createElement("span"); q.textContent = `${g.files.reduce((t, f) => t + f.qty, 0)}件`;
      line.append(name, q); box.append(line);
    }
    const only = document.createElement("button"); only.type = "button"; only.textContent = `只勾选人员${PEOPLE[i]}的`;
    only.disabled = !p.groups.length;
    only.addEventListener("click", () => {
      const ids = new Set(p.groups.flatMap(g => g.files.map(f => f.id)));
      $("groups").querySelectorAll(".file-check").forEach(b => { b.checked = ids.has(b.dataset.fileId); });
      updateTotal();
      $("status").textContent = `已只勾选人员${PEOPLE[i]}的 ${ids.size} 个计划，共 ${p.qty.toLocaleString("zh-CN")} 件，可直接“继续打印”或“下载”。`; $("status").className = "";
    });
    box.append(only); people.append(box);
  });
  panel.append(people);
  const note = document.createElement("div"); note.className = "split-note";
  note.textContent = s.cuts.length ? `整组分配相差太多，拆开了${s.cuts.map(k => `“${k}”`).join("、")}（按编号连续拆，标“拆”）。` : "全部整组分配，没有拆组。";
  panel.append(note);
  $("status").textContent = `已分配：${s.people.map((p, i) => `人员${PEOPLE[i]} ${p.qty} 件`).join("，")}。`; $("status").className = "";
}

// 单个计划要下载的图超过 20 张时问一下：确定=全部下载；取消=这些计划不下，其它照常下载
async function confirmBigReprint(token, big) {
  const list = big.map(p => `· ${p.name}：生产中 ${p.orders} 单，共 ${p.fileCount} 张`).join("\n");
  const all = window.confirm(`⚠ 以下计划要下载的图比较多（超过 20 张），请确认是不是选对了：\n${list}\n\n点“确定”：全部下载\n点“取消”：这些计划不下载，其它计划照常下载`);
  $("status").textContent = "正在下载补图…"; $("status").className = "";
  const result = await chrome.runtime.sendMessage({ type: "reprintDownload", token, skipIds: all ? [] : big.map(p => p.id) });
  if (!result?.ok) throw new Error(result?.message || "补图下载没有完成。");
}

$("reprint").addEventListener("click", async () => {
  const button = $("reprint");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    checkSiteTab(tab);
    await ensureSiteAccess(tab);
    await checkPageStillSame(tab);
    const picked = new Set([...$("groups").querySelectorAll(".file-check:checked")].map(box => box.dataset.fileId));
    const plans = pagePlanData.filter(file => picked.has(file.id) && /^\d+$/.test(file.id)).map(file => ({ id: file.id, title: file.title }));
    if (!plans.length) throw new Error("请先勾选要补图的计划。");
    const list = plans.slice(0, 5).map(p => `· ${shortTitle(p.title)}`).join("\n") + (plans.length > 5 ? `\n……等 ${plans.length} 个计划` : "");
    const msg = `补图（${plans.length} 个计划）：\n${list}\n\n确定后自动完成，不用再点：\n1. 核对详情页的计划编号和名称，和所选计划一致才继续；\n2. 只取“生产中”的订单，数量要和页面上的订单数一致；\n3. 每张图的文件名要包含它的订单号。\n任何一项对不上的计划或图都不下载，最后告诉你原因。\n\n保存在“下载/补图/${selectedDate}/计划名”。`;
    if (!window.confirm(msg)) return;
    button.disabled = true;
    $("status").textContent = "正在核对并补图，弹窗关掉也会继续…"; $("status").className = "";
    const result = await chrome.runtime.sendMessage({ type: "startReprint", sourceTabId: tab.id, plans, date: selectedDate });
    if (!result?.ok) throw new Error(result?.message || "补图没有完成。");
    if (result.needConfirm) await confirmBigReprint(result.token, result.big);
  } catch (error) {
    $("status").textContent = error.message || "补图失败。"; $("status").className = "warning";
  } finally { updateTotal(); }
});

$("none").addEventListener("click",()=>{ $("groups").querySelectorAll(".file-check").forEach(box=>box.checked=false); updateTotal(); });
$("save").addEventListener("click",async()=>{
  const selected=[];
  for (const group of groupData) for (const file of group.files) {
    const box=$("groups").querySelector(`[data-file-id="${CSS.escape(file.id)}"]`);
    if (!file.saved && box?.checked) selected.push({file,group:group.key});
  }
  if (!selected.length) return;
  if (!dateKnown()) { $("status").textContent="没有识别到网页上的日期，不能保存轮次，以免不同日期的记录混在一起。请确认网页显示了日期后重新统计。"; $("status").className="warning"; return; }
  const current=await chrome.storage.local.get(saveKey);
  const record=current[saveKey]||{planIds:[],plans:[],rounds:[]};
  const existing=new Set(record.planIds||[]);
  const fresh=selected.filter(x=>!existing.has(x.file.id));
  if (!fresh.length) { $("status").textContent="勾选的都是已保存过的计划，不会重复保存。"; return; }
  const total=fresh.reduce((s,x)=>s+x.file.qty,0);
  const round=(record.rounds||[]).length+1;
  const savedAt=new Date().toISOString();
  record.planIds=[...existing,...fresh.map(x=>x.file.id)];
  record.plans=[...(record.plans||[]),...fresh.map(x=>({id:x.file.id,title:x.file.title,group:x.group,qty:x.file.qty,round}))];
  record.rounds=[...(record.rounds||[]),{round,savedAt,planIds:fresh.map(x=>x.file.id),total}];
  await chrome.storage.local.set({[saveKey]:record});
  for (const {file} of fresh) {
    file.saved=true;
    const box=$("groups").querySelector(`[data-file-id="${CSS.escape(file.id)}"]`);
    if (box) box.checked=true;
    const row=box?.closest(".file-row"); row?.classList.add("saved");
    const text=box?.parentElement?.querySelector(".file-title");
    if (text) text.textContent=`${shortTitle(file.title)}（本轮已保存）`;
  }
  updateTotal();
  if (!$("roundsPanel").hidden) renderRounds();
  $("status").textContent=`已保存第 ${round} 轮：${fresh.length} 份计划，共 ${total.toLocaleString("zh-CN")} 件。下次统计 ${selectedDate} 时会自动排除这些计划。`;
  $("status").className="";
});

// ---------- 图标上的未打印数量 ----------
function updateBadge() {
  if (currentTabId == null || !chrome.action?.setBadgeText) return;
  const n = pagePlanData.filter(file => file.printState === "continue").length;
  const unsure = pagePlanData.some(file => !["continue", "reprint"].includes(file.printState));
  chrome.action.setBadgeText({ tabId: currentTabId, text: n ? String(n) : unsure ? "?" : "" }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId: currentTabId, color: "#d93025" }).catch(() => {});
}

// ---------- 轮次记录：查看与撤销 ----------
$("rounds").addEventListener("click", () => {
  const panel = $("roundsPanel");
  panel.hidden = !panel.hidden;
  if (!panel.hidden) renderRounds();
});

async function renderRounds() {
  const panel = $("roundsPanel");
  panel.replaceChildren();
  const stored = await chrome.storage.local.get(saveKey);
  const record = stored[saveKey] || { planIds: [], plans: [], rounds: [] };
  const rounds = record.rounds || [];
  const title = document.createElement("div");
  title.style.fontWeight = "bold"; title.style.marginBottom = "4px";
  title.textContent = rounds.length ? `${selectedDate} 已保存 ${rounds.length} 轮` : `${selectedDate} 还没有保存过轮次。`;
  panel.append(title);
  for (const r of rounds) {
    const block = document.createElement("div"); block.className = "round";
    const head = document.createElement("div"); head.className = "round-head";
    const time = r.savedAt ? new Date(r.savedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "";
    const left = document.createElement("span"); left.textContent = `第 ${r.round} 轮 ${time}`;
    const right = document.createElement("span"); right.textContent = `${r.planIds.length} 份 · ${Number(r.total || 0).toLocaleString("zh-CN")} 件 ▸`;
    head.append(left, right);
    head.addEventListener("click", () => block.classList.toggle("open"));
    const files = document.createElement("div"); files.className = "round-files";
    for (const plan of (record.plans || []).filter(p => p.round === r.round)) {
      const line = document.createElement("div");
      line.textContent = `${plan.group ? `[${plan.group}] ` : ""}${shortTitle(plan.title)}（${plan.qty}件）`;
      line.title = plan.title;
      files.append(line);
    }
    block.append(head, files);
    panel.append(block);
  }
  const tools = document.createElement("div"); tools.className = "rounds-tools";
  const tip = document.createElement("span"); tip.className = "hint"; tip.textContent = rounds.length ? "点某一轮可查看保存了哪些计划" : "";
  tools.append(tip);
  if (rounds.length) {
    const undo = document.createElement("button"); undo.type = "button"; undo.className = "danger";
    undo.textContent = `撤销第 ${rounds.at(-1).round} 轮`;
    undo.addEventListener("click", undoLastRound);
    tools.append(undo);
  }
  panel.append(tools);
}

async function undoLastRound() {
  const stored = await chrome.storage.local.get(saveKey);
  const record = stored[saveKey];
  const last = record?.rounds?.at(-1);
  if (!last) return;
  if (!window.confirm(`确定撤销 ${selectedDate} 第 ${last.round} 轮吗？这一轮的 ${last.planIds.length} 份计划会恢复成“未保存”，之后统计不再排除它们。`)) return;
  const undone = new Set(last.planIds);
  record.rounds = record.rounds.slice(0, -1);
  record.planIds = (record.planIds || []).filter(id => !undone.has(id));
  record.plans = (record.plans || []).filter(p => p.round !== last.round);
  if (record.rounds.length) await chrome.storage.local.set({ [saveKey]: record });
  else await chrome.storage.local.remove(saveKey);
  // 重绘列表：保留其他文件的勾选状态，撤销的文件恢复为可选并勾上。
  if (lastResult) {
    const checked = new Set([...$("groups").querySelectorAll(".file-check:checked")].map(box => box.dataset.fileId));
    const openLists = new Set([...$("groups").querySelectorAll(".group")].filter(g => g.querySelector(".file-list")?.style.display === "block").map(g => g.dataset.groupKey));
    render(lastResult, record);
    for (const box of $("groups").querySelectorAll(".file-check")) box.checked = checked.has(box.dataset.fileId) || undone.has(box.dataset.fileId);
    for (const g of $("groups").querySelectorAll(".group")) if (openLists.has(g.dataset.groupKey)) g.querySelector(".file-list").style.display = "block";
    updateTotal();
  }
  await renderRounds();
  $("status").textContent = `已撤销第 ${last.round} 轮（${last.planIds.length} 份计划），这些计划已恢复为未保存。`;
  $("status").className = "";
}

// “⋯”菜单里的开关：下载完自动整理转PS（默认打开）
// “⋯”菜单里的开关：文字在左，右边一个开关
function showSwitch(id, text, on) {
  const btn = $(id), label = document.createElement("span"), sw = document.createElement("i");
  label.textContent = text; sw.className = on ? "sw on" : "sw";
  btn.replaceChildren(label, sw); btn.classList.add("toggle-item");
  btn.setAttribute("role", "switch"); btn.setAttribute("aria-checked", String(on));
}
async function showAutoZhuanps() {
  const on = (await chrome.storage.local.get("autoZhuanps")).autoZhuanps !== false;
  showSwitch("autoZhuanps", "下载完自动整理转PS", on);
  return on;
}
showAutoZhuanps();
$("autoZhuanps").addEventListener("click", async () => {
  const on = !(await showAutoZhuanps());
  await chrome.storage.local.set({ autoZhuanps: on });
  await showAutoZhuanps();
  $("status").textContent = on ? "已打开：点“下载”后，压缩包都下完会自动整理转PS。" : "已关闭自动整理转PS：下载完后请在“⋯”菜单里点“手动整理转PS”。"; $("status").className = "";
});

// “⋯”菜单里的开关：关网页时提醒没点继续打印的（默认打开）
async function showLeaveReminder() {
  const on = (await chrome.storage.local.get("leaveReminder")).leaveReminder !== false;
  showSwitch("leaveReminder", "关网页时提醒没点继续打印的", on);
  return on;
}
showLeaveReminder();
$("leaveReminder").addEventListener("click", async () => {
  const on = !(await showLeaveReminder());
  await chrome.storage.local.set({ leaveReminder: on });
  await showLeaveReminder();
  $("status").textContent = on ? "已打开：关网页时如果还有计划没点“继续打印”，会提醒你。" : "已关闭关网页提醒。"; $("status").className = "";
});

// ---------- 盯新计划（单独的页面 watch.html，主页面只留一个按钮） ----------
async function showWatchBtn() {
  const { groupWatch: w } = await chrome.storage.local.get("groupWatch");
  $("watchBtn").textContent = w ? "盯新计划中…" : "盯新计划";
  $("watchBtn").classList.toggle("watching", !!w);
}
showWatchBtn();
chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.groupWatch) showWatchBtn(); });
$("watchBtn").addEventListener("click", () => { location.href = "watch.html"; });

$("helperCheck").addEventListener("click", async () => {
  const r = await chrome.runtime.sendMessage({ type: "runZhuanPS", check: true });
  if (!r?.ok) { $("status").textContent = r?.message || "自检没有启动。"; $("status").className = "warning"; }
});

// 自动更新（updater.js）：菜单里显示现在的版本；有事要处理时标出来，点一下看说明
async function showUpdateBtn() {
  const { autoUpdate: u } = await chrome.storage.local.get("autoUpdate");
  const trouble = ["denied", "folder", "readonly", "nohelper"].includes(u?.status);
  $("moreSet").textContent = trouble ? "设置和检查（要处理一下）" : "设置和检查";
  $("checkUpdate").textContent = trouble ? "检查更新（要处理一下）" : `检查更新（现在 ${chrome.runtime.getManifest?.().version || ""}）`;
}
showUpdateBtn();
// 等后台回话最多等这么久；没回、或者后台没起来，都会变成一句话，不会一直等
function ask(message, ms) {
  return Promise.race([
    Promise.resolve().then(() => chrome.runtime.sendMessage(message)).catch(e => ({ dead: true, error: e.message || String(e) })),
    new Promise(done => setTimeout(() => done({ dead: true, error: `${ms / 1000} 秒没有回应` }), ms)),
  ]);
}
// 插件后台卡死了（连招呼都不回）：重新启动插件就能好，不用人去扩展页点。10 分钟内只自己重启一次
const PING_MS = 15000;
async function reviveBackground() {
  let r = await ask({ type: "updatePing" }, PING_MS);
  // 第一次没回可能只是电脑刚睡醒或太忙：再叫一次
  if (r?.dead) { await new Promise(done => setTimeout(done, 1000)); r = await ask({ type: "updatePing" }, PING_MS); }
  if (!r?.dead || !chrome.runtime.reload) return true;
  if (/message port closed|message channel closed/i.test(r.error)) return true;      // 有人接、只是没回：没死
  const { reviveAt } = await chrome.storage.local.get("reviveAt");
  const { updateLog: log } = await chrome.storage.local.get("updateLog");
  await chrome.storage.local.set({ updateLog: [...(log || []), `${new Date().toLocaleString("sv-SE")} 插件后台没有回应（${r.error}）${Date.now() - (reviveAt || 0) < 600000 ? "，刚重启过，没再重启" : "，重新启动插件"}`].slice(-400) });
  if (Date.now() - (reviveAt || 0) < 600000) return false;
  await chrome.storage.local.set({ reviveAt: Date.now() });
  $("status").textContent = "插件后台卡住了，正在重新启动插件。这个窗口会关掉，再打开就好。"; $("status").className = "warning";
  setTimeout(() => chrome.runtime.reload(), 1500);
  return false;
}
reviveBackground();

const DEAD_TEXT = "插件后台没有反应。请在浏览器的扩展管理页，在「生产计划组别统计」上点一次「重新加载」；还不行就双击「安装打印计划插件.bat」。";
let updateAsked = false;      // 点过「检查更新」，正在等结果
$("checkUpdate").addEventListener("click", async () => {
  if (updateAsked) return;
  updateAsked = true;
  const show = (text, ok = true) => { $("status").textContent = text; $("status").className = ok ? "" : "warning"; };
  show("正在检查有没有新版…");
  const from = Date.now();
  // 每秒照着后台记下的步骤显示：做到哪一步、过了几秒
  const timer = setInterval(async () => {
    const { autoUpdate: u } = await chrome.storage.local.get("autoUpdate");
    if (updateAsked && u?.step) show(`${u.step}（${Math.round((Date.now() - from) / 1000)} 秒）`);
  }, 1000);
  try {
    if (!await reviveBackground()) { if (!/正在重新启动/.test($("status").textContent)) show(DEAD_TEXT, false); return; }
    let r = await ask({ type: "checkUpdate" }, 240000);
    // 后台自己正好在查：等它查完，看它的结果
    for (let i = 0; r?.status === "working" && i < 240; i++) {
      await new Promise(done => setTimeout(done, 1000));
      const { autoUpdate: u } = await chrome.storage.local.get("autoUpdate");
      if (!u?.step && u?.checkedAt >= from) r = { ok: !["error", "nohelper", "offline", "download", "apply", "slow", "denied", "folder", "readonly", "bad"].includes(u.status), message: u.text };
    }
    updateAsked = false;
    show(r?.dead ? DEAD_TEXT : r?.message || "检查更新没有结果，10 分钟后插件会自己再试。", !!r?.ok);
  } finally { updateAsked = false; clearInterval(timer); showUpdateBtn(); }
});

// 更新日志：插件记的和本地助手记的放在一个文件里
$("saveUpdateLog").addEventListener("click", async () => {
  $("status").textContent = "正在保存更新日志…"; $("status").className = "";
  const st = await chrome.storage.local.get(["updateLog", "autoUpdate", "helperMissing"]);
  const helper = await new Promise(done => {
    const timer = setTimeout(() => done({ text: "（本地助手 15 秒没有回答）" }), 15000);
    chrome.runtime.sendNativeMessage("com.haoyipod.zhuanps", { type: "update-log" }, m => { const e = chrome.runtime.lastError?.message; clearTimeout(timer); done(m || { text: `（本地助手没有回答：${e || "没有内容"}）` }); });
  });
  const text = [`插件 ${chrome.runtime.getManifest().version}`, navigator.userAgent, `Windows ${helper.windows || "？"}，PowerShell ${helper.powershell || "？"}`, `现在的状态：${JSON.stringify(st.autoUpdate || {})}`, `没装本地助手：${!!st.helperMissing}`,
    "", "===== 插件记的 =====", ...(st.updateLog || ["（还没有）"]), "", "===== 本地助手记的 =====", helper.text || ""].join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff" + text], { type: "text/plain" }));
  const a = document.createElement("a"); a.href = url; a.download = "打印计划插件_更新日志.txt"; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("status").textContent = "更新日志存到下载文件夹了：打印计划插件_更新日志.txt，把它发给我就行。";
});

// 窗口里有人在用，就不自动换新版（updater.js）；开着没人动不算
for (const type of ["pointerdown", "pointermove", "keydown", "wheel"]) document.addEventListener(type, noteUsed, { passive: true });
let usedAt = 0;
function noteUsed() { if (Date.now() - usedAt > 15000) { usedAt = Date.now(); chrome.storage.session?.set({ windowUsedAt: usedAt }).catch(() => {}); } }
noteUsed();
// 自动换新版之前：记下勾选和展开的组，再打开窗口时还在
chrome.runtime.onMessage?.addListener((message, sender, reply) => {
  if (message?.type !== "saveSelection") return false;
  saveSelection().then(() => reply({ ok: true }), () => reply({ ok: false }));
  return true;
});

// 本地助手没装（或者插件文件夹换过位置）：上面出提示和「安装助手」按钮。按钮把安装文件存好并打开文件夹，双击要人来点
let helperTimer = 0;
async function showHelperNotice() {
  const { helperMissing, autoUpdate: u, installerSavedAt } = await chrome.storage.local.get(["helperMissing", "autoUpdate", "installerSavedAt"]);
  const helperSaved = Date.now() - (installerSavedAt || 0) < 30 * 60000;     // 半小时内下载过安装文件
  const moved = !helperMissing && u?.status === "folder";
  $("helperNotice").hidden = !helperMissing && !moved;
  // 刚才还没装、现在装好了：说一声，顺便看有没有新版
  if (!helperMissing && helperTimer) {
    clearInterval(helperTimer); helperTimer = 0;
    $("status").textContent = "本地助手装好了，自动更新和整理转PS 都能用了。"; $("status").className = "";
    chrome.runtime.sendMessage({ type: "checkUpdate" }).then(showUpdateBtn).catch(() => {});
  }
  if ($("helperNotice").hidden) return;
  if (!helperSaved) $("helperText").textContent = moved ? "插件文件夹换过位置，自动更新找不到它，要重装一次本地助手。" : "本地助手还没装，自动更新和整理转PS 用不了。";
  else $("helperText").textContent = "双击下载文件夹里的「安装打印计划插件.bat」，Windows 问的话点「运行」。\n" + (moved ? "装好后点「⋯」→「设置和检查」→「检查更新」。" : "装好后这条提示会自己消失。");
  $("helperInstall").textContent = helperSaved ? "再下载一次" : "安装助手";
  // 装好了没有，隔几秒问一次（后台把结果记在 helperMissing，变了会再走到上面）
  const ask = () => chrome.runtime.sendMessage({ type: "pingHelper" }).catch(() => {});
  if (!moved && !helperTimer) { helperTimer = setInterval(ask, 4000); ask(); }
}
showHelperNotice();
chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && (c.helperMissing || c.autoUpdate)) showHelperNotice(); });
$("helperInstall").addEventListener("click", async () => {
  $("helperInstall").disabled = true;
  $("helperText").textContent = "正在下载安装文件…浏览器问要不要保留的话，点「保留」。";
  const r = await chrome.runtime.sendMessage({ type: "saveInstaller" }).catch(e => ({ ok: false, message: e.message }));
  $("helperInstall").disabled = false;
  if (r?.ok) showHelperNotice(); else $("helperText").textContent = r?.message || "安装文件没存下来，再点一次。";
});

$("zhuanps").addEventListener("click", async () => {
  const r = await chrome.runtime.sendMessage({ type: "runZhuanPS" });
  if (!r?.ok) { $("status").textContent = r?.message || "整理转PS 没有启动。"; $("status").className = "warning"; }
  else if (r.queued) { $("status").textContent = r.message; $("status").className = ""; }
});

// 提示太长时默认只显示前两行，点“展开”看全部；提示内容变了就自动收起
function refreshStatusToggle() {
  const st = $("status"), btn = $("statusToggle");
  if (st.classList.contains("clamp")) {
    const over = st.scrollHeight > st.clientHeight + 2;
    btn.hidden = !over; btn.textContent = "展开 ▾";
  } else { btn.hidden = false; btn.textContent = "收起 ▴"; }
}
new MutationObserver(() => { $("status").classList.add("clamp"); requestAnimationFrame(refreshStatusToggle); })
  .observe($("status"), { childList: true, characterData: true, subtree: true });
$("statusToggle").addEventListener("click", () => { $("status").classList.toggle("clamp"); refreshStatusToggle(); });
requestAnimationFrame(refreshStatusToggle);

$("helpBtn").addEventListener("click", () => { $("help").hidden = !$("help").hidden; });
// 少用的收在「设置和检查」里，点一下在原地展开；每次打开菜单都是收起来的
function showSet(open) { $("moreSetList").hidden = !open; $("moreSet").setAttribute("aria-expanded", String(open)); }
$("moreBtn").addEventListener("click", event => { event.stopPropagation(); $("moreMenu").hidden = !$("moreMenu").hidden; showSet(false); });
$("moreSet").addEventListener("click", event => { event.stopPropagation(); showSet($("moreSetList").hidden); });
$("moreMenu").addEventListener("click", () => { $("moreMenu").hidden = true; });
document.addEventListener("click", event => { if (!event.target.closest(".menu-wrap")) $("moreMenu").hidden = true; });

// Excel 生成在 xlsx.js（弹窗和后台“盯新计划”共用）
chrome.storage.local.get("excelExact").then(s=>{ $("excelExact").checked=!!s.excelExact; });
$("excelExact").addEventListener("change",()=>chrome.storage.local.set({excelExact:$("excelExact").checked}));
$("export").addEventListener("click",()=>{
  const groups=selectedGroups(); const total=groups.reduce((s,g)=>s+g.qty,0);
  if (!groups.length) return;
  const blob=new Blob([makeWorkbookBytes($("excelExact").checked ? groups.map(g=>({...g,label:g.label+g.exact})) : groups,total,selectedDate)],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}); const url=URL.createObjectURL(blob);
  const a=document.createElement("a"); a.href=url; a.download=`生产计划件数_${selectedDate}.xlsx`; document.body.append(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
