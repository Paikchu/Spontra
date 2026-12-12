import { lazy, memo, Suspense, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, TextalignLeft as WrapText } from "reicon-react";
import { ExportTools } from "./filing-export";

const FilingMarkdown = lazy(async () => ({ default: (await import("./filing-markdown")).FilingMarkdown }));

export function indexMarkdown(text: string) {
  const lines = text.split("\n");
  const anchors = new Map<string, number>();
  const outline: { id: string; title: string; section: boolean; count: number }[] = [];
  const starts = [0];
  let size = 0;
  for (const [line, value] of lines.entries()) {
    const match = /^<a id="([^"]+)"><\/a>$/.exec(value);
    const heading = match ? lines[line + 1] : value;
    const title = heading?.match(/^#{2,3} (.+)/)?.[1];
    if (match || (value.startsWith("## ") && !lines[line - 1]?.startsWith("<a id="))) {
      const id = match?.[1] ?? "line-" + line;
      anchors.set(id, line);
      const previous = outline.at(-1);
      if (title && !/^[-_ ]+$/.test(title)) {
        if (previous?.title === title && !previous.section && heading?.startsWith("### ")) previous.count++;
        else outline.push({ id, title, section: !!heading?.startsWith("## "), count: 1 });
      }
      // Keep tables and their source metadata on the same page.
      if (size >= 100_000) {
        starts.push(line);
        size = 0;
      }
    }
    size += value.length + 1;
  }
  return { text, lines, anchors, outline, starts };
}

type Index = ReturnType<typeof indexMarkdown>;
type Props = {
  index: Index;
  anchor?: string;
  location: { anchor?: string };
  onSection: (id: string) => void;
  openBlock: (id: string) => void;
  openText: (id: string) => void;
};

const SourceLines = memo(function SourceLines({ lines, start, end, selected }: {
  lines: string[]; start: number; end: number; selected: number;
}) {
  return lines.slice(start, end).map((value, i) => {
    const meta = /^(Source |Table ID |<a id=)/.test(value);
    return <div key={i} data-line={start + i} className={meta ? "l1-meta" : value.startsWith("#") ? "l1-heading" : ""} data-selected={start + i === selected}>
      <span>{start + i + 1}</span>
      <span>{meta ? value.split(/(\b[bd][0-9a-f]{24,}(?:-header)?\b)/g).map((part, j) =>
        j % 2 && (part.startsWith("b") || part.endsWith("-header")) ? <button key={j} data-block={part}>{part}</button> : part) : value}</span>
    </div>;
  });
});

