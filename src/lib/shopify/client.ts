import { apiVersion } from "./config";
import { getAccessToken, type ShopRecord } from "./tokens";

export class ShopifyGraphqlError extends Error {
  constructor(
    message: string,
    readonly errors: unknown,
  ) {
    super(message);
  }
}

type GraphqlResponse<T> = {
  data?: T;
  errors?: { message: string; extensions?: { code?: string } }[];
  extensions?: { cost?: { throttleStatus?: { currentlyAvailable: number; restoreRate: number } } };
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Calls the Admin GraphQL API. Retries throttling (HTTP 429 or a THROTTLED
 * error) and transient 5xx responses with backoff. Throws on GraphQL errors;
 * callers check `userErrors` on mutations themselves.
 */
export async function adminGraphql<T>(
  shop: ShopRecord,
  query: string,
  variables: Record<string, unknown> = {},
  opts: { maxAttempts?: number } = {},
): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 5;
  for (let attempt = 1; ; attempt++) {
    const token = await getAccessToken(shop);
    const response = await fetch(`https://${shop.domain}/admin/api/${apiVersion()}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
    });
    const retryable = response.status === 429 || response.status >= 500;
    if (retryable && attempt < maxAttempts) {
      await sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)));
      continue;
    }
    if (!response.ok) throw new ShopifyGraphqlError(`Shopify HTTP ${response.status} from ${shop.domain}`, null);
    const body = (await response.json()) as GraphqlResponse<T>;
    const throttled = body.errors?.some((e) => e.extensions?.code === "THROTTLED");
    if (throttled && attempt < maxAttempts) {
      const status = body.extensions?.cost?.throttleStatus;
      const wait = status ? Math.ceil((100 / Math.max(status.restoreRate, 1)) * 1000) : 2000 * attempt;
      await sleep(Math.min(30_000, wait));
      continue;
    }
    if (body.errors?.length) {
      throw new ShopifyGraphqlError(body.errors.map((e) => e.message).join("; "), body.errors);
    }
    return body.data as T;
  }
}

export function assertNoUserErrors(result: { userErrors?: { field?: string[] | null; message: string }[] }, what: string) {
  if (result.userErrors?.length) {
    throw new Error(`${what}: ${result.userErrors.map((e) => e.message).join("; ")}`);
  }
}
