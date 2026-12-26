import { TabInputs } from "@/components/TabInputs";
import { COHORT_RAMP, CurveLine, NO_RECORD, StackedBars } from "@/components/Charts";
import { requireSession } from "@/lib/auth";
import { fmt1, fmtInt, fmtMoney, fmtPct } from "@/lib/format";
import { AUDIT_COHORT_AGES, customerBase, type Group, type revenueByCohort } from "@/lib/marketing/audit";
import { secondOrderSchedule } from "@/lib/marketing/customers";
import { loadModel } from "@/lib/marketing/queries";
import { MarketingViews } from "./MarketingViews";
import { TabAssumptions } from "@/components/scenarios/ScenarioSection";

export const metadata = { title: "Customer Base" };

const fmtDay = (d: Date) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Toronto" });
const monthShort = (d: Date) => d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
const monthLong = (d: Date) => d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const signed = (v: number) => `${v >= 0 ? "+" : "−"}${fmtMoney(Math.abs(v))}`;
const signedPct = (v: number) => `${v >= 0 ? "+" : "−"}${Math.round(Math.abs(v) * 100)}%`;
const change = (now: number, before: number) => (before ? (now - before) / before : null);
const DECILE_NAME = ["Top tenth", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth", "Bottom tenth"];

/** Apparel benchmarks from vendor panels, not peer-reviewed: a guide until the brand's own numbers replace them. */
const BENCHMARK = { reorderWithinYear: 0.26 };

export default async function CustomerBasePage() {
  const session = await requireSession();
  const [base, model] = await Promise.all([customerBase(session.brandId), loadModel(session.brandId)]);
  const { periods } = base;

  const header = (
    <div className="section-head">
      <div>
        <h1 className="display">Customer Base</h1>
      </div>
      <div style={{ textAlign: "right" }}>
        <MarketingViews on="base" />
        {periods ? (
          <div className="label" style={{ marginTop: 10 }}>
            Last {periods.weeks} weeks to {fmtDay(periods.current.to)} · against the {periods.weeks} before
          </div>
        ) : null}
      </div>
    </div>
  );

  if (!periods) {
    return (
      <>
        {header}
        <div className="panel empty">Needs 26 weeks of store and online orders.</div>
      </>
    );
  }

  const { deciles, split, curve, cohorts, layers, people } = base;
  const { current: cur, previous: prev } = split;
  const total = (p: typeof cur) => p.new.revenue + p.existing.revenue + p.unidentified;
  const salesChange = change(total(cur), total(prev));
  const retail = deciles.revenue + deciles.unidentified;
  const noRecordShare = retail ? deciles.unidentified / retail : 0;
  const schedule = model ? secondOrderSchedule(model.notes.secondOrder) : null;
  const year = periods.weeks === 52;
  const thisLabel = year ? "This year" : `Last ${periods.weeks} weeks`;
  const lastLabel = year ? "Last year" : `${periods.weeks} weeks before`;
  const maxShare = Math.max(...deciles.deciles.map((d) => d.share), 0.01);

  return (
    <>
      {header}

      <div className="tiles three">
        <div className="tile">
          <div className="label">Customers, {thisLabel.toLowerCase()}</div>
          <div className="value">{fmtInt(deciles.customers)}</div>
          <div className="delta">
            {cur.new.customers + cur.existing.customers ? fmtPct(cur.new.customers / (cur.new.customers + cur.existing.customers)) : "—"} new in
            the period · {fmtPct(deciles.oneOrderShare)} placed one order
          </div>
        </div>
        <div className="tile">
          <div className="label">Top tenth of customers</div>
          <div className="value">{fmtPct(deciles.top10)}</div>
          <div className="delta">
            of their sales · top fifth {fmtPct(deciles.top20)}, bottom half {fmtPct(deciles.bottom50)}
          </div>
        </div>
        <div className="tile">
          <div className="label">Bought again within {curve ? (curve.horizon === 365 ? "a year" : `${curve.horizon} days`) : "a year"}</div>
          <div className="value">{curve ? fmtPct(curve.share) : "—"}</div>
          <div className="delta">
            {curve
              ? `Of ${fmtInt(curve.customers)} customers${curve.horizon === 365 ? ` · apparel about ${fmtPct(BENCHMARK.reorderWithinYear)}` : ""}`
              : "Not enough history yet"}
          </div>
        </div>
        <div className="tile">
          <div className="label">Typical wait for a second order</div>
          <div className="value">{curve?.median === null || !curve ? "—" : `${Math.round(curve.median)} days`}</div>
          <div className="delta">
            {curve?.p25 != null && curve.p90 != null
              ? `A quarter by day ${Math.round(curve.p25)} · nine in ten by day ${Math.round(curve.p90)}`
              : "No second orders yet"}
          </div>
        </div>
        <div className="tile">
          <div className="label">Sales, {thisLabel.toLowerCase()} against {lastLabel.toLowerCase()}</div>
          <div className="value">{salesChange === null ? "—" : signedPct(salesChange)}</div>
          <div className="delta">
            New customers {signed(cur.new.revenue - prev.new.revenue)} · returning {signed(cur.existing.revenue - prev.existing.revenue)}
          </div>
        </div>
        <div className="tile">
          <div className="label">
            <span className={`dot ${noRecordShare > 0.2 ? "warn" : "good"}`} />
            Sales with no customer record
          </div>
          <div className="value">{fmtPct(noRecordShare)}</div>
          <div className="delta">Mostly store sales with no customer taken at the till</div>
        </div>
      </div>

      <section className="section" id="people">
        <div className="section-head">
          <h2 className="title">One customer per person</h2>
          <span className="label">Joined by email or phone, never by name</span>
        </div>
        <div className="tiles">
          <div className="tile">
            <div className="label">Customer records</div>
            <div className="value">{fmtInt(people.records)}</div>
            <div className="delta">Guest checkouts included</div>
          </div>
          <div className="tile">
            <div className="label">People</div>
            <div className="value">{fmtInt(people.people)}</div>
            <div className="delta">
              {fmtInt(people.multiRecordPeople)} with more than one record
            </div>
          </div>
          <div className="tile">
            <div className="label">Records joined to a person</div>
            <div className="value">{fmtInt(people.merged)}</div>
            <div className="delta">
              {fmtInt(people.byEmail)} by email · {fmtInt(people.byPhone)} by phone
            </div>
          </div>
          <div className="tile">
            <div className="label">
              <span className={`dot ${people.records && people.withoutKeys / people.records > 0.5 ? "warn" : "good"}`} />
              Records with no email or phone
            </div>
            <div className="value">{people.records ? fmtPct(people.withoutKeys / people.records) : "—"}</div>
            <div className="delta">
              {people.withoutKeys === people.records && people.records
                ? "Matching is off: turn it on in Settings"
                : `${fmtInt(people.guestOrdersMatched)} guest orders matched`}
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="title">Where the value sits</h2>
          <span className="label">Customers by spend, {thisLabel.toLowerCase()}, in tenths</span>
        </div>
        <div className="panel table-wrap">
          <table className="middle">
            <thead>
              <tr>
                <th>Customers</th>
                <th className="right">How many</th>
                <th className="bar-cell">Share of their sales</th>
                <th className="right">Spent each</th>
                <th className="right">Orders each</th>
              </tr>
            </thead>
            <tbody>
              {deciles.deciles.map((d) => (
                <tr key={d.decile}>
                  <td>{DECILE_NAME[d.decile - 1]}</td>
                  <td className="right">{fmtInt(d.customers)}</td>
                  <td className="bar-cell">
                    <div className="with-bar">
                      <span className="decile-bar" style={{ width: `${(d.share / maxShare) * 100}%` }} />
                      <span className="nowrap">{fmtPct(d.share)}</span>
                    </div>
                  </td>
                  <td className="right">{fmtMoney(d.avgSpend)}</td>
                  <td className="right">{fmt1(d.avgOrders)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="title">New or returning</h2>
        </div>
        <div className="panel table-wrap">
          <table className="middle">
            <thead>
              <tr>
                <th />
                <th className="right">{lastLabel}</th>
                <th className="right">{thisLabel}</th>
                <th className="right">Change</th>
              </tr>
            </thead>
            <tbody>
              <GroupRows name="New customers" before={prev.new} now={cur.new} />
              <GroupRows name="Returning customers" before={prev.existing} now={cur.existing} />
              <tr className="group-row">
                <td>
                  <strong>No customer record</strong>
                </td>
                <td className="right">{fmtMoney(prev.unidentified)}</td>
                <td className="right">{fmtMoney(cur.unidentified)}</td>
                <td className="right">
                  <Change now={cur.unidentified} before={prev.unidentified} />
                </td>
              </tr>
              <tr className="group-row total-row">
                <td>
                  <strong>All store and online sales</strong>
                </td>
                <td className="right">{fmtMoney(total(prev))}</td>
                <td className="right">{fmtMoney(total(cur))}</td>
                <td className="right">
                  <Change now={total(cur)} before={total(prev)} />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {curve ? (
        <section className="section">
          <div className="section-head">
            <h2 className="title">Time to a second order</h2>
          </div>
          <div className="two-col chart-row">
            <CurveLine
              title={`Share with a second order, by days since the first (${fmtInt(curve.customers)} customers)`}
              points={curve.points.map((p) => ({ x: p.day, y: p.share }))}
              marks={
                schedule
                  ? [
                      { x: schedule.first, label: `First message · day ${schedule.first}` },
                      ...(schedule.twoMessages ? [{ x: schedule.second, label: `Second · day ${schedule.second}` }] : []),
                    ].filter((m) => m.x <= curve.horizon)
                  : []
              }
              xLabel={(d) => `By day ${d}`}
            />
            <div className="panel" style={{ padding: "18px 22px" }}>
              <dl className="facts">
                <dt>Back within {curve.horizon} days</dt>
                <dd>{fmtPct(curve.share)}</dd>
                <dt>Median gap</dt>
                <dd>{curve.median === null ? "—" : `${Math.round(curve.median)} days`}</dd>
                <dt>Three in four by</dt>
                <dd>{curve.p75 === null ? "—" : `day ${Math.round(curve.p75)}`}</dd>
                {schedule ? (
                  <>
                    <dt>Second order messages</dt>
                    <dd>Day {schedule.first}{schedule.twoMessages ? ` and ${schedule.second}` : ""}</dd>
                    <dt>Lapsed after</dt>
                    <dd>Day {schedule.stop}</dd>
                  </>
                ) : null}
              </dl>
            </div>
          </div>
        </section>
      ) : null}

      {cohorts.length ? (
        <section className="section">
          <div className="section-head">
            <h2 className="title">Cohorts at the same age</h2>
            <span className="label">By quarter of first order</span>
          </div>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>First order in</th>
                  <th className="right">Customers</th>
                  {AUDIT_COHORT_AGES.map((d) => (
                    <th key={d} className="right" title={`Share who placed a second order within ${d} days of their first`}>
                      Back by {d === 365 ? "a year" : `day ${d}`}
                    </th>
                  ))}
                  <th className="right">First 90 days, each</th>
                  <th className="right" title="Predicted net sales over the next 52 weeks, per customer">
                    Next 52 weeks
                  </th>
                </tr>
              </thead>
              <tbody>
                {[...cohorts].reverse().map((c) => (
                  <tr key={c.quarter}>
                    <td className="nowrap">
                      {c.quarter}
                      {c.holiday ? (
                        <span className="tag quiet" style={{ marginLeft: 8 }} title="Mostly holiday customers, who tend to order less afterwards">
                          Holiday
                        </span>
                      ) : null}
                    </td>
                    <td className="right">{fmtInt(c.customers)}</td>
                    {c.reordered.map((r, i) => (
                      <td key={i} className="right">
                        {r === null ? <span className="muted">—</span> : fmtPct(r)}
                      </td>
                    ))}
                    <td className="right">{c.spend90 === null ? <span className="muted">—</span> : fmtMoney(c.spend90)}</td>
                    <td className="right">{fmtMoney(c.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {layers ? (
        <section className="section">
          <div className="section-head">
            <h2 className="title">Sales by when the customer first bought</h2>
            <span className="label">
              {monthLong(layers.months[0]!.month)} to {monthLong(layers.months[layers.months.length - 1]!.month)}
            </span>
          </div>
          <div className="two-col chart-row">
            <StackedBars
              title="Monthly sales by the half-year of each customer's first order"
              series={layers.bands}
              colors={[...COHORT_RAMP.slice(0, layers.bands.length - 1), NO_RECORD]}
              bars={layers.months.map((m) => ({
                label: monthShort(m.month) === "Jan" ? `Jan ${m.month.getUTCFullYear()}` : monthShort(m.month),
                title: monthLong(m.month),
                values: m.values,
              }))}
            />
            <LayerNotes layers={layers} />
          </div>
        </section>
      ) : null}
      <TabInputs tab="marketing" />
      <TabAssumptions tab="marketing" />
    </>
  );
}

function LayerNotes({ layers }: { layers: NonNullable<Awaited<ReturnType<typeof revenueByCohort>>> }) {
  const last = layers.months[layers.months.length - 1]!;
  const sum = last.values.reduce((a, b) => a + b, 0) || 1;
  const k = layers.bands.length;
  const newest = last.values[k - 2]!;
  const earlier = last.values.slice(0, k - 2).reduce((a, b) => a + b, 0);
  const none = last.values[k - 1]!;
  return (
    <div className="panel" style={{ padding: "18px 22px" }}>
      <dl className="facts">
        <dt>{monthLong(last.month)}</dt>
        <dd />
        <dt>Newest half-year&apos;s customers</dt>
        <dd>{fmtPct(newest / sum)}</dd>
        <dt>Earlier customers</dt>
        <dd>{fmtPct(earlier / sum)}</dd>
        <dt>No customer record</dt>
        <dd>{fmtPct(none / sum)}</dd>
      </dl>
    </div>
  );
}

function Change({ now, before }: { now: number; before: number }) {
  const c = change(now, before);
  if (c === null) return <span className="muted">—</span>;
  if (Math.round(c * 100) === 0) return <span>0%</span>;
  return <span className={c > 0 ? "good-text" : "bad-text"}>{signedPct(c)}</span>;
}

function GroupRows({ name, before, now }: { name: string; before: Group; now: Group }) {
  const each = (g: Group) => (g.customers ? g.orders / g.customers : 0);
  const per = (g: Group) => (g.orders ? g.revenue / g.orders : 0);
  return (
    <>
      <tr className="group-row">
        <td>
          <strong>{name}</strong>
        </td>
        <td className="right">{fmtMoney(before.revenue)}</td>
        <td className="right">{fmtMoney(now.revenue)}</td>
        <td className="right">
          <Change now={now.revenue} before={before.revenue} />
        </td>
      </tr>
      {[
        ["Customers", fmtInt(before.customers), fmtInt(now.customers), now.customers, before.customers],
        ["Orders each", fmt1(each(before)), fmt1(each(now)), each(now), each(before)],
        ["Spend per order", fmtMoney(per(before)), fmtMoney(per(now)), per(now), per(before)],
      ].map(([label, b, n, nv, bv]) => (
        <tr key={label as string} className="sub-row">
          <td className="muted">{label}</td>
          <td className="right">{b}</td>
          <td className="right">{n}</td>
          <td className="right">
            <Change now={nv as number} before={bv as number} />
          </td>
        </tr>
      ))}
    </>
  );
}
