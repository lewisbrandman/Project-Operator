import "./_env";
import { closePool, query, queryOne } from "../src/lib/db";
import { hashPassword, randomToken } from "../src/lib/crypto";

/**
 * Creates a user (or resets their password) and gives them access to a brand,
 * creating the brand if needed. Prints a generated password when none is given.
 *
 *   npm run user:create -- --email you@brand.com --name "Your Name" --brand "Brand name" [--password ...] [--role owner]
 */
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = arg("email")?.trim().toLowerCase();
  const name = arg("name") ?? email;
  const brandName = arg("brand");
  const role = arg("role") ?? "owner";
  if (!email || !brandName) throw new Error('Usage: npm run user:create -- --email you@brand.com --name "Name" --brand "Brand"');
  const password = arg("password") ?? randomToken(12);

  const brand =
    // Never the demo brand: a real brand with the same name gets its own record.
    (await queryOne<{ id: string }>(`select id from brands where name = $1 and not is_demo order by created_at limit 1`, [brandName])) ??
    (await queryOne<{ id: string }>(`insert into brands (name) values ($1) returning id`, [brandName]));
  const user = await queryOne<{ id: string }>(
    `insert into users (email, name, password_hash) values ($1, $2, $3)
     on conflict (email) do update set password_hash = excluded.password_hash, name = excluded.name
     returning id`,
    [email, name, await hashPassword(password)],
  );
  await query(
    `insert into memberships (user_id, brand_id, role) values ($1, $2, $3)
     on conflict (user_id, brand_id) do update set role = excluded.role`,
    [user!.id, brand!.id, role],
  );
  console.log(`User ${email} can sign in to ${brandName} as ${role}.`);
  if (!arg("password")) console.log(`Generated password: ${password}`);
}

main()
  .catch((error) => {
    console.error(error.message ?? error);
    process.exitCode = 1;
  })
  .finally(closePool);
