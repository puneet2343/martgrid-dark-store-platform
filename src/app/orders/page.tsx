import type { Metadata } from "next";
import { OrdersView } from "@/components/orders-view";
import { PageHeader, SimulatedNote } from "@/components/ui";

export const metadata: Metadata = { title: "Orders and allocation" };

export default function OrdersPage() {
  return (
    <>
      <PageHeader
        title="Orders and allocation decisions"
        subtitle="Every order stores the engine's full decision record: each store's ETA, load, stock fill rate and score, or the reasons it was rejected. Click an order to see why it went where it went."
      >
        <SimulatedNote />
      </PageHeader>
      <OrdersView />
    </>
  );
}
