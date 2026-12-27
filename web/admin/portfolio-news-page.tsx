/// <reference types="vite/client" />
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Moon, Sun } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import spontraIcon from "./spontra-icon.png";
import { PortfolioNews } from "./portfolio-news";
import { readPreference, savePreference, THEME_KEY } from "./preferences";
import "@/web/shared/styles/globals.css";
import "@/web/shared/styles/spontra-ui.css";
import "./report-admin.css";

function initialDark(): boolean {
  const saved = readPreference(THEME_KEY);
  if (saved === "light") return false;
  if (saved === "dark") return true;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

document.documentElement.classList.toggle("dark", initialDark());

function PortfolioNewsStandalone() {
  const [dark, setDark] = useState(initialDark);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (readPreference(THEME_KEY)) return;
      document.documentElement.classList.toggle("dark", media.matches);
      setDark(media.matches);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    document.documentElement.classList.toggle("light", !next);
    savePreference(THEME_KEY, next ? "dark" : "light");
  }

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[calc(2rem+env(safe-area-inset-bottom))] sm:py-12">
      <header className="flex items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-2.5">
          <img src={spontraIcon} width="26" height="26" alt="" className="size-6.5 shrink-0 rounded-[6px]" />
          <span className="text-[17px] font-bold tracking-[-0.025em] text-foreground">Spontra</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">北京时间</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={dark ? "切换浅色外观" : "切换深色外观"}
            onClick={toggleTheme}
          >
            {dark ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
          </Button>
        </div>
      </header>
      <PortfolioNews configured standalone />
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        在 iPhone 上用同一账户登录 Spontra，打开个人助手的「全部简报」查看与持仓相关的分析。待官方确认的报道会单独标明。
      </p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<PortfolioNewsStandalone />);
