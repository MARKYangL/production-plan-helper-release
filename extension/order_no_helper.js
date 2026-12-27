// 订单列表“生产订单号”框：输后几位数字，下面弹出对得上的完整单号，选一个就填好并搜索。
// 在网页自己的环境里运行（这样能照着页面“搜索”发的请求去查），需要先加载 order_lookup.js。
(() => {
  if (window.__orderNoHelper) return;
  window.__orderNoHelper = true;
  const path = location.pathname.replace(/\/+$/, "");
  if (!/\/(orders\/orders|manufacture\/orders|orders\/produce)(\/index)?$/i.test(path)) return;
  const L = window.HyOrderLookup;
  if (!L) return;
  const listUrl = path.replace(/\/index$/i, "") + "/index";

  // 记下页面自己发的订单列表请求（页面加载、点“搜索”时都会发）
  let pageAsked; const firstAsk = new Promise(r => { pageAsked = r; });
  try {
    const open = XMLHttpRequest.prototype.open, sendX = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) { this.__hy = { method, url }; return open.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (body) {
      try {
        const u = this.__hy && new URL(this.__hy.url, location.href);
        if (u && u.pathname.replace(/\/+$/, "") === listUrl) { L.setTemplate({ method: this.__hy.method, url: u.href, body: typeof body === "string" ? body : null }); this.addEventListener("loadend", () => pageAsked()); }
      } catch (_) {}
      return sendX.apply(this, arguments);
    };
  } catch (_) {}

  const MIN = 4, MAX_SHOW = 15;
  let box = null, parts = null, field = null, items = [], active = -1, timer = null, seq = 0;
  let find = null;          // 正在找的这一次：{ tok, moved, remote, extra, confirmed, … }

  // 是不是“生产订单号”那个框
  const isNoField = el => {
    if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName) || el.type === "hidden") return false;
    if (el.id === "c-no" || el.name === "query[no]" || el.name === "no" || el.id === "no") return true;
    const label = el.closest(".form-group")?.querySelector("label")?.textContent || "";
    return /生产订单号/.test(label);
  };

  // 光标所在的那一行/那一段（这个框可以一行一个输好几个单号）
  const currentToken = el => {
    const v = el.value, pos = el.selectionStart ?? v.length;
    const before = v.slice(0, pos), after = v.slice(pos);
    const start = Math.max(...["\n", ",", "，", " "].map(c => before.lastIndexOf(c))) + 1;
    let end = after.search(/[\n,， ]/); end = end < 0 ? v.length : pos + end;
    return { start, end, text: v.slice(start, end).trim() };
  };

  // 表格里随便一个完整单号，用来测网站能不能按一部分单号查
  const sampleNo = () => {
    for (const td of document.querySelectorAll("#table td")) { const t = td.textContent.trim(); if (/^D\d{16}$/.test(t)) return t; }
    return "";
  };

  const fmt = v => {
    if (v === undefined || v === null || v === "") return "";
    if (/^\d{10}$/.test(String(v))) return new Date(Number(v) * 1000 + 8 * 3600e3).toISOString().slice(5, 16).replace("T", " ");
    return String(v).replace(/<[^>]*>/g, "").slice(5, 16);
  };
  const strip = v => String(v ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const detail = r => {
    const no = L.noOf(r), parts = [];
    if (r?.plan_date) parts.push(`计划 ${String(r.plan_date).slice(5)}`);
    else if (/^D\d{6}/.test(no)) parts.push(`${no.slice(3, 5)}-${no.slice(5, 7)} 的单`);
    const code = r?.product?.code ?? r?.["product.code"] ?? r?.product_code;
    if (code) parts.push(`款号 ${strip(code)}`);
    if (r?.size) parts.push(`规格 ${strip(r.size)}`);
    if (r?.store_name) parts.push(strip(r.store_name));
    const st = strip(r?.status_text ?? "");
    if (st) parts.push(st);
    const t = fmt(r?.createtime ?? r?.create_time);
    if (t) parts.push(t);
    return parts.join(" · ");
  };

  function close() { box?.remove(); box = null; parts = null; items = []; active = -1; find = null; }

  function setActive(k) {
    active = k;
    box?.querySelectorAll("[data-k]").forEach(el => { el.style.background = Number(el.dataset.k) === k ? "rgba(0,122,255,.12)" : ""; });
    box?.querySelector(`[data-k="${k}"]`)?.scrollIntoView({ block: "nearest" });
    prepare();
  }

  const div = (css, text = "") => { const d = document.createElement("div"); d.style.cssText = css; if (text) d.textContent = text; return d; };
  const NOTE = "padding:6px 8px;font-size:12px;color:", GRAY = "#6e6e73", RED = "#c93400";
  function openBox() {
    if (!box) {
      box = div("position:absolute;z-index:2147483000;background:#fff;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.18);padding:4px;max-height:380px;overflow:auto;font:13px/1.4 -apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#1d1d1f;text-align:left");
      box.className = "hy-no-helper";
      box.addEventListener("mousedown", e => e.preventDefault());
      document.body.append(box);
    }
    const rect = field.getBoundingClientRect();
    box.style.left = `${rect.left + window.scrollX}px`;
    box.style.top = `${rect.bottom + window.scrollY + 4}px`;
    box.style.width = `${Math.max(rect.width, 380)}px`;
  }
  // 只有一句话的框：正在下载、下好了、出错
  function say(text, color = GRAY) {
    if (!field) return;
    find = null; parts = null; items = []; active = -1;
    openBox();
    box.replaceChildren(div(`${NOTE}${color};white-space:pre-line;word-break:break-all`, text));
  }

  // 一条候选。点的是这一单自己，不是“第几行”：后来又找到别的单时不会点错。
  function rowOf(r, k, digits) {
    const no = L.noOf(r);
    const row = div("padding:6px 8px;border-radius:7px;cursor:pointer;display:flex;align-items:center;gap:8px");
    row.dataset.k = k;
    const n = div("font:14px ui-monospace,Menlo,Consolas,monospace");
    // 把你输的那几位标成蓝色（结尾的，或中间的）
    const at = no.endsWith(digits) ? no.length - digits.length : no.lastIndexOf(digits);
    n.append(no.slice(0, at));
    const b = document.createElement("b"); b.style.color = "#007aff"; b.textContent = no.slice(at, at + digits.length); n.append(b, no.slice(at + digits.length));
    const text = div("flex:1;min-width:0");
    text.append(n, div(`font-size:12px;color:${GRAY}`, detail(r)));
    // 右边的“下载稿件”：不用再去点“下载生产稿件 → 线路一下载”
    const dl = document.createElement("button");
    dl.type = "button"; dl.textContent = "下载稿件"; dl.dataset.dl = k;
    dl.title = "直接把这一单的生产稿件下载到「下载\\补图」文件夹（Shift+回车也可以）";
    dl.style.cssText = "flex-shrink:0;border:0;border-radius:980px;padding:4px 10px;font-size:12px;background:rgba(0,122,255,.10);color:#007aff;cursor:pointer";
    dl.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); downloadRow(r); });
    row.append(text, dl);
    row.addEventListener("mousemove", () => { if (active === k) return; if (find) find.moved = true; setActive(k); });
    row.addEventListener("click", () => pick(r));
    return row;
  }

  // 画出这一次找到的。已经在上面的行不动，新找到的只往下面加，免得你正要点时行挪了位置。
  function draw(v) {
    openBox();
    // 先拿“中间含这几位”的凑过数、后来找到了尾号对得上的：换掉，不混在一起
    if (parts?.for !== find || (parts.how && v.how && parts.how !== v.how)) {
      parts = { for: find, head: div(""), list: div(""), foot: div(`padding:4px 8px;font-size:12px;color:${GRAY}`), tip: div("padding:4px 8px;color:#aeaeb2;font-size:11px") };
      box.replaceChildren(parts.head, parts.list, parts.foot, parts.tip);
      items = []; active = -1;
    }
    parts.how = v.how || parts.how;
    const have = new Set(items.map(L.noOf));
    for (const r of v.rows) {
      if (items.length >= MAX_SHOW) break;
      if (have.has(L.noOf(r))) continue;
      have.add(L.noOf(r)); parts.list.append(rowOf(r, items.length, find.tok)); items.push(r);
    }
    parts.head.style.cssText = `${NOTE}${v.warn ? RED : GRAY}${items.length ? ";white-space:nowrap;overflow:hidden;text-overflow:ellipsis" : ""}`;
    parts.head.textContent = v.head;
    parts.foot.textContent = v.foot.join("\n"); parts.foot.style.whiteSpace = "pre-line"; parts.foot.style.display = v.foot.length ? "" : "none";
    parts.tip.textContent = !items.length ? v.debug || "" : (field.tagName === "TEXTAREA" ? "↑↓ 选择，回车填入（一行一个，可以接着输下一个）" : "↑↓ 选择，回车填入并搜索") + "，Shift+回车 直接下载稿件，Esc 关闭";
    // 都找完了才替你选中第一单：还在找时，可能还有别的单也是这个尾号
    if (v.done && items.length && active < 0 && !find.moved) setActive(0);
  }

  // 直接下载这一单的生产稿件：交给插件后台去读“下载生产稿件”窗口并下载（只下文件名里带这个单号的图）
  let dlSeq = 0;
  function askExtension(no, id) {
    return new Promise(resolve => {
      const reqId = `${Date.now()}-${++dlSeq}`;
      const done = r => { window.removeEventListener("message", onMsg); clearTimeout(timer); resolve(r); };
      const onMsg = e => { const d = e.data; if (e.origin === location.origin && d && d.__hyExt === "orderDownloadResult" && d.reqId === reqId && d.v === 2) done(d); };
      const timer = setTimeout(() => done({ ok: false, message: "没有收到插件的回应。请把这个页面刷新一次（F5）后再试。" }), 30000);
      window.addEventListener("message", onMsg);
      try { window.top.postMessage({ __hyExt: "orderDownload", reqId, no, id: String(id) }, location.origin); }
      catch (_) { done({ ok: false, message: "没法联系插件，请刷新页面后再试。" }); }
    });
  }
  // 只剩一单，或者你自己选中了一单：先让插件把它的稿件地址读好，点“下载稿件”时直接开始下
  let prepTimer = null, prepared = "";
  function prepare() {
    clearTimeout(prepTimer);
    const r = items[active]; if (!r || !find || !(items.length === 1 || find.moved)) return;
    prepTimer = setTimeout(() => { if (!find || items[active] !== r || prepared === L.noOf(r)) return; prepared = L.noOf(r); setTimeout(() => { if (prepared === L.noOf(r)) prepared = ""; }, 60e3); try { window.top.postMessage({ __hyExt: "orderPrepare", no: prepared, id: String(r.id) }, location.origin); } catch (_) {} }, 150);
  }
  let downloading = false;
  async function downloadRow(r) {
    if (!r || !field || downloading) return;
    const no = L.noOf(r), tok = currentToken(field), my = ++seq;
    downloading = true;
    say(`正在下载 ${no} 的生产稿件…`);
    const res = await askExtension(no, r.id);
    downloading = false;
    if (my !== seq || !field) return;
    if (res.ok && res.count > 0) {
      // 下好了：把刚输的这几位清掉，可以接着输下一个
      field.value = field.value.slice(0, tok.start) + field.value.slice(tok.end);
      field.setSelectionRange?.(tok.start, tok.start);
      say(`已下载 ${no} 的稿件 ${res.count} 张，在「下载\\${String(res.folder || "").replace(/\//g, "\\")}」：\n${(res.names || []).join("\n")}${res.mismatched ? `\n另有 ${res.mismatched} 张文件名里没有这个单号，没下载。` : ""}`, "#248a3d");
    } else {
      say(res.ok ? `${no}：${res.message || "这一单没有生产稿件。"}` : (res.message || "下载没有成功。"), RED);
    }
  }

  function pick(r) {
    if (!r || !field) return;
    const no = L.noOf(r), tok = currentToken(field);
    field.value = field.value.slice(0, tok.start) + no + field.value.slice(tok.end);
    clearTimeout(timer); seq++;
    const caret = tok.start + no.length;
    field.setSelectionRange?.(caret, caret);
    field.dispatchEvent(new Event("change", { bubbles: true }));
    close();
    // 框里只有这一个单号：直接点“搜索”；好几个单号时只填入，你输完再点搜索
    const all = field.value.split(/[\n,， ]+/).filter(Boolean);
    if (all.length <= 1) document.querySelector("#common_search, .searchform-btn")?.click();
  }

  // ---------- 找 ----------
  const md = d => d.slice(5);
  const some = ds => ds.slice(0, 3).map(md).join("、") + (ds.length > 3 ? ` 等 ${ds.length} 天` : "");
  const span = ds => ds.length > 2 ? `${md(ds.at(-1))} 到 ${md(ds[0])}` : ds.map(md).join("、");
  // 现在能给你看什么：本机读到的 + 网站那边查到的（输 8 位以上才去查）
  function view() {
    const f = find, tok = f.tok, st = L.state(), long = tok.length >= 8;
    const direct = L.partial() === true;                // 网站输几位就能查：直接问网站，不用本机的
    const mine = st.broken || direct ? { rows: [], count: 0, how: "" } : L.find(tok);
    // 网站查到的是结尾对得上的：本机只有中间对得上的，就不用那些了
    const theirs = [...f.extra.values()];
    if (theirs.length && mine.how === "contains") { mine.rows = []; mine.count = 0; mine.how = ""; }
    const have = new Set(mine.rows.map(L.noOf)), more = theirs.filter(r => !have.has(L.noOf(r)) && (mine.count <= mine.rows.length));
    const rows = [...mine.rows, ...more].sort((a, b) => Number(b.id) - Number(a.id)), count = mine.count + more.length;
    const foot = [], out = { rows, foot, warn: false, done: false, head: "", debug: "" };
    const reading = !st.broken && !direct && !st.idle, asking = f.remote === "run", days = st.days;
    // 只要还有一天没读完、没读到、没读全，就不替你选：漏掉的那天里可能有另一张尾号一样的单，直接回车就补错了。
    // 输 8 位以上、每一天都读过了：对得上的单就在这里，不用等网站那边查完才选中
    const whole = st.broken || direct || (st.all && !st.failed.length && !st.short.length);
    out.done = !reading && whole && (!asking || (mine.count > 0 && !st.broken)) && !(st.broken && f.remote === "bad");
    const older = !st.broken && !direct && !reading && st.left.length ? span(st.left) : "";
    if (st.login || f.remote === "login") { out.rows = []; out.warn = true; out.head = "登录已失效，请刷新页面重新登录。"; return out; }
    if (reading) foot.push(st.coreReady < st.core ? `正在读最近 ${st.core} 天的生产计划（只有第一次要等）：已读完 ${st.coreReady} 天，还在读 ${some(st.waiting)}…` : "正在看有没有刚加的单…");
    else if (older) foot.push(st.more ? `还在读更早的计划：${older}（只有第一次要等），找到会加在下面…` : `更早的计划还没读到：${older}，可能漏掉几单。`);
    if (!reading && asking) foot.push(`正在近 ${L.DAYS} 天所有的单里再查一遍…`);
    if (!reading && st.failed.length) foot.push(`${some(st.failed)} 的计划没读到（网站没回应），过一会儿再输一次。`);
    if (!reading && st.short.length) foot.push(`${some(st.short)} 的计划网站没给全，可能漏掉几单。`);
    if (f.remote === "bad") foot.push(count ? "网站那边没查成，上面只是生产计划里找到的。" : "网站那边没查成，请再输一次。");
    if (rows.length) {
      out.how = mine.how === "contains" ? "contains" : "ends";
      const where = long || direct ? "" : `最近 ${days} 天的生产计划里，`, busy = !out.done;
      out.head = mine.how === "contains" ? `${where}没有尾号是 ${tok} 的；单号中间含 ${tok} 的有 ${count} 单，选你要的：`
        : busy ? `尾号 ${tok} 已找到 ${count} 单，${reading || asking || st.more ? "还在找…" : "可能没找全"}` : `${where}尾号 ${tok} 有 ${count} 单${count > 1 ? "，选你要的：" : ""}`;
      if (busy && f.hint) foot.unshift("还没找全，要选现在这一单：点它，或者按 ↓ 再回车。");
      if (count > MAX_SHOW) foot.push(`只显示 ${MAX_SHOW} 单，多输几位会更少。`);
      if (tok.length <= 4 && count > 3 && mine.how !== "contains") foot.push("提示：后 4 位往往是店铺编号，同一家店的单都一样；多输一两位会少很多。");
      return out;
    }
    if (reading || asking || (older && st.more) || (!long && !st.broken && !direct && f.confirmed !== "done")) { out.head = older && st.more && days ? `最近 ${days} 天的计划里还没找到尾号 ${tok} 的单，正在找更早的…` : `正在找尾号 ${tok} 的单…`; if (!reading && !asking && !older) foot.push("正在看有没有刚加的单…"); return out; }
    out.warn = true;
    if (!long && !direct) {
      if (st.broken) out.head = "这个网站不能按「生产计划日期」筛选订单，只输几位找不了，请输后 8 位。";
      else if (!days || st.failed.length || st.short.length) out.head = `现在没法确定有没有尾号 ${tok} 的单。`;
      else out.head = `最近 ${days} 天的生产计划里没有尾号是 ${tok} 的单。输后 8 位可以在近 ${L.DAYS} 天所有的单里找。`;
      return out;
    }
    out.head = f.remote === "bad" ? `现在没法确定有没有尾号 ${tok} 的单。` : `近 ${L.DAYS} 天没找到尾号是 ${tok} 的单。${long ? "" : "可以多输几位试试。"}`;
    out.debug = L.describe();
    return out;
  }
  function refresh() {
    if (!find || !field) return;
    const f = find, st = L.state();
    if (!st.idle && !st.broken && L.partial() !== true) L.hurry(listUrl);       // 你还在等：一直用快的读法
    // 输 4~7 位、都读过了还没有：再看一眼有没有刚加的单，才说没有
    if (st.idle && !st.broken && !st.login && f.tok.length < 8 && !f.confirmed && L.partial() !== true && !L.find(f.tok, 1).count) {
      f.confirmed = "run";
      L.confirm().finally(() => { f.confirmed = "done"; if (find === f) refresh(); });
    }
    const v = view();
    if (!v.rows.length && st.idle && st.more) L.hurryMore();
    draw(v);
  }
  let drawTimer = null;
  L.onChange(() => { if (find && !drawTimer) drawTimer = setTimeout(() => { drawTimer = null; refresh(); }, 30); });

  // 输了 6、7 位、计划还没读完：先问网站最可能的那些单号，不用等读完
  const guess = f => L.remoteTail(listUrl, f.tok, rows => { for (const x of rows) f.extra.set(L.noOf(x), x); if (find === f) refresh(); }, () => find === f, true).catch(() => {});

  // 去网站查（输 8 位以上，或者网站支持输几位就查）
  async function askSite(f) {
    f.remote = "run"; refresh();
    const r = await L.remoteTail(listUrl, f.tok, rows => { for (const x of rows) f.extra.set(L.noOf(x), x); if (find === f) refresh(); }, () => find === f);
    if (r.ok && !f.extra.size && L.partial() === true && find === f && await L.recheck(listUrl, sampleNo()) !== true && find === f) {
      f.remote = ""; refresh();                         // 网站其实只认完整单号：改用本机读好的；8 位以上按日期补全再查
      if (f.tok.length >= 8) askSite(f);
      return;
    }
    f.remote = r.login ? "login" : r.failed ? "bad" : "done";
    if (find === f) refresh();
  }

  document.addEventListener("input", e => {
    if (!isNoField(e.target)) return;
    field = e.target;
    const tok = currentToken(field).text;
    clearTimeout(timer); seq++;
    if (!/^\d+$/.test(tok) || tok.length < MIN || tok.length > 16) { close(); return; }
    const site = tok.length >= 8 || L.partial() === true, my = seq;
    const f = find = { tok, moved: false, hint: false, remote: site ? "run" : "", extra: new Map(), confirmed: "" };
    noteUsed();
    L.hurry(listUrl);
    refresh();                                          // 本机里有的，按下去就出来
    // 本机都读好了就不急着问网站；还没读好时，网站多半先有结果
    if (site || (tok.length >= 6 && !L.state().idle)) timer = setTimeout(() => { if (my === seq && find === f) (site ? askSite : guess)(f); }, L.state().idle ? 250 : tok.length === 6 ? 300 : 120);
    if (L.partial() === null) L.testPartial(listUrl, sampleNo()).then(can => { if (can === true && find === f) askSite(f); }).catch(() => {});
  }, true);

  // ---------- 提前读好 ----------
  // 存在电脑上的一打开就拿出来；用过找单的电脑，等网页自己的列表出来后在后台看有没有新单。没用过的等点进框再读。
  let noted = false;
  function noteUsed() { if (!noted) { noted = true; started.then(() => L.remember(listUrl, { used: Date.now() })); } }
  const RECENT = 14 * 86400e3;
  const before = !!L.usedBefore();
  const started = L.recall(listUrl).catch(() => {});
  const wants = () => L.partial() !== true && (before || Date.now() - (L.known()?.used || 0) < RECENT);
  started.then(async () => {
    L.purge().catch(() => {});
    if (!wants()) return;
    await L.load(listUrl);
    await firstAsk;
    L.remember(listUrl, before ? { used: Date.now() } : {});      // 记下这个网页怎么发请求：下次在别的公司网页上也能提前读
    // 打开订单列表多半就是要找单：缺的几天马上读，更早的再慢慢读
    L.testPartial(listUrl, sampleNo()).catch(() => {});
    if (wants()) L.hurry(listUrl);
  }).catch(() => {});
  const again = () => { if (document.visibilityState !== "hidden" && wants()) Promise.all([started, firstAsk]).then(() => L.background(listUrl)).catch(() => {}); };
  for (const t of ["pointerdown", "keydown", "visibilitychange"]) document.addEventListener(t, again, { capture: true, passive: true });
  document.addEventListener("focusin", e => { if (isNoField(e.target)) started.then(() => { L.hurry(listUrl); if (L.partial() === null) L.testPartial(listUrl, sampleNo()).catch(() => {}); }); }, true);

  document.addEventListener("keydown", e => {
    if (!box || e.target !== field) return;
    const n = Math.min(items.length, MAX_SHOW);
    if (find && /^Arrow(Down|Up)$/.test(e.key)) find.moved = true;
    if (e.key === "ArrowDown" && n) { setActive((active + 1) % n); e.preventDefault(); }
    else if (e.key === "ArrowUp" && n) { setActive(((active < 0 ? 0 : active) - 1 + n) % n); e.preventDefault(); }
    else if (e.key === "Enter" && active >= 0 && n) { if (e.shiftKey) downloadRow(items[active]); else pick(items[active]); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === "Enter" && n && find) { find.hint = true; refresh(); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === "Escape") { close(); e.preventDefault(); }
  }, true);

  document.addEventListener("mousedown", e => { if (box && !box.contains(e.target) && e.target !== field) close(); }, true);
  window.addEventListener("resize", close);
})();
