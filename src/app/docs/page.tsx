import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/ui";
import { DOCS } from "@/lib/docs";
import { SITE } from "@/lib/site";

export const metadata: Metadata = { title: "Docs" };

export default function DocsIndex() {
  return (
    <>
      <PageHeader title="Documentation" subtitle="The same Markdown files as in the repository, rendered here. Start with the architecture, then the consistency notes and the load-test results." />
      <div className="grid gap-3 sm:grid-cols-2">
        <Link href="/docs/api" className="card p-5 transition-shadow hover:shadow-[0_6px_24px_rgba(0,0,0,0.06)]">
          <h2 className="font-semibold text-accent">Interactive API reference →</h2>
          <p className="mt-1 text-sm text-muted">OpenAPI 3.1, generated from the zod validators. Try calls with the demo key.</p>
        </Link>
        <a href="/case-study.pdf" className="card p-5 transition-shadow hover:shadow-[0_6px_24px_rgba(0,0,0,0.06)]">
          <h2 className="font-semibold text-accent">One-page summary (PDF) →</h2>
          <p className="mt-1 text-sm text-muted">What was built and why, on one page.</p>
        </a>
        {DOCS.map((d) => (
          <Link key={d.slug} href={`/docs/${d.slug}`} className="card p-5 transition-shadow hover:shadow-[0_6px_24px_rgba(0,0,0,0.06)]">
            <h2 className="font-semibold">{d.title}</h2>
            <p className="mt-1 font-mono text-xs text-muted">{d.file}</p>
          </Link>
        ))}
      </div>
      <p className="mt-6 text-sm text-muted">
        Source: <a className="text-accent hover:underline" href={SITE.repo}>{SITE.repo.replace("https://", "")}</a>
      </p>
    </>
  );
}
