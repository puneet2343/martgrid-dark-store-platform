import type { Metadata } from "next";
import { ReplenishmentView } from "@/components/replenishment-view";
import { PageHeader, SimulatedNote } from "@/components/ui";

export const metadata: Metadata = { title: "Replenishment" };

export default function ReplenishmentPage() {
  return (
    <>
      <PageHeader
        title="Replenishment and transfers"
        subtitle="A forecast per store and SKU feeds a periodic-review (R, s, S) policy. Rows at or below their reorder point become DC truck loads; stores that will run out before the next DC delivery get transfer recommendations from overstocked neighbours."
      >
        <SimulatedNote />
      </PageHeader>
      <ReplenishmentView />
    </>
  );
}
