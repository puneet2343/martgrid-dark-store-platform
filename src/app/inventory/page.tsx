import type { Metadata } from "next";
import { InventoryView } from "@/components/inventory-view";
import { PageHeader, SimulatedNote } from "@/components/ui";

export const metadata: Metadata = { title: "Inventory" };

export default function InventoryPage() {
  return (
    <>
      <PageHeader
        title="Inventory"
        subtitle="Stock health per store and category, the live alert list, and the ledger behind every stock row. Each row keeps available = on hand - reserved, and its version increases on every change."
      >
        <SimulatedNote />
      </PageHeader>
      <InventoryView />
    </>
  );
}
