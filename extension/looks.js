// 外观：几套电影感渐变色，会自己慢慢流动（颜色和动法都在 looks.css）。放在 <head> 里先运行，窗口一打开就是选好的颜色，不会先闪一下原来的样子。
(() => {
  const LOOKS = [
    ["classic", "原来的样子", "一直用的紫粉色，不动"],
    ["teal", "青橙大片", "青蓝暗部，橙色高光；太阳沿着地平线来回走"],
    ["neon", "霓虹雨夜", "洋红、紫、电光蓝；两束灯迎面交错"],
    ["blue", "蓝调时刻", "日落后的深蓝；粉色余晖慢慢漫上来又退下去"],
    ["dune", "落日沙海", "浅色，杏色、赭红和一点梅紫；落日一沉一升"],
    ["mist", "晨雾胶片", "浅色，雾蓝、米白和淡桃色；一层层雾飘过去"],
  ];
  const root = document.documentElement;
  // 不认识的名字（比如换回旧版、以后去掉了某一套）当作原来的样子
  const known = id => LOOKS.some(l => l[0] === id) ? id : "classic";
  // 选了一套就是要它动：不看电脑的“减少动画”设置（工作电脑常为了快关掉动画），只听「动态」开关（motion 是 "off" 才停）
  let now = "classic", motion = null, showMotion = () => {};
  const moving = () => motion !== "off";
  // localStorage 只是为了下次打开不用等；真正的设置在 chrome.storage.local（更新、重启都在）
  const remember = (key, value) => { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch (_) {} };
  const mark = (name, on) => on ? root.setAttribute(name, "") : root.removeAttribute(name);
  function applyMotion(value) {
    motion = value === "on" || value === "off" ? value : null;
    remember("lookMotion", motion); mark("data-look-still", now !== "classic" && !moving()); showMotion();
  }
  function apply(id) {
    now = known(id);
    if (now === "classic") root.removeAttribute("data-look"); else root.setAttribute("data-look", now);
    remember("look", now);
    for (const input of document.querySelectorAll("#looksPanel input")) input.checked = input.value === now;
    applyMotion(motion);
  }
  try { motion = localStorage.getItem("lookMotion"); apply(localStorage.getItem("look")); } catch (_) {}
  const store = globalThis.chrome?.storage;
  store?.local.get(["look", "lookMotion"]).then(s => { motion = s.lookMotion; apply(s.look); }).catch(() => {});
  store?.onChanged?.addListener((c, area) => { if (area !== "local") return; if (c.lookMotion) applyMotion(c.lookMotion.newValue); if (c.look) apply(c.look.newValue); });
  // 窗口看不见的时候不动，不白费电脑
  const seen = () => mark("data-look-paused", document.hidden);
  document.addEventListener("visibilitychange", seen); seen();

  document.addEventListener("DOMContentLoaded", () => {
    const add = (parent, tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; parent.append(e); return e; };
    // 会动的光：整页背景 3 团，件数栏 5 团（有的只用 4 团）
    const lights = (parent, cls, n) => { if (!parent) return; const box = document.createElement("div"); box.className = cls; box.setAttribute("aria-hidden", "true"); while (n--) add(box, "i"); parent.prepend(box); };
    lights(document.body, "look-sky", 3); lights(document.querySelector(".bar"), "look-scene", 5);

    const panel = document.getElementById("looksPanel"), button = document.getElementById("looksBtn");
    if (!panel || !button) return;          // 盯新计划页只跟着变，不放设置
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
    const row = add(panel, "div", "look-motion"), sw = add(row, "button", "secondary", "动态"), tip = add(row, "span");
    sw.type = "button"; sw.id = "lookMotion"; sw.setAttribute("role", "switch"); add(sw, "i");
    showMotion = () => {
      row.hidden = now === "classic"; sw.setAttribute("aria-checked", String(moving()));
      tip.textContent = moving() ? "颜色会自己慢慢流动" : "颜色停着不动";
    };
    showMotion();
    sw.addEventListener("click", () => { const value = moving() ? "off" : "on"; applyMotion(value); store?.local.set({ lookMotion: value }); });
    button.addEventListener("click", () => { panel.hidden = !panel.hidden; if (!panel.hidden) panel.scrollIntoView({ block: "nearest" }); });
  });
})();
