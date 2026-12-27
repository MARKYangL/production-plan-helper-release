// 关网页前提醒：还有计划没点“继续打印”。在公司后台的最外层页面运行。
// 1. 点后台里标签页的 ×（比如“生产计划”）：弹出确认框，列出没点的计划，可以取消。
// 2. 关浏览器标签页 / 刷新：浏览器只允许显示它自己的“离开此网站？”，同时弹一条系统通知列出没点的计划。
(() => {
  if (window.__planLeaveGuard) return;
  window.__planLeaveGuard = true;
  // 插件更新后，网页里会留着上一份提醒（和插件断开了，但还在拦着关网页）。请它让位：它听到就把自己撤掉。
  // 2.19.1 以前的不会让位：那就让它接着管「关网页时问一句」，这里只管要和插件说话的事（partial），免得问两遍。
  // 它在不在，用它自己的「下载稿件」回话试出来：断开了的一听到就会答「请刷新」。
  const handed = !document.dispatchEvent(new CustomEvent("hy-guard-handover", { cancelable: true }));
  let partial = false;
  if (window.__planLeaveTakeover && !handed) {
    const heard = e => { if (e.data?.__hyExt === "orderDownloadResult" && e.data.reqId === "hy-probe") partial = true; };
    window.addEventListener("message", heard);
    window.postMessage({ __hyExt: "orderDownload", reqId: "hy-probe" }, location.origin);
    setTimeout(() => window.removeEventListener("message", heard), 2000);
  }
  const off = new AbortController(), signal = off.signal;
  document.addEventListener("hy-guard-handover", e => { if (partial) return; e.preventDefault(); off.abort(); }, { signal });
  let enabled = true;
  try {
    chrome.storage.local.get("leaveReminder").then(r => { enabled = r.leaveReminder !== false; }).catch(() => {});
    chrome.storage.onChanged.addListener(c => { if (c.leaveReminder) enabled = c.leaveReminder.newValue !== false; if (c.groupWatch) askWatched(); });
  } catch (_) {}
  // 这个标签页是不是正在被“盯新计划”盯着（关掉它，盯新计划就停了）
  let watchedHere = false;
  function askWatched() {
    try { chrome.runtime.sendMessage({ type: "isWatchedTab" }).then(r => { watchedHere = !!r?.watched; }).catch(() => { watchedHere = false; }); } catch (_) { watchedHere = false; }
  }
  askWatched();

  // 订单列表里点“下载稿件”：订单列表页面里的脚本够不着插件，由这里转交给插件后台
  window.addEventListener("message", e => {
    const d = e.data;
    if (e.origin === location.origin && d?.__hyExt === "orderPrepare") { try { chrome.runtime.sendMessage({ type: "prepareOrderManuscript", no: d.no, id: d.id }).catch(() => {}); } catch (_) {} return; }
    if (e.origin !== location.origin || !d || d.__hyExt !== "orderDownload" || d.reqId === "hy-probe") return;
    const reply = r => { try { e.source.postMessage({ __hyExt: "orderDownloadResult", v: 2, reqId: d.reqId, ...r }, e.origin); } catch (_) {} };
    const stale = { ok: false, message: "插件刚更新过，请把这个页面刷新一次（F5）后再试。" };
    try { chrome.runtime.sendMessage({ type: "downloadOrderManuscript", no: d.no, id: d.id }).then(r => reply(r || stale)).catch(() => reply(stale)); }
    catch (_) { reply(stale); }
  }, { signal });

  const shown = (el, card) => {
    for (let e = el; e && e !== card.parentElement; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === "none" || s.visibility === "hidden") return false;
    }
    return true;
  };
  const label = el => (el.innerText || el.value || el.textContent || "").replace(/\s+/g, "");
  const unprintedIn = doc => {
    const out = [];
    for (const card of doc.querySelectorAll(".plan-item")) {
      const ctl = [...card.querySelectorAll("button,a,[role=button],[onclick],input[type=button],.btn,[class*=btn],span,div")]
        .filter(el => ["继续打印", "重新打印"].includes(label(el)) && shown(el, card)).at(-1);
      if (!ctl || label(ctl) !== "继续打印") continue;
      const title = (card.querySelector(".title-left")?.textContent || "未命名计划").replace(/\s+/g, " ").trim();
      out.push({ id: card.getAttribute("data-plan_id") || title, title: title.replace(/^【[^】]*】\s*/, "") });
    }
    return out;
  };
  const docsUnder = root => {
    const docs = [root];
    for (const f of root.querySelectorAll("iframe,frame")) {
      try { if (f.contentDocument) docs.push(...docsUnder(f.contentDocument)); } catch (_) {}
    }
    return docs;
  };
  const collect = (root, rootDoc) => {
    const seen = new Map();
    const docs = rootDoc ? docsUnder(rootDoc) : [];
    if (root) for (const f of root.querySelectorAll("iframe")) { try { if (f.contentDocument) docs.push(...docsUnder(f.contentDocument)); } catch (_) {} }
    for (const d of docs) for (const p of unprintedIn(d)) if (!seen.has(p.id)) seen.set(p.id, p);
    return [...seen.values()];
  };
  const listText = plans => plans.slice(0, 12).map(p => "· " + p.title).join("\n") + (plans.length > 12 ? `\n……等 ${plans.length} 个` : "");
  window.__planLeaveCollect = () => collect(null, document);

  // 后台里的标签页 ×：先于网页自己的关闭处理运行，取消时拦下
  window.addEventListener("click", event => {
    if (partial || !enabled && !watchedHere) return;
    const x = event.target.closest?.(".nav-addtabs .close-tab");
    if (!x) return;
    const li = x.closest("li[id^=tab_]");
    const pane = li && document.getElementById("con_" + li.id.slice(4));
    if (!pane) return;
    const plans = enabled ? collect(pane, null) : [];
    // 正在盯新计划，而且关的正是有计划列表的那个标签
    let hasList = false;
    if (watchedHere) for (const f of pane.querySelectorAll("iframe")) { try { if (docsUnder(f.contentDocument).some(d => d.querySelector(".plan-item, #common_search") && /produceplans/i.test(d.location.pathname))) hasList = true; } catch (_) {} }
    if (!plans.length && !hasList) return;
    const parts = [];
    if (hasList) parts.push("正在盯新计划：关掉这个标签，插件就读不到计划列表了（重新打开并搜索同一天后会自动继续）。");
    if (plans.length) parts.push(`这个页面还有 ${plans.length} 个计划没点“继续打印”：\n${listText(plans)}`);
    if (window.confirm(`${parts.join("\n\n")}\n\n确定要关掉吗？（点“取消”留下）`)) return;
    event.preventDefault(); event.stopImmediatePropagation();
  }, { capture: true, signal });

  // 关浏览器标签页、刷新
  window.addEventListener("beforeunload", event => {
    const plans = enabled ? collect(null, document) : [];
    if (!plans.length && !watchedHere) return;
    try {
      if (watchedHere) chrome.runtime.sendMessage({ type: "leaveWatched" });
      if (plans.length) chrome.runtime.sendMessage({ type: "leaveUnprinted", plans });
    } catch (_) {}
    if (partial) return;
    event.preventDefault(); event.returnValue = "";
  }, { signal });
})();
