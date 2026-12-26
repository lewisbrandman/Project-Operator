/**
 * The rules that set what shoppers see, in the order they apply. A
 * merchandiser's own pin, push, bury or hide beats every rule; otherwise the
 * first rule that fits a style decides its place, and the page says which.
 */

export const RULE_IDS = [
  "stock_guard",
  "just_sold",
  "front_door",
  "looked_not_bought",
  "under_seen",
  "rising",
  "selling",
  "clearing",
  "carted_not_bought",
] as const;
export type RuleId = (typeof RULE_IDS)[number];

export type RuleInfo = {
  name: string;
  /** The rule in a few plain words, for the Rules list. */
  short: string;
  when: string;
  then: string;
  /** What the rule does to a style's place. */
  effect: "pull" | "top" | "bury" | "push" | "clear" | "email";
  /** Uses online engagement, so it needs the pixel or another source. */
  engagement: boolean;
  /** Uses customer scores from the Marketing tab. */
  customers?: boolean;
};

export const RULES: Record<RuleId, RuleInfo> = {
  stock_guard: {
    name: "Low Stock",
    short: "Sizes missing or stock low: kept off the top",
    when: "Too few sizes online, a key size out, too few units, or under three weeks of cover",
    then: "Any push is withdrawn and it is held back from the top until stock is back, so no one lands on a style they can't buy in their size. A front door is flagged to refill first",
    effect: "pull",
    engagement: false,
  },
  just_sold: {
    name: "Just Sold Here",
    short: "Near the top in that region for a while",
    when: "A style sells in a region",
    then: "Takes one of the top places there for a while",
    effect: "top",
    engagement: false,
  },
  front_door: {
    name: "First Buyers Come Back",
    short: "Moved up where buyers of it come back for more",
    when: "Its first-time buyers come back more than buyers like them, in a region still winning new customers",
    then: "Pushed up there, if its sizes are in stock, to bring in customers who return. Off until a holdout test backs it",
    effect: "push",
    engagement: false,
    customers: true,
  },
  looked_not_bought: {
    name: "Looked At, Not Bought",
    short: "Moved down until it sells",
    when: "Among the most viewed, with half the usual adds to cart or fewer, and selling no better than most",
    then: "Buried below the ranked styles until it converts; check price, photos, fit and sizes",
    effect: "bury",
    engagement: true,
  },
  under_seen: {
    name: "Few Looks, Many Buys",
    short: "Moved up so more people see it",
    when: "Turns views into purchases half as well again as most, but is seen less than most",
    then: "Pushed up, so more shoppers see it",
    effect: "push",
    engagement: true,
  },
  rising: {
    name: "More People Looking",
    short: "Moved up while the looks keep coming",
    when: "Views up by half or more on the week before",
    then: "Pushed up while the interest lasts",
    effect: "push",
    engagement: true,
  },
  selling: {
    name: "Selling Fastest",
    short: "Gets the top places",
    when: "Among the hottest sellers, here and everywhere",
    then: "Pushed: the best places, and the ad budget",
    effect: "push",
    engagement: false,
  },
  clearing: {
    name: "Too Much Stock",
    short: "Shown every Nth place until it sells through",
    when: "No longer new, with more weeks of cover than the limit",
    then: "Gets every Nth place, so it sells through",
    effect: "clear",
    engagement: false,
  },
  carted_not_bought: {
    name: "Left in Cart",
    short: "Goes on a cart reminder email",
    when: "Added to cart, but bought from the cart less than half as often as most",
    then: "Goes on the cart-recovery email list; check sizes and shipping",
    effect: "email",
    engagement: true,
  },
};

/** Every rule starts on, except Front door: it marks good customers but may not make them, so it waits for a test. */
export const DEFAULT_RULES: Record<RuleId, boolean> = Object.fromEntries(RULE_IDS.map((id) => [id, id !== "front_door"])) as Record<RuleId, boolean>;
