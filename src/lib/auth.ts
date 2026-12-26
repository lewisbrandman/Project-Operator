import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { query, queryOne } from "./db";
import { randomToken, sha256Hex, verifyPassword } from "./crypto";
import { daysBehind, keepDemoCurrent } from "./demo-clock";
import { clearScenarioCache } from "./scenarios/load";

const COOKIE_NAME = "operator_session";
const SESSION_DAYS = 14;

export type Session = {
  userId: string;
  email: string;
  name: string;
  brandId: string;
  brandName: string;
  isDemoBrand: boolean;
  /** For a demo brand: the moment its made-up data reads as of. */
  demoAsOf: Date | null;
  role: "owner" | "admin" | "member";
};

/** Checks an email and password. Returns the user and their first brand, or null. */
export async function authenticate(email: string, password: string) {
  const user = await queryOne<{ id: string; password_hash: string }>(
    `select id, password_hash from users where email = $1`,
    [email.trim().toLowerCase()],
  );
  if (!user || !(await verifyPassword(password, user.password_hash))) return null;
  const membership = await queryOne<{ brand_id: string }>(
    `select brand_id from memberships where user_id = $1 order by brand_id limit 1`,
    [user.id],
  );
  if (!membership) return null;
  return { userId: user.id, brandId: membership.brand_id };
}

export async function createSession(userId: string, brandId: string) {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
  await query(`insert into sessions (token_hash, user_id, brand_id, expires_at) values ($1, $2, $3, $4)`, [
    sha256Hex(token),
    userId,
    brandId,
    expires,
  ]);
  const jar = await cookies();
  jar.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires,
  });
}

export async function getSession(): Promise<Session | null> {
  const jar = await cookies();
  const token = jar.get(COOKIE_NAME)?.value;
  if (!token) return null;
  const row = await queryOne<{
    user_id: string;
    email: string;
    name: string;
    brand_id: string;
    brand_name: string;
    is_demo: boolean;
    demo_as_of: Date | null;
    role: Session["role"];
  }>(
    `select s.user_id, u.email, u.name, s.brand_id, b.name as brand_name, b.is_demo, b.demo_as_of, m.role
       from sessions s
       join users u on u.id = s.user_id
       join brands b on b.id = s.brand_id
       join memberships m on m.user_id = s.user_id and m.brand_id = s.brand_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [sha256Hex(token)],
  );
  if (!row) return null;
  return {
    userId: row.user_id,
    email: row.email,
    name: row.name,
    brandId: row.brand_id,
    brandName: row.brand_name,
    isDemoBrand: row.is_demo,
    demoAsOf: row.demo_as_of,
    role: row.role,
  };
}

/** For pages and server actions: the signed-in session, or a redirect to /login. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect("/login");
  // A demo's made-up history moves to today once a day has passed. Every page
  // and the layout come through here, and the brand row is locked while it
  // moves, so nothing reads it halfway.
  // If the move fails, the page still opens on yesterday's dates.
  if (session.isDemoBrand && session.demoAsOf && daysBehind(session.demoAsOf) >= 1) {
    try {
      if (await keepDemoCurrent(session.brandId)) clearScenarioCache(session.brandId);
    } catch (error) {
      console.error("demo clock: could not move the demo to today", error);
    }
  }
  return session;
}

/** Moves the signed-in person to another of their brands. False if they don't belong to it. */
export async function switchBrand(userId: string, brandId: string): Promise<boolean> {
  const jar = await cookies();
  const token = jar.get(COOKIE_NAME)?.value;
  if (!token) return false;
  const rows = await query(
    `update sessions s set brand_id = $3
      where s.token_hash = $1 and s.user_id = $2
        and exists (select 1 from memberships m where m.user_id = $2 and m.brand_id = $3)
      returning 1`,
    [sha256Hex(token), userId, brandId],
  );
  return rows.length > 0;
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(COOKIE_NAME)?.value;
  if (token) await query(`delete from sessions where token_hash = $1`, [sha256Hex(token)]);
  jar.delete(COOKIE_NAME);
}
