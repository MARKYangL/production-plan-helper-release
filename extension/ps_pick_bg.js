// 转PS 用哪个 Photoshop（后台这一半，窗口里的框在 ps_pick.js）。
// 找和记都在本地助手（local_helper/find_photoshop.ps1），记在这台电脑上，更新插件不会丢。
// psPick：等人选的时候放在 storage 里 { need, text, list:[{path,name,folder,running}], waiting }，选好就删掉。
const PS_PICK_KEY = "psPick";
const readPsPick = async () => (await chrome.storage.local.get(PS_PICK_KEY))[PS_PICK_KEY] || null;

// 整理转PS 的结果里说要人选：记下来，右下角通知一声，不在这里等
async function notePsNeed(ask, quiet = false) {
  if (!ask?.need) { if (await readPsPick()) await clearPsPick(); return false; }
  const list = (Array.isArray(ask.list) ? ask.list : ask.list ? [ask.list] : []).filter(x => x?.path);
  await chrome.storage.local.set({ [PS_PICK_KEY]: { need: ask.need, text: ask.text || "", list, waiting: ask.waiting || 0, at: Date.now() } });
  if (!quiet) chrome.notifications.create(PS_PICK_KEY, { type: "basic", iconUrl: "icon128.png", title: ask.need === "none" ? "没找到 Photoshop，要你指一下" : "转PS 用哪个 Photoshop？要你选一次", message: `打开插件选一下，选好就记住。${ask.waiting ? `${ask.waiting} 张图在等，选好自动接着转。` : ""}`, requireInteraction: true, priority: 2 }).catch(() => {});
  return true;
}
async function clearPsPick() {
  await chrome.storage.local.remove(PS_PICK_KEY);
  chrome.notifications.clear(PS_PICK_KEY).catch(() => {});
}
chrome.notifications.onClicked.addListener(id => { if (id === PS_PICK_KEY) chrome.action.openPopup?.().catch(() => {}); });

// 选好了：记住，等着的图接着转
async function pickPhotoshop(path) {
  const r = await askUpdater(path ? { type: "ps-set", path } : { type: "ps-browse" }, path ? 30000 : 15 * 60000);
  if (r.status === "cancel") return { ok: true, message: "没有选，还是老样子。" };
  if (r.status !== "saved") return { ok: false, message: r.text || "没记住，再选一次。" };
  await clearPsPick();
  const again = await withLedger(all => {
    const keys = [];
    for (const e of Object.values(all)) if (e.waitPs) { delete e.waitPs; if (e.stage === "psd") { Object.assign(e, { reason: "选好了 Photoshop，正在转", nextAt: Date.now() + 600000, at: Date.now() }); keys.push(e.key); } }
    return keys;
  });
  const run = runZhuanPS("", false, { again });
  return { ok: true, message: `${r.text}${run.ok ? "" : `\n${run.message}`}` };
}
// 菜单里点「转PS 用哪个 Photoshop」：列出来，没什么要问的也给看
async function listPhotoshop() {
  const r = await askUpdater({ type: "ps-list" }, 60000);
  if (r.status !== "list") return { ok: false, message: r.text || "没列出来，再点一次。" };
  return { ok: true, need: r.need, text: r.text, path: r.path, list: (Array.isArray(r.list) ? r.list : r.list ? [r.list] : []).filter(x => x?.path) };
}
let psPicking = null;       // 选文件的窗口开着时，不开第二个
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const fail = e => sendResponse({ ok: false, message: e.message });
  if (message?.type === "listPhotoshop") { listPhotoshop().then(sendResponse, fail); return true; }
  if (message?.type !== "pickPhotoshop") return false;
  if (psPicking) { sendResponse({ ok: false, message: "选文件的窗口已经开着，看看是不是在别的窗口后面。" }); return false; }
  psPicking = pickPhotoshop(message.path).finally(() => { psPicking = null; });
  psPicking.then(sendResponse, fail);
  return true;
});
