// 外观：几套电影感渐变色（颜色都在 looks.css）。放在 <head> 里先运行，窗口一打开就是选好的颜色，不会先闪一下原来的样子。
(() => {
  const LOOKS = [
    ["classic", "原来的样子", "一直用的紫粉色"],
    ["teal", "青橙大片", "青蓝暗部，橙色高光"],
    ["neon", "霓虹雨夜", "洋红、紫、电光蓝"],
    ["blue", "蓝调时刻", "日落后的深蓝，地平线一抹粉"],
    ["dune", "落日沙海", "浅色，杏色、赭红和一点梅紫"],
    ["mist", "晨雾胶片", "浅色，雾蓝、米白和淡桃色"],
  ];
  const root = document.documentElement;
  // 不认识的名字（比如换回旧版、以后去掉了某一套）当作原来的样子
  const known = id => LOOKS.some(l => l[0] === id) ? id : "classic";
  let now = "classic";
  function apply(id) {
    now = known(id);
    if (now === "classic") root.removeAttribute("data-look"); else root.setAttribute("data-look", now);
    // localStorage 只是为了下次打开不用等；真正的设置在 chrome.storage.local（更新、重启都在）
    try { localStorage.setItem("look", now); } catch (_) {}
    for (const input of document.querySelectorAll("#looksPanel input")) input.checked = input.value === now;
  }
  try { apply(localStorage.getItem("look")); } catch (_) {}
  const store = globalThis.chrome?.storage;
  store?.local.get("look").then(s => apply(s.look)).catch(() => {});
  store?.onChanged?.addListener((c, area) => { if (area === "local" && c.look) apply(c.look.newValue); });

  document.addEventListener("DOMContentLoaded", () => {
    const panel = document.getElementById("looksPanel"), button = document.getElementById("looksBtn");
    if (!panel || !button) return;          // 盯新计划页只跟着变，不放设置
    const add = (parent, tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; parent.append(e); return e; };
    const title = add(panel, "div", "looks-title"); add(title, "span", "", "外观");
    const close = add(title, "button", "secondary", "关闭"); close.type = "button";
    close.addEventListener("click", () => { panel.hidden = true; });
    const list = add(panel, "div", "looks"); list.setAttribute("role", "radiogroup"); list.setAttribute("aria-label", "外观");
    for (const [id, name, note] of LOOKS) {
      const item = add(list, "label", "look"); item.title = note;
      const input = add(item, "input"); input.type = "radio"; input.name = "look"; input.value = id; input.checked = id === now;
      input.addEventListener("change", () => { apply(id); store?.local.set({ look: id }); });
      add(item, "span", "look-pick").dataset.look = id;
      add(item, "span", "look-name", name);
    }
    button.addEventListener("click", () => { panel.hidden = !panel.hidden; if (!panel.hidden) panel.scrollIntoView({ block: "nearest" }); });
  });
})();
