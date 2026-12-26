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
  try {
    const open = XMLHttpRequest.prototype.open, sendX = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) { this.__hy = { method, url }; return open.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (body) {
      try {
        const u = this.__hy && new URL(this.__hy.url, location.href);
        if (u && u.pathname.replace(/\/+$/, "") === listUrl) L.setTemplate({ method: this.__hy.method, url: u.href, body: typeof body === "string" ? body : null });
      } catch (_) {}
      return sendX.apply(this, arguments);
    };
  } catch (_) {}

  const MIN = 4, MAX_SHOW = 15;
  let box = null, field = null, items = [], active = -1, timer = null, seq = 0;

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

  function close() { box?.remove(); box = null; items = []; active = -1; }

  function setActive(k) {
    active = k;
    box?.querySelectorAll("[data-k]").forEach(el => { el.style.background = Number(el.dataset.k) === k ? "rgba(0,122,255,.12)" : ""; });
    box?.querySelector(`[data-k="${k}"]`)?.scrollIntoView({ block: "nearest" });
  }

  let lastMode = null;
  function render(state, digits, extra) {
    if (!field) return;
    if (!box) {
      box = document.createElement("div");
      box.className = "hy-no-helper";
      box.style.cssText = "position:absolute;z-index:2147483000;background:#fff;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.18);padding:4px;max-height:380px;overflow:auto;font:13px/1.4 -apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#1d1d1f;text-align:left";
      box.addEventListener("mousedown", e => e.preventDefault());
      document.body.append(box);
    }
    const rect = field.getBoundingClientRect();
    box.style.left = `${rect.left + window.scrollX}px`;
    box.style.top = `${rect.bottom + window.scrollY + 4}px`;
    box.style.width = `${Math.max(rect.width, 380)}px`;
    box.replaceChildren();
    const note = (text, warn) => { const d = document.createElement("div"); d.style.cssText = `padding:6px 8px;font-size:12px;color:${warn ? "#c93400" : "#6e6e73"}`; d.textContent = text; box.append(d); };
    if (state === "loading") { note(`正在找尾号 ${digits} 的单…`); return; }
    if (state === "msg") { note(extra, true); return; }
    if (state === "progress") { note(extra); return; }
    if (state === "done") { const d = document.createElement("div"); d.style.cssText = "padding:6px 8px;font-size:12px;color:#248a3d;white-space:pre-line;word-break:break-all"; d.textContent = extra; box.append(d); return; }
    const idx = lastMode?.mode === "index";
    if (!items.length && idx) {
      note(`最近 ${lastMode.days} 天的生产计划里没有尾号是 ${digits} 的单。输后 8 位可以在近 ${L.DAYS} 天所有的单里找。`, true);
      return;
    }
    if (!items.length) {
      note(`近 ${L.DAYS} 天没找到尾号是 ${digits} 的单。${digits.length < 8 ? "可以多输几位试试。" : ""}`, true);
      const d = document.createElement("div"); d.style.cssText = "padding:0 8px 6px;font-size:11px;color:#aeaeb2"; d.textContent = L.describe(); box.append(d);
      return;
    }
    const where = idx ? `最近 ${lastMode.days} 天的生产计划里，` : "";
    const what = idx && lastMode.how === "contains" ? `没有尾号是 ${digits} 的；单号中间含 ${digits} 的` : `尾号 ${digits} `;
    if (items.length > 1 || (idx && lastMode.how === "contains")) note(`${where}${what}有 ${items.length} 单${items.length > MAX_SHOW ? `，只显示最新的 ${MAX_SHOW} 单，多输几位会更少` : ""}，选你要的：`);
    if (digits.length <= 4 && items.length > 3 && !(idx && lastMode.how === "contains")) note("提示：后 4 位往往是店铺编号，同一家店的单都一样；多输一两位会少很多。");
    items.slice(0, MAX_SHOW).forEach((r, k) => {
      const no = L.noOf(r);
      const row = document.createElement("div");
      row.dataset.k = k;
      row.style.cssText = `padding:6px 8px;border-radius:7px;cursor:pointer;${k === active ? "background:rgba(0,122,255,.12)" : ""}`;
      const n = document.createElement("div");
      n.style.cssText = "font:14px ui-monospace,Menlo,Consolas,monospace";
      // 把你输的那几位标成蓝色（结尾的，或中间的）
      const at = no.endsWith(digits) ? no.length - digits.length : no.lastIndexOf(digits);
      n.append(no.slice(0, at));
      const b = document.createElement("b"); b.style.color = "#007aff"; b.textContent = no.slice(at, at + digits.length); n.append(b, no.slice(at + digits.length));
      const d = document.createElement("div"); d.style.cssText = "font-size:12px;color:#6e6e73"; d.textContent = detail(r);
      const info = document.createElement("div"); info.style.cssText = "flex:1;min-width:0";
      info.append(n, d);
      // 右边的“下载稿件”：不用再去点“下载生产稿件 → 线路一下载”
      const dl = document.createElement("button");
      dl.type = "button"; dl.textContent = "下载稿件"; dl.dataset.dl = k;
      dl.title = "直接把这一单的生产稿件下载到「下载\\补图」文件夹（Shift+回车也可以）";
      dl.style.cssText = "flex-shrink:0;border:0;border-radius:980px;padding:4px 10px;font-size:12px;background:rgba(0,122,255,.10);color:#007aff;cursor:pointer";
      dl.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); downloadRow(k); });
      row.style.display = "flex"; row.style.alignItems = "center"; row.style.gap = "8px";
      row.append(info, dl);
      row.addEventListener("mouseenter", () => setActive(k));
      row.addEventListener("click", () => pick(k));
      box.append(row);
    });
    const tip = document.createElement("div"); tip.style.cssText = "padding:4px 8px;color:#aeaeb2;font-size:11px";
    tip.textContent = (field.tagName === "TEXTAREA" ? "↑↓ 选择，回车填入（一行一个，可以接着输下一个）" : "↑↓ 选择，回车填入并搜索") + "，Shift+回车 直接下载稿件，Esc 关闭";
    box.append(tip);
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
  let downloading = false;
  async function downloadRow(k) {
    const r = items[k]; if (!r || !field || downloading) return;
    const no = L.noOf(r), tok = currentToken(field), my = ++seq;
    downloading = true;
    render("progress", tok.text, `正在下载 ${no} 的生产稿件…`);
    const res = await askExtension(no, r.id);
    downloading = false;
    if (my !== seq || !field) return;
    if (res.ok && res.count > 0) {
      // 下好了：把刚输的这几位清掉，可以接着输下一个
      field.value = field.value.slice(0, tok.start) + field.value.slice(tok.end);
      field.setSelectionRange?.(tok.start, tok.start);
      items = [];
      render("done", tok.text, `已下载 ${no} 的稿件 ${res.count} 张，在「下载\\${String(res.folder || "").replace(/\//g, "\\")}」：\n${(res.names || []).join("\n")}${res.mismatched ? `\n另有 ${res.mismatched} 张文件名里没有这个单号，没下载。` : ""}`);
    } else {
      render("msg", tok.text, res.ok ? `${no}：${res.message || "这一单没有生产稿件。"}` : (res.message || "下载没有成功。"));
    }
  }

  function pick(k) {
    const r = items[k]; if (!r || !field) return;
    const no = L.noOf(r), tok = currentToken(field);
    field.value = field.value.slice(0, tok.start) + no + field.value.slice(tok.end);
    const caret = tok.start + no.length;
    field.setSelectionRange?.(caret, caret);
    field.dispatchEvent(new Event("change", { bubbles: true }));
    close();
    // 框里只有这一个单号：直接点“搜索”；好几个单号时只填入，你输完再点搜索
    const all = field.value.split(/[\n,， ]+/).filter(Boolean);
    if (all.length <= 1) document.querySelector("#common_search, .searchform-btn")?.click();
  }

  document.addEventListener("input", e => {
    if (!isNoField(e.target)) return;
    field = e.target;
    const tok = currentToken(field).text;
    clearTimeout(timer);
    if (!/^\d+$/.test(tok) || tok.length < MIN || tok.length > 16) { seq++; close(); return; }
    timer = setTimeout(async () => {
      const my = ++seq;
      render("loading", tok);
      const r = tok.length >= 8 ? await L.byTail(listUrl, tok, sampleNo()) : await shortSearch(tok, my);
      if (my !== seq || !field) return;
      lastMode = r;
      if (r.login) { items = []; render("msg", tok, "登录已失效，请刷新页面重新登录。"); return; }
      if (r.needMore) { items = []; render("msg", tok, "这个网站只能按完整单号查，请输后 8 位以上（插件会按近 15 天的日期补全去查）。"); return; }
      if (r.unsupported) { items = []; render("msg", tok, tok.length < 8 ? "这个网站不能按「生产计划日期」筛选订单，只输几位找不了，请输后 8 位。" : "这个页面查不了，请把订单列表页面的代码发给维护人员。"); return; }
      items = r.rows; active = items.length ? 0 : -1;
      render("list", tok);
    }, 350);
  }, true);

  // 输 4~7 位：网站支持按一部分单号查就直接查；不支持就在最近几天生产计划的订单里找
  async function shortSearch(tok, my) {
    const can = await L.testPartial(listUrl, sampleNo());
    if (can === true) return L.byTail(listUrl, tok, sampleNo());
    // 只有真的在从网站读的时候才显示进度（已经读过存在本机的，马上就有结果）
    return L.searchIndex(listUrl, tok, (d, n, reading) => { if (my === seq && reading) render("progress", tok, `正在读取最近 ${n} 天生产计划里的订单（每天第一次要一会儿，之后就快了）… ${d}/${n}`); });
  }
  // 一点进“生产订单号”框就先在后台读好，等你输完基本就能直接出结果
  let warmed = false;
  document.addEventListener("focusin", e => {
    if (warmed || !isNoField(e.target)) return;
    warmed = true;
    L.testPartial(listUrl, sampleNo()).then(can => { if (can !== true) L.ensureIndex(listUrl); }).catch(() => {});
  }, true);

  document.addEventListener("keydown", e => {
    if (!box || e.target !== field) return;
    const n = Math.min(items.length, MAX_SHOW);
    if (e.key === "ArrowDown" && n) { setActive((active + 1) % n); e.preventDefault(); }
    else if (e.key === "ArrowUp" && n) { setActive((active - 1 + n) % n); e.preventDefault(); }
    else if (e.key === "Enter" && e.shiftKey && active >= 0 && n) { downloadRow(active); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === "Enter" && active >= 0 && n) { pick(active); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === "Escape") { close(); e.preventDefault(); }
  }, true);

  document.addEventListener("mousedown", e => { if (box && !box.contains(e.target) && e.target !== field) close(); }, true);
  window.addEventListener("resize", close);
})();
