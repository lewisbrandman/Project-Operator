import { register } from "@shopify/web-pixels-extension";

/**
 * Sends Operator counts of what shoppers do with each style. Only the variant
 * and, for adds and purchases, the quantity leave the page: no client id,
 * customer, cart or checkout details.
 */
type OperatorEvent = { t: "impression" | "view" | "add" | "purchase"; v: string; q?: number };

register(({ analytics, settings }) => {
  const endpoint = String(settings.endpoint ?? "");
  const shop = String(settings.shop ?? "");
  if (!endpoint || !shop) return;

  let queue: OperatorEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!queue.length) return;
    const events = queue.slice(0, 100);
    queue = queue.slice(100);
    // text/plain avoids a CORS preflight; keepalive lets it finish as the page unloads.
    fetch(endpoint, { method: "POST", body: JSON.stringify({ shop, events }), keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(() => {});
    if (queue.length) flush();
  };
  const add = (event: OperatorEvent) => {
    queue.push(event);
    if (queue.length >= 100) flush();
    else if (!timer) timer = setTimeout(flush, 3000);
  };

  analytics.subscribe("collection_viewed", (event) => {
    // The first 48 cards: about what a shopper scrolls past on one page.
    for (const variant of event.data.collection.productVariants.slice(0, 48)) if (variant.id) add({ t: "impression", v: variant.id });
  });
  analytics.subscribe("product_viewed", (event) => {
    const id = event.data.productVariant?.id;
    if (id) add({ t: "view", v: id });
  });
  analytics.subscribe("product_added_to_cart", (event) => {
    const line = event.data.cartLine;
    if (line?.merchandise?.id) add({ t: "add", v: line.merchandise.id, q: line.quantity });
  });
  analytics.subscribe("checkout_completed", (event) => {
    for (const item of event.data.checkout.lineItems ?? []) if (item.variant?.id) add({ t: "purchase", v: item.variant.id, q: item.quantity });
    flush();
  });
});
