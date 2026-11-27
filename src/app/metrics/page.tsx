import type { Metadata } from "next";
import { MetricsView } from "@/components/metrics-view";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Metrics" };

export default function MetricsPage() {
  return (
    <>
      <PageHeader
        title="System metrics"
        subtitle="Server-side latency comes from per-minute histograms that every serverless instance writes to the database after responding, so percentiles cover all instances. Business metrics come straight from the order and stock collections. Also available as JSON (/api/v1/metrics) and Prometheus text (/api/v1/metrics/prometheus)."
      />
      <MetricsView />
    </>
  );
}
