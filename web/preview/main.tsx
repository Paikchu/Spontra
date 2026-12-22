import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { messages } from "@/web/shared/i18n/index";
import ArtifactPreviewPage from "./ArtifactPreviewPage";
import "./article-preview.css";

const m = messages({ notFound: "Not found" }, { notFound: "页面不存在" });

const isPreview = typeof location !== "undefined" && (location.pathname === "/article-preview" || location.pathname === "/article-preview/");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isPreview ? (
      <ArtifactPreviewPage />
    ) : (
      <main className="article-preview">
        <p className="article-preview-message" role="alert">{m.notFound}</p>
      </main>
    )}
  </StrictMode>,
);
