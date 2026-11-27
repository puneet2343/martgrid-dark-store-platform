import type { Metadata } from "next";
import { NetworkView } from "@/components/network-view";
import { PageHeader, SimulatedNote } from "@/components/ui";

export const metadata: Metadata = { title: "Network" };

export default function NetworkPage() {
  return (
    <>
      <PageHeader
        title="Network"
        subtitle="Eleven dark stores and two distribution centres. Zone polygons drive coverage checks in the allocation engine; colour shows the live share of picking capacity in use."
      >
        <SimulatedNote />
      </PageHeader>
      <NetworkView />
    </>
  );
}
