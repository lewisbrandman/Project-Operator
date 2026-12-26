import { query, queryOne, type Queryable } from "../db";
import { customerNumber, inHoldout, LISTS, secondOrderSchedule } from "./customers";
import { loadModel, secondOrderCatalog, type Look } from "./queries";

/**
 * The follow-up email: the Second order message as a short personal note
 * from someone senior at the brand. Each customer gets it on the day the
 * brand's own data says most second orders happen (and a second note at day
 * 60 when that comes before they lapse), with two or three picks: the styles
 * most often bought next after what they bought, in their size and in stock.
 *
 * It holds no names or emails. The email tool fills in the first name from
 * the Shopify customer id; Operator says who, when and what.
 */
export type FollowUpSettings = {
  senderName: string;
  senderTitle: string;
  senderEmail: string;
  subject: string;
  picks: 2 | 3;
  /** How long a piece lasts, for the line about how much wear it has left. */
  lifeYears: number;
  joke: boolean;
  /** A line the sender writes about themselves, e.g. "Mine's the burgundy one." Optional. */
  aboutMe: string;
};

export const DEFAULT_FOLLOW_UP: FollowUpSettings = {
  senderName: "",
  senderTitle: "Merchandising",
  senderEmail: "",
  subject: "",
  picks: 2,
  lifeYears: 10,
  joke: true,
  aboutMe: "",
};

export const FIRST_NAME = "{{ first_name }}";
const LIST = "second_order";

export async function loadFollowUpSettings(brandId: string, db?: Queryable): Promise<FollowUpSettings> {
  const row = await queryOne<{ settings: Partial<FollowUpSettings> }>(`select settings from follow_up_settings where brand_id = $1`, [brandId], db);
  const s = { ...DEFAULT_FOLLOW_UP, ...(row?.settings ?? {}) };
  // The first version's default subject gives way to the automatic one.
  if (s.subject === "Two to go with your {style}") s.subject = "";
  if (!s.senderTitle.trim()) s.senderTitle = DEFAULT_FOLLOW_UP.senderTitle;
  return s;
}

export async function saveFollowUpSettings(brandId: string, userId: string, settings: FollowUpSettings, db?: Queryable) {
  await query(
    `insert into follow_up_settings (brand_id, settings, updated_by, updated_at) values ($1, $2, $3, now())
     on conflict (brand_id) do update set settings = excluded.settings, updated_by = excluded.updated_by, updated_at = now()`,
    [brandId, JSON.stringify(settings), userId],
    db,
  );
}

