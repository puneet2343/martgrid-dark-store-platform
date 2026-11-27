import type { Metadata } from "next";
import { LabView } from "@/components/lab-view";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Consistency lab" };

export default function LabPage() {
  return (
    <>
      <PageHeader
        title="Consistency lab"
        subtitle="Run the guarantees against the live database from your browser: concurrent reservations for the last units, an idempotent retry, and a full invariant check. These calls use a lab SKU (LAB-RACE-001) that the simulator never sells."
      />
      <LabView />
    </>
  );
}
