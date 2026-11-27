import type { DarkStore, DistributionCentre, LatLng, Sku } from "./types";
import { destination } from "./geo";
import { hashString, mulberry32 } from "./random";

/**
 * SIMULATED network: store locations are placed in real UAE neighbourhoods so the map reads
 * naturally, but the stores, zones, capacities and catalogue are invented for this case study.
 */

function zoneAround(center: LatLng, radiusKm: number, seed: string, points = 12): LatLng[] {
  const rand = mulberry32(hashString(seed));
  const ring: LatLng[] = [];
  for (let i = 0; i < points; i++) {
    const bearing = (360 / points) * i;
    const r = radiusKm * (0.82 + rand() * 0.32);
    const p = destination(center, r, bearing);
    ring.push({ lat: round5(p.lat), lng: round5(p.lng) });
  }
  return ring;
}

const round5 = (n: number) => Math.round(n * 1e5) / 1e5;
export const ZONE_OVERLAP_FACTOR = 1.3;
const H24 = { openMinute: 0, closeMinute: 0 };
const H7to2 = { openMinute: 7 * 60, closeMinute: 2 * 60 };

type StoreSeed = Omit<DarkStore, "zone" | "status"> & { radiusKm: number };

const STORE_SEEDS: StoreSeed[] = [
  { id: "DXB-MRN", name: "Dubai Marina", city: "Dubai", area: "Dubai Marina", location: { lat: 25.0805, lng: 55.1403 }, dcId: "DC-DXB-AQZ", pickCapacityPerHour: 48, maxConcurrentOrders: 18, basePrepMinutes: 6, hours: H24, demandWeight: 1.35, radiusKm: 3.6 },
  { id: "DXB-JVC", name: "Jumeirah Village Circle", city: "Dubai", area: "JVC", location: { lat: 25.0606, lng: 55.2079 }, dcId: "DC-DXB-AQZ", pickCapacityPerHour: 40, maxConcurrentOrders: 15, basePrepMinutes: 6, hours: H24, demandWeight: 1.15, radiusKm: 3.8 },
  { id: "DXB-BRS", name: "Al Barsha", city: "Dubai", area: "Al Barsha 1", location: { lat: 25.1124, lng: 55.199 }, dcId: "DC-DXB-AQZ", pickCapacityPerHour: 40, maxConcurrentOrders: 15, basePrepMinutes: 6, hours: H24, demandWeight: 1.0, radiusKm: 3.9 },
  { id: "DXB-BBY", name: "Business Bay", city: "Dubai", area: "Business Bay", location: { lat: 25.186, lng: 55.278 }, dcId: "DC-DXB-AQZ", pickCapacityPerHour: 44, maxConcurrentOrders: 16, basePrepMinutes: 6, hours: H24, demandWeight: 1.25, radiusKm: 3.6 },
  { id: "DXB-JMR", name: "Jumeirah", city: "Dubai", area: "Jumeirah 1", location: { lat: 25.219, lng: 55.26 }, dcId: "DC-DXB-AQZ", pickCapacityPerHour: 32, maxConcurrentOrders: 12, basePrepMinutes: 7, hours: H7to2, demandWeight: 0.85, radiusKm: 3.6 },
  { id: "DXB-DRA", name: "Deira", city: "Dubai", area: "Al Rigga", location: { lat: 25.265, lng: 55.323 }, dcId: "DC-DXB-AQZ", pickCapacityPerHour: 40, maxConcurrentOrders: 15, basePrepMinutes: 6, hours: H24, demandWeight: 1.1, radiusKm: 3.7 },
  { id: "DXB-MRF", name: "Mirdif", city: "Dubai", area: "Mirdif", location: { lat: 25.22, lng: 55.421 }, dcId: "DC-DXB-AQZ", pickCapacityPerHour: 30, maxConcurrentOrders: 12, basePrepMinutes: 7, hours: H7to2, demandWeight: 0.8, radiusKm: 4.2 },
  { id: "DXB-DSO", name: "Silicon Oasis", city: "Dubai", area: "Dubai Silicon Oasis", location: { lat: 25.124, lng: 55.382 }, dcId: "DC-DXB-AQZ", pickCapacityPerHour: 30, maxConcurrentOrders: 12, basePrepMinutes: 7, hours: H24, demandWeight: 0.75, radiusKm: 4.2 },
  { id: "AUH-RIM", name: "Al Reem Island", city: "Abu Dhabi", area: "Al Reem Island", location: { lat: 24.499, lng: 54.406 }, dcId: "DC-AUH-MSF", pickCapacityPerHour: 36, maxConcurrentOrders: 14, basePrepMinutes: 6, hours: H24, demandWeight: 0.95, radiusKm: 3.8 },
  { id: "AUH-KHD", name: "Al Khalidiyah", city: "Abu Dhabi", area: "Al Khalidiyah", location: { lat: 24.47, lng: 54.35 }, dcId: "DC-AUH-MSF", pickCapacityPerHour: 32, maxConcurrentOrders: 12, basePrepMinutes: 7, hours: H7to2, demandWeight: 0.85, radiusKm: 4.0 },
  { id: "AUH-KCA", name: "Khalifa City", city: "Abu Dhabi", area: "Khalifa City A", location: { lat: 24.419, lng: 54.577 }, dcId: "DC-AUH-MSF", pickCapacityPerHour: 28, maxConcurrentOrders: 10, basePrepMinutes: 7, hours: H24, demandWeight: 0.7, radiusKm: 4.6 },
];

