import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { memo } from "react";
import { createPortal } from "react-dom";
import { toc as rehypeToc } from "@jsdevtools/rehype-toc";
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
const outlinePlugins: NonNullable<Options["rehypePlugins"]> = [
  ...headingPlugins,
  [rehypeToc, { headings: ["h2", "h3", "h4", "h5", "h6"] }],
];

export const FilingMarkdown = memo(function FilingMarkdown({ text, outline }: { text: string; outline?: HTMLDivElement | null }) {
  const renderers: Components = outline ? {
    ...components,
    nav: ({ children }) => createPortal(
      <nav aria-label="已加载章节" className="text-sm wrap-anywhere [&_a]:block [&_a]:rounded-md [&_a]:px-2 [&_a]:py-1 [&_a:hover]:bg-muted [&_ol_ol]:pl-3">
        {children}
      </nav>,
      outline,
    ),
  } : components;
  return <article className="fm2-report"><Markdown skipHtml remarkPlugins={[remarkGfm, readLegacyHeadings]} rehypePlugins={outline ? outlinePlugins : headingPlugins} components={renderers} urlTransform={filingUrl}>{text}</Markdown></article>;
});
