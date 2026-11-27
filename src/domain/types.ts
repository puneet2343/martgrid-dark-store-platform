/**
 * Domain model for the dark-store network. Pure types: no database or HTTP concerns.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export type City = "Dubai" | "Abu Dhabi";
export type StoreStatus = "open" | "paused";

/** Local opening window in minutes after midnight (Gulf Standard Time). close < open means the window crosses midnight. */
export interface OpeningWindow {
  openMinute: number;
  closeMinute: number;
}

export interface DarkStore {
  id: string;
  name: string;
  city: City;
  area: string;
  location: LatLng;
  /** Delivery zone polygon (closed ring not required; last point connects to first). */
  zone: LatLng[];
  dcId: string;
  /** How many orders per hour the pickers can complete at full staffing. */
  pickCapacityPerHour: number;
  /** Hard cap on concurrently open orders before the store stops accepting new ones. */
  maxConcurrentOrders: number;
  /** Minutes to pick and pack an order when there is no queue. */
  basePrepMinutes: number;
  hours: OpeningWindow;
  status: StoreStatus;
  /** Relative size of the store's customer base (1 = average). Drives synthetic demand. */
  demandWeight: number;
}

export interface DistributionCentre {
  id: string;
  name: string;
  city: City;
  location: LatLng;
  /** Hours from dispatch decision to the goods being on the dark-store shelf. */
  leadTimeHours: number;
  /** Units one truck run can carry (simplified; real systems use roll cages / volume). */
  truckCapacityUnits: number;
}

export type Category =
  | "Dairy & Eggs"
  | "Bakery"
  | "Fruit & Veg"
  | "Beverages"
  | "Water"
  | "Snacks"
  | "Pantry"
  | "Frozen"
  | "Household"
  | "Personal Care"
  | "Baby"
  | "Ramadan Essentials";

export interface Sku {
  sku: string;
  name: string;
  category: Category;
  priceAed: number;
  casePack: number;
  /** Shelf capacity in units in an average store. */
  shelfCapacity: number;
  perishable: boolean;
  /** Average units sold per day in an average store (synthetic). */
  baseDailyUnits: number;
  /** Demand multiplier during Ramadan (1 = no change). */
  ramadanUplift: number;
}

export interface OrderLine {
  sku: string;
  qty: number;
}

export interface StockPosition {
  storeId: string;
  sku: string;
  onHand: number;
  reserved: number;
  /** onHand - reserved; maintained atomically alongside the other two. */
  available: number;
  /** Units dispatched to this store (DC shipment or transfer) but not yet received. */
  inTransit: number;
}

export type Scenario = "normal" | "ramadan" | "weekend_peak";
