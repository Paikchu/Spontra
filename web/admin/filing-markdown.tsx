import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { memo, useLayoutEffect, useRef } from "react";
import rehypeSlug from "rehype-slug";
import Markdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Root } from "mdast";
import type { Plugin } from "unified";

const anchorPrefix = "filing-heading-";
const legacyAnchor = /^<a id="(material-section-\d+|b[a-f\d]+|d[a-f\d]+-header)"><\/a>/;

// The archival generator puts its anchor on the line before a heading.
const readLegacyHeadings: Plugin<[], Root> = function () {
  return tree => {
    tree.children = tree.children.flatMap((node, index, siblings) => {
      const following = siblings[index + 1];
      if (node.type === "paragraph" && node.children.every(child => child.type === "html") && following?.type === "heading") {
        const html = node.children.map(child => child.value).join("");
        const anchor = legacyAnchor.exec(html);
        if (anchor?.[0] === html) {
          following.data = { hProperties: { id: anchorPrefix + anchor[1] } };
          return [];
        }
      }
      const match = node.type === "html" ? legacyAnchor.exec(node.value) : null;
      if (!match || node.type !== "html") return [node];
      const fragment = this.parse(node.value.slice(match[0].length).trimStart()) as Root;
      const first = fragment.children[0];
      if (first?.type !== "heading") return [node];
      first.data = { hProperties: { id: anchorPrefix + match[1] } };
      return fragment.children;
    });
  };
};

function filingUrl(url: string) {
  if (url.startsWith("#")) return url.startsWith(`#${anchorPrefix}`) ? url : `#${anchorPrefix}${url.slice(1)}`;
  return /^https:\/\//i.test(url) ? url : "";
}

const components: Components = {
  a: ({ href, children }) => href
    ? <a href={href} {...(href.startsWith("#") ? {} : { target: "_blank", rel: "noopener noreferrer" })}>{children}</a>
    : <span>{children}</span>,
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  thead: ({ children }) => <TableHeader>{children}</TableHeader>,
  tbody: ({ children }) => <TableBody>{children}</TableBody>,
  tr: ({ children }) => <TableRow>{children}</TableRow>,
  th: ({ children, style }) => <TableHead style={style}>{children}</TableHead>,
  td: ({ children, style }) => <TableCell className="whitespace-normal" style={style}>{children}</TableCell>,
  table: ({ children }) => (
    <div className="min-w-0" role="region" aria-label="报告内的表格" tabIndex={0}>
      <Table>{children}</Table>
    </div>
  ),
};

const headingPlugins: NonNullable<Options["rehypePlugins"]> = [[rehypeSlug, { prefix: anchorPrefix }]];

export const FilingMarkdown = memo(function FilingMarkdown({ text, anchor }: { text: string; anchor?: string }) {
  const article = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const pane = article.current?.parentElement;
    if (!pane) return;
    const target = anchor && article.current?.querySelector("#" + CSS.escape(anchorPrefix + anchor));
    pane.scrollTop = target ? pane.scrollTop + target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 8 : 0;
  }, [text, anchor]);
  return <article ref={article} className="fm2-report"><Markdown skipHtml remarkPlugins={[remarkGfm, readLegacyHeadings]} rehypePlugins={headingPlugins} components={components} urlTransform={filingUrl}>{text}</Markdown></article>;
});
