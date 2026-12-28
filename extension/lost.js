// 没下成 / 没整理好 / 没转好的计划：后台（ledger.js）、插件窗口、盯新计划页面共用的文字和红框。
const lostName = e => String(e.title || "").replace(/^【[^】]*】\s*/, "");
const lostDay = e => { const m = String(e.date || "").match(/^\d{4}-(\d{2})-(\d{2})$/); return m ? `${Number(m[1])}.${Number(m[2])} ` : ""; };
const lostNoun = e => ({ psd: "没转成 PSD", unzip: "没整理好", zhuanps: "没整理好" })[e.kind] || "没下成";
const lostList = ledger => Object.values(ledger || {}).filter(e => e.stage === "bad").sort((a, b) => (a.badAt || 0) - (b.badAt || 0));
// 正在自动再试的：不算出错，但要看得到
const lostTrying = ledger => Object.values(ledger || {}).filter(e => e.stage === "psd" && !e.waitPs || e.stage === "retry" && e.reason);      // 等你选 Photoshop 的，另有框写着（ps_pick.js）
// “2 个计划没下成，1 个没转成 PSD”
function lostTitle(list) {
  const counts = new Map();
  for (const e of list) counts.set(lostNoun(e), (counts.get(lostNoun(e)) || 0) + 1);
  return [...counts].map(([noun, n], i) => `${n} 个${i ? "" : "计划"}${noun}`).join("，");
}
const lostText = list => `${lostTitle(list)}：${list.map(e => `${lostName(e)}（${e.reason}）`).join("、")}`;

// ---------- 红框：页面里有 #lost 才会用到 ----------
function renderLost(ledger) {
  const box = document.getElementById("lost"), list = lostList(ledger), trying = lostTrying(ledger);
  box.hidden = !list.length && !trying.length;
  box.classList.toggle("bad", !!list.length);
  const make = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text) el.textContent = text; return el; };
  const parts = [];
  if (list.length) {
    parts.push(make("div", "lost-title", lostTitle(list)));
    const ul = make("ul", "lost-items");
    for (const e of list) {
      const li = document.createElement("li");
      li.append(make("b", "", lostDay(e) + lostName(e)), make("span", "", e.reason));
      ul.append(li);
    }
    parts.push(ul);
    const row = make("div", "lost-btns"), again = make("button", "primary", "再试一次"), drop = make("button", "", "不用管了");
    again.id = "lostAgain"; drop.id = "lostDrop"; again.type = drop.type = "button";
    drop.title = "已经自己处理好了，或者不需要了：从这里去掉，不再提醒";
    const note = make("span", "hint"); note.id = "lostNote";
    const keys = list.map(e => e.key);
    again.addEventListener("click", async () => {
      again.disabled = true;
      const r = await chrome.runtime.sendMessage({ type: "retryPlans", keys }).catch(() => null);
      if (!r?.ok) { again.disabled = false; note.textContent = r?.message || "没有开始，再点一次。"; }
    });
    drop.addEventListener("click", () => {
      if (window.confirm(`这 ${list.length} 个计划不再提醒，也不会再自动下：\n${list.map(lostName).join("\n")}\n\n确定吗？`)) chrome.runtime.sendMessage({ type: "dropPlans", keys }).catch(() => {});
    });
    row.append(again, drop, note); parts.push(row);
  }
  if (trying.length) parts.push(make("div", "hint lost-trying", `正在自动再试：${trying.map(e => `${lostName(e)}（${e.reason}）`).join("、")}`));
  box.replaceChildren(...parts);
}
if (typeof document !== "undefined" && document.getElementById("lost")) {
  chrome.storage.local.get("planLedger").then(s => renderLost(s.planLedger));
  chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.planLedger) renderLost(c.planLedger.newValue); });
}
