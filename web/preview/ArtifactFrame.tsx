import { useEffect, useRef, useState } from "react";
import type { ArtifactFrameMessage, PublishedArtifact } from "@/src/foundation/publishing/artifact-contract";
import { ArtifactLanguage } from "./ArtifactLanguage";

const isDark = () => !document.documentElement.classList.contains("light");

/**
 * An analysis report, drawn in the `/artifact-frame` sandbox: an opaque origin with
 * no network, where only the site's component script runs. The page hands it the report and the theme, sizes the
 * frame to the height it reports, and opens the links it forwards. `data-rendered` tells the visual review the report
 * has drawn.
 */
export function ArtifactFrame({ artifact, showLanguage = true, hostTitle }: { artifact: Pick<PublishedArtifact, "id" | "hash" | "lang" | "translation" | "title" | "html" | "css" | "dataProvenance">; showLanguage?: boolean; hostTitle?: string }) {
  return <>
    {showLanguage && <ArtifactLanguage artifact={artifact} row />}
    <ArtifactDocumentFrame artifact={artifact} hostTitle={hostTitle} />
  </>;
}

export function ArtifactDocumentFrame({ artifact, hostTitle, filing, onClose }: {
  artifact: Pick<PublishedArtifact, "title" | "html" | "css" | "lang" | "hash" | "dataProvenance">;
  hostTitle?: string;
  filing?: Extract<ArtifactFrameMessage, { type: "artifact:render" }>["filing"];
  onClose?: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [initialDark] = useState(isDark);
  const provenanceCount = artifact.dataProvenance ? Object.keys(artifact.dataProvenance).length : 0;
  const renderKey = `${artifact.hash}:${artifact.lang}:${hostTitle ?? ""}:${provenanceCount}`;
  const [ready, setReady] = useState(false), [renderedKey, setRenderedKey] = useState<string | null>(null), [height, setHeight] = useState(480);
  const onCloseRef = useRef(onClose);
  const renderKeyRef = useRef(renderKey);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const post = (message: ArtifactFrameMessage) => frame.current?.contentWindow?.postMessage(message, "*");
  useEffect(() => {
    const listener = (event: MessageEvent<ArtifactFrameMessage>) => {
      if (!frame.current || event.source !== frame.current.contentWindow || !event.data || typeof event.data !== "object") return;
      const m = event.data;
      if (m.type === "artifact:ready") setReady(true);
      else if (m.type === "artifact:rendered") { setHeight(m.height); setRenderedKey(renderKeyRef.current); }
      else if (m.type === "artifact:size") setHeight(m.height);
      else if (m.type === "artifact:link" && /^https:\/\//.test(m.href)) window.open(m.href, "_blank", "noopener,noreferrer");
      else if (m.type === "artifact:close") onCloseRef.current?.();
    };
    addEventListener("message", listener);
    return () => removeEventListener("message", listener);
  }, []);
  const byline = filing?.byline ?? "";
  const closeLabel = filing?.close ?? "";
  const notice = filing?.notice ?? "";
  useEffect(() => {
    if (!ready) return;
    renderKeyRef.current = renderKey;
    post({
      type: "artifact:render",
      html: artifact.html,
      css: artifact.css,
      dark: isDark(),
      lang: artifact.lang,
      hostTitle,
      filing: byline || closeLabel ? { byline, close: closeLabel, ...(notice ? { notice } : {}) } : undefined,
      ...(artifact.dataProvenance ? { provenance: artifact.dataProvenance } : {}),
    });
  }, [ready, renderKey, artifact.html, artifact.css, artifact.lang, artifact.dataProvenance, hostTitle, byline, closeLabel, notice]);
  useEffect(() => {
    const observer = new MutationObserver(() => post({ type: "artifact:theme", dark: isDark() }));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return <iframe ref={frame} className="artifact-frame" src={`/artifact-frame?theme=${initialDark ? "dark" : "light"}`} sandbox="allow-scripts" title={artifact.title}
    data-artifact-frame="" data-artifact-hash={artifact.hash} data-rendered={renderedKey === renderKey ? "" : undefined} style={{ height }}
    onLoad={() => { if (!ready) post({ type: "artifact:ping" }); }} />;
}
