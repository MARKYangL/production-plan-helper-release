// 按生产单号（或尾号）在订单列表里找订单。订单列表的“生产订单号”框和“下载素材/补图”都用它。
// 生产单号格式：D + 年月日(6位) + 6 位流水号 + 4 位（同一店铺的单这 4 位往往一样），共 D + 16 位数字。
// 网站的订单列表按 query[no] 查询，多个单号用换行隔开（页面上写着“多个生产订单号搜索请用换行隔开”）。
var HyOrderLookup = (() => {
  const DAYS = 15;          // 只输尾号时，往前找几天
  const CHUNK = 150;        // 一次最多带几个候选单号（太长网址会被拒）
  let template = null;      // 页面自己点“搜索”时发的请求，照着它发最稳
  let partial = null;       // 网站支不支持输一部分单号就查（null = 还没测）
  // 多个单号之间用 \r\n 隔开：网页自己点“搜索”时 jQuery 就是这样把多行框里的换行发出去的
  const NL = "\r\n";
  const info = { template: false, style: "", batches: 0, lastCount: null };

  const noOf = r => String(r?.no ?? "").trim().toUpperCase();
  const rowsOf = j => Array.isArray(j?.rows) ? j.rows : Array.isArray(j?.data?.rows) ? j.data.rows : Array.isArray(j?.data) ? j.data : null;
  const chinaDay = off => new Date(Date.now() + 8 * 3600e3 - off * 86400e3).toISOString().slice(2, 10).replace(/-/g, "");

  // 记下页面自己发的订单列表请求（由页面里的脚本调用）
  function setTemplate(t) { if (t?.url) template = t; }

  // 拼一个查询：照页面的请求改“生产订单号”那一项；没有页面请求时用 query[no]
  function buildRequests(listUrl, value, limit) {
    const reqs = [];
    if (template) {
      const u = new URL(template.url, location.href);
      const setIn = params => {
        let key = [...params.keys()].find(k => /(^|\[)no\]?$/.test(k) && !/third|merchant|order_no/.test(k)) || "query[no]";
        params.set(key, value);
        if (params.has("filter")) {
          try { const f = JSON.parse(params.get("filter") || "{}"); delete f.no; params.set("filter", JSON.stringify(f)); } catch (_) {}
        }
        params.set("offset", "0"); params.set("limit", String(limit));
        if (params.has("pageNumber")) params.set("pageNumber", "1");
        if (params.has("pageSize")) params.set("pageSize", String(limit));
      };
      if (/^post$/i.test(template.method || "") && typeof template.body === "string" && !/^\s*[{[]/.test(template.body)) {
        const body = new URLSearchParams(template.body); setIn(body);
        reqs.push({ method: "POST", url: u.href, body: body.toString() });
      } else {
        setIn(u.searchParams);
        reqs.push({ method: "GET", url: u.href });
      }
    }
    const q = new URLSearchParams({ "query[no]": value, offset: "0", limit: String(limit), sort: "id", order: "desc" });
    reqs.push({ method: "GET", url: `${listUrl}?${q}` });
    const f = new URLSearchParams({ filter: JSON.stringify({ no: value }), op: JSON.stringify({ no: "=" }), offset: "0", limit: String(limit), sort: "id", order: "desc" });
    reqs.push({ method: "GET", url: `${listUrl}?${f}` });
    return reqs;
  }

  async function send(req) {
    try {
      const res = await fetch(req.url, { method: req.method, credentials: "same-origin", body: req.body,
        headers: { "X-Requested-With": "XMLHttpRequest", Accept: "application/json, text/javascript, */*", ...(req.body ? { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" } : {}) } });
      if (!res.ok) return { api: false };
      const text = await res.text();
      if (/^\s*</.test(text)) return { api: false, login: /login|登录/i.test(text) };
      const j = JSON.parse(text);
      const rows = rowsOf(j);
      const total = Number(j?.total ?? j?.data?.total);
      return rows ? { api: true, rows, total: Number.isFinite(total) ? total : null } : { api: false };
    } catch (_) { return { api: false }; }
  }

  // 用 value 查（value 可以是好几个单号，换行隔开）；返回 null 表示查不了
  let workingStyle = -1;
  async function query(listUrl, value, limit = 50) {
    const reqs = buildRequests(listUrl, value, limit);
    const order = workingStyle >= 0 && workingStyle < reqs.length ? [workingStyle, ...reqs.keys()].filter((v, i, a) => a.indexOf(v) === i) : [...reqs.keys()];
    let login = false, emptyOk = false;
    const wanted = value.split(/\r?\n/).map(s => s.trim().toUpperCase()).filter(Boolean);
    info.template = !!template;
    for (const i of order) {
      const r = await send(reqs[i]);
      if (r.login) login = true;
      if (!r.api) continue;
      // 返回的每一单都对得上要查的单号：这种查法确实按单号查了，记住它
      // （网站不认这个参数时会把最新的一批单原样返回，里面可能碰巧有几单对得上，所以要“每一单都对得上”才算）
      if (r.rows.length && r.rows.every(row => wanted.some(w => noOf(row).includes(w)))) { workingStyle = i; info.style = ["页面请求", "query[no]", "filter"][i] || String(i); info.lastCount = r.rows.length; return { rows: r.rows }; }
      // 空的：可能真没有，也可能网站没认这个参数；先记下，再试别的查法
      if (!r.rows.length) { emptyOk = true; if (i === workingStyle) break; }
    }
    if (emptyOk) return { rows: [] };
    return login ? { login: true } : null;
  }

  // 精确查一批完整单号（自动分批）
  async function exact(listUrl, nos) {
    const found = new Map();
    for (let i = 0; i < nos.length; i += CHUNK) {
      const part = nos.slice(i, i + CHUNK);
      info.batches++;
      const r = await query(listUrl, part.join(NL), Math.max(part.length * 2, 20));
      if (!r) return null;
      if (r.login) return { login: true };
      for (const row of r.rows) if (part.includes(noOf(row)) && row?.id) found.set(noOf(row), row);
    }
    return { rows: [...found.values()] };
  }

  // 尾号能补出哪些完整单号：最近 DAYS 天 × 没输的那几位（最多补 2 位，否则太多）
  function candidatesFor(tail) {
    const need = 16 - tail.length;        // D 后面还差几位
    if (need <= 0) return [`D${tail.slice(-16)}`];
    if (need < 6) return [];              // 连日期都输了一部分，就不猜了
    const free = need - 6;                // 日期后面还差几位
    if (free > 2) return [];
    const out = [];
    for (let d = 0; d < DAYS; d++) {
      const day = chinaDay(d);
      for (let k = 0; k < 10 ** free; k++) out.push(`D${day}${free ? String(k).padStart(free, "0") : ""}${tail}`);
    }
    return out;
  }

  // 测一次：网站能不能输一部分单号就查到
  async function testPartial(listUrl, sample) {
    if (partial !== null) return partial;
    if (!sample) return null;
    const r = await query(listUrl, sample.slice(-6), 20);
    if (!r || r.login) return null;
    partial = r.rows.some(row => noOf(row) === sample);
    return partial;
  }

  // 按尾号找：结果只留“以这几位结尾”的，新的在前
  async function byTail(listUrl, tail, sample) {
    tail = String(tail).toUpperCase();
    if (/^D\d{16}$/.test(tail)) { const r = await exact(listUrl, [tail]); return r ? { ...r, mode: "exact" } : { unsupported: true }; }
    const can = await testPartial(listUrl, sample);
    if (can !== false) {
      const r = await query(listUrl, tail, 100);
      if (r?.login) return { login: true };
      if (r) {
        const rows = r.rows.filter(row => noOf(row).endsWith(tail) && row?.id);
        if (rows.length || can === true) return { rows: dedupe(rows), mode: "partial" };
      }
    }
    const cands = candidatesFor(tail);
    if (!cands.length) return { needMore: true };
    const r = await exact(listUrl, cands);
    if (!r) return { unsupported: true };
    if (r.login) return { login: true };
    return { rows: dedupe(r.rows), mode: "exact" };
  }

  function dedupe(rows) {
    const seen = new Set();
    return rows.filter(r => !seen.has(noOf(r)) && seen.add(noOf(r))).sort((a, b) => Number(b.id) - Number(a.id));
  }

  // ---------- 输 4~7 位：在最近几天“生产计划”里的订单中找 ----------
  // 用订单列表自己的“生产计划日期”筛选，把明天到 6 天前每天计划里的订单读一遍，存在本机；之后输几位就直接在这些单里找。
  const IDX_BACK = 6, IDX_FWD = 1, IDX_PAGE = 1000, IDX_MAX_ROWS = 30000;
  const IDX_KEY = "hyPlanIndex:";
  const IDX_VER = 2;                 // 存的格式变了就加 1，旧格式的自动作废
  let idxTotalAll = null, idxBroken = false;
  const mem = new Map();             // 日期 → { at, url, rows }：这个页面内存里的一份，不用每次都从本地存储里解析
  const refreshing = new Map();      // 日期 → 正在读的那一次（同一天不重复读）
  const isoDay = off => new Date(Date.now() + 8 * 3600e3 - off * 86400e3).toISOString().slice(0, 10);
  const planDates = () => Array.from({ length: IDX_BACK + IDX_FWD + 1 }, (_, k) => isoDay(k - IDX_FWD));
  // 今天、明天的计划还会加单：10 分钟算旧；前几天的 6 小时
  const maxAge = date => date >= isoDay(0) ? 10 * 60e3 : 6 * 3600e3;

  // 照页面请求拼：清掉别的筛选条件，只设这里给的几项
  function buildList(listUrl, sets, limit, offset) {
    const apply = params => {
      for (const k of [...params.keys()]) if (/^query\[/.test(k)) params.set(k, "");
      if (params.has("filter")) params.set("filter", "{}");
      if (params.has("op")) params.set("op", "{}");
      for (const [k, v] of Object.entries(sets)) params.set(k, v);
      params.set("offset", String(offset)); params.set("limit", String(limit));
      if (params.has("pageNumber")) params.set("pageNumber", String(Math.floor(offset / limit) + 1));
      if (params.has("pageSize")) params.set("pageSize", String(limit));
    };
    if (template) {
      const u = new URL(template.url, location.href);
      if (/^post$/i.test(template.method || "") && typeof template.body === "string" && !/^\s*[{[]/.test(template.body)) {
        const body = new URLSearchParams(template.body); apply(body);
        return { method: "POST", url: u.href, body: body.toString() };
      }
      apply(u.searchParams);
      return { method: "GET", url: u.href };
    }
    const q = new URLSearchParams({ sort: "id", order: "desc" }); apply(q);
    return { method: "GET", url: `${listUrl}?${q}` };
  }

  const slim = (r, date) => ({ id: r.id, no: noOf(r), product: { code: String(r?.product?.code ?? r?.["product.code"] ?? r?.product_code ?? "") }, size: String(r?.size ?? ""), store_name: String(r?.store_name ?? ""), plan_date: date });
  // 存到本机时一单一个数组，省地方：[id, 单号, 款号, 规格, 店铺]
  const pack = r => [r.id, r.no, r.product.code, r.size, r.store_name];
  const unpack = (a, date) => ({ id: a[0], no: a[1], product: { code: a[2] || "" }, size: a[3] || "", store_name: a[4] || "", plan_date: date });

  // 清掉不在这几天范围里的旧缓存。不清的话每天多存一份，日子久了会把网站的本地存储占满。
  function purgeOld() {
    const keep = new Set(planDates().map(d => IDX_KEY + d));
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith(IDX_KEY) && !keep.has(k)) localStorage.removeItem(k);
      }
    } catch (_) {}
    for (const d of [...mem.keys()]) if (!keep.has(IDX_KEY + d)) mem.delete(d);
  }

  function cached(listUrl, date) {
    let c = mem.get(date);
    if (!c) {
      try {
        const raw = JSON.parse(localStorage.getItem(IDX_KEY + date) || "null");
        if (raw && raw.v === IDX_VER && Array.isArray(raw.rows)) { c = { at: raw.at, url: raw.url, rows: raw.rows.map(a => unpack(a, date)) }; mem.set(date, c); }
      } catch (_) {}
    }
    return c && c.url === listUrl ? c : null;
  }

  // 从网站读某一天计划里的全部订单
  async function fetchDay(listUrl, date) {
    const rows = [];
    let offset = 0, firstOfPrev = "";
    while (offset < IDX_MAX_ROWS) {
      const r = await send(buildList(listUrl, { "query[plan_date]": date }, IDX_PAGE, offset));
      if (!r.api) return null;
      // 网站没认“生产计划日期”这个筛选：会返回和不筛选一样多的单
      if (offset === 0 && idxTotalAll !== null && r.total !== null && idxTotalAll > 0 && r.total >= idxTotalAll) { idxBroken = true; return null; }
      if (!r.rows.length) break;
      const first = noOf(r.rows[0]);
      if (offset > 0 && first && first === firstOfPrev) break;    // 网站没按我们要的位置翻页（又给了同一页），不再往下读
      firstOfPrev = first;
      for (const x of r.rows) if (/^D\d{16}$/.test(noOf(x))) rows.push(slim(x, date));
      // 按“实际返回了多少条”往后翻：网站可能限制一次最多给多少条，不一定给够我们要的数
      offset += r.rows.length;
      if (r.total !== null && offset >= r.total) break;
    }
    const c = { at: Date.now(), url: listUrl, rows };
    mem.set(date, c);
    try { localStorage.setItem(IDX_KEY + date, JSON.stringify({ v: IDX_VER, at: c.at, url: listUrl, rows: rows.map(pack) })); } catch (_) { /* 本地存不下：只放在内存里，这个页面开着时照样能用 */ }
    return c;
  }
  function refreshDay(listUrl, date) {
    if (!refreshing.has(date)) refreshing.set(date, fetchDay(listUrl, date).catch(() => null).finally(() => refreshing.delete(date)));
    return refreshing.get(date);
  }

  // 准备好最近几天计划里的订单。读过且不太旧的直接用；有点旧的先用着、同时在后台悄悄更新（wantFresh=true 时等更新完）。
  // onProgress(已处理天数, 总天数, 是否在读网站)
  async function ensureIndex(listUrl, onProgress, wantFresh = false) {
    purgeOld();
    if (idxTotalAll === null) { const r = await send(buildList(listUrl, {}, 1, 0)); idxTotalAll = r.api ? r.total : null; }
    const dates = planDates(), all = [];
    let done = 0, failed = 0, stale = false, next = 0;
    const worker = async () => {
      while (next < dates.length) {
        const d = dates[next++];
        let c = cached(listUrl, d);
        const old = !!c && Date.now() - c.at >= maxAge(d);
        if (!c) { onProgress?.(done, dates.length, true); c = await refreshDay(listUrl, d); }
        else if (old && wantFresh) { onProgress?.(done, dates.length, true); c = (await refreshDay(listUrl, d)) || c; }
        else if (old) { stale = true; refreshDay(listUrl, d); }
        if (c) all.push(...c.rows); else failed++;
        onProgress?.(++done, dates.length, false);
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    return { rows: all, broken: idxBroken || failed === dates.length, stale };
  }

  // 在最近几天计划的订单里找：先找结尾是这几位的；没有就找单号中间含这几位的
  async function searchIndex(listUrl, digits, onProgress) {
    const days = planDates().length;
    const match = idx => {
      const ends = dedupe(idx.rows.filter(r => r.no.endsWith(digits)));
      if (ends.length) return { rows: ends, mode: "index", how: "ends", days };
      const mid = dedupe(idx.rows.filter(r => r.no.slice(7).includes(digits)));
      return { rows: mid, mode: "index", how: mid.length ? "contains" : "", days };
    };
    let idx = await ensureIndex(listUrl, onProgress, false);
    if (idx.broken) return { unsupported: true };
    let res = match(idx);
    if (!res.rows.length && idx.stale) {
      // 手上这份里没有：可能是刚加进计划的单，等最新的读完再找一次
      idx = await ensureIndex(listUrl, onProgress, true);
      if (idx.broken) return { unsupported: true };
      res = match(idx);
    }
    return res;
  }

  // 查不到时给维护人员看的一行查询情况
  const describe = () => `查询情况：${info.template ? "照页面请求" : "没记到页面请求"}，${partial === true ? "网站支持部分单号" : partial === false ? "网站只认完整单号" : "部分单号未测"}，${info.style ? `用 ${info.style} 查` : "还没有一种查法查到过单"}，精确查了 ${info.batches} 批`;
  return { setTemplate, query, exact, byTail, testPartial, noOf, describe, DAYS, ensureIndex, searchIndex };
})();
