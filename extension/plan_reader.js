// 读取生产计划页面：每个计划的标题、件数、订单数、打印/下载按钮状态和所属组。
// 在网页里运行（chrome.scripting.executeScript），弹窗统计和后台“盯新计划”都用它。
function collectPlanData() {
  const cards = [...document.querySelectorAll(".plan-item")];
  // 没有计划卡片时：是“生产计划”页面（有搜索按钮或日期框）就返回空列表（这个日期还没有计划），
  // 否则返回 null（这一页根本不是计划列表）。“盯新计划”常常就是在等一个还没有计划的日期。
  const isPlanListPage = () => /produceplans/i.test(location.pathname) && !/plandetail|manuscript/i.test(location.pathname)
    && Boolean(document.querySelector('#common_search, .datetitle, input[name*="date"], input[placeholder*="日期"]'));
  if (!cards.length && !isPlanListPage()) return null;
  // 订单数：优先读“继续打印”按钮旁的圆环；权限低的账号可能没有打印按钮，
  // 则找卡片右侧写着“订单”的位置附近的圆环。只认“已完成/总数”格式。
  const hasTotal = text => /\/\s*[\d,]+/.test(text || "");
  const readOrderText = card => {
    const fromPrint = card.querySelector(".card-right .print-func")?.parentElement?.querySelector(".circle-progress-value");
    const printText = fromPrint?.innerText || fromPrint?.textContent || "";
    if (hasTotal(printText)) return printText;
    const right = card.querySelector(".card-right") || card;
    // 真实页面上“订单数”只写在 title 里，看不到这几个字
    const byTitle = [...right.querySelectorAll('[title="订单数"] .circle-progress-value')].map(el => el.textContent || "").find(hasTotal);
    if (byTitle) return byTitle;
    const label = [...right.querySelectorAll("*")].find(el => el.children.length === 0 && /订单/.test(el.textContent || ""));
    for (let node = label; node && node !== card.parentElement; node = node.parentElement) {
      const value = node.querySelector(".circle-progress-value");
      const text = value?.innerText || value?.textContent || "";
      if (hasTotal(text)) return text;
    }
    return "";
  };
  // 件数：“生产”那一行右边 title="件数" 的“已完成/总数”，和网页顶部“总件数”是同一种数。
  const readPieces = card => {
    const row = [...card.querySelectorAll(".card-item")].find(el => /^生产/.test((el.querySelector("span")?.textContent || "").trim()));
    const m = (row?.querySelector('[title="件数"]')?.textContent || "").match(/\/\s*([\d,]+)/);
    return m ? Number(m[1].replaceAll(",", "")) : null;
  };
  // 网页顶部写的总件数，用来核对有没有漏读计划；按日期区间搜索时有好几条横幅，要加起来。没写就是 null。
  const pageTotals = [...document.querySelectorAll(".datetitle")]
    .map(el => (el.textContent || "").match(/总件数\s*[：:]\s*([\d,]+)/)?.[1]).filter(Boolean);
  const pageTotal = pageTotals.length ? pageTotals.reduce((n, t) => n + Number(t.replaceAll(",", "")), 0) : null;
  const dateHeader = document.querySelector(".datetitle")?.innerText ?? "";
  const dateInput = document.querySelector('input[name*="date"], input[placeholder*="日期"]')?.value ?? "";
  const date = dateHeader.match(/\d{4}-\d{2}-\d{2}/)?.[0]
    ?? dateInput.match(/\d{4}-\d{2}-\d{2}/)?.[0]
    ?? "日期未识别";
  // 按钮看不看得见。公司后台切到别的标签（比如订单列表）时，生产计划那一页整个藏着，里面什么都“看不见”，
  // 这时只看按钮在自己的卡片里有没有被藏起来，不然会把所有计划都当成认不出打印状态。
  const pageHidden = !document.documentElement.getClientRects().length;
  const canSee = (el, card) => {
    if (!pageHidden) return el.getClientRects().length > 0;
    for (let e = el; e && e !== card.parentElement; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === "none" || s.visibility === "hidden") return false; }
    return true;
  };
  // 按日期区间搜索时一页有好几天，每天一条横幅：每个计划算它上面最近那条横幅的日期（查漏清单要按天分开存）
  const heads = [...document.querySelectorAll(".datetitle")].map(el => ({ el, day: (el.textContent || "").match(/\d{4}-\d{2}-\d{2}/)?.[0] || "", total: (el.textContent || "").match(/总件数\s*[：:]\s*([\d,]+)/)?.[1] }));
  const dayTotals = {};
  for (const h of heads) if (h.day) dayTotals[h.day] = h.total && dayTotals[h.day] !== null ? (dayTotals[h.day] || 0) + Number(h.total.replaceAll(",", "")) : null;
  const dayOf = card => heads.filter(h => h.day && h.el.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)?.day || date;
  // 搜索框里除了日期还填着别的（比如只搜了一个组）：这一页就不是当天全部的计划
  const filters = [...(document.querySelector("#common_search")?.closest("form")?.querySelectorAll("input,select") || [])].filter(el => {
    if (/^(hidden|button|submit|reset|checkbox|radio)$/i.test(el.type) || /date|日期|time/i.test(`${el.name} ${el.id} ${el.placeholder || ""}`)) return false;
    const value = String(el.value || "").trim();
    if (!value || /^\d{4}-\d{2}-\d{2}/.test(value)) return false;
    return el.tagName === "SELECT" ? ![...el.options].some(o => o.defaultSelected && o.value === el.value) && el.selectedIndex > 0 : value !== el.defaultValue;
  }).map(el => (el.closest(".form-group,.layui-form-item,.layui-inline")?.querySelector("label")?.textContent || el.placeholder || el.name || "").replace(/[\s：:]+/g, "").slice(0, 20) || "其他条件");
  const groups = new Map();
  const missing = [];
  const plans = [];

  for (const card of cards) {
    const title = card.querySelector(".title-left")?.innerText?.trim() ?? "未命名计划";
    const controls = [...card.querySelectorAll("button,a,[role=button],[onclick],input[type=button],input[type=submit],.btn,[class*=btn],span,div")];
    const printControl = controls.filter(el => {
      const label = (el.innerText || el.value || el.textContent || "").replace(/\s+/g, "").trim();
      return (label === "继续打印" || label === "重新打印") && canSee(el, card);
    }).at(-1);
    const printLabel = (printControl?.innerText || printControl?.value || printControl?.textContent || "").replace(/\s+/g, "").trim();
    const printState = printLabel === "继续打印" ? "continue" : printLabel === "重新打印" ? "reprint" : "unknown";
    const downloadControl = card.querySelector(".download-func");
    const downloadLabel = (downloadControl?.innerText || downloadControl?.textContent || "").replace(/\s+/g, "").trim();
    const downloadState = downloadLabel === "继续下载" ? "continue" : downloadLabel === "重新下载" ? "redownload" : "unknown";
    // qty 是件数，和网页“总件数”一致；orders 是订单数。两个数大多一样，偶尔会差几个。
    // 件数读不到时先按订单数算（弹窗里会写明是哪个计划）。图片总数不能用于统计。
    const orderText = readOrderText(card);
    const qtyMatch = orderText.match(/\/\s*([\d,]+)/);
    const orders = qtyMatch ? Number(qtyMatch[1].replaceAll(",", "")) : null;
    const pieces = readPieces(card);
    const qty = pieces ?? orders;
    const code = title.match(/】([^，,]+)[，,]/)?.[1] ?? "";
    const planId = card.getAttribute("data-plan_id") || `${code}|${title}`;
    const plan = { id: planId, code, title, qty, orders, pieces, printState, downloadState, group: "", day: dayOf(card) };
    plans.push(plan);
    // 计划编号后面的说明部分；全角“，”和半角“,”都认。
    const desc = title.replace(/^【[^】]*】/, "").split(/[，,]/).slice(1).join("，");
    // 序号组：一组…十组、十一组、二十组，或“3组”“12组”。要取完整的数字，避免“十一组”被认成“一组”。
    const ordinal = desc.match(/([一二三四五六七八九十]+|\d+)组/);
    let key = ordinal ? `${ordinal[1]}组` : "";
    let number = Number(code.match(/-(\d+)$/)?.[1]);
    // 标题里出现“大组”即可，中间可以夹“双面”“单正”等字，例如“大组双面1001”。
    if (!key && /小组/.test(desc)) key = "小组";
    if (!key && /大组/.test(desc)) key = "大组";
    if (!key && /甲组/.test(desc)) key = "甲组";
    if (!key && /红组/.test(desc)) key = "红组";
    if (!key && /白组/.test(desc)) key = "白组";
    if (!key && /特殊组/.test(desc)) key = "特殊组";
    if (!key && /GOFO-丙-(\d+)/.test(code)) { key = "丙组"; number = Number(code.match(/GOFO-丙-(\d+)/)[1]); }
    if (!key && /CBS-丁-(\d+)/.test(code)) { key = "丁组"; number = Number(code.match(/CBS-丁-(\d+)/)[1]); }
    if (!key) key = "其他计划（未标组名）";
    plan.group = key;
    plan.number = Number.isFinite(number) ? number : null;
    if (qty === null) { missing.push(title); continue; }

    if (!groups.has(key)) groups.set(key, { key, files: [] });
    groups.get(key).files.push({ id: planId, code, title, number: Number.isFinite(number) ? number : null, qty, orders, pieces, printState });
  }
  // 后台同时开着多个页面标签时，只有当前显示的那个框架是用户刚搜索的。
  let visible = true;
  try { const frame = window.frameElement; if (frame) visible = frame.getClientRects().length > 0 && getComputedStyle(frame).visibility !== "hidden"; } catch (_) {}
  return { visible, date, dateHeaderHasDate: Boolean(dateHeader.match(/\d{4}-\d{2}-\d{2}/)), groups: [...groups.values()], plans, missing, pageTotal, dayTotals, filters, planCount: cards.length };
}

// 组名范围，例如“八组1-3”“九组19、29”
function displayRange(key, files) {
  if (key === "其他计划（未标组名）") return key;
  const nums = [...new Set(files.map(f => f.number).filter(Number.isFinite))].sort((a,b)=>a-b);
  if (!nums.length) return key;
  if (nums.length === 1) return `${key}${nums[0]}`;
  const step = nums[1] - nums[0];
  const regular = step > 0 && nums.every((n,i)=>i===0 || n-nums[i-1]===step);
  if (regular && [1,2,10].includes(step)) return `${key}${nums[0]}-${nums.at(-1)}`;
  return `${key}${nums.join("、")}`;
}
