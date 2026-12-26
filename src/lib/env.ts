import { z } from "zod";

/**
 * Environment is read lazily so that `next build` and unit tests do not need
 * production secrets. Each getter throws a clear error when a value is missing.
 */
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  APP_URL: z.string().url().default("http://localhost:3000"),
  OPERATOR_ENCRYPTION_KEY: z.string().optional(),
  SHOPIFY_API_KEY: z.string().optional(),
  SHOPIFY_API_SECRET: z.string().optional(),
  SHOPIFY_API_VERSION: z.string().default("2026-10"),
  SHOPIFY_SCOPES: z
    .string()
    .default("read_products,read_inventory,read_locations,read_orders,read_all_orders,write_inventory,write_inventory_transfers,write_pixels,read_customer_events,read_customers"),
  CRON_SECRET: z.string().optional(),
  /** Sign in with Google: an OAuth web client from the Google Auth Platform. */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** Operator's own team, comma separated: they see every brand. */
  OPERATOR_STAFF_EMAILS: z.string().default(""),
  /**
   * Read the province and country of online orders' shipping addresses so
   * online sales count in their region. Needs Shopify's protected customer
   * data access for addresses; off by default.
   */
  /**
   * Read each order's email and phone to match one person's customer records
   * (see marketing/identity.ts). They become salted keys on arrival and are
   * never stored. Needs Shopify's protected customer data access for email and
   * phone; off by default.
   */
  SHOPIFY_READ_CUSTOMER_CONTACT: z
    .enum(["true", "false", "1", "0", ""])
    .default("false")
    .transform((v) => v === "true" || v === "1"),
  SHOPIFY_READ_SHIPPING_REGION: z
    .enum(["true", "false", "1", "0", ""])
    .default("false")
    .transform((v) => v === "true" || v === "1"),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** On Vercel, the public address defaults to the project's production domain. */
function withHostDefaults(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (source.APP_URL) return source;
  const host = source.VERCEL_PROJECT_PRODUCTION_URL || source.VERCEL_URL;
  return host ? { ...source, APP_URL: `https://${host}` } : source;
}

export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(withHostDefaults(process.env));
    if (!parsed.success) {
      const missing = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
      throw new Error(`Invalid environment: ${missing}. See .env.example.`);
    }
    cached = parsed.data;
  }
  return cached;
}

export function requireEnv<K extends keyof Env>(key: K): NonNullable<Env[K]> {
  const value = env()[key];
  if (value === undefined || value === null || value === "") {
    throw new Error(`${String(key)} is not set. See .env.example.`);
  }
  return value as NonNullable<Env[K]>;
}

/** Test hook: forget the cached environment after changing process.env. */
export function resetEnvCache() {
  cached = undefined;
}
