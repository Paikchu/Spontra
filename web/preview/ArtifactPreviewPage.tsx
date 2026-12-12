import { useEffect, useState } from "react";
import { messages } from "@/web/shared/i18n/index";
import { ArtifactDocumentFrame } from "./ArtifactFrame";
import { ArtifactLanguage } from "./ArtifactLanguage";

const m = messages({
  preview: "Report preview", loading: "Loading report", unavailable: "Preview link unavailable or expired",
}, {
  preview: "报告预览", loading: "加载报告中", unavailable: "预览链接不可用或已过期",
});

const ACTIVE_TRANSLATION_STATUSES = new Set(["pending", "translating", "checking", "failed"]);

type PreviewTranslation =
  | { locale: "zh-CN"; status: "ready" }
  | { locale: "zh-CN"; status: "pending" | "translating" | "checking" | "failed"; completed: number; total: number };

type PreviewArtifact = {
  id: string;
  title: string;
  hash: string;
  html: string;
  css: string;
  lang: "en" | "zh-CN";
  translation: PreviewTranslation | null;
};

type PreviewState = { status: "loading" } | { status: "ready"; artifact: PreviewArtifact } | { status: "unavailable" };

function parsePreviewResponse(raw: unknown): PreviewArtifact | null {
  if (!raw || typeof raw !== "object") return null;
  const a = (raw as Record<string, unknown>).artifact as Record<string, unknown> | undefined;
  if (
    !a || typeof a !== "object"
    || typeof a.id !== "string" || typeof a.title !== "string" || typeof a.hash !== "string"
    || typeof a.html !== "string" || typeof a.css !== "string"
    || (a.lang !== "en" && a.lang !== "zh-CN")
  ) return null;
  let translation: PreviewTranslation | null = null;
  if (a.translation !== null) {
    if (!a.translation || typeof a.translation !== "object") return null;
    const t = a.translation as Record<string, unknown>;
    if (t.locale !== "zh-CN" || typeof t.status !== "string") return null;
    if (t.status === "ready") {
      translation = { locale: "zh-CN", status: "ready" };
    } else if (
      ACTIVE_TRANSLATION_STATUSES.has(t.status)
      && typeof t.completed === "number" && Number.isFinite(t.completed)
      && typeof t.total === "number" && Number.isFinite(t.total)
    ) {
      translation = {
        locale: "zh-CN",
        status: t.status as "pending" | "translating" | "checking" | "failed",
        completed: t.completed,
        total: t.total,
      };
    } else {
      return null;
    }
  }
  return { id: a.id, title: a.title, hash: a.hash, html: a.html, css: a.css, lang: a.lang, translation };
}

/** A signed article stands on its own: previewing it reads no company modules or conversation state. */
export default function ArtifactPreviewPage() {
  const [token] = useState(() => new URLSearchParams(location.search).get("token"));
  const [state, setState] = useState<PreviewState>(() => (token ? { status: "loading" } : { status: "unavailable" }));

  useEffect(() => {
    document.title = state.status === "ready" ? `${state.artifact.title} · Spontra` : m.preview;
  }, [state]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void fetch(`/api/business/v1/artifact-preview/${encodeURIComponent(token)}`, { signal: controller.signal, cache: "no-store", referrerPolicy: "no-referrer" })
      .then(async response => {
        if (!response.ok) throw new Error("Preview unavailable");
        const artifact = parsePreviewResponse(await response.json());
        if (!artifact) throw new Error("Invalid preview payload");
        if (!controller.signal.aborted) setState({ status: "ready", artifact });
      })
      .catch(() => { if (!controller.signal.aborted) setState({ status: "unavailable" }); });
    return () => controller.abort();
  }, [token]);

  return <main className="article-preview" aria-label={m.preview}>
    <div className="article-preview-document">
      {state.status === "ready" ? <>
        <header className="article-preview-head">
          <h1 lang={state.artifact.lang}>{state.artifact.title}</h1>
          <ArtifactLanguage artifact={state.artifact} />
        </header>
        <ArtifactDocumentFrame artifact={state.artifact} hostTitle={state.artifact.title} />
      </> : <p className="article-preview-message" role={state.status === "loading" ? "status" : "alert"}>
        {state.status === "loading" ? m.loading : m.unavailable}
      </p>}
    </div>
  </main>;
}
