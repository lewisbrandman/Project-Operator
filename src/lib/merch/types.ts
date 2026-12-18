/** Merchandising: which styles each region's shoppers see first, and why. */

export type MerchPolicy = {
  /** Sales lose half their weight every this many hours. */
  halfLifeHours: number;
  /** A sale in a region lifts the style to the top there for this many hours. */
  justSoldHours: number;
  /** How many of the top places the latest sales may take. 0 turns it off. */
  justSoldSlots: number;
  /** Blend of the score. They need not add up to 1. */
  regionalWeight: number;
  nationalWeight: number;
  newnessWeight: number;
  /** A style counts as new for this many days after launch. */
  newDays: number;
  /** The hottest share of selling styles that get a Push call. */
  pushShare: number;
  /** A style with more weeks of cover than this, and little selling, gets a Clear call. */
  clearCoverWeeks: number;
  /** Every Nth place below the top goes to a style that needs clearing. 0 turns it off. */
  clearEvery: number;
  /** Stock guard: share of sizes that must be in stock online. */
  minSizeShare: number;
  /** Stock guard: units that must be in stock online. */
  minUnits: number;
  /** Show "Just sold in Ontario" style badges to shoppers. */
  showBadges: boolean;
};

export const DEFAULT_MERCH_POLICY: MerchPolicy = {
  halfLifeHours: 48,
  justSoldHours: 24,
  justSoldSlots: 4,
  regionalWeight: 0.6,
  nationalWeight: 0.3,
  newnessWeight: 0.1,
  newDays: 21,
  pushShare: 0.2,
  clearCoverWeeks: 16,
  clearEvery: 6,
  minSizeShare: 0.6,
  minUnits: 6,
  showBadges: true,
};

export type Region = { code: string; name: string; matches: string[] };

/** One style in one colour: what a shopper sees as a product card. */
export type MerchItem = {
  key: string;
  productId: string;
  color: string;
  title: string;
  handle: string | null;
  category: string | null;
  imageUrl: string | null;
  price: number | null;
  /** The variant to link to, so the card opens on this colour. */
  variantGid: string | null;
  launchedAt: Date | null;
  taggedNew: boolean;
  sizesTotal: number;
  sizesOnline: number;
  unitsOnline: number;
  /** Every location, for weeks of cover. */
  unitsTotal: number;
  /** Retail and online units a week over the last four weeks, every region. */
  weeklyUnits: number;
};

/** Sales of one item in one region in one hour. regionCode is the raw "CA-ON" style code, or null when unknown. */
export type SaleBucket = { key: string; regionCode: string | null; lastAt: Date; units: number };

export type OverrideAction = "pin" | "push" | "bury" | "hide";
export type MerchOverride = {
  id: string;
  productId: string;
  /** "" applies to every colour of the style. */
  color: string;
  /** null applies to every region. */
  regionCode: string | null;
  action: OverrideAction;
  createdAt: Date;
};

export type Call = "push" | "clear" | "hold" | "pull";
export type Block = "pinned" | "just_sold" | "ranked" | "buried" | "pulled" | "hidden";

export type RankedItem = {
  item: MerchItem;
  position: number;
  block: Block;
  call: Call;
  score: number;
  regionalHeat: number;
  nationalHeat: number;
  regionalUnits24h: number;
  regionalUnits7d: number;
  nationalUnits7d: number;
  lastSoldInRegion: Date | null;
  coverWeeks: number | null;
  override: MerchOverride | null;
  /** For the merchandiser. */
  reason: string;
  /** For the shopper, or null. */
  badge: string | null;
  flags: string[];
};

export type Ranking = {
  region: Region | null;
  generatedAt: Date;
  items: RankedItem[];
};
