// A deployment can switch the asset set between the HTML and its module request.
// This file must load independently of the changing module filename.
window.addEventListener("error", ({ target }) => {
  if (!(target instanceof HTMLScriptElement) || target.type !== "module" || !target.src) return;
  const asset = new URL(target.src);
  if (asset.origin !== location.origin || !asset.pathname.startsWith("/assets/")) return;

  function recover() {
    const root = document.getElementById("root");
    if (!root || root.hasChildNodes()) return;
    const retry = document.createElement("button");
    retry.textContent = "重新加载";
    retry.onclick = () => location.reload();
    root.append("页面资源未能加载。", retry);

    try {
      const key = "spontra:entry-retry:" + location.pathname;
      const now = Date.now();
      if (now - Number(sessionStorage.getItem(key)) < 60000) return;
      sessionStorage.setItem(key, String(now));
      setTimeout(() => location.reload(), 1000);
    } catch {
      // Without per-tab storage, only offer the manual retry.
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", recover, { once: true });
  else recover();
}, true);
