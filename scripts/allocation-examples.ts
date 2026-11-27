/**
 * Prints the worked examples used in docs/05-allocation-algorithm.md, computed by the real
 * engine on the simulated network with fixed, hand-set loads and stock (no database needed).
 *
 *   npx tsx scripts/allocation-examples.ts
 */
import { allocate, type AllocationRequest, type StoreSnapshot } from "../src/domain/allocation";
import { STORES } from "../src/domain/network-data";

function snapshot(over: Record<string, Partial<StoreSnapshot>> = {}): StoreSnapshot[] {
  return STORES.map((s) => ({
    id: s.id,
    name: s.name,
    location: s.location,
    zone: s.zone,
    open: true,
    activeOrders: 2,
    maxConcurrentOrders: s.maxConcurrentOrders,
    pickCapacityPerHour: s.pickCapacityPerHour,
    basePrepMinutes: s.basePrepMinutes,
    stock: { "DAI-MILK-1L": 40, "RAM-DATE-1KG": 10 },
    ...(over[s.id] ?? {}),
  }));
}

function show(title: string, stores: StoreSnapshot[], req: AllocationRequest) {
  const d = allocate(stores, req);
  console.log(`\n### ${title}\n`);
  console.log(`Request: customer (${req.customer.lat}, ${req.customer.lng}), basket ${req.lines.map((l) => `${l.qty} x ${l.sku}`).join(", ")}, promise ${req.promiseMinutes} min, split ${req.policy.allowSplit ? "allowed" : "not allowed"}, partial ${req.policy.allowPartial ? "allowed" : "not allowed"}.\n`);
  console.log("| Store | km | In zone | Load | Prep | Travel | ETA | Fill | Score | Rejections |");
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  for (const c of d.candidates.filter((c) => c.inZone || c.distanceKm < 8)) {
    console.log(`| ${c.storeId} | ${c.distanceKm} | ${c.inZone ? "yes" : "no"} | ${Math.round(c.loadRatio * 100)}% | ${c.prepMinutes} | ${c.travelMinutes} | ${c.etaMinutes} | ${Math.round(c.fillRate * 100)}% | ${c.score ?? "–"} | ${c.rejections.join("; ") || "–"} |`);
  }
  console.log(`\n**Outcome: ${d.outcome}.** ${d.reason}`);
  if (d.assignments.length) console.log(`Assignments: ${d.assignments.map((a) => `${a.storeId} gets ${a.lines.map((l) => `${l.qty} x ${l.sku}`).join(", ")}`).join("; ")}.`);
  if (d.unfulfilled.length) console.log(`Removed from the basket: ${d.unfulfilled.map((l) => `${l.qty} x ${l.sku}`).join(", ")}.`);
}

// A point in Al Sufouh / Barsha Heights covered by the Marina, JVC and Al Barsha zones.
const between = { lat: 25.082, lng: 55.17 };
const policy = { allowSplit: true, allowPartial: false };

show("Example 1: the nearest store has everything", snapshot(), { customer: between, lines: [{ sku: "DAI-MILK-1L", qty: 2 }], promiseMinutes: 30, policy });
show("Example 2: the nearest store is busy, so a quieter neighbour wins on score", snapshot({ "DXB-MRN": { activeOrders: 8 } }), { customer: between, lines: [{ sku: "DAI-MILK-1L", qty: 2 }], promiseMinutes: 30, policy });
show(
  "Example 3: no single store has the basket, so it is split",
  snapshot({ "DXB-MRN": { stock: { "DAI-MILK-1L": 0, "RAM-DATE-1KG": 5 } }, "DXB-BRS": { stock: { "DAI-MILK-1L": 30, "RAM-DATE-1KG": 0 } }, "DXB-JVC": { stock: { "DAI-MILK-1L": 30, "RAM-DATE-1KG": 0 } } }),
  { customer: between, lines: [{ sku: "DAI-MILK-1L", qty: 2 }, { sku: "RAM-DATE-1KG", qty: 1 }], promiseMinutes: 35, policy },
);
show(
  "Example 4: split not allowed, partial allowed",
  snapshot({ "DXB-MRN": { stock: { "DAI-MILK-1L": 0, "RAM-DATE-1KG": 5 } }, "DXB-BRS": { stock: { "DAI-MILK-1L": 30, "RAM-DATE-1KG": 0 } }, "DXB-JVC": { stock: { "DAI-MILK-1L": 30, "RAM-DATE-1KG": 0 } } }),
  { customer: between, lines: [{ sku: "DAI-MILK-1L", qty: 2 }, { sku: "RAM-DATE-1KG", qty: 1 }], promiseMinutes: 35, policy: { allowSplit: false, allowPartial: true } },
);
show("Example 5: outside every delivery zone", snapshot(), { customer: { lat: 24.9, lng: 55.6 }, lines: [{ sku: "DAI-MILK-1L", qty: 1 }], promiseMinutes: 30, policy });