/** Wear left in a piece bought `days` ago that lasts `lifeYears`: whole years, then days. */
export function wearLeft(days: number, lifeYears: number) {
  const left = Math.max(0, Math.round(lifeYears * 365 - days));
  return { years: Math.floor(left / 365), days: left % 365 };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const WORDS = ["", "one", "two", "three"];

export type PickCard = { handle: string; title: string; color: string | null; price: number | null; imageUrl: string | null; url: string | null };

export type FollowUpEmail = {
  from: string;
  fromEmail: string;
  subject: string;
  /** The line inboxes show after the subject. */
  preview: string;
  greeting: string;
  /** Before the picks. */
  paragraphs: string[];
  picks: PickCard[];
  /** After the picks. */
  closing: string[];
  signoff: string[];
  ps: string | null;
};

export type Bought = {
  style: string;
  days: number;
  message: 1 | 2;
  look: Look | null;
  size: string | null;
  /** "came_back": every pick is what buyers of this style went on to buy. */
  basis: "came_back" | "style";
  /** How many buyers of the style came back, when basis is "came_back". */
  buyers?: number | null;
};

const GENERIC_FIRST = /^(classic|essential|basic|the|mens|men's|womens|women's|relaxed|slim|oversized|original|signature|core|everyday|new)$/i;

/** "Angus" for "Angus All Over Flocked Tee": the style's own name when it has one. */
export function shortName(style: string) {
  const words = style.trim().split(/\s+/);
  return words.length > 1 && /^[A-Z][a-z]+$/.test(words[0]!) && !GENERIC_FIRST.test(words[0]!) ? words[0]! : style.trim();
}

/** A care line that fits the piece, so the note gives something before it asks. */
export function careTip(style: string) {
  if (/flock|print|graphic|emboss/i.test(style)) return "Wash it inside out and skip the dryer, and it'll beat that.";
  if (/sweater|knit|cardigan|cashmere|merino/i.test(style)) return "Fold it rather than hang it, and it'll beat that.";
  if (/fleece|jogger|sweatpant|sweatshirt|hoodie|sweatshort/i.test(style)) return "Wash it cold and skip the dryer, and it'll beat that.";
  if (/swim|trunk/i.test(style)) return "Rinse it in cold water after the pool or the sea, and it'll beat that.";
  if (/jacket|bomber|coat|parka|vest/i.test(style)) return "Hang it on a wide hanger, and it'll beat that.";
  return "Wash it cold and hang it to dry, and it'll beat that.";
}

/**
 * The note one customer gets, from someone on the brand's merchandising team.
 * Short and plain, like a person wrote it, built on three simple findings:
 * people appreciate being reached out to far more than we expect (Liu et al.,
 * 2022); a specific thank-you lands better than we expect (Kumar & Epley,
 * 2018); asking a question makes people like you more (Huang et al., 2017,
 * Harvard). So: thank them for the piece, ask how it's going, show two things
 * that go with it. No discount, no pitch.
 */
export function writeFollowUp(s: FollowUpSettings, brandName: string, bought: Bought, picks: PickCard[]): FollowUpEmail {
  const name = s.senderName.trim() || "Your name";
  const title = s.senderTitle.trim() || "Merchandising";
  const short = shortName(bought.style);
  const n = picks.length;
  const these = n === 1 ? "this one" : `these ${WORDS[n] ?? n}`;
  const inSize = `${n === 1 ? "It's" : n === 2 ? "Both are" : "All are"}${bought.message === 2 ? " still" : ""} in your size.`;
  const about = s.aboutMe.trim().replace(/([^.!?])$/, "$1.");
  const wear = wearLeft(bought.days, s.lifeYears);
  const wearText = `${wear.years ? `${plural(wear.years, "year")} and ` : ""}${plural(wear.days, "day")}`;
  const auto = bought.message === 2 ? `Checking in on the ${short}` : `How's the ${short}?`;
  const subject = (s.subject.trim() || auto)
    .replace(/\{short\}/g, short)
    .replace(/\{style\}/g, bought.style)
    .replace(/\{days\}/g, String(bought.days));
  const picksLine =
    bought.basis === "came_back" ? `People who bought the ${short} tend to come back for ${these}. ${inSize}` : `I think ${these} would go well with it. ${inSize}`;

  const base = { from: `${name}, ${brandName}`, fromEmail: s.senderEmail.trim(), subject, greeting: `Hi ${FIRST_NAME},`, picks, signoff: [name, `${title}, ${brandName}`] };
  if (bought.message === 2) {
    return {
      ...base,
      preview: "Still going strong?",
      paragraphs: [`It's been ${plural(bought.days, "day")} since you picked up the ${short}. Still going strong?`, picksLine],
      closing: [],
      ps: null,
    };
  }
  return {
    ...base,
    preview: "Quick question.",
    paragraphs: [`Thanks for picking up the ${short} ${plural(bought.days, "day")} ago. How's it wearing?${about ? ` ${about}` : ""}`, picksLine],
    closing: [],
    ps: s.joke && (wear.years > 0 || wear.days > 0) ? `P.S. By our count it has ${wearText} left in it. ${careTip(bought.style)}` : null,
  };
}

export type FollowUp = {
  ref: string;
  number: string;
  firstOrderAt: Date;
  days: number;
  message: 1 | 2;
  style: string | null;
  /** Bold (all-over prints, flock, graphics) or classic: the picks follow it. */
  look: Look | null;
  size: string | null;
  picks: string[];
  basis: "came_back" | "style";
  buyers: number | null;
  heldBack: boolean;
  value: number;
};


/**
 * Who gets the follow-up on each of the next `span` days from `from`: one
 * order so far, and today is their message day. Held-back customers are
 * listed too, marked, so the difference can be measured.
 */
export async function followUpsDue(brandId: string, from = new Date(), span = 1, db?: Queryable) {
  const [model, settings] = await Promise.all([loadModel(brandId, db), loadFollowUpSettings(brandId, db)]);
  if (!model) return { schedule: null, settings, due: [] as FollowUp[] };
  const schedule = secondOrderSchedule(model.notes.secondOrder);
  const offsets = schedule.twoMessages ? [schedule.first, schedule.second] : [schedule.first];
  const start = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const rows = await query<{ customer_ref: string; first_order_at: Date; first_family: string | null; first_size: string | null; value_52w: string; age: number }>(
    `select customer_ref, first_order_at, first_family, first_size, value_52w,
            ($2::date - first_order_at::date) as age
       from customer_values
      where brand_id = $1 and orders = 1 and customer_ref not like 'email:%'
        and ($2::date - first_order_at::date) + $3::int > any($4::int[])
        and ($2::date - first_order_at::date) <= any($4::int[])
      order by value_52w desc`,
    [brandId, start, span, offsets],
    db,
  );
  const { picksDetail, titleOf, lookOfFamily } = await secondOrderCatalog(brandId, db);
  const due: FollowUp[] = [];
  for (const r of rows) {
    const offset = offsets.find((o) => o >= r.age && o < r.age + span);
    if (offset === undefined) continue;
    const chosen = picksDetail(r.first_family, r.first_size, settings.picks);
    due.push({
      ref: r.customer_ref,
      number: customerNumber(r.customer_ref),
      firstOrderAt: new Date(r.first_order_at),
      days: offset,
      message: offset === schedule.first ? 1 : 2,
      style: r.first_family ? titleOf(r.first_family) : null,
      look: lookOfFamily(r.first_family),
      size: r.first_size,
      picks: chosen.handles,
      basis: chosen.basis,
      buyers: chosen.buyers,
      heldBack: inHoldout(LIST, r.customer_ref, LISTS.second_order.holdoutPct),
      value: Number(r.value_52w),
    });
  }
  return { schedule, settings, due };
}

/** Product cards for handles: title, colour, price and the flat photo. */
export async function pickCards(brandId: string, handles: string[], db?: Queryable): Promise<Map<string, PickCard>> {
  if (!handles.length) return new Map();
  const store = await storeUrl(brandId, db);
  const rows = await query<{ handle: string; title: string; color: string | null; price: string | null; image_url: string | null }>(
    `select distinct on (p.handle) p.handle, p.title, v.color, min(v.price) over (partition by p.id)::text as price, p.image_url
       from products p left join variants v on v.product_id = p.id
      where p.brand_id = $1 and p.handle = any($2)
      order by p.handle, p.image_url is null`,
    [brandId, [...new Set(handles)]],
    db,
  );
  return new Map(
    rows.map((r) => [
      r.handle,
      {
        handle: r.handle,
        title: r.title,
        color: r.color,
        price: r.price === null ? null : Number(r.price),
        imageUrl: r.image_url,
        url: store ? `${store}/products/${encodeURIComponent(r.handle)}` : null,
      },
    ]),
  );
}

/** The brand's storefront: its site address if set, else its connected Shopify store. */
export async function storeUrl(brandId: string, db?: Queryable): Promise<string | null> {
  const row = await queryOne<{ site_url: string | null; shop_domain: string | null }>(
    `select b.site_url, (select s.shop_domain from shops s where s.brand_id = b.id and s.uninstalled_at is null order by s.installed_at desc limit 1) as shop_domain
       from brands b where b.id = $1`,
    [brandId],
    db,
  );
  const url = row?.site_url ?? (row?.shop_domain ? `https://${row.shop_domain}` : null);
  return url ? url.replace(/\/+$/, "") : null;
}

/** One day's follow-ups as CSV for the email tool: the id it matches on, the group, and the note in plain text. */
export function followUpCsv(due: FollowUp[], emails: Map<string, FollowUpEmail>) {
  const cell = (v: string | number | null | undefined) => {
    const t = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const header = ["shopify_customer_id", "group", "message", "days_since_order", "style", "look", "size", "pick_1", "pick_2", "pick_3", "from_name", "from_email", "subject", "preview", "body"];
  const lines = due.map((d) => {
    const e = emails.get(d.ref);
    const body = e
      ? [e.greeting, "", ...e.paragraphs.flatMap((p) => [p, ""]), ...e.picks.map((p) => `- ${p.title}${p.url ? `: ${p.url}` : ""}`), "", ...e.closing.flatMap((p) => [p, ""]), ...e.signoff, ...(e.ps ? ["", e.ps] : [])].join("\n")
      : "";
    return [d.number, d.heldBack ? "hold_back" : "send", d.message, d.days, d.style, d.look, d.size, d.picks[0], d.picks[1], d.picks[2], e?.from, e?.fromEmail, e?.subject, e?.preview, body]
      .map(cell)
      .join(",");
  });
  return [header.join(","), ...lines].join("\n") + "\n";
}