export function MarkdownInspector({ index, anchor, location, openBlock, openText, onSection }: Props) {
  const { text, lines, anchors, starts, outline } = index;
  const [preview, setPreview] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [search, setSearch] = useState("");
  const term = useDeferredValue(search.trim().toLowerCase());
  const matches = useMemo(() => {
    const hits: number[] = [];
    if (term) lines.forEach((value, i) => { if (value.toLowerCase().includes(term)) hits.push(i); });
    return hits;
  }, [term, lines]);
  const [hit, setHit] = useState(0);
  const [cursor, setCursor] = useState({ location, line: anchors.get(anchor ?? "") ?? 0 });
  const line = cursor.location !== location ? anchors.get(anchor ?? "") ?? 0
    : matches[hit] ?? cursor.line;
  if (cursor.location !== location) {
    setCursor({ location, line });
    setSearch("");
    setHit(0);
  }
  const page = starts.findLastIndex(start => start <= line);
  const start = starts[page] ?? 0;
  const end = starts[page + 1] ?? lines.length;
  const content = useRef<HTMLDivElement>(null);
  const section = outline.findLast(item => item.section && anchors.get(item.id)! <= line);
  useEffect(() => {
    const pane = content.current;
    if (!pane) return;
    function update() {
      if (!pane?.clientHeight) return;
      const y = pane.getBoundingClientRect().top + 14;
      const items = pane.querySelectorAll<HTMLElement>(preview ? "[id^=filing-heading-]" : "[data-line]");
      let lo = 0, hi = items.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (items[mid]!.getBoundingClientRect().top <= y) lo = mid + 1;
        else hi = mid;
      }
      const top = items[lo - 1];
      if (!top) return;
      const n = preview ? anchors.get(top.id.slice("filing-heading-".length)) : Number(top.dataset.line);
      if (n !== undefined) onSection(outline.findLast(o => anchors.get(o.id)! <= n)?.id ?? "");
    }
    let timer: number;
    function schedule() {
      window.clearTimeout(timer);
      timer = window.setTimeout(update, 90);
    }
    schedule();
    pane.addEventListener("scroll", schedule);
    return () => {
      pane.removeEventListener("scroll", schedule);
      window.clearTimeout(timer);
    };
  }, [preview, onSection, outline, anchors, line]);
  const previewText = useMemo(() => lines.slice(start, end).join("\n"), [lines, start, end]);
  useLayoutEffect(() => {
    const pane = content.current;
    if (!pane) return;
    if (preview) return;
    const row = pane.querySelector<HTMLElement>('[data-line="' + line + '"]');
    if (row) pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  }, [line, location, preview]);
  function go(to: number) {
    setSearch("");
    setHit(0);
    setCursor({ location, line: to });
  }
  const previewAnchor = outline.findLast(item => anchors.get(item.id)! <= line)?.id;
  function togglePreview(next: boolean) {
    const pane = content.current;
    if (!pane || next === preview) return;
    const top = pane.getBoundingClientRect().top;
    const current = Array.from(pane.querySelectorAll<HTMLElement>(preview ? "[id^=filing-heading-]" : "[data-line]"))
      .findLast(row => row.getBoundingClientRect().top <= top + 10);
    if (current) go(preview ? anchors.get(current.id.slice("filing-heading-".length)) ?? start : Number(current.dataset.line));
    setPreview(next);
  }
  return <>
    <div className="l1-tools">
      <div className="l1-modes">
        <button aria-pressed={!preview} onClick={() => togglePreview(false)}>源码</button>
        <button aria-pressed={preview} onClick={() => togglePreview(true)}>预览</button>
      </div>
      <select aria-label="定位 Markdown" value={section?.id ?? ""} onChange={e => go(anchors.get(e.target.value) ?? 0)}>
        <option value="">文件开头</option>
        {outline.filter(o => o.section || /^item\s+\d/i.test(o.title)).map(o => <option key={o.id} value={o.id}>{o.title}</option>)}
      </select>
      {!preview && <>
        <input aria-label="搜索全文" type="search" value={search} placeholder="搜索全文" onChange={e => { setHit(0); setSearch(e.target.value); }}/>
        {term && <span>{matches.length ? (hit + 1) + "/" + matches.length : "无匹配"}</span>}
        {matches.length > 0 && <>
          <button aria-label="上一处" onClick={() => setHit((hit + matches.length - 1) % matches.length)}><ChevronUp size={15}/></button>
          <button aria-label="下一处" onClick={() => setHit((hit + 1) % matches.length)}><ChevronDown size={15}/></button>
        </>}
        <button title="自动换行" aria-label="自动换行" aria-pressed={wrap} onClick={() => setWrap(!wrap)}><WrapText size={15}/></button>
      </>}
      <ExportTools text={text} name="filing.md"/>
    </div>
    <div className="l1-pane l1-paper" ref={content} onClick={event => {
      if (!(event.target instanceof Element)) return;
      const id = event.target.closest("button")?.dataset.block;
      if (id) openBlock(id);
      const link = event.target.closest("a")?.getAttribute("href");
      if (link?.startsWith("#filing-heading-")) {
        event.preventDefault();
        openText(link.slice("#filing-heading-".length));
      }
    }}>
      {page > 0 && <button className="l1-page" onClick={() => go(starts[page - 1]!)}>上一段</button>}
      {preview ? <Suspense fallback="加载预览…"><FilingMarkdown text={previewText} anchor={previewAnchor}/></Suspense>
        : <div className="l1-code" data-wrap={wrap}><SourceLines lines={lines} start={start} end={end} selected={lines[line]?.startsWith("<a id=") ? line + 1 : line}/></div>}
      {end < lines.length && <button className="l1-page" onClick={() => go(end)}>下一段 · {page + 1} / {starts.length}</button>}
    </div>
  </>;
}
