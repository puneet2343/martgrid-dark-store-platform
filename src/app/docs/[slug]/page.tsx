import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Mermaid } from "@/components/mermaid";
import { DOCS, renderDoc } from "@/lib/docs";

export const dynamicParams = false;

export function generateStaticParams() {
  return DOCS.map((d) => ({ slug: d.slug }));
}

export async function generateMetadata({ params }: PageProps<"/docs/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  return { title: DOCS.find((d) => d.slug === slug)?.title ?? "Docs" };
}

export default async function DocPage({ params }: PageProps<"/docs/[slug]">) {
  const { slug } = await params;
  const doc = await renderDoc(slug);
  if (!doc) notFound();
  const i = DOCS.findIndex((d) => d.slug === slug);
  const prev = DOCS[i - 1];
  const next = DOCS[i + 1];
  return (
    <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
      <aside className="hidden lg:block">
        <nav className="sticky top-20 space-y-0.5 text-sm">
          <Link href="/docs" className="block rounded-lg px-2 py-1.5 text-muted hover:bg-black/5 hover:text-ink">All docs</Link>
          <Link href="/docs/api" className="block rounded-lg px-2 py-1.5 text-muted hover:bg-black/5 hover:text-ink">API reference (interactive)</Link>
          {DOCS.map((d) => (
            <Link key={d.slug} href={`/docs/${d.slug}`} className={`block rounded-lg px-2 py-1.5 ${d.slug === slug ? "bg-ink text-white" : "text-muted hover:bg-black/5 hover:text-ink"}`}>
              {d.title}
            </Link>
          ))}
        </nav>
      </aside>
      <article className="card min-w-0 p-5 sm:p-8">
        <div className="prose-doc" dangerouslySetInnerHTML={{ __html: doc.html }} />
        <Mermaid key={slug} />
        <div className="mt-10 flex justify-between gap-2 border-t border-line pt-4 text-sm">
          {prev ? <Link className="text-accent hover:underline" href={`/docs/${prev.slug}`}>← {prev.title}</Link> : <span />}
          {next ? <Link className="text-right text-accent hover:underline" href={`/docs/${next.slug}`}>{next.title} →</Link> : <span />}
        </div>
      </article>
    </div>
  );
}
