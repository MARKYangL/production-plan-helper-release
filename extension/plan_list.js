// 查漏清单：把读到的当天计划存成电脑上的一个文件，排版工具的「查漏单」照着它对 .tpf，看哪几单还没排。
// 文件由本地助手写到 本机应用数据\生产计划助手\plans\<日期>_<这个浏览器的代号>.json（代号：Chrome 和 Edge 都装了插件时各写各的，不互相盖掉）。
// 只会加、不会悄悄少：网页上这次没看到的计划留着，seen 停在上次看到的时间，由排版工具说明。
// 排版工具可能比插件旧或者新：字段只加不改，v 不变。
const PLAN_LISTS_KEY = "planLists";       // { 日期: { at, total, sum, count, filters, noQty, plans: { 计划id: {…} } } }
const PLAN_LIST_STATE_KEY = "planListState";
const PLAN_LIST_KEEP_DAYS = 8;
let PLAN_LIST_REWRITE_MS = 5 * 60000;     // 盯新计划每分钟读一次：内容没变的话，隔这么久才重写一次文件（只为了更新「几点读的」）
let PLAN_LIST_LEDGER_MS = 10000;          // 下载有进展：等这么久没有新的变化再写
const planListWritten = new Map();        // 日期 → { sign, at }

let planListQueue = Promise.resolve();
const withPlanLists = fn => {
  const run = planListQueue.then(async () => {
    const all = (await chrome.storage.local.get(PLAN_LISTS_KEY))[PLAN_LISTS_KEY] || {};
    const out = await fn(all);
    const old = Date.now() - PLAN_LIST_KEEP_DAYS * 86400000;
    for (const d of Object.keys(all)) if (all[d].at < old) delete all[d];
    await chrome.storage.local.set({ [PLAN_LISTS_KEY]: all });
    return out;
  });
  planListQueue = run.catch(() => {});
  return run;
};
const planListTag = async () => {
  const { planListTag: tag } = await chrome.storage.local.get("planListTag");
  if (tag) return tag;
  const made = [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, "0")).join("");
  await chrome.storage.local.set({ planListTag: made });
  return made;
};

// 读到了一页计划（collectPlanData 的结果）。now：你自己点的统计，马上写；盯新计划的，没变化就隔几分钟写一次
async function notePlanList(read, { now = false } = {}) {
  const plans = (read?.plans || []).filter(p => p.id && p.title);
  if (!plans.length) return { ok: true, skipped: true };       // 列表是空的（可能正在加载）：不动原来的清单
  const byDay = new Map();
  for (const p of plans) {
    const day = p.day || read.date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "")) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(p);
  }
  if (!byDay.size) return { ok: false, text: "没有识别到网页上的日期" };
  const at = Date.now(), seen = { news: [], since: 0 };
  await withPlanLists(all => {
    for (const [day, list] of byDay) {
      const L = all[day] ||= { plans: {} };
      const num = n => Number.isFinite(n) ? n : null;
      const total = byDay.size > 1 ? read.dayTotals?.[day] : read.pageTotal;
      Object.assign(L, { at, total: num(total), sum: list.reduce((n, p) => n + (num(p.qty) || 0), 0), count: list.length, noQty: list.filter(p => num(p.qty) === null).length, filters: read.filters || [] });
      for (const p of list) {
        const old = L.plans[p.id], names = old?.names || [];
        // 计划改过名：以前的名字也留着，照旧名字下载的文件夹还认得出
        L.plans[p.id] = { ...old, title: p.title, names: old && old.title !== p.title ? [...new Set([...names, old.title])] : names, code: p.code || "", group: p.group || "", qty: num(p.qty), orders: num(p.orders), print: p.printState || "", download: p.downloadState || "", first: old?.first || at, seen: at };
      }
      if (now) planNews(L, list, at, seen);
    }
  });
  await planListFromLedger([...byDay.keys()]);
  const grown = await planGrown([...byDay.keys()]);
  let last = { ok: true };
  for (const day of byDay.keys()) { const r = await writePlanList(day, now); if (!r.ok) last = r; }
  return { ...last, ...seen, grown };
}

// 同一天、同一组后来又多出来的计划（八组先出 8 到 28，过一阵又出 38 到 68）：你再点统计时，说出比上次统计多了哪些，半小时内一直写着。
// 上次统计以后才算：这一天第一次统计不说。只搜了一部分的（搜了某个组）不算统计过全部
const PLAN_NEWS_MS = 30 * 60000;
function planNews(L, list, at, out) {
  if ((L.filters || []).length) return;
  const last = L.counted;
  if (last) {
    const fresh = list.filter(p => !last.ids.includes(p.id)).map(p => p.id);
    if (fresh.length) { const keep = L.news && at - L.news.at < PLAN_NEWS_MS ? L.news : { ids: [], since: last.at }; L.news = { at, since: keep.since, ids: [...new Set([...keep.ids, ...fresh])] }; }
  }
  L.counted = { at, ids: [...new Set([...(last?.ids || []), ...list.map(p => p.id)])] };
  if (L.news && at - L.news.at < PLAN_NEWS_MS) { out.news.push(...list.filter(p => L.news.ids.includes(p.id)).map(p => ({ id: p.id, group: p.group, number: p.number, title: p.title, qty: p.qty }))); out.since ||= L.news.since; }
}

