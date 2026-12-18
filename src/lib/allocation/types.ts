export type Grade = "A" | "B" | "C";
export const GRADES: Grade[] = ["A", "B", "C"];

export type CoverRule = {
  /** Replenish when stock on hand plus in transit falls below this many weeks of sales. */
  minWeeks: number;
  /** Replenish up to this many weeks of sales. */
  maxWeeks: number;
  /** Units kept on the floor for a core size, however slowly it sells. */
  minDisplay: number;
};

export type AllocationPolicy = {
  grading: {
    /** Share of stores, by sales rank, graded A. */
    shareA: number;
    /** Share of stores graded B; the rest are C. */
    shareB: number;
    lookbackWeeks: number;
  };
  demand: {
    lookbackWeeks: number;
    /**
     * How strongly a size's own sales history is trusted over the style's
     * history spread by the size curve. Weight = weeksInStock / (weeksInStock + shrinkWeeks).
     */
    shrinkWeeks: number;
  };
  cover: Record<Grade, CoverRule>;
  sizeCurve: {
    lookbackWeeks: number;
    /** Units spread evenly across sizes before counting sales, so thin data doesn't swing the curve. */
    priorUnits: number;
    /** A size is "core" when its share of the curve is at least this; only core sizes get minDisplay. */
    coreSizeMinShare: number;
  };
  supply: {
    /** Weeks of online sales kept back in the warehouse for the website. */
    webReserveWeeks: number;
    /** Keep units promised to wholesale accounts out of store allocation. */
    holdWholesaleCommitments: boolean;
  };
  review: {
    /** A single line of this many units or more is flagged for review. */
    largeMoveUnits: number;
  };
  firstAllocation: {
    /** Units of each new style and colour sent to a store, by grade, before size split. */
    unitsPerOption: Record<Grade, number>;
    /** Share of the buy kept in the warehouse for replenishment and the web. */
    holdbackShare: number;
    grades: Grade[];
  };
};

export const DEFAULT_POLICY: AllocationPolicy = {
  grading: { shareA: 0.2, shareB: 0.4, lookbackWeeks: 13 },
  demand: { lookbackWeeks: 8, shrinkWeeks: 4 },
  cover: {
    A: { minWeeks: 3, maxWeeks: 6, minDisplay: 2 },
    B: { minWeeks: 2, maxWeeks: 5, minDisplay: 1 },
    C: { minWeeks: 2, maxWeeks: 4, minDisplay: 1 },
  },
  sizeCurve: { lookbackWeeks: 52, priorUnits: 6, coreSizeMinShare: 0.12 },
  supply: { webReserveWeeks: 2, holdWholesaleCommitments: true },
  review: { largeMoveUnits: 12 },
  firstAllocation: { unitsPerOption: { A: 12, B: 8, C: 5 }, holdbackShare: 0.4, grades: ["A", "B", "C"] },
};

export type StoreRef = { id: string; name: string; grade: Grade };

/** One sellable SKU. An "option" is a style in one colour; sizes sit under it. */
export type VariantRef = {
  id: string;
  optionKey: string;
  optionLabel: string;
  category: string;
  size: string;
};

export type WeeklySales = {
  locationId: string;
  variantId: string;
  /** 0 = the most recent full week, 1 = the week before, and so on. */
  weekIndex: number;
  units: number;
};

export type WeeklyStock = {
  locationId: string;
  variantId: string;
  weekIndex: number;
  onHand: number;
};

export type StorePosition = {
  locationId: string;
  variantId: string;
  onHand: number;
  inTransit: number;
};

export type WarehouseSupply = {
  locationId: string;
  variantId: string;
  available: number;
};

export type RateEstimate = {
  /** Expected units sold per week. */
  rate: number;
  unitsSold: number;
  weeksInStock: number;
  /** Share of the option's sales this size takes, from the size curve. */
  sizeShare: number;
};

export type PlannedLine = {
  variantId: string;
  fromLocationId: string;
  toLocationId: string;
  qty: number;
  reason: string;
  flags: string[];
  metrics: {
    rate: number;
    onHand: number;
    inTransit: number;
    min: number;
    max: number;
    need: number;
    coverAfterWeeks: number | null;
  };
};

export type PlanSummary = {
  lines: number;
  units: number;
  stores: number;
  variants: number;
  unitsShort: number;
  rationedVariants: number;
};

export const key = (locationId: string, variantId: string) => `${locationId}|${variantId}`;
