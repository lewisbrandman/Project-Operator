/** Merchandising: which styles each region's shoppers see first, and why. */
import { DEFAULT_RULES, type RuleId } from "./rules";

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
  /** Stock promise: weeks of cover below which a push is withdrawn. 0 turns the check off. */
  promiseCoverWeeks: number;
  /** Show "Just sold in Ontario" style badges to shoppers. */
  showBadges: boolean;
  /** Weight of online engagement: add-to-cart intent, and the lift or drag of a signal. 0 turns it off. */
  engagementWeight: number;
  /** Product views in seven days before a style's rates count. */
  minViews: number;
  /** Which rules are on. */
  rules: Record<RuleId, boolean>;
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
  promiseCoverWeeks: 3,
  showBadges: true,
  engagementWeight: 0.25,
  minViews: 30,
  rules: DEFAULT_RULES,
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
  /** Key sizes (the core of the category's size curve) with nothing in stock online. */
  keySizesOut?: string[];
};

/** Sales of one item in one region in one hour. regionCode is the raw "CA-ON" style code, or null when unknown. */
export type SaleBucket = { key: string; regionCode: string | null; lastAt: Date; units: number };

/** Online engagement with one item in one region in one hour. Counts only, nothing about the shopper. */
export type EngagementBucket = {
  key: string;
  regionCode: string | null;
  hour: Date;
  /** Seen in a collection list. */
  impressions: number;
  /** Product page views. */
  views: number;
  /** Units added to cart. */
  adds: number;
  /** Units bought online. */
  purchases: number;
};

/** Seven days of online engagement with one item, in the region ranked or everywhere. */
export type Engagement = {
  impressions: number;
  views: number;
  adds: number;
  purchases: number;
  /** Views in the seven days before, to tell rising interest. */
  viewsBefore: number;
  /** Views out of impressions: does the card get clicked? */
  clickRate: number | null;
  /** Adds out of views: does the page persuade? */
  addRate: number | null;
  /** Purchases out of views: does it sell? */
  buyRate: number | null;
  /** Enough views to judge the rates. */
  judged: boolean;
};

/**
 * under_seen: converts well but few shoppers see it, so it earns more room.
 * looked_not_bought: many views, few adds; it takes room it doesn't convert.
 * carted_not_bought: added to cart but rarely bought.
 * rising: views well up on the week before.
 */
export type EngagementSignal = "under_seen" | "looked_not_bought" | "carted_not_bought" | "rising";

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
  engagement: Engagement | null;
  signals: EngagementSignal[];
  /** The rule that set its place and call, or null when set by hand or by its selling alone. */
  rule: RuleId | null;
  /** Every rule acting on it, including ones that don't move it on the site. */
  rules: RuleId[];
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
