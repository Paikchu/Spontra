import { createRoot } from "react-dom/client";
import { PortfolioNews } from "./portfolio-news";
import "@/web/shared/styles/globals.css";
import "@/web/shared/styles/spontra-ui.css";

const theme = window.matchMedia("(prefers-color-scheme: dark)");
const syncTheme = () => document.documentElement.classList.toggle("dark", theme.matches);
syncTheme();
theme.addEventListener("change", syncTheme);

createRoot(document.getElementById("root")!).render(
  <main className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 sm:py-12">
    <header className="flex items-center justify-between gap-2">
      <span className="text-lg font-bold tracking-tight">Spontra</span>
      <span className="text-xs text-muted-foreground">北京时间</span>
    </header>
    <PortfolioNews configured standalone />
    <p className="text-sm leading-relaxed text-muted-foreground">
      在 iPhone 上用同一账户登录 Spontra，打开首页的个人助手，即可在「全部简报」查看已核实的持仓动态。
    </p>
  </main>,
);