export const STORES: DarkStore[] = STORE_SEEDS.map(({ radiusKm, ...s }) => ({
  ...s,
  // Zones are widened by 30% so that most customers are covered by two or more stores,
  // which is what makes fallback and split decisions possible.
  zone: zoneAround(s.location, radiusKm * ZONE_OVERLAP_FACTOR, s.id),
  status: "open",
}));

export const DISTRIBUTION_CENTRES: DistributionCentre[] = [
  { id: "DC-DXB-AQZ", name: "Dubai DC (Al Quoz)", city: "Dubai", location: { lat: 25.138, lng: 55.229 }, leadTimeHours: 10, truckCapacityUnits: 900 },
  { id: "DC-AUH-MSF", name: "Abu Dhabi DC (Mussafah)", city: "Abu Dhabi", location: { lat: 24.355, lng: 54.5 }, leadTimeHours: 12, truckCapacityUnits: 800 },
];

type SkuSeed = [sku: string, name: string, category: Sku["category"], priceAed: number, casePack: number, shelf: number, perishable: boolean, baseDaily: number, ramadan: number];

const SKU_SEEDS: SkuSeed[] = [
  ["DAI-MILK-1L", "Fresh milk, full fat 1 L", "Dairy & Eggs", 6.5, 12, 160, true, 38, 1.2],
  ["DAI-LABAN-1L", "Laban 1 L", "Dairy & Eggs", 5.75, 12, 140, true, 26, 1.8],
  ["DAI-YOG-500", "Greek yoghurt 500 g", "Dairy & Eggs", 9.5, 6, 60, true, 11, 1.1],
  ["DAI-EGG-30", "Eggs, large, 30 pack", "Dairy & Eggs", 21, 6, 48, true, 14, 1.2],
  ["DAI-CHS-400", "Cheddar slices 400 g", "Dairy & Eggs", 17.5, 8, 48, true, 7, 1.1],
  ["DAI-LABNEH-400", "Labneh 400 g", "Dairy & Eggs", 12, 8, 56, true, 9, 1.5],
  ["BAK-ARABIC-6", "Arabic bread, 6 pieces", "Bakery", 3.5, 20, 200, true, 44, 1.4],
  ["BAK-TOAST-600", "White toast bread 600 g", "Bakery", 6.75, 12, 96, true, 21, 1.0],
  ["BAK-CROIS-4", "Butter croissants, 4 pack", "Bakery", 12, 8, 48, true, 8, 0.9],
  ["FRV-BAN-1KG", "Bananas 1 kg", "Fruit & Veg", 7.25, 10, 120, true, 24, 1.1],
  ["FRV-TOM-1KG", "Tomatoes 1 kg", "Fruit & Veg", 6, 10, 110, true, 22, 1.3],
  ["FRV-CUC-1KG", "Cucumbers 1 kg", "Fruit & Veg", 5.5, 10, 90, true, 17, 1.3],
  ["FRV-ONI-1KG", "Red onions 1 kg", "Fruit & Veg", 4.25, 10, 90, true, 15, 1.2],
  ["FRV-AVO-2", "Avocados, 2 pack", "Fruit & Veg", 11.5, 12, 48, true, 7, 1.0],
  ["FRV-LEM-500", "Lemons 500 g", "Fruit & Veg", 4.5, 10, 70, true, 10, 1.4],
  ["BEV-JUI-ORG-1L", "Orange juice 1 L", "Beverages", 9.75, 12, 96, true, 16, 1.6],
  ["BEV-CORD-710", "Mixed fruit cordial 710 ml", "Beverages", 10.5, 12, 96, false, 6, 4.5],
  ["BEV-COLA-6", "Cola 6 x 330 ml", "Beverages", 13.5, 4, 64, false, 18, 1.2],
  ["BEV-ENRG-250", "Energy drink 250 ml", "Beverages", 7, 24, 120, false, 15, 0.8],
  ["BEV-TAMR-1L", "Tamarind drink 1 L", "Beverages", 8.5, 12, 60, false, 2, 6.0],
  ["BEV-COF-200", "Ground coffee 200 g", "Beverages", 24, 6, 36, false, 5, 1.0],
  ["WAT-500-12", "Mineral water 12 x 500 ml", "Water", 9, 2, 80, false, 30, 1.3],
  ["WAT-1.5-6", "Mineral water 6 x 1.5 L", "Water", 11, 2, 60, false, 22, 1.2],
  ["SNK-CHIP-170", "Potato chips 170 g", "Snacks", 8.5, 12, 96, false, 15, 1.0],
  ["SNK-CHOC-100", "Milk chocolate bar 100 g", "Snacks", 6, 24, 120, false, 16, 0.9],
  ["SNK-NUTS-300", "Mixed nuts 300 g", "Snacks", 22, 6, 36, false, 5, 1.6],
  ["SNK-BISC-200", "Tea biscuits 200 g", "Snacks", 5.5, 12, 72, false, 9, 1.3],
  ["PAN-RICE-5KG", "Basmati rice 5 kg", "Pantry", 42, 4, 32, false, 5, 1.5],
  ["PAN-OIL-1.5", "Sunflower oil 1.5 L", "Pantry", 16.5, 6, 36, false, 5, 1.4],
  ["PAN-PASTA-500", "Spaghetti 500 g", "Pantry", 4.75, 20, 100, false, 9, 0.9],
  ["PAN-TUNA-3", "Tuna in olive oil, 3 pack", "Pantry", 15, 12, 60, false, 6, 1.0],
  ["PAN-LENT-1KG", "Red lentils 1 kg", "Pantry", 8, 10, 50, false, 4, 2.2],
  ["PAN-SUG-2KG", "White sugar 2 kg", "Pantry", 9.5, 10, 50, false, 4, 1.6],
  ["FRZ-PARA-5", "Frozen paratha, 5 pack", "Frozen", 9, 12, 48, false, 8, 1.3],
  ["FRZ-SAMB-20", "Frozen cheese sambousek, 20 pack", "Frozen", 18, 8, 32, false, 2, 5.0],
  ["FRZ-ICE-1L", "Vanilla ice cream 1 L", "Frozen", 16, 6, 30, false, 6, 0.9],
  ["HOU-TISS-10", "Facial tissues, 10 boxes", "Household", 19, 4, 32, false, 5, 1.0],
  ["HOU-DISH-750", "Dishwashing liquid 750 ml", "Household", 8.75, 12, 48, false, 5, 1.1],
  ["HOU-BAG-30", "Garbage bags, 30 pack", "Household", 11, 12, 48, false, 4, 1.0],
  ["HOU-FOIL-30", "Aluminium foil 30 m", "Household", 12.5, 12, 36, false, 3, 1.7],
  ["PER-SHMP-400", "Shampoo 400 ml", "Personal Care", 18, 6, 30, false, 3, 0.9],
  ["PER-TPST-100", "Toothpaste 100 ml", "Personal Care", 9, 12, 48, false, 4, 0.9],
  ["PER-DEO-150", "Deodorant spray 150 ml", "Personal Care", 14.5, 6, 30, false, 3, 0.9],
  ["BAB-DIAP-4", "Diapers, size 4, 44 pack", "Baby", 59, 3, 24, false, 3, 1.0],
  ["BAB-WIPE-72", "Baby wipes, 72 pack", "Baby", 12, 12, 48, false, 4, 1.0],
  ["RAM-DATE-1KG", "Medjool dates 1 kg", "Ramadan Essentials", 38, 6, 36, false, 3, 7.0],
  ["RAM-DATE-500", "Khalas dates 500 g", "Ramadan Essentials", 15, 12, 48, false, 4, 6.0],
  ["RAM-QAMR-400", "Apricot paste (qamar al-din) 400 g", "Ramadan Essentials", 9, 12, 36, false, 1, 9.0],
];

export const SKUS: Sku[] = SKU_SEEDS.map(([sku, name, category, priceAed, casePack, shelfCapacity, perishable, baseDailyUnits, ramadanUplift]) => ({
  sku,
  name,
  category,
  priceAed,
  casePack,
  shelfCapacity,
  perishable,
  baseDailyUnits,
  ramadanUplift,
}));

export const CATEGORIES = Array.from(new Set(SKUS.map((s) => s.category)));
