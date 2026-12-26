import { sizedImage } from "@/components/ProductArt";
import { TabInputs } from "@/components/TabInputs";
import { requireSession } from "@/lib/auth";
import { fmtInt, fmtMoney, fmtMoneyShort } from "@/lib/format";
import { customersKept, WINDOWS } from "@/lib/hub/value";
import { FIRST_NAME, followUpsDue, pickCards, writeFollowUp } from "@/lib/marketing/follow-up";
import { MarketingViews } from "../MarketingViews";
import { saveFollowUp } from "./actions";

export const metadata = { title: "Follow-Up Email" };

const pct1 = (v: number) => `${(v * 100).toFixed(1)}%`;

export default async function FollowUpPage() {
  const session = await requireSession();
  const brand = session.brandName.replace(/\s*\(.*\)\s*$/, "");
  const [today, week, kept] = await Promise.all([
    followUpsDue(session.brandId),
    followUpsDue(session.brandId, new Date(), 7),
    customersKept(session.brandId),
  ]);
  const { settings, schedule, due } = today;
  const sending = due.filter((d) => !d.heldBack);
  // Shows the note at its best: a buyer whose picks are what their style's buyers came back for, if there is one.
  const pool = [...sending, ...week.due.filter((d) => !d.heldBack)];
  const sample = pool.find((d) => d.basis === "came_back" && d.picks.length >= settings.picks) ?? pool.find((d) => d.picks.length >= settings.picks) ?? pool[0] ?? null;
  const cards = await pickCards(session.brandId, [...due, ...(sample ? [sample] : [])].flatMap((d) => d.picks));
  const email = sample
    ? writeFollowUp(
        settings,
        brand,
        { style: sample.style ?? "last order", days: sample.days, message: sample.message, look: sample.look, size: sample.size, basis: sample.basis, buyers: sample.buyers },
        sample.picks.map((h) => cards.get(h)).filter((c) => !!c),
      )
    : null;
  const result = kept.lists.find((l) => l.list === "second_order");
  const rate = (back: number, n: number) => (n ? back / n : 0);

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="display">Follow-Up Email</h1>
        </div>
        <MarketingViews on="follow_up" />
      </div>

      <div className="tiles">
        <div className="tile">
          <div className="label">Going out today</div>
          <div className="value">{fmtInt(sending.length)}</div>
          <div className="delta">{fmtInt(due.length - sending.length)} held back</div>
        </div>
        <div className="tile">
          <div className="label">Next 7 days</div>
          <div className="value">{fmtInt(week.due.filter((d) => !d.heldBack).length)}</div>
          <div className="delta">
            {schedule ? `Day ${schedule.first}: when customers come back on their own${schedule.twoMessages ? ` · again at day ${schedule.second}` : ""}` : "Needs customers"}
          </div>
        </div>
        <div className="tile">
          <div className="label">Came back in {WINDOWS.outreachBackDays} days</div>
          <div className="value">{result ? pct1(rate(result.backMessaged, result.messaged)) : "—"}</div>
          <div className="delta">{result ? `${pct1(rate(result.backHeld, result.held))} of those held back` : "No sends yet"}</div>
        </div>
        <div className="tile">
          <div className="label">Kept by it, 6 months</div>
          <div className="value">{result ? fmtInt(Math.max(0, Math.round(result.kept))) : "—"}</div>
          <div className="delta">{result ? `${fmtMoneyShort(Math.max(0, result.extraSales))} in extra sales` : ""}</div>
        </div>
      </div>

      <section className="section two-col">
        <div>
          <div className="section-head">
            <div>
              <h2 className="title">The email</h2>
            </div>
            {sample && <span className="label">Customer {sample.number}</span>}
          </div>
          {email ? (
            <article className="email-preview" aria-label="Email preview">
              <dl className="email-head">
                <dt>From</dt>
                <dd>
                  {email.from}
                  {email.fromEmail ? <span className="muted"> &lt;{email.fromEmail}&gt;</span> : null}
                </dd>
                <dt>Subject</dt>
                <dd>
                  <strong>{email.subject}</strong>
                  <span className="muted"> · {email.preview}</span>
                </dd>
              </dl>
              <div className="email-body">
                <p>
                  Hi <span className="merge" title="Filled in by your email tool">{FIRST_NAME.replace(/[{}\s]/g, "").replace("_", " ")}</span>,
                </p>
                {email.paragraphs.map((p) => (
                  <p key={p}>{p}</p>
                ))}
                {email.picks.length > 0 && (
                  <div className={`email-picks n${email.picks.length}`}>
                    {email.picks.map((p) => {
                      const inner = (
                        <>
                          {p.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={sizedImage(p.imageUrl, 480)} alt={p.title} loading="lazy" />
                          ) : (
                            <div className="email-pick-blank" />
                          )}
                          <div className="email-pick-title">{p.title}</div>
                          <div className="email-pick-meta">
                            {p.color ? `${p.color} · ` : ""}
                            {p.price !== null ? fmtMoney(p.price) : ""}
                          </div>
                          {p.url ? <span className="email-pick-cta">Have a look</span> : null}
                        </>
                      );
                      return p.url ? (
                        <a key={p.handle} className="email-pick" href={p.url} target="_blank" rel="noopener noreferrer">
                          {inner}
                        </a>
                      ) : (
                        <div key={p.handle} className="email-pick">
                          {inner}
                        </div>
                      );
                    })}
                  </div>
                )}
                {email.closing.map((p) => (
                  <p key={p}>{p}</p>
                ))}
                <p className="email-signoff">
                  {email.signoff.map((l) => (
                    <span key={l}>{l}</span>
                  ))}
                </p>
                {email.ps ? <p className="email-ps">{email.ps}</p> : null}
              </div>
            </article>
          ) : (
            <div className="panel empty">No one due yet. Needs customers on orders.</div>
          )}
        </div>

        <div>
          <div className="section-head">
            <div>
              <h2 className="title">Today</h2>
            </div>
            {due.length > 0 && (
              <a className="btn small" href="/marketing/follow-up/today">
                Download today&apos;s list
              </a>
            )}
          </div>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Bought</th>
                  <th>Picks</th>
                  <th>Group</th>
                </tr>
              </thead>
              <tbody>
                {due.slice(0, 14).map((d) => (
                  <tr key={d.ref}>
                    <td className="mono">{d.number}</td>
                    <td>
                      {d.style ?? "—"}
                      <div className="reason">
                        {d.look ? `${d.look === "bold" ? "Bold" : "Classic"} · ` : ""}
                        {fmtInt(d.days)} days ago{d.size ? ` · ${d.size}` : ""}
                        {d.message === 2 ? " · second note" : ""}
                      </div>
                    </td>
                    <td className="small-text">
                      {d.picks.map((h) => cards.get(h)?.title ?? h).join(", ") || "—"}
                      {d.picks.length ? <div className="reason">{d.basis === "came_back" ? "What its buyers came back for" : "Same look"}</div> : null}
                    </td>
                    <td>{d.heldBack ? <span className="muted">Held back</span> : "Sending"}</td>
                  </tr>
                ))}
                {due.length === 0 && (
                  <tr>
                    <td colSpan={4} className="empty">
                      No one reaches their day today.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {due.length > 14 && <div className="muted small-text" style={{ marginTop: 8 }}>And {fmtInt(due.length - 14)} more in the download.</div>}

          <dl className="facts" style={{ marginTop: 16 }}>
            <dt>Runs</dt>
            <dd>Every morning</dd>
            <dt>Sends through</dt>
            <dd>Your email tool, not connected yet</dd>
            <dt>First name</dt>
            <dd>From your email tool</dd>
          </dl>
        </div>
      </section>

      <details className="panel form-panel section" id="follow-up-settings" open={!settings.senderName}>
        <summary>
          <span className="title">Who it&apos;s from</span>
          <span className="label">{settings.senderName ? settings.senderName : "Not set"}</span>
        </summary>
        <form action={saveFollowUp} className="sender-form">
          <div className="row">
            <label className="field">
              <span className="label">Name</span>
              <input type="text" name="senderName" defaultValue={settings.senderName} placeholder="Someone on the merchandising team" maxLength={80} />
            </label>
            <label className="field">
              <span className="label">Title</span>
              <input type="text" name="senderTitle" defaultValue={settings.senderTitle} placeholder="Merchandising" maxLength={80} />
            </label>
            <label className="field">
              <span className="label">Their email</span>
              <input type="email" name="senderEmail" defaultValue={settings.senderEmail} placeholder="replies come here" maxLength={200} />
            </label>
          </div>
          <div className="row wide">
            <label className="field">
              <span className="label">A line about you (optional, in your words)</span>
              <input type="text" name="aboutMe" defaultValue={settings.aboutMe} placeholder="Mine's the burgundy one." maxLength={140} />
            </label>
          </div>
          <div className="row wide">
            <label className="field">
              <span className="label">Subject</span>
              <input type="text" name="subject" defaultValue={settings.subject} placeholder={`Automatic, e.g. "${email?.subject ?? "What Angus owners buy next"}"`} maxLength={120} />
            </label>
          </div>
          <div className="row small">
            <label className="field">
              <span className="label">Picks</span>
              <select name="picks" defaultValue={String(settings.picks)}>
                <option value="2">Two</option>
                <option value="3">Three</option>
              </select>
            </label>
            <label className="field">
              <span className="label">Lasts (years)</span>
              <input name="lifeYears" type="number" min={1} max={30} defaultValue={settings.lifeYears} />
            </label>
            <label className="field checkbox">
              <input name="joke" type="checkbox" defaultChecked={settings.joke} />
              <span>Wear-left P.S.</span>
            </label>
            <button className="btn small" type="submit" disabled={session.role === "member"}>
              Save
            </button>
          </div>
        </form>
      </details>

      <TabInputs tab="marketing" />
    </>
  );
}
