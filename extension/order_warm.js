// 开着公司网页（哪一页都行）时，提前把最近几天计划里的订单读好存在电脑上，等你去“生产订单号”框里找单时马上就有。
// 只在两个星期内用过“输尾号找单”的电脑上读；一次只发一个请求；没人动网页时不读，免得一直占着登录。先加载 order_lookup.js。
(() => {
  const L = HyOrderLookup, path = location.pathname;
  if (window !== window.top || /login/i.test(path) || /\/(orders\/orders|manufacture\/orders|orders\/produce)(\/|$)/i.test(path)) return;   // 订单列表页面自己会读
  const RECENT = 14 * 86400e3, entry = path.match(/^(.*?\.php)/)?.[1] || "";
  let ready = null;
  // 照上次在订单列表里记下的请求来读
  const prepare = () => ready ||= (async () => {
    const k = (await L.allKnown()).filter(x => Date.now() - (x.used || 0) < RECENT && x.url.startsWith(entry + "/")).sort((a, b) => b.used - a.used)[0];
    const old = k ? "" : L.usedBefore();                 // 刚从旧版更新过来：还没记下请求，先用普通的写法
    if (!k && !old.startsWith(entry + "/")) { ready = null; return null; }
    if (k) L.useSaved(k);
    L.onlyRead();
    const url = k ? k.url : old;
    await L.recall(url);
    if (!k) L.remember(url, { used: Date.now() });
    return url;
  })();
  const go = async () => { if (document.visibilityState !== "hidden") { const url = await prepare(); if (url) await L.background(url); } };
  setTimeout(() => go().catch(() => {}), 4000);          // 先让网页自己打开完
  let last = Date.now();
  const again = () => { if (Date.now() - last > 60e3) { last = Date.now(); go().catch(() => {}); } };
  for (const t of ["pointerdown", "keydown", "visibilitychange"]) document.addEventListener(t, again, { capture: true, passive: true });
})();
