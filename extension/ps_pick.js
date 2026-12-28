// 插件窗口里问「转PS 用哪个 Photoshop」的框。等人选时自己出来（ps_pick_bg.js 记的 psPick）；也能从「⋯」里打开来改
(() => {
  const $ = id => document.getElementById(id), box = $("psPick");
  const make = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text) el.textContent = text; return el; };
  const titles = { many: n => `这台电脑有 ${n} 个 Photoshop，转PS 用哪个？`, unsure: () => "转PS 用这个吗？认不准，你看一下", none: () => "没找到 Photoshop，指给我看一下", gone: () => "上次选的 Photoshop 不在了，重新选一个" };
  let opened = null;        // 从菜单打开的：{ path, list, need }
  function render(p) {
    box.hidden = !p;
    if (!p) { box.replaceChildren(); return; }
    const parts = [make("div", "lost-title", titles[p.need]?.(p.list.length) || "转PS 用哪个 Photoshop")];
    if (p.need === "none" && p.text) parts.push(make("div", "hint", p.text.replace(/^没找到 Photoshop。/, "")));
    const note = make("div", "hint"); note.id = "psPickNote";
    note.textContent = `${p.waiting ? `${p.waiting} 张图在等，选好自动接着转。` : ""}选一次就记住，更新插件也不变；以后在「⋯」→「设置和检查」里改。`;
    const buttons = [];
    const pick = async path => {
      for (const b of buttons) b.disabled = true;
      note.textContent = path ? "正在记住…" : "选文件的窗口打开了：找到 Photoshop.exe 选上，或者选桌面上的 Photoshop 图标。";
      const r = await chrome.runtime.sendMessage({ type: "pickPhotoshop", path }).catch(e => ({ ok: false, message: e.message }));
      for (const b of buttons) b.disabled = false;
      if (r?.ok) { opened = null; await show(); $("status").textContent = r.message; $("status").className = ""; } else note.textContent = r?.message || "没记住，再点一次。";
    };
    const list = make("div", "ps-list");
    for (const x of p.list) {
      const b = make("button", x.path === p.path ? "ps-item now" : "ps-item"); b.type = "button"; b.dataset.path = x.path; b.title = x.path;
      b.append(make("b", "", x.name), make("span", "", [x.path === p.path ? "现在用这个" : "", x.running ? "正开着" : ""].filter(Boolean).join("，")), make("small", "", x.folder));
      b.addEventListener("click", () => pick(x.path));
      buttons.push(b); list.append(b);
    }
    if (p.list.length) parts.push(list);
    const row = make("div", "lost-btns"), other = make("button", p.list.length ? "" : "primary", p.list.length ? "都不是，自己找" : "选 Photoshop.exe");
    other.type = "button"; other.id = "psBrowse"; other.addEventListener("click", () => pick("")); buttons.push(other); row.append(other);
    if (opened) { const close = make("button", "", "关闭"); close.type = "button"; close.id = "psClose"; close.addEventListener("click", () => { opened = null; show(); }); row.append(close); }
    parts.push(row, note);
    box.replaceChildren(...parts);
  }
  const show = async () => render(opened || (await chrome.storage.local.get("psPick")).psPick || null);
  show();
  chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.psPick) { opened = null; show(); } });
  $("psWhich").addEventListener("click", async () => {
    $("status").textContent = "正在找这台电脑上的 Photoshop…"; $("status").className = "";
    const r = await chrome.runtime.sendMessage({ type: "listPhotoshop" }).catch(e => ({ ok: false, message: e.message }));
    $("status").textContent = r?.ok ? `找到 ${r.list.length} 个 Photoshop。` : r?.message || "没列出来，再点一次。"; $("status").className = r?.ok ? "" : "warning";
    if (r?.ok) { opened = r; show(); }
  });
})();
