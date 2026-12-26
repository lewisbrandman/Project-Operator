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
};

export const DEFAULT_FOLLOW_UP: FollowUpSettings = {
  senderName: "",
  senderTitle: "",
  senderEmail: "",
  subject: "Two to go with your {style}",
  picks: 2,
  lifeYears: 10,
  joke: true,
};

export const FIRST_NAME = "{{ first_name }}";
const LIST = "second_order";

export async function loadFollowUpSettings(brandId: string, db?: Queryable): Promise<FollowUpSettings> {
  const row = await queryOne<{ settings: Partial<FollowUpSettings> }>(`select settings from follow_up_settings where brand_id = $1`, [brandId], db);
  return { ...DEFAULT_FOLLOW_UP, ...(row?.settings ?? {}) };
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

export type PickCard = { handle: string; title: string; color: string | null; price: number | null; imageUrl: string | null };

export type FollowUpEmail = {
  from: string;
  fromEmail: string;
  subject: string;
  greeting: string;
  paragraphs: string[];
  picks: PickCard[];
  signoff: string[];
};

/** The note one customer gets. Placeholders stand where the brand has not said who it comes from yet. */
export function writeFollowUp(
  s: FollowUpSettings,
  brandName: string,
  bought: { style: string; days: number; message: 1 | 2 },
  picks: PickCard[],
): FollowUpEmail {
  const name = s.senderName.trim() || "Your name";
  const title = s.senderTitle.trim() || "Your title";
  const n = WORDS[picks.length] ?? String(picks.length);
  const wear = wearLeft(bought.days, s.lifeYears);
  const opening =
    bought.message === 2
      ? `I wrote a little while back. It's now been ${plural(bought.days, "day")} since you picked up the ${bought.style}.`
      : `Thank you for shopping with us. It's been ${plural(bought.days, "day")} since you picked up the ${bought.style}.`;
  const joke =
    s.joke && (wear.years > 0 || wear.days > 0)
      ? ` By our count it has ${wear.years ? `${plural(wear.years, "year")} and ` : ""}${plural(wear.days, "day")} of wear left in it, but it could use some company.`
      : "";
  return {
    from: `${name}, ${brandName}`,
    fromEmail: s.senderEmail.trim(),
    subject: s.subject.replace(/\{style\}/g, bought.style).replace(/\{picks\}/g, n),
    greeting: `Hi ${FIRST_NAME},`,
    paragraphs: [
      `${opening}${joke}`,
      picks.length ? `Here ${picks.length === 1 ? "is one" : `are ${n}`} we think suit${picks.length === 1 ? "s" : ""} your style:` : "",
    ].filter(Boolean),
    picks,
    signoff: [name, `${title}, ${brandName}`],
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
  const { picksFor, titleOf, lookOfFamily } = await secondOrderCatalog(brandId, db);
  const due: FollowUp[] = [];
  for (const r of rows) {
    const offset = offsets.find((o) => o >= r.age && o < r.age + span);
    if (offset === undefined) continue;
    due.push({
      ref: r.customer_ref,
      number: customerNumber(r.customer_ref),
      firstOrderAt: new Date(r.first_order_at),
      days: offset,
      message: offset === schedule.first ? 1 : 2,
      style: r.first_family ? titleOf(r.first_family) : null,
      look: lookOfFamily(r.first_family),
      size: r.first_size,
      picks: picksFor(r.first_family, r.first_size, settings.picks),
      heldBack: inHoldout(LIST, r.customer_ref, LISTS.second_order.holdoutPct),
      value: Number(r.value_52w),
    });
  }
  return { schedule, settings, due };
}

/** Product cards for handles: title, colour, price and the flat photo. */
export async function pickCards(brandId: string, handles: string[], db?: Queryable): Promise<Map<string, PickCard>> {
  if (!handles.length) return new Map();
  const rows = await query<{ handle: string; title: string; color: string | null; price: string | null; image_url: string | null }>(
    `select distinct on (p.handle) p.handle, p.title, v.color, min(v.price) over (partition by p.id)::text as price, p.image_url
       from products p left join variants v on v.product_id = p.id
      where p.brand_id = $1 and p.handle = any($2)
      order by p.handle, p.image_url is null`,
    [brandId, [...new Set(handles)]],
    db,
  );
  return new Map(rows.map((r) => [r.handle, { handle: r.handle, title: r.title, color: r.color, price: r.price === null ? null : Number(r.price), imageUrl: r.image_url }]));
}

/** One day's follow-ups as CSV for the email tool: the id it matches on, the group, and the note in plain text. */
export function followUpCsv(due: FollowUp[], emails: Map<string, FollowUpEmail>) {
  const cell = (v: string | number | null | undefined) => {
    const t = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const header = ["shopify_customer_id", "group", "message", "days_since_order", "style", "look", "size", "pick_1", "pick_2", "pick_3", "from_name", "from_email", "subject", "body"];
  const lines = due.map((d) => {
    const e = emails.get(d.ref);
    const body = e ? [e.greeting, ...e.paragraphs, ...e.picks.map((p) => `- ${p.title}`), "", ...e.signoff].join("\n") : "";
    return [d.number, d.heldBack ? "hold_back" : "send", d.message, d.days, d.style, d.look, d.size, d.picks[0], d.picks[1], d.picks[2], e?.from, e?.fromEmail, e?.subject, body]
      .map(cell)
      .join(",");
  });
  return [header.join(","), ...lines].join("\n") + "\n";
}
