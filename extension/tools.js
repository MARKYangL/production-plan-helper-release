// 「⋯」里的另外两个工具：装或打开蒙泰批量排版工具，打开统计网页。真正去装的是 tools_bg.js 和本地助手
(() => {
  const REPORT_URL = "https://markyangl.github.io/print-meter-report/";
  const $ = id => document.getElementById(id), button = $("layoutTool");
  const say = (text, ok = true) => { $("status").textContent = text; $("status").className = ok ? "" : "warning"; };
  // 装过就写「打开」。先用上次记下的，再叫本地助手看一眼
  const label = version => { button.textContent = version ? "打开排版工具（蒙泰）" : "安装排版工具（蒙泰）"; button.title = version ? `蒙泰批量排版 ${version}` : "点一下就装：自己下载、放好、生成桌面图标、打开"; };
  const refresh = () => chrome.storage.local.get("layoutTool").then(s => label(s.layoutTool)).catch(() => {});
  label(""); refresh();
  chrome.storage.onChanged?.addListener((c, area) => { if (area === "local" && c.layoutTool) label(c.layoutTool.newValue); });
  $("moreBtn").addEventListener("click", () => { chrome.runtime.sendMessage({ type: "layoutToolStatus" }).catch(() => {}); });
  button.addEventListener("click", async () => {
    say(/^打开/.test(button.textContent) ? "正在打开排版工具…" : "正在下载排版工具的安装文件…");
    const r = await chrome.runtime.sendMessage({ type: "openLayoutTool" }).catch(e => ({ ok: false, message: `排版工具没打开：${e.message}` }));
    say(r?.message || "排版工具没打开，再点一次。", !!r?.ok);
  });
  $("reportPage").addEventListener("click", () => { chrome.tabs.create({ url: REPORT_URL }); });
})();
