import type { Metadata } from "next";
import { EventsView } from "@/components/events-view";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Events" };

export default function EventsPage() {
  return (
    <>
      <PageHeader
        title="Events, outbox and dead letters"
        subtitle="State changes and their domain events are written in one transaction (transactional outbox). A dispatcher delivers each event to every subscribed consumer at least once; consumers are idempotent, failures retry with exponential back-off and end up in the dead-letter queue after five attempts."
      />
      <EventsView />
    </>
  );
}