// 下载过的计划，网页上的件数后来又变多了：包里没有后加的，要你自己看。只提醒，不重新下载、不重新打印
async function planGrown(days) {
  const grown = [], tell = [];
  await withPlanLists(all => {
    for (const day of days) for (const [id, p] of Object.entries(all[day]?.plans || {})) {
      if (!Number.isFinite(p.gotQty) || !Number.isFinite(p.qty) || p.qty <= p.gotQty || p.seen !== all[day].at) continue;
      const g = { id, title: p.title, from: p.gotQty, to: p.qty };
      grown.push(g);
      if (p.grownTold !== p.qty) { p.grownTold = p.qty; tell.push(g); }
    }
  });
  if (tell.length) await groupWatchNotify("planGrown", `${tell.length} 个下载过的计划又加了件数`, tell.map(g => `${shortName(g.title)}：下载时 ${g.from} 件，现在 ${g.to} 件`));
  return grown;
}

// 插件自己下过的计划：压缩包名、解压到哪、没下成的原因，一起记进清单。压缩包名末尾有随机数，靠它能认准是哪天的哪个计划
async function planListFromLedger(days) {
  const book = Object.values(await readLedger()).filter(e => !days || days.includes(e.date));
  if (!book.length) return [];
  return withPlanLists(all => {
    const touched = new Set();
    for (const e of book) {
      const p = all[e.date]?.plans[e.id];
      if (!p) continue;
      const before = JSON.stringify(p), add = (list, x) => x && !(list || []).includes(x) ? [...(list || []), x].slice(-6) : list || [];
      if (["got", "psd", "done", "bad"].includes(e.stage)) {
        if (e.path) p.packs = add(p.packs, zipBase(e.path)); else if (e.fileName && e.stage !== "bad") p.packs = add(p.packs, zipBase(e.fileName));
      }
      // 下载时是多少件：每下到一个新的包重新记
      const packs = (p.packs || []).length ? p.packs.join("|") : "";
      if (packs && p.gotPacks !== packs) { p.gotPacks = packs; p.gotQty = Number.isFinite(p.qty) ? p.qty : null; p.gotOrders = Number.isFinite(p.orders) ? p.orders : null; }
      p.folders = add(p.folders, e.folder);
      p.trouble = e.stage === "bad" ? `${lostNoun(e)}：${e.reason || ""}` : "";
      p.busy = LEDGER_ACTIVE.includes(e.stage);
      if (JSON.stringify(p) !== before) touched.add(e.date);
    }
    return [...touched];
  });
}
let planListTimer = null;
function planListLedgerChanged() {
  clearTimeout(planListTimer);
  planListTimer = setTimeout(async () => { try { for (const day of await planListFromLedger()) await writePlanList(day, true); } catch (_) {} }, PLAN_LIST_LEDGER_MS);
}

async function writePlanList(day, now) {
  if (updateSwapping) return { ok: true, skipped: true };       // 正在换新版：下一次读的时候再写
  const L = ((await chrome.storage.local.get(PLAN_LISTS_KEY))[PLAN_LISTS_KEY] || {})[day];
  if (!L) return { ok: true, skipped: true };
  const plans = Object.entries(L.plans).map(([id, p]) => ({ id, ...p }));
  const sign = JSON.stringify([L.total, L.sum, L.count, L.filters, plans.map(p => ({ ...p, seen: p.seen === L.at }))]);
  const last = planListWritten.get(day);
  if (last && last.sign === sign && Date.now() - last.at < (now ? 5000 : PLAN_LIST_REWRITE_MS)) return { ok: true, skipped: true };
  const list = { v: 1, date: day, at: L.at, plugin: chrome.runtime.getManifest().version, total: L.total, sum: L.sum, count: L.count, noQty: L.noQty, filters: L.filters, plans };
  let r;
  try { r = await within(30000, chrome.runtime.sendNativeMessage(HELPER, { type: "plan-list", name: `${day}_${await planListTag()}`, json: JSON.stringify(list) }), "存查漏清单"); }
  catch (e) { r = { ok: false, nohelper: NO_HELPER.test(e?.message || ""), text: e?.message || "" }; }
  // 旧的本地助手不认识这句话，什么都不回
  const ok = r?.ok === true && r.status === "saved";
  if (ok) planListWritten.set(day, { sign, at: Date.now() });
  const state = { ok, day, at: Date.now(), nohelper: !!r?.nohelper, text: ok ? "" : r?.text || "本地助手没有回应" };
  await chrome.storage.local.set({ [PLAN_LIST_STATE_KEY]: state });
  return state;
}
