// 外观：原来的样子，加三套会动的（星舰座舱、极光流体、熔岩黑金）。样子在 looks.css，光和石板在下面的 LookPaint 里算。
// 放在 <head> 里先运行，窗口一打开就是选好的样子，不会先闪一下原来的。
// 三套外观的“光”：算成很小的一张图再放大，又软又省力（老电脑一张不到 1 毫秒）。和「蒙泰批量排版」里 Looks.ps1 是同一套算法，改一边要两边一起改。
const LookPaint = (() => {
  const FLOW = [[53, 240, 180], [54, 200, 255], [142, 134, 255], [231, 123, 230], [255, 159, 184]];
  const { sin, cos, exp, pow, min, max, floor, hypot, imul } = Math;
  const clamp = v => v < 0 ? 0 : v > 1 ? 1 : v, step = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const hash = (x, y, k) => { let h = imul(x, 374761393) + imul(y, 668265263) + imul(k, 1442695041) | 0; h = imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0 & 0xffffff) / 16777216; };
  const c = [0, 0, 0];
  // 极光：下缘亮、往上拉出一道道光的帘子，颜色顺着横向流过去。x：0 到 1；wide：有多少个 1000 像素宽；foot：下缘的高度
  function curtain(x, v, t, end, wide, foot, tall) {
    let r = 0, g = 0, b = 0; const s = x * wide;
    for (let k = 0; k < 3; k++) {
      const d = (foot - .13 * k * tall + tall * (.15 * sin(6.1 * s + t * (.40 + .09 * k) + k * 2.1) + .06 * sin(15 * s - t * .6 + k)) - v) / tall; if (d < -.10) continue;
      const veil = d < 0 ? pow(1 + d / .10, 2) : .42 * exp(-d * 1.5) + .75 * exp(-d * 9), fold = s * 70 + 5 * sin(7 * s + t * .5 + k) + 2.2 * sin(23 * s - t * .8);
      const a = veil * (.60 + .28 * sin(fold) + .16 * sin(fold * 2.7 + k)) * (.25 + .95 * (.5 + .5 * sin(4.1 * s - t * .33 + k * 2.2))) * (k ? .72 : 1);
      const h = clamp(x * .95 + .16 * sin(t * .23 + k) + (d > 0 ? d * .45 : 0)) * 4, i = min(3, floor(h)), m = h - i, p = FLOW[i], q = FLOW[i + 1];
      r += a * (p[0] + (q[0] - p[0]) * m); g += a * (p[1] + (q[1] - p[1]) * m); b += a * (p[2] + (q[2] - p[2]) * m);
    }
    c[0] = 8 + 232 * (1 - exp(-r * end / 190)); c[1] = 10 + 235 * (1 - exp(-g * end / 190)); c[2] = 32 + 218 * (1 - exp(-b * end / 175));
  }
  // quiet(x, v)：0 到 1，写着字的地方光收一收
  const SOFT = {
    aurora: {
      banner(x, v, t, wide, q) { curtain(x, v + .27 * q, t, (1 - step(.70 - .30 * q, 1 - .42 * q, v)) * (1 - .48 * q), wide, .74, 1); },
      sky(x, v, t, wide, q, tall) {                       // 整页：三团光慢慢换位置
        const u = x * wide / tall, w = wide / tall;
        const l = exp(-pow((u - w * (.10 + .16 * sin(t * .19))) * 1.5, 2) - pow((v - .74 - .16 * sin(t * .23)) * 2.1, 2)), r = exp(-pow((u - w * (.94 - .18 * sin(t * .17 + 1))) * 1.4, 2) - pow((v - .46 - .2 * sin(t * .21)) * 1.9, 2)), m = exp(-pow((u - w * (.5 + .3 * sin(t * .13 + 2))) * 1.3, 2) - pow((v - 1.06) * 2.6, 2));
        c[0] = 8 + 2 * l + 58 * r + 18 * m; c[1] = 10 + 52 * l + 11 * r + 18 * m; c[2] = 32 + 45 * l + 55 * r + 70 * m;
      },
    },
    cockpit: {
      banner(x, v, t, wide, q) {
        const end = (1 - step(.70 - .34 * q, 1 - .44 * q, v)) * (1 - .30 * q), core = exp(-pow((x - .70) * 2.6, 2) - pow((v - .30) * 1.6, 2)), left = exp(-pow((x - .05) * 3.4, 2) - pow((v - .1) * 1.5, 2));
        const s = t * .105 % 1.5 - .25, beam = exp(-pow((x - s) * (x < s ? 5 : 26), 2));
        c[0] = 5 + end * (10 * core + 4 * left + 22 * beam); c[1] = 11 + end * (74 * core + 34 * left + 120 * beam); c[2] = 19 + end * (112 * core + 60 * left + 158 * beam);
      },
      sky(x, v, t) {                                      // 整页：一道光从上往下扫，很淡
        const s = t * .07 % 1.5 - .25, beam = exp(-pow((v - s) * (v < s ? 4 : 22), 2)), a = exp(-pow((x - 1) * 1.7, 2) - pow(v * 1.9, 2)), b = exp(-pow(x * 1.9, 2) - pow((v - 1) * 2.2, 2));
        c[0] = 5 + 6 * a + 2 * b + 3 * beam; c[1] = 11 + 38 * a + 24 * b + 20 * beam; c[2] = 19 + 60 * a + 40 * b + 30 * beam;
      },
    },
    molten: {
      heat(u, v, t) { const a = .5 + .5 * sin(2.3 * u + 1.4 * sin(3.1 * v + t * .5) - t * .62), b = .5 + .5 * sin(3.9 * u - 4 * v + t * .85 + 1.1 * sin(1.3 * u - t * .3)); return clamp(.25 + .5 * a * b + .4 * a * a); },
      banner(x, v, t, wide, q, tall) {
        const top = step(.05, .26, v); let h = clamp(this.heat(x * wide / tall, v, t) - .15 * v) * (1 - .60 * step(.55, 1, v)) * (1 - .35 * q * top); const dim = (1 - .62 * q * top) * (1 - .86 * q * step(.36, .56, v));
        c[0] = 11 + dim * (59 + 185 * pow(h, .55)); c[1] = 9 + dim * (3 + 205 * pow(h, 1.35)); c[2] = 8 + dim * 112 * pow(h, 3.2);
      },
      sky(x, v, t, wide, q, tall) {                       // 整页：石板缝里的余火，越往下越亮
        const h = this.heat(x * wide * 7, v * tall * 5, t) * (.30 + .55 * v);
        c[0] = 26 + 130 * pow(h, .8); c[1] = 11 + 52 * pow(h, 1.2); c[2] = 7 + 8 * h;
      },
    },
  };
  function soft(look, kind, w, h, t, wide, tall, quiet) {
    const out = new Uint8ClampedArray(w * h * 4), f = SOFT[look];
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
      const u = (x + .5) / w, v = (y + .5) / h; f[kind](u, v, t, wide, quiet ? quiet(u, v) : 0, tall);
      const n = hash(x, y, 7) - .5; out[i] = c[0] + n; out[i + 1] = c[1] + n; out[i + 2] = c[2] + n; out[i + 3] = 255;
    }
    return out;
  }
  // 黑色石板，中间留着缝，下面的火从缝里透出来。tile：四边接得上，可以平铺（宽高要是 cell 的整数倍）
  function slabs(w, h, cell, open, tile) {
    const d = new Uint8ClampedArray(w * h * 4), nx = tile ? w / cell : 1e6, ny = tile ? h / cell : 1e6, wrap = (n, m) => tile ? (n % m + m) % m : n, P = 2 * Math.PI;
    for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++, k += 4) {
      const px = x / cell + .10 * sin(tile ? y / h * P * 5 : y * .11), py = y / cell + .10 * sin(tile ? x / w * P * 5 : x * .083), cx = floor(px), cy = floor(py);
      let f1 = 9, f2 = 9, ax = 0, ay = 0, bx = 0, by = 0, id = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const gx = wrap(cx + i, nx), gy = wrap(cy + j, ny), qx = cx + i + .12 + .76 * hash(gx, gy, 1) - px, qy = cy + j + .12 + .76 * hash(gx, gy, 2) - py, q = hypot(qx, qy);
        if (q < f1) { f2 = f1; bx = ax; by = ay; f1 = q; ax = qx; ay = qy; id = gx * 31 + gy; } else if (q < f2) { f2 = q; bx = qx; by = qy; }
      }
      const edge = (f2 - f1) * cell * .5, len = max(.001, hypot(ax - bx, ay - by)), sx = (ax - bx) / len, sy = (ay - by) / len;
      const seam = open * (.55 + .9 * hash(id, 3, 4)), rim = exp(-(edge - seam) / 2.6), warm = rim * 34, lit = rim * (sy > 0 ? -10 : 30) * Math.abs(sy) - rim * sx * 8;
      const tone = 20 + 15 * hash(id, 1, 9) + 5 * (hash(x, y, 5) - .5) + 5 * (hash(x >> 1, y >> 1, 6) - .5);
      d[k] = tone + lit + warm; d[k + 1] = tone * .90 + lit * .85 + warm * .30; d[k + 2] = tone * .82 + lit * .7; d[k + 3] = 255 * step(seam * .35, seam * 1.25 + .8, edge);
    }
    return d;
  }
  // 星舰座舱：转着的表盘和一条走着的刻度
  function dial(g, w, h, t, cx, cy, tape) {
    g.clearRect(0, 0, w, h); g.lineCap = "butt";
    for (let i = 0; i < 4; i++) { const r = 34 + i * 24, a = (i % 2 ? -t * .12 : t * .16) + i * .7; g.beginPath(); g.setLineDash(i === 1 ? [1.5, 4] : []); g.lineWidth = i === 1 ? 5 : 1; g.strokeStyle = `rgba(120,220,255,${.26 - i * .045})`; g.arc(cx, cy, r, a, a + 4.4 - i * .5); g.stroke(); }
    g.setLineDash([]); if (!tape) return;
    const run = t * 14, gap = 9, first = floor(run / gap); g.lineWidth = 1;
    for (let i = 0; i * gap < w + gap; i++) { const n = first + i, x = n * gap - run, big = n % 10 === 0, mid = n % 5 === 0, a = (big ? .85 : mid ? .5 : .28) * (.35 + .65 * exp(-pow((x / w - .5) * 3.2, 2))); g.strokeStyle = `rgba(${big ? "127,230,255" : "53,214,255"},${a})`; g.beginPath(); g.moveTo(x, tape); g.lineTo(x, tape + (big ? 9 : mid ? 6 : 3.5)); g.stroke(); }
    g.strokeStyle = "rgba(53,214,255,.45)"; g.beginPath(); g.moveTo(0, tape); g.lineTo(w, tape); g.stroke();
    g.fillStyle = "#ffb648"; g.beginPath(); g.moveTo(w / 2 - 5, tape - 6); g.lineTo(w / 2 + 5, tape - 6); g.lineTo(w / 2, tape + 1); g.fill();
  }
  return { soft, slabs, dial, step };
})();

