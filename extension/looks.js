// 外观：原来的样子，加四套（航显屏、账本、机台面板、轨道）。颜色和排版都在 looks.css，这里管选哪套、记住它，和把组名、件数、计划条画成那一套的样子。
// 放在 <head> 里先运行，窗口一打开就是选好的样子，不会先闪一下原来的。
(() => {
  const LOOKS = [["classic", "原来的样子"], ["board", "航显屏"], ["ledger", "账本"], ["device", "机台面板"], ["tracks", "轨道"]];
  // 2.30.0 以前的：会动的三套和更早的深色三套都换成航显屏；更早的两套浅色在 2.29.0 就回到原来的样子了，不再变
  const OLD = { cockpit: "board", aurora: "board", molten: "board", teal: "board", blue: "board", neon: "board", dune: "classic", mist: "classic" };
  const root = document.documentElement, el = id => document.getElementById(id);
  const known = id => LOOKS.some(l => l[0] === id) ? id : OLD[id] || "classic";      // 不认识的名字当作原来的样子
  let now = "classic";
  function apply(id) {
    now = known(id);
    if (now === "classic") root.removeAttribute("data-look"); else root.setAttribute("data-look", now);
    try { localStorage.setItem("look", now); } catch (_) {}      // 只是为了下次打开不用等；真正的设置在 chrome.storage.local（更新、重启都在）
    for (const input of document.querySelectorAll("#looksPanel input")) input.checked = input.value === now;
    draw();
  }

  // 组的颜色（三个工具同一张表）：写死的组永远是同一个颜色；别的名字按字算，也天天一样。颜色只是帮着认，组名一直写着
  const NAMED = { 一组: "#f2c14e", 二组: "#8fc9f0", 三组: "#7fb2e5", 四组: "#b7d66b", 五组: "#f09bb8", 六组: "#6fcfcf", 七组: "#f2a541", 八组: "#62be9e", 九组: "#98a4f0", 十组: "#d9a8e8", 大组: "#c9a27c", 小组: "#e8d9a0", 红组: "#ec7063", 白组: "#d8d4c8", 黑组: "#a9adb5", 蓝组: "#5fa8f5", 绿组: "#7ccf6f", 黄组: "#f5dc5b" };
  const REST = ["#e58f6a", "#9fd8b8", "#c3b6f2", "#d6c25a", "#7ec4d9", "#f0a8a0", "#a8c7a0", "#d79ac8", "#b5c4e8", "#e3b98f"];
  const color = name => {
    const g = String(name || "").trim(); if (!g || /^其他/.test(g)) return "#c4c4c4";
    const k = Object.keys(NAMED).find(n => g.startsWith(n)); if (k) return NAMED[k];
    let h = 7; for (const c of g) h = (h * 31 + c.codePointAt(0)) >>> 0;
    return REST[h % REST.length];
  };

  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const svg = (w, h, body) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", `0 0 ${w} ${h}`); s.setAttribute("aria-hidden", "true"); for (const [d, fill, move] of body) { const p = document.createElementNS(s.namespaceURI, "path"); p.setAttribute("d", d); p.setAttribute("fill", fill); if (move) p.setAttribute("transform", move); s.append(p); } return s; };
  // 七段数字：七画的底子都画，亮的是白的
  const SEG = { 0: "abcdef", 1: "bc", 2: "abged", 3: "abgcd", 4: "fgbc", 5: "afgcd", 6: "afgedc", 7: "abc", 8: "abcdefg", 9: "abcdfg" };
  const PATH = { a: "M5 1h20l-4 5H9z", b: "M26 2v23l-4-3V7z", c: "M26 29v23l-4-5V32z", d: "M5 53h20l-4-5H9z", e: "M4 29v23l4-5V32z", f: "M4 2v23l4-3V7z", g: "M5 27l4-3h12l4 3-4 3H9z" };
  function digits(text) {
    const body = []; let x = 4;
    for (const c of text) {
      if (c === ",") { body.push(["M0 47h5v5l-3 5h-2z", "#ffffff", `translate(${x - 3} 0)`]); x += 5; continue; }
      for (const k in PATH) body.push([PATH[k], (SEG[c] || "").includes(k) ? "#ffffff" : "#2c2b2a", `translate(${x} 0) skewX(-4)`]);
      x += 34;
    }
    return svg(x, 58, body);
  }
  // 件数后面的「件」单独包起来，组名和编号分开，字都不变
  const unit = span => { const m = span.textContent.match(/^([\d,]+)(\s*件)$/); if (m && !span.childElementCount) span.replaceChildren(m[1], make("span", "u", m[2])); };

  // 勾选、件数变了，或者换了外观，都会来一次。原来的样子：把加上去的全拿掉
  function draw() {
    const watch = document.querySelector("body.watch #groups");
    if (watch) for (const b of watch.children) b.style.setProperty("--g", color(b.dataset.group));
    const bar = document.querySelector("#summary .bar"), groups = el("groups"); if (!bar || !groups) return;
    const on = now !== "classic", date = el("date"), total = el("total"), check = el("pageCheck");
    for (const id of ["lookPips", "lookDeco", "lookCols"]) el(id)?.remove();
    const day = date.textContent.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    date.dataset.day = day && now === "board" ? `${+day[2]}月${+day[3]}日` : date.textContent;
    date.dataset.note = [day && now === "board" && day[1], check.className === "hint" && check.textContent].filter(Boolean).join("，");
    total.textContent = total.textContent; total.dataset.len = String(Math.min(total.textContent.length, 7));
    for (const s of groups.querySelectorAll("[data-group-name],.qty")) if (s.childElementCount) s.textContent = s.textContent;
    if (!on) return;
    for (const g of groups.querySelectorAll(".group")) {
      const key = g.dataset.groupKey, name = g.querySelector("[data-group-name]"), rest = name.textContent.slice(key.length);
      g.style.setProperty("--g", color(key));
      const no = make("span", rest.length > 7 ? "gr long" : "gr", rest); name.replaceChildren(make("span", "gn", key), ...(rest ? [no] : []));
      g.querySelectorAll(".qty").forEach(unit);
    }
    const plans = [...groups.querySelectorAll(".group")].flatMap(g => [...g.querySelectorAll(".file-check:checked")].map(box => ({ g: g.dataset.groupKey, title: box.parentElement.querySelector(".file-title").textContent, qty: Number(box.dataset.qty) || 0 })));
    const sum = plans.reduce((s, p) => s + p.qty, 0);
    if (now === "board") { const cols = make("div"); cols.id = "lookCols"; cols.setAttribute("aria-hidden", "true"); for (const t of ["编号", "文件", "件数"]) cols.append(make("span", "", t)); groups.before(cols); }
    if (now === "device") {
      total.append(digits(total.textContent));
      const pips = make("div"); pips.id = "lookPips"; pips.setAttribute("aria-hidden", "true"); for (let i = 0; i < Math.min(plans.length, 30); i++) pips.append(make("i")); if (plans.length > 10) pips.className = "many"; bar.insertBefore(pips, bar.lastElementChild);
    }
    if (now === "ledger" || now === "tracks") {
      const deco = make("div"); deco.id = "lookDeco"; bar.after(deco);
      const byGroup = [...new Set(plans.map(p => p.g))].map(g => ({ g, qty: plans.filter(p => p.g === g).reduce((s, p) => s + p.qty, 0) }));
      const list = now === "ledger" ? byGroup : plans, tones = ["#134b63", "#86b3c3", "#3f7a92", "#b9d3dc"];
      // 一段有多宽就写多少字，放不下的不写一半：长的写组名、计划和件数，短的只留颜色（指上去有全名）
      const wide = t => [...t].reduce((n, c) => n + (c.codePointAt(0) > 255 ? 13.5 : 8), 0), seen = new Set();
      list.forEach((p, i) => {
        const room = sum ? p.qty / sum * 444 : 0, qty = p.qty.toLocaleString("zh-CN"), b = make("div"); b.style.flexGrow = String(p.qty);
        if (now === "ledger") {
          b.style.setProperty("--c", tones[i % 4]); b.title = `${p.g} ${qty} 件`; b.append(make("i"));
          const text = [`${p.g} ${qty}`, p.g].find(t => wide(t) <= room); if (text) b.append(make("span", "", text));
        } else {
          const code = p.title.split(/[，,（]/)[0], full = `${p.g} ${code}`; b.style.setProperty("--g", color(p.g)); b.title = `${p.g} ${p.title} ${qty} 件`;
          const [text, n] = [...(seen.has(p.g) ? [] : [[full, qty], [full], [p.g, qty], [p.g]]), [code, qty], [code]].find(([t, q]) => wide(t) + (q ? wide(q) + 8 : 0) + 18 <= room) || [];
          if (text?.startsWith(p.g)) seen.add(p.g);
          if (text) b.append(make("b", "", text), ...(n ? [make("span", "", n)] : [])); else b.className = "s";
        }
        deco.append(b);
      });
      if (!sum) deco.className = "none";
    }
  }
  globalThis.lookDraw = draw; globalThis.lookColor = color;

  try { apply(localStorage.getItem("look")); } catch (_) {}
  const store = globalThis.chrome?.storage;
  store?.local.get("look").then(s => { if (known(s.look) !== now) apply(s.look); }).catch(() => {});
  store?.onChanged?.addListener((c, area) => { if (area === "local" && c.look) apply(c.look.newValue); });

  // 面板里的小图：照着各套的排版画个大概
  const r = (x, y, w, h, f) => [`M${x} ${y}h${w}v${h}h-${w}z`, f], rows = (n, f) => Array.from({ length: n }, (_, i) => f(i)).flat();
  const PIC = {
    classic: [r(0, 0, 160, 92, "#f6f9fc"), r(8, 7, 50, 6, "#0d253d"), r(118, 5, 34, 10, "#533afd"), r(8, 21, 144, 17, "#6a4dff"), r(112, 26, 32, 7, "#ffffff"), r(8, 44, 144, 10, "#533afd"), r(8, 60, 144, 26, "#ffffff"), r(14, 65, 40, 4, "#273951"), r(14, 77, 40, 4, "#273951")],
    board: [r(0, 0, 160, 92, "#0e0f11"), r(8, 9, 40, 11, "#f5f6f7"), r(104, 6, 38, 17, "#f5f6f7"), r(8, 29, 144, 11, "#f5f6f7"), r(8, 45, 144, 1.5, "#6a6e75"), ...rows(3, i => [...(i % 2 ? [] : [r(8, 48 + i * 13, 144, 13, "#191b1e")]), r(14, 50.5 + i * 13, 16, 8, "#f5f6f7"), r(35, 51 + i * 13, 16, 7, "#f5f6f7"), r(126, 51 + i * 13, 18, 7, "#f5f6f7")])],
    ledger: [r(0, 0, 160, 92, "#ffffff"), r(8, 7, 34, 13, "#1a1c22"), r(8, 25, 62, 5, "#134b63"), r(72, 25, 80, 5, "#86b3c3"), r(8, 36, 144, 11, "#134b63"), ...rows(3, i => [r(8, 53 + i * 13, 144, .8, "#d5d5db"), r(8, 58 + i * 13, 34, 3, "#62656e"), r(136, 58 + i * 13, 16, 3, "#1a1c22")])],
    device: [r(0, 0, 160, 92, "#cfcdc8"), r(8, 0, 24, 7, "#fcfcfb"), r(34, 0, 24, 7, "#1b1b1b"), r(8, 12, 144, 23, "#1b1b1b"), r(64, 16, 34, 14, "#ffffff"), ...rows(5, i => [r(118 + i * 6, 19, 4, 8, "#ffffff")]), r(8, 39, 144, 12, "#f4581c"), ...rows(3, i => [r(8, 55 + i * 12, 144, 10, "#e6e4e0"), r(14, 58 + i * 12, 30, 4, "#1b1b1b"), r(132, 57 + i * 12, 16, 6, "#fcfcfb")])],
    tracks: [r(0, 0, 160, 92, "#1f1f1f"), r(0, 0, 160, 10, "#383838"), r(4, 14, 152, 20, "#383838"), r(8, 20, 30, 10, "#f2c14e"), r(40, 20, 34, 10, "#f2c14e"), r(76, 20, 76, 10, "#ec7063"), r(4, 38, 152, 10, "#f0f0f0"), r(4, 52, 152, 12, "#f2c14e"), r(4, 65, 152, 12, "#3e3e3e"), r(4, 65, 3, 12, "#7fb2e5"), r(4, 78, 152, 12, "#ec7063")],
  };
  document.addEventListener("DOMContentLoaded", () => {
    draw();
    const chips = document.querySelector("body.watch #groups");      // 盯新计划页：组的按钮是后来才画的
    if (chips) new MutationObserver(draw).observe(chips, { childList: true });
    const panel = el("looksPanel"), button = el("looksBtn");
    if (!panel || !button) return;          // 盯新计划页只跟着变，不放设置
    const add = (parent, tag, cls, text) => { const e = make(tag, cls, text); parent.append(e); return e; };
    const title = add(panel, "div", "looks-title"); add(title, "span", "", "外观");
    const close = add(title, "button", "secondary", "关闭"); close.type = "button";
    close.addEventListener("click", () => { panel.hidden = true; });
    const list = add(panel, "div", "looks"); list.setAttribute("role", "radiogroup"); list.setAttribute("aria-label", "外观");
    for (const [id, name] of LOOKS) {
      const item = add(list, "label", "look"), input = add(item, "input"); input.type = "radio"; input.name = "look"; input.value = id; input.checked = id === now;
      input.addEventListener("change", () => { apply(id); store?.local.set({ look: id }); });
      add(item, "span", "look-pick").append(svg(160, 92, PIC[id])); add(item, "span", "look-name", name);
    }
    button.addEventListener("click", () => { panel.hidden = !panel.hidden; if (!panel.hidden) panel.scrollIntoView({ block: "nearest" }); });
  });
})();
