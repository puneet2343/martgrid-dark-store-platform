import { readFile } from "node:fs/promises";
import path from "node:path";
import { Marked } from "marked";
import { SITE } from "./site";

/** The documentation set rendered under /docs (read from the repository at build time). */
export const DOCS = [
  { slug: "readme", file: "README.md", title: "Overview (README)" },
  { slug: "01-market-and-business-research", file: "docs/01-market-and-business-research.md", title: "01 · Market and business research" },
  { slug: "02-architecture", file: "docs/02-architecture.md", title: "02 · Architecture and decisions (ADRs)" },
  { slug: "03-api-reference", file: "docs/03-api-reference.md", title: "03 · API reference" },
  { slug: "04-data-model", file: "docs/04-data-model.md", title: "04 · Data model" },
  { slug: "05-allocation-algorithm", file: "docs/05-allocation-algorithm.md", title: "05 · Allocation algorithm" },
  { slug: "06-consistency-and-concurrency", file: "docs/06-consistency-and-concurrency.md", title: "06 · Consistency and concurrency" },
  { slug: "07-load-test-results", file: "docs/07-load-test-results.md", title: "07 · Load-test results" },
  { slug: "08-dmarts-mapping-and-next-steps", file: "docs/08-dmarts-mapping-and-next-steps.md", title: "08 · Mapping to DMarts needs, and what I would build next" },
  { slug: "09-runbook", file: "docs/09-runbook.md", title: "09 · Runbook" },
] as const;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function rewriteHref(href: string): string {
  const m = href.match(/^(?:\.\/|\.\.\/)?(?:docs\/)?(\d{2}-[a-z0-9-]+)\.md(#.*)?$/);
  if (m) return `/docs/${m[1]}${m[2] ?? ""}`;
  if (/^(?:\.\.\/)?README\.md$/.test(href)) return "/docs/readme";
  if (/case-study\.pdf$/.test(href)) return "/case-study.pdf";
  if (/^(?:docs\/)?evidence\//.test(href)) return `${SITE.repo}/blob/main/docs/${href.replace(/^docs\//, "")}`;
  return href;
}

const marked = new Marked({
  gfm: true,
  renderer: {
    code({ text, lang }) {
      if (lang === "mermaid") return `<div class="mermaid">${escapeHtml(text)}</div>`;
      return `<pre><code class="language-${escapeHtml(lang ?? "text")}">${escapeHtml(text)}</code></pre>`;
    },
  },
  walkTokens(token) {
    if (token.type === "link") token.href = rewriteHref(token.href);
  },
});

export async function renderDoc(slug: string): Promise<{ title: string; html: string } | null> {
  const doc = DOCS.find((d) => d.slug === slug);
  if (!doc) return null;
  try {
    const md = await readFile(path.join(/* turbopackIgnore: true */ process.cwd(), doc.file), "utf8");
    return { title: doc.title, html: await marked.parse(md) };
  } catch {
    return null;
  }
}
