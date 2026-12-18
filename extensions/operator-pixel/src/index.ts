import { register } from "@shopify/web-pixels-extension";

/**
 * Sends Operator what shoppers do with each style: the variant and, for adds
 * and purchases, the quantity; the path of each page and the host that sent
 * the shopper. Shopify loads this pixel only for shoppers who allow analytics,
 * and only then does it send Shopify's browser id, which Operator stores as a
 * salted hash and keeps 30 days. No customer, cart or checkout details leave
 * the page.
 *
 * It also leaves the browser id in the store's localStorage, where the
 * Operator rail reads it to order products for this shopper. The id is removed
 * if the shopper withdraws analytics consent.
 */
type OperatorEvent =
  | { t: "impression" | "view" | "add" | "purchase"; v: string; q?: number }
  | { t: "page"; p: string; r?: string };

const SID_KEY = "operator_sid";

register(({ analytics, browser, customerPrivacy, settings }) => {
  const endpoint = String(settings.endpoint ?? "");
  const shop = String(settings.shop ?? "");
  if (!endpoint || !shop) return;

  let queue: OperatorEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sid: string | undefined;
  let stored = false;
  const remember = (clientId: string | undefined) => {
    if (!clientId || sid === clientId) return;
    sid = clientId;
    if (!stored) {
      stored = true;
      browser.localStorage.setItem(SID_KEY, clientId).catch(() => {});
    }
  };
  customerPrivacy.subscribe("visitorConsentCollected", (event) => {
    if (!event.customerPrivacy.analyticsProcessingAllowed) {
      sid = undefined;
      browser.localStorage.removeItem(SID_KEY).catch(() => {});
    }
  });

  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!queue.length) return;
    const events = queue.slice(0, 100);
    queue = queue.slice(100);
    // text/plain avoids a CORS preflight; keepalive lets it finish as the page unloads.
    fetch(endpoint, { method: "POST", body: JSON.stringify({ shop, sid, events }), keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(() => {});
    if (queue.length) flush();
  };
  const add = (event: OperatorEvent) => {
    queue.push(event);
    if (queue.length >= 100) flush();
    else if (!timer) timer = setTimeout(flush, 3000);
  };

  analytics.subscribe("page_viewed", (event) => {
    remember(event.clientId);
    const doc = event.context.document;
    let r: string | undefined;
    try {
      const host = doc.referrer ? new URL(doc.referrer).hostname : "";
      // Only where the shopper came from, and nothing when they came from the store itself.
      r = host && host !== doc.location.hostname ? host : undefined;
    } catch {
      r = undefined;
    }
    add({ t: "page", p: doc.location.pathname, r });
  });
  analytics.subscribe("collection_viewed", (event) => {
    remember(event.clientId);
    // The first 48 cards: about what a shopper scrolls past on one page.
    for (const variant of event.data.collection.productVariants.slice(0, 48)) if (variant.id) add({ t: "impression", v: variant.id });
  });
  analytics.subscribe("product_viewed", (event) => {
    remember(event.clientId);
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
