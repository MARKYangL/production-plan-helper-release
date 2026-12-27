// 按生产单号（或尾号）找订单。订单列表的“生产订单号”框用它；order_warm.js 用它提前读好。
// 生产单号格式：D + 年月日(6位) + 6 位流水号 + 4 位（同一店铺的单这 4 位往往一样），共 D + 16 位数字。
// 网站的订单列表按 query[no] 查询，多个单号用换行隔开（页面上写着“多个生产订单号搜索请用换行隔开”）。
//
// 怎么做到输了就有：生产计划里的单提前读好，存在电脑上（IndexedDB），输几位就在本机里找，不等网站。
//  - 以前的日子读过一次就一直用；只有最近三天（计划还会加单）要更新，先用一个小请求看有没有新单，没有就不用重读。
//  - 每读到一页就能找，不等全部读完；先读今天的。
//  - 没读完时不会说“没有”。
var HyOrderLookup = (() => {
  const DAYS = 15;          // 只输尾号时，按下单日期往前找几天
  const CHUNK = 150;        // 一次最多带几个候选单号（太长网址会被拒）
  // 多个单号之间用 \r\n 隔开：网页自己点“搜索”时 jQuery 就是这样把多行框里的换行发出去的
  const NL = "\r\n";
  const DAY = 86400e3, MIN = 60e3, HOUR = 3600e3;
  let template = null;      // 页面自己点“搜索”时发的请求，照着它发最稳
  let baseSort = null;      // 页面一打开时的排序（新的在前）。用户点表头换了排序，读计划时也不跟着变
  let partial = null;       // 网站支不支持输一部分单号就查（null = 还没测）
  let style = "";           // 哪种查法真的按单号查到过
  const info = { template: false, batches: 0 };

  const noOf = r => String(r?.no ?? "").trim().toUpperCase();
  const rowsOf = j => Array.isArray(j?.rows) ? j.rows : Array.isArray(j?.data?.rows) ? j.data.rows : Array.isArray(j?.data) ? j.data : null;
  const chinaDay = off => new Date(Date.now() + 8 * HOUR - off * DAY).toISOString().slice(2, 10).replace(/-/g, "");

  // ---------- 发请求：排队，不把网站挤慢 ----------
  // 你正在找单时最多同时 5 个（浏览器对一个网站最多 6 个，留一个给网页自己）；后台提前读一次只发 1 个，中间歇一下，让网页自己的请求先走。
  const LANES = 5, REST = 300, TIMEOUT = 60e3;
  const queue = [];
  let running = 0, urgentUntil = 0, moreUntil = 0, lastSlow = 0, pumpTimer = null;
  const urgent = () => Date.now() < urgentUntil;
  function pump() {
    clearTimeout(pumpTimer); pumpTimer = null;
    queue.sort((a, b) => a.prio - b.prio);
    for (;;) {
      let k = queue.findIndex(x => x.kind === "find" || (x.kind === "core" && urgent()));
      const wanted = k < 0 && queue.length && Date.now() < moreUntil;       // 只剩更早的，而你正等着它
      if (k >= 0 ? running >= LANES : wanted ? running >= 3 : running > 0 || !queue.length) return;
      if (wanted) k = 0;
      if (k < 0) {
        const rest = lastSlow + REST - Date.now();
        if (rest > 0 && rest <= REST) { pumpTimer = setTimeout(pump, rest); return; }
        k = 0;
      }
      const item = queue.splice(k, 1)[0];
      if (item.dead?.()) { item.done({ api: false, stopped: true }); continue; }
      running++;
      send(item.req).then(r => { running--; lastSlow = Date.now(); item.done(r); pump(); });
    }
  }
  // kind：find = 正在找的这一单；core = 最近几天的计划（在找单时才加快）；more = 更早的，平时慢慢读，最近几天里没找到、你还在等时才加快到 3 个
  const ask = (req, kind, prio, dead) => new Promise(done => { queue.push({ req, kind, prio, dead, done }); pump(); });

  async function send(req) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), TIMEOUT);
    try {
      const res = await fetch(req.url, { method: req.method, credentials: "same-origin", body: req.body, signal: stop.signal,
        headers: { "X-Requested-With": "XMLHttpRequest", Accept: "application/json, text/javascript, */*", ...(req.body ? { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" } : {}) } });
      if (!res.ok) return { api: false };
      const text = await res.text();
      if (/^\s*</.test(text)) return { api: false, login: /login|登录/i.test(text) };
      const j = JSON.parse(text);
      const rows = rowsOf(j);
      const total = Number(j?.total ?? j?.data?.total);
      return rows ? { api: true, rows, total: Number.isFinite(total) ? total : null } : { api: false, login: /请.{0,4}登录/.test(String(j?.msg ?? "")) };
    } catch (_) { return { api: false }; } finally { clearTimeout(timer); }
  }

  // 记下页面自己发的订单列表请求（由页面里的脚本调用）
  function setTemplate(t) {
    if (!t?.url) return;
    template = t;
    if (!baseSort) {
      const q = formBody(t) || new URL(t.url, location.href).searchParams;
      if (q.get("sort")) baseSort = { sort: q.get("sort"), order: q.get("order") || "desc" };
    }
  }
  const formBody = t => /^post$/i.test(t.method || "") && typeof t.body === "string" && !/^\s*[{[]/.test(t.body) ? new URLSearchParams(t.body) : null;

  // 照页面的请求拼一个：change 改要改的几项
  function fromPage(change) {
    const u = new URL(template.url, location.href), body = formBody(template);
    change(body || u.searchParams);
    return body ? { method: "POST", url: u.href, body: body.toString() } : { method: "GET", url: u.href };
  }
  const setPage = (params, offset, limit) => {
    params.set("offset", String(offset)); params.set("limit", String(limit));
    if (params.has("pageNumber")) params.set("pageNumber", String(Math.floor(offset / limit) + 1));
    if (params.has("pageSize")) params.set("pageSize", String(limit));
  };

  // 按“生产订单号”查的几种写法：照页面的请求改那一项；没有页面请求时用 query[no]
  function buildRequests(listUrl, value, limit) {
    const reqs = [];
    if (template) reqs.push({ name: "页面请求", ...fromPage(params => {
      const key = [...params.keys()].find(k => /(^|\[)no\]?$/.test(k) && !/third|merchant|order_no/.test(k)) || "query[no]";
      params.set(key, value);
      if (params.has("filter")) {
        try { const f = JSON.parse(params.get("filter") || "{}"); delete f.no; params.set("filter", JSON.stringify(f)); } catch (_) {}
      }
      setPage(params, 0, limit);
    }) });
    const q = new URLSearchParams({ "query[no]": value, offset: "0", limit: String(limit), sort: "id", order: "desc" });
    reqs.push({ name: "query[no]", method: "GET", url: `${listUrl}?${q}` });
    const f = new URLSearchParams({ filter: JSON.stringify({ no: value }), op: JSON.stringify({ no: "=" }), offset: "0", limit: String(limit), sort: "id", order: "desc" });
    reqs.push({ name: "filter", method: "GET", url: `${listUrl}?${f}` });
    return reqs;
  }

  // 用 value 查（value 可以是好几个单号，换行隔开）；返回 null 表示查不了
  async function query(listUrl, value, limit = 50, kind = "find", prio = -1) {
    const reqs = buildRequests(listUrl, value, limit).sort((a, b) => (b.name === style) - (a.name === style));
    let login = false, emptyOk = false;
    const wanted = value.split(/\r?\n/).map(s => s.trim().toUpperCase()).filter(Boolean);
    info.template = !!template;
    for (const req of reqs) {
      const r = await ask(req, kind, prio);
      if (r.login) login = true;
      if (!r.api) continue;
      // 返回的每一单都对得上要查的单号：这种查法确实按单号查了，记住它
      // （网站不认这个参数时会把最新的一批单原样返回，里面可能碰巧有几单对得上，所以要“每一单都对得上”才算）
      if (r.rows.length && r.rows.every(row => wanted.some(w => noOf(row).includes(w)))) { style = req.name; return { rows: r.rows }; }
      // 空的：可能真没有，也可能网站没认这个参数；先记下，再试别的查法
      if (!r.rows.length) { emptyOk = true; if (req.name === style) break; }
    }
    if (emptyOk) return { rows: [] };
    return login ? { login: true } : null;
  }

  // 尾号能补出哪些完整单号：最近 DAYS 天 × 没输的那几位（最多补 2 位，否则太多）
  function candidatesFor(tail) {
    const need = 16 - tail.length;        // D 后面还差几位
    if (need <= 0) return [`D${tail.slice(-16)}`];
    const free = need - 6;                // 日期后面还差几位；小于 0 就是日期也输了一部分
    if (free > 2) return [];
    const out = [];
    for (let d = 0; d < DAYS; d++) {
      const day = chinaDay(d);
      if (free < 0) { if (day.endsWith(tail.slice(0, -free))) out.push(`D${day}${tail.slice(-free)}`); continue; }
      for (let k = 0; k < 10 ** free; k++) out.push(`D${day}${free ? String(k).padStart(free, "0") : ""}${tail}`);
    }
    // 流水号一般到不了 03 万：先查 00、01、02 开头的，第一批多半就有了
    const likely = no => no.slice(7, 9) < "03";
    return out.filter(likely).concat(out.filter(no => !likely(no)));
  }

  // 7 位：D + 日期 + 流水号前 3 位（00 到 02 开头的 30 种）+ 这 7 位。6 位要试的多十倍，只试最近 5 天下的单
  function likelyFor(tail) {
    const free = 10 - tail.length; if (free !== 3 && free !== 4) return [];
    const out = [];
    for (let d = 0; d < (free === 3 ? DAYS : 5); d++) for (let k = 0; k < 3 * 10 ** (free - 2); k++) out.push(`D${chinaDay(d)}${String(k).padStart(free, "0")}${tail}`);
    return out;
  }

  // 测一次：网站能不能输一部分单号就查到（测过的记一个星期）
  let testing = null, testedLast = 0;
  function testPartial(listUrl, sample, kind = "core") {
    if (partial !== null) return Promise.resolve(partial);
    if (!sample || (!testing && Date.now() - testedLast < 15e3)) return Promise.resolve(null);      // 刚测过没测成：别每按一个键都再测
    testedLast = Date.now();
    return testing ||= (async () => {
      // 先用一个肯定有的完整单号，认出哪种查法有用：之后查不到的就不用每种都试一遍
      if (!style) await query(listUrl, sample, 20, kind, 5);
      const r = await query(listUrl, sample.slice(-6), 20, kind, 5);
      if (r && !r.login) { partial = r.rows.some(row => noOf(row) === sample); remember(listUrl); }
      return partial;
    })().finally(() => { testing = null; });
  }

  // 以前测到网站支持输几位就查，现在却查不到：重新测一次，免得网站改了还一直说没有
  async function recheck(listUrl, sample) {
    if (!sample) return partial;
    const was = partial; partial = null; testedLast = 0;
    await testPartial(listUrl, sample, "find");
    return partial ??= was;
  }

  // 让网站在近 DAYS 天所有的单里按尾号找（不在生产计划里的也找得到）。查到一批就先交给 onRows，不等全部查完。
  // quick：输了 6、7 位、计划还没读完时先试最可能的几百个单号，查到就先显示；没查到不代表没有。
  async function remoteTail(listUrl, tail, onRows, alive = () => true, quick = false) {
    const give = rows => { const ok = dedupe(rows.filter(r => noOf(r).endsWith(tail) && r?.id)); if (ok.length) onRows(ok); return ok.length; };
    if (partial === true) {
      const r = await query(listUrl, tail, 100);
      if (r?.login) return { login: true };
      if (r) { give(r.rows); return { ok: true }; }
      if (!alive()) return { ok: false };
    }
    const cands = quick ? likelyFor(tail) : candidatesFor(tail), parts = [];
    for (let i = 0; i < cands.length; i += CHUNK) parts.push(cands.slice(i, i + CHUNK));
    let failed = 0, login = false; const knew = style;
    const one = async part => {
      info.batches++;
      const r = await query(listUrl, part.join(NL), Math.max(part.length * 2, 20));
      if (r?.login) login = true; else if (!r) failed++; else give(r.rows.filter(row => part.includes(noOf(row))));
    };
    // 还不知道哪种查法有用时先查一批，别三批一起每种都试
    if (!style && parts.length) await one(parts.shift());
    let next = 0;
    await Promise.all(Array.from({ length: LANES }, async () => { while (next < parts.length && alive() && !login) await one(parts[next++]); }));
    if (style !== knew) remember(listUrl);
    return login ? { login: true } : failed ? { failed: true } : { ok: true };
  }

  function dedupe(rows) {
    const seen = new Set();
    return rows.filter(r => !seen.has(noOf(r)) && seen.add(noOf(r))).sort((a, b) => Number(b.id) - Number(a.id));
  }

  // ---------- 最近的“生产计划”里的订单，存在电脑上 ----------
  // 用订单列表自己的“生产计划日期”筛选，一天一天读。要读的：明天到 15 天前；读过的留 30 天，所以能找的天数会慢慢变多。
  const CORE_BACK = 6, READ_BACK = 15, KEEP_BACK = 30, FWD = 1;
  const PAGE = 1000, PEEK = 200, MANY = 30000, MAX_ROWS = 100000, WIDTH = 18;   // WIDTH：一个单号加换行
  const OLD_KEY = "hyPlanIndex:";    // 2.24.0 以前存在 localStorage 里的（那里只放得下几天，还和网站自己的东西挤在一起）
  const days = new Map();            // 日期 → { meta, data, part, busy, failed }
  let idxBroken = false, loginLost = false, proof = null, urlNow = "", keepData = true;
  let onChange = () => {};

  const iso = t => new Date(t).toISOString().slice(0, 10);
  const china = off => iso(Date.now() + 8 * HOUR - off * DAY);
  // 这台电脑上的今天。仓库在美国时，它比中国的日期晚一天，正在打的往往是这一天的计划，所以最先读
  const localToday = () => { const d = new Date(); return iso(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); };
  const gap = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / DAY);
  const near = date => { const n = gap(date, localToday()); return n >= 0 ? n * 2 - (n > 0) : -n * 2; };        // 今天 0、明天 1、昨天 2…
  const range = back => Array.from({ length: back + FWD + 1 }, (_, k) => china(k - FWD)).sort((a, b) => near(a) - near(b));
  const isLive = date => date >= china(1);                          // 计划还会加单的三天（中国的昨天、今天、明天）
  const settled = m => gap(iso(m.at + 8 * HOUR), m.date) >= 3;      // 过了三天才看过的：不会再变，不用再看
  const freshFor = date => isLive(date) ? 10 * MIN : 6 * HOUR;
  const isFresh = m => settled(m) || Date.now() - m.at < freshFor(m.date) && m.at <= Date.now();

  // —— 本机存储：meta 是每天的概况，data 是单号和说明，分开放，只看新不新时不用搬几兆的单
  let dbOpen = null;
  const db = () => dbOpen ||= new Promise(ok => {
    try {
      const r = indexedDB.open("hyOrders", 1);
      r.onupgradeneeded = () => { for (const n of ["meta", "data"]) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); };
      r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbOpen = null; }; ok(r.result); };
      r.onerror = r.onblocked = () => ok(null);
    } catch (_) { ok(null); }
  });
  // 存不了、读不了都不要紧：只放在内存里，这个页面开着时照样能用
  async function store(mode, work) {
    const d = await db(); if (!d) return null;
    return new Promise(ok => {
      try {
        const tx = d.transaction(["meta", "data"], mode); let out = null;
        tx.oncomplete = () => ok(out); tx.onerror = tx.onabort = () => ok(null);
        work(tx.objectStore("meta"), tx.objectStore("data"), r => { r.onsuccess = () => { out = r.result; }; });
      } catch (_) { ok(null); }
    });
  }
  const keyOf = date => `${urlNow}|${date}`;

  // —— 记住这个网站的脾气，下次一打开就能直接读，不用重新测（一个星期重测一次）
  let known = null;
  const KNOWN = url => `known|${url}`;
  async function recall(url) {
    known = await store("readonly", (m, _, get) => get(m.get(KNOWN(url)))) || { url };
    if (known.testedAt && Date.now() - known.testedAt < 7 * DAY) { partial ??= known.partial ?? null; style ||= known.style || ""; proof ||= known.proof || null; }
    return known;
  }
  function remember(url, more = {}) {
    if (!known) return;
    const tested = known.testedAt && Date.now() - known.testedAt < 7 * DAY ? known.testedAt : Date.now();
    known = { ...known, url, partial, style, proof, testedAt: tested, ...(template ? { template: { ...template }, baseSort } : {}), ...more };
    store("readwrite", m => { m.put(known, KNOWN(url)); });
  }

  // —— 一天的单：nos 是“单号\n单号\n…”（每个 18 个字，找尾号就是找“尾号\n”），ids 对着一一排，more 是款号、规格、店铺
  const clean = v => String(v ?? "").replace(/\s+/g, " ").trim();
  const newData = () => ({ nos: "", ids: [], more: "", odd: [] });
  const isNo = no => /^D\d{16}$/.test(no);
  const has = (d, r) => (d.seen ||= new Set([...d.ids, ...d.odd])).has(Number(r.id));
  function addRows(d, rows, front = false) {
    let nos = "", more = ""; const ids = [];
    for (const r of rows) {
      const no = noOf(r);
      if (!r?.id || has(d, r)) continue;
      d.seen.add(Number(r.id));
      if (!isNo(no)) { d.odd.push(Number(r.id)); continue; }        // 别的格式的单号：只为了数对不对得上，不拿来找
      nos += no + "\n"; ids.push(Number(r.id)); more += [r?.product?.code ?? r?.["product.code"] ?? r?.product_code, r?.size, r?.store_name].map(clean).join("\t") + "\n";
    }
    if (front) { d.nos = nos + d.nos; d.ids = ids.concat(d.ids); d.more = more + d.more; } else { d.nos += nos; d.ids = d.ids.concat(ids); d.more += more; }
    d.lines = null;
    return ids.length;
  }
  const sizeOf = d => d.ids.length + d.odd.length;

  // 照页面请求拼：清掉别的筛选条件，只设这里给的几项
  function buildList(listUrl, sets, limit, offset) {
    const apply = params => {
      for (const k of [...params.keys()]) if (/^query\[/.test(k)) params.set(k, "");
      if (params.has("filter")) params.set("filter", "{}");
      if (params.has("op")) params.set("op", "{}");
      if (baseSort) { params.set("sort", baseSort.sort); params.set("order", baseSort.order); }
      for (const [k, v] of Object.entries(sets)) params.set(k, v);
      setPage(params, offset, limit);
    };
    if (template) return fromPage(apply);
    const q = new URLSearchParams({ sort: "id", order: "desc" }); apply(q);
    return { method: "GET", url: `${listUrl}?${q}` };
  }
  const isCore = date => date >= china(CORE_BACK);
  let bgStop = 0;                    // 别的页面要抢着读时加 1：这里还没发出去的后台请求就不发了
  function readPage(date, offset, limit, lead = 0, off = () => false) {
    const mine = bgStop;
    return ask(buildList(urlNow, { "query[plan_date]": date }, limit, offset), isCore(date) ? "core" : "more", (isCore(date) ? 0 : 1000) + near(date) * 10 - lead, () => off() || mine !== bgStop && !urgent())
      .then(r => { if (r.login) loginLost = true; else if (r.api) loginLost = false; return r; });
  }

  // 网站认不认“生产计划日期”这个筛选：不认时会返回和不筛选一样多的单，那些单不能拿来用
  let proving = null;
  const proveFilter = () => proving ||= ask(buildList(urlNow, {}, 1, 0), "core", -5).then(r => r.api ? r.total : null).finally(() => { proving = null; });
  async function filterWorks(total, asked) {
    if (proof?.filter && !(total > MANY)) return true;
    const all = await (asked || proveFilter());
    if (all === null || total === null || all <= 0) return true;
    if (total >= all) { idxBroken = true; return false; }
    proof = { ...proof, filter: true }; remember(urlNow);
    return true;
  }

  // 从网站读某一天计划里的全部订单。读到一页就放进 day.part，马上能找。
  // old：手上已经有的那份。新读到的加上它，数目正好等于网站说的总数，就是齐了，后面几页不用再读。
  async function readDay(day, date, old) {
    let total = null, all = false;
    const again = async (offset, lead) => { const r = await readPage(date, offset, PAGE, lead, () => all); return r.api || r.stopped || r.login ? r : readPage(date, offset, PAGE, lead, () => all); };
    const both = old && { ...old, seen: null, lines: null, ids: [...old.ids], odd: [...old.odd] };
    for (let round = 0; round < 2; round++) {
      const asked = proof?.filter ? null : proveFilter();
      const d = newData();
      // 正在等的第一次：最要紧的两天，前两页一起要，少等一趟
      const second = !old && !round && urgent() && near(date) < 2 ? again(PAGE, 1) : null;
      const first = await again(0, 1);
      if (!first.api || !await filterWorks(first.total, asked)) return null;
      const show = rows => { const n = addRows(d, rows); if (both && !round) { addRows(both, rows); all = total !== null && sizeOf(both) === total; } day.part = d; onChange(); return n; };
      total = first.total; show(first.rows);
      const step = first.rows.length;
      if (!all && step && (total === null || step < total)) {
        // 按“实际返回了多少条”往后翻：网站可能限制一次最多给多少条，不一定给够我们要的数
        let offset = step, bad = false;
        const r2 = second && total !== null && total > PAGE ? await second : null;
        if (r2?.api && r2.rows.length && show(r2.rows)) { proof = { ...proof, paging: true }; remember(urlNow); }
        const gotSecond = !!r2?.api && step === PAGE && r2.rows.length === PAGE;
        // 第一次先看第二页是不是真的换了一页（网站没按我们要的位置翻页的话，会又给同一页）
        if (!proof?.paging || total === null || round) {
          while (offset < (total ?? MAX_ROWS)) {
            const r = await again(offset); if (!r.api) return null;
            if (!r.rows.length || !show(r.rows) || all) break;
            offset += r.rows.length; if (r.total !== null) total = r.total;
            if (total !== null && !round) { proof = { ...proof, paging: true }; remember(urlNow); break; }
          }
        }
        if (proof?.paging && total !== null && !round) {
          const left = []; for (; offset < Math.min(total, MAX_ROWS); offset += step) if (!(gotSecond && offset === PAGE)) left.push(offset);
          await Promise.all(left.map(o => again(o).then(r => { if (all) return; if (!r.api) { bad = true; return; } if (r.total !== null) total = r.total; show(r.rows); })));
          if (bad && !all) return null;
        }
      }
      if (all) { day.data = both; day.part = null; return day.meta = { ...day.meta, at: Date.now(), total, short: 0 }; }
      day.data = d; day.part = null;
      day.meta = { date, url: urlNow, at: Date.now(), full: Date.now(), total, step, short: total === null ? 0 : Math.max(0, total - sizeOf(d)) };
      if (!day.meta.short) return day.meta;
      // 对不上：可能读的时候正好又加了单，看一眼最前面有没有新的；还不对就一页一页重读一遍
      if (await peek(day, date)) return day.meta;
    }
    return day.meta;                 // 还是少几单：留着用，但会说明这一天没读全
  }

  // 小请求看一眼：总数没变、最前面的都认得，就是没有新单。有几单新的就加进去。对不上返回 false（要重读）
  async function peek(day, date) {
    const r = await readPage(date, 0, PEEK, 1);
    if (!r.api) return null;
    if (r.total === null) return false;
    const d = day.data, m = day.meta;
    if (m.short && r.total === m.total && r.rows.every(x => has(d, x)) && Date.now() - m.full < 6 * HOUR && day.checked) { day.meta = { ...m, at: Date.now() }; return true; }
    const fresh = r.rows.filter(x => x?.id && !has(d, x));
    if (sizeOf(d) + fresh.length !== r.total) return false;
    addRows(d, fresh, true);
    day.meta = { ...m, at: Date.now(), total: r.total, short: 0 };
    return true;
  }

  const dayOf = date => { if (!days.has(date)) days.set(date, { meta: null, data: null, part: null, busy: null, failed: false, failedAt: 0 }); return days.get(date); };
  // 刚刚没读到的先停 15 秒，网站正忙时别每按一个键又去问一遍
  const needs = (date, maxAge) => { const d = dayOf(date), m = d.meta; if (d.failed && Date.now() - d.failedAt < 15e3) return false; return !m || (maxAge === undefined ? !isFresh(m) : isLive(date) && Date.now() - m.at > maxAge); };

  // 把某一天弄到最新（同一天不重复读）。deep：整天重读，不只看一眼
  function freshen(date, deep = false) {
    const day = dayOf(date);
    const mine = bgStop;
    return day.busy ||= (async () => {
      const own = !!day.data;
      if (day.meta && !day.data) day.data = await loadData(date);
      const before = day.meta && `${day.meta.total}|${day.meta.full}`;
      let ok = null;
      if (day.meta && day.data && !deep) { ok = await peek(day, date); if (ok === null) { day.failed = true; return false; } }
      if (!ok) ok = await readDay(day, date, deep ? null : day.data);
      day.failed = !ok; day.part = null; day.checked = true;
      if (ok) {
        const meta = day.meta, changed = before !== `${meta.total}|${meta.full}`, { nos, ids, more, odd } = day.data;
        await store("readwrite", (m, d) => { m.put(meta, keyOf(date)); if (changed) d.put({ nos, ids, more, odd }, keyOf(date)); });
        tell({ saved: date, url: urlNow });
      }
      if (!keepData && !own) day.data = null;
      return !!ok;
    })().catch(() => { day.failed = true; return false; }).finally(() => { if (day.failed) day.failedAt = mine === bgStop ? Date.now() : 0; day.busy = null; onChange(); });
  }

  const loadData = async date => { const d = await store("readonly", (_, data, get) => get(data.get(keyOf(date)))); return d ? { ...d, lines: null } : null; };

  // 从电脑里拿出存好的（别的页面刚更新过的也会拿到）
  async function loadSaved(url) {
    if (url !== urlNow) { urlNow = url; days.clear(); }
    const metas = await store("readonly", (m, _, get) => get(m.getAll())) || [];
    const mine = metas.filter(m => m.date && m.url === url && m.date >= china(KEEP_BACK)).sort((a, b) => near(a.date) - near(b.date));
    for (const m of mine) {
      const day = dayOf(m.date);
      if (day.busy || day.meta && day.meta.at >= m.at && (day.data || !keepData)) continue;
      const data = keepData ? await loadData(m.date) : null;
      if (keepData && !data) continue;
      if (!day.busy && !(day.meta && day.meta.at >= m.at && day.data)) { day.meta = m; day.data = data; day.part = null; day.failed = false; onChange(); }
    }
    return metas;
  }
  let loading = null, reload = false;
  function load(url) {
    if (loading) { reload = true; return loading; }          // 正在拿时又有新的存进来：拿完再拿一次
    return loading = (async () => { do { reload = false; await loadSaved(url); } while (reload); })().finally(() => { loading = null; });
  }

  // 太旧的清掉；以前存在 localStorage 里的也清掉，把地方还给网站
  async function purge() {
    try { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k?.startsWith(OLD_KEY)) localStorage.removeItem(k); } } catch (_) {}
    const oldest = china(KEEP_BACK);
    const old = (await store("readonly", (m, _, get) => get(m.getAllKeys())) || []).filter(k => /\|\d{4}-\d\d-\d\d$/.test(k) && k.slice(-10) < oldest);
    if (old.length) await store("readwrite", (m, d) => { for (const k of old) { m.delete(k); d.delete(k); } });
    for (const k of [...days.keys()]) if (k < oldest) days.delete(k);
  }
  // 旧版插件用过找单的：返回当时的网址，刚更新完也能提前读
  function usedBefore() {
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith(OLD_KEY)) return localStorage.getItem(k).slice(0, 300).match(/"url":"(\/[^"]+)"/)?.[1] || "?"; } } catch (_) {}
    return "";
  }

  // —— 同时开着几个公司网页时，只让一个在后台读；你在哪个网页里找单，哪个就接过去读
  let bus = null;
  try { bus = new BroadcastChannel("hyOrders"); } catch (_) {}
  const tell = m => { try { bus?.postMessage(m); } catch (_) {} };
  if (bus) bus.onmessage = e => {
    if (e.data?.stop) { bgStop++; pump(); }
    if (e.data?.saved && e.data.url === urlNow) load(urlNow);
  };
  const alone = fn => { const l = globalThis.navigator?.locks; return l ? l.request("hyOrders", { ifAvailable: true }, lock => lock ? fn() : false) : fn(); };
  const inTurn = async fn => { const l = globalThis.navigator?.locks; return l ? l.request("hyOrders", {}, fn) : fn(); };

  // 把最近几天读好。urgent 时马上读；否则一个一个慢慢读。更早的日子总是放在后面慢慢读。
  let coreRun = null, moreRun = null;
  const coreDates = () => range(CORE_BACK);
  const run = (dates, maxAge) => Promise.all(dates.filter(d => needs(d, maxAge)).map(d => freshen(d)));
  const readCore = () => coreRun ||= run(coreDates()).finally(() => { coreRun = null; onChange(); });
  // 更早的一天天读完。别的网页（或者这个网页自己的后台）正占着就排队等，轮到了再看还缺哪几天，不能等不到就算了
  function readMore() {
    if (moreRun) return moreRun;
    const left = () => range(READ_BACK).filter(d => !isCore(d) && needs(d));
    if (!left().length) return Promise.resolve();
    moreRun = inTurn(async () => {
      const mine = bgStop;
      await load(urlNow);
      for (const d of left()) { if (idxBroken || loginLost || mine !== bgStop) break; if (needs(d) && !await freshen(d)) break; }
    }).catch(() => {}).finally(() => { moreRun = null; onChange(); });
    onChange();
    return moreRun;
  }
  let bgAt = 0;
  async function background(url) {
    if (Date.now() - bgAt < 10 * MIN && Date.now() >= bgAt) return;
    bgAt = Date.now();
    await load(url);
    if (idxBroken || partial === true) return;
    if (await alone(async () => { await readCore(); return true; })) await readMore();
  }
  // 你点进框、或者正在输：马上读
  function hurry(url) {
    const was = urgent();
    urgentUntil = Date.now() + 30e3;
    if (!was) tell({ stop: true });
    pump();
    if (idxBroken) return;
    (loading || (was && days.size ? Promise.resolve() : load(url))).then(() => { if (partial === true) return; return coreRun || (coreDates().some(d => needs(d)) ? readCore() : null); }).then(() => { if (partial !== true) readMore(); });
  }
  // 最近几天里没有，你还在等更早的：读快一点
  function hurryMore() { moreUntil = Date.now() + 5e3; pump(); }
  // 要说“没有”之前：最近三天的再看一眼有没有刚加的单；整天重读过太久的也重读一遍
  async function confirm() {
    urgentUntil = Date.now() + 30e3;
    await coreRun;
    await Promise.all(coreDates().filter(isLive).map(d => { const m = dayOf(d).meta; if (m && Date.now() - m.full > HOUR) return freshen(d, true); return needs(d, MIN) ? freshen(d) : null; }));
  }

  // 在读到的单里找。先找结尾是这几位的；都读完了还没有，才找单号中间含这几位的。
  // 返回 { rows（最新的 max 单，带说明）, count, how }
  function find(digits, max = 30) {
    const scan = (test, step) => {
      const hits = new Map();
      for (const [date, day] of days) for (const d of [day.data, day.part]) {
        if (!d) continue;
        for (let p = d.nos.indexOf(test); p >= 0; p = d.nos.indexOf(test, p + 1)) {
          const i = Math.floor(p / WIDTH);
          if (!step(p % WIDTH)) continue;
          const no = d.nos.substr(i * WIDTH, WIDTH - 1), old = hits.get(no), full = day.meta?.full || 0;
          if (!old || full > old.full) hits.set(no, { no, id: d.ids[i], d, i, date, full });     // 改过计划日期的单：以最后读到的为准
        }
      }
      return [...hits.values()].sort((a, b) => b.id - a.id);
    };
    let how = "ends", hits = scan(digits + "\n", () => true);
    if (!hits.length && whole()) { hits = scan(digits, at => at >= 7 && at + digits.length < WIDTH); how = hits.length ? "contains" : ""; }
    const rows = hits.slice(0, max).map(h => { const [code, size, store_name] = (h.d.lines ||= h.d.more.split("\n"))[h.i].split("\t"); return { id: h.id, no: h.no, product: { code }, size, store_name, plan_date: h.date }; });
    return { rows, count: hits.length, how };
  }

  // 要读的每一天都读完了（或者读不到、已经停了）：这时才拿“单号中间含这几位”的来凑
  const whole = () => { const s = state(); return s.idle && (s.all || !s.more); };

  // 读到哪了：给界面说明用
  function state() {
    const core = coreDates(), all = range(READ_BACK), ready = d => !!days.get(d)?.data;
    const waiting = core.filter(d => days.get(d)?.busy || (!ready(d) && !days.get(d)?.failed) || (needs(d) && !days.get(d)?.failed));
    let n = 0; for (const [, d] of days) if (d.data) n++;
    return { broken: idxBroken, login: loginLost, days: n, core: core.length, coreReady: core.filter(ready).length, waiting, idle: !waiting.length && !loading,
      failed: core.filter(d => days.get(d)?.failed), short: all.filter(d => days.get(d)?.meta?.short > 0),
      more: !!moreRun, left: all.filter(d => !isCore(d) && !ready(d)).sort().reverse(), all: all.every(ready) };      // left：更早的里面还没读到的
  }

  // 查不到时给维护人员看的一行查询情况
  const describe = () => `查询情况：${info.template ? "照页面请求" : "没记到页面请求"}，${partial === true ? "网站支持部分单号" : partial === false ? "网站只认完整单号" : "部分单号未测"}，${style ? `用 ${style} 查` : "还没有一种查法查到过单"}，精确查了 ${info.batches} 批`;
  return { DAYS, setTemplate, noOf, describe, testPartial, recheck, remoteTail, recall, remember, load, purge, usedBefore, background, hurry, hurryMore, confirm, find, state,
    partial: () => partial, known: () => known, onChange: fn => { onChange = fn; }, onlyRead: () => { keepData = false; }, useSaved: k => { template = k.template || null; baseSort = k.baseSort || null; },
    allKnown: async () => (await store("readonly", (m, _, get) => get(m.getAll())) || []).filter(k => k.template && k.url) };
})();