(() => {
  const LOOKS = [
    ["classic", "原来的样子", "一直用的紫粉色，不动"],
    ["cockpit", "星舰座舱", "深蓝仪表台：切角边框、发光数字、走着的刻度，一道光慢慢扫过去"],
    ["aurora", "极光流体", "夜空里的极光：青、蓝、紫、粉的光帘慢慢飘，玻璃一样的按钮"],
    ["molten", "熔岩黑金", "黑色石板缝里流着熔岩，金色大数字，按下去会沉的金属按钮"],
  ];
  // 2.29.0 以前的五套：深色的换成最接近的，浅色的回到原来的样子（也是浅色）
  const OLD = { teal: "cockpit", blue: "aurora", neon: "aurora", dune: "classic", mist: "classic" };
  const root = document.documentElement;
  const known = id => LOOKS.some(l => l[0] === id) ? id : OLD[id] || "classic";      // 不认识的名字当作原来的样子
  // 选了一套就是要它动：不看电脑的“减少动画”设置（工作电脑常为了快关掉动画），只听「动态」开关（motion 是 "off" 才停）
  let now = "classic", motion = null, showMotion = () => {}, redraw = () => {};
  const moving = () => motion !== "off";
  // localStorage 只是为了下次打开不用等；真正的设置在 chrome.storage.local（更新、重启都在）
  const remember = (key, value) => { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch (_) {} };
  const mark = (name, on) => on ? root.setAttribute(name, "") : root.removeAttribute(name);
  function applyMotion(value) {
    motion = value === "on" || value === "off" ? value : null;
    remember("lookMotion", motion); mark("data-look-still", now !== "classic" && !moving()); showMotion(); redraw();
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

  // ---------- 会动的画面 ----------
  // 每处两张画布：下面一张是很小的软光（放大到铺满），上面一张是清楚的线条或石板。没选外观时不画，也不占电脑
  const START = 14;                                    // 关着「动态」时停在的那一刻
  let clock = START, last = 0, timer = 0, gap = 80, places = [];
  const make = (parent, cls, kind) => {
    if (!parent) return null; const box = document.createElement("div"); box.className = cls; box.setAttribute("aria-hidden", "true");
    const a = document.createElement("canvas"), b = document.createElement("canvas"); a.className = "soft"; b.className = "sharp"; box.append(a, b); parent.prepend(box);
    const pen = c => { try { return c.getContext("2d"); } catch (_) { return null; } };
    return { box, a, b, ga: pen(a), gb: pen(b), kind, key: "" };
  };
  const bottom = (u, v) => LookPaint.step(.40, .66, v);      // 件数栏的字在下面，光到那里收掉
  const put = (c, g, w, h, data) => { if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } g.putImageData(new ImageData(data, w, h), 0, 0); };
  function draw(p) {
    if (!p?.ga || !p.gb) return; const w = p.box.clientWidth, h = p.box.clientHeight; if (!w || !h) return;
    const hero = p.kind === "banner", n = hero ? (now === "molten" ? 9 : 4) : 14, key = `${now} ${w} ${h}`;
    put(p.a, p.ga, Math.max(8, Math.ceil(w / n)), Math.max(8, Math.ceil(h / n)), LookPaint.soft(now, p.kind, Math.max(8, Math.ceil(w / n)), Math.max(8, Math.ceil(h / n)), clock, w / 1000, h / 1000, hero ? bottom : null));
    if (now === "cockpit" && hero) { const k = Math.min(2, globalThis.devicePixelRatio || 1); if (p.b.width !== Math.round(w * k)) p.b.width = Math.round(w * k); if (p.b.height !== Math.round(h * k)) p.b.height = Math.round(h * k); p.gb.setTransform(k, 0, 0, k, 0, 0); p.gb.clearRect(0, 0, w, h); p.gb.save(); p.gb.beginPath(); p.gb.rect(0, 0, w, h * .56 + 10); p.gb.clip(); LookPaint.dial(p.gb, w, h, clock, w * .72, h * .40, h * .56); p.gb.restore(); }      // 表盘只画到刻度那条线，不压着下面的字
    else if (key !== p.key) {
      p.b.style.backgroundImage = "";
      if (now === "molten" && hero) put(p.b, p.gb, w, h, LookPaint.slabs(w, h, 42, 1.9));
      else if (now === "molten") { put(p.b, p.gb, 336, 336, LookPaint.slabs(336, 336, 42, 1.25, true)); p.b.style.backgroundImage = `url(${p.b.toDataURL()})`; p.gb.clearRect(0, 0, 336, 336); }
      else p.gb.clearRect(0, 0, p.b.width, p.b.height);
    }
    p.key = key;
  }
  function frame() { const at = performance.now(); for (const p of places) draw(p); gap = Math.min(400, Math.max(80, (performance.now() - at) * 8)); }      // 一秒 12 格左右；电脑慢就少画几格，不抢力气
  function tick() {
    timer = 0; if (now === "classic" || document.hidden || !moving()) { last = 0; return; }
    const t = performance.now(); if (last) clock += Math.min(.4, (t - last) / 1000); last = t; frame(); timer = setTimeout(tick, gap);
  }
  redraw = () => { clearTimeout(timer); timer = 0; last = 0; if (now === "classic" || !places.length) return; if (!moving()) clock = START; frame(); if (moving() && !document.hidden) timer = setTimeout(tick, gap); };
  document.addEventListener("visibilitychange", () => { mark("data-look-paused", document.hidden); redraw(); }); mark("data-look-paused", document.hidden);
  globalThis.lookAt = t => { clearTimeout(timer); timer = 0; clock = t; frame(); };      // 给测试用：停在第几秒

  document.addEventListener("DOMContentLoaded", () => {
    const add = (parent, tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; parent.append(e); return e; };
    places = [make(document.body, "look-sky", "sky"), make(document.querySelector(".bar"), "look-scene", "banner")].filter(Boolean);
    if (globalThis.ResizeObserver) { const see = new ResizeObserver(() => { if (now !== "classic") frame(); }); for (const p of places) see.observe(p.box); }      // 件数栏统计完才出现，窗口高度也会变
    redraw();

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
      const pick = add(item, "span", "look-pick"); pick.dataset.look = id; add(pick, "b", "", "19");
      add(item, "span", "look-name", name);
    }
    const row = add(panel, "div", "look-motion"), sw = add(row, "button", "secondary", "动态"), tip = add(row, "span");
    sw.type = "button"; sw.id = "lookMotion"; sw.setAttribute("role", "switch"); add(sw, "i");
    showMotion = () => {
      row.hidden = now === "classic"; sw.setAttribute("aria-checked", String(moving()));
      tip.textContent = moving() ? "光会自己慢慢流动" : "画面停着不动";
    };
    showMotion();
    sw.addEventListener("click", () => { const value = moving() ? "off" : "on"; applyMotion(value); store?.local.set({ lookMotion: value }); });
    button.addEventListener("click", () => { panel.hidden = !panel.hidden; if (!panel.hidden) panel.scrollIntoView({ block: "nearest" }); });
  });
})();
