/* Operator rail: asks Operator for this shopper's regional order, then draws cards from the store's own product data. */
(function () {
  function sized(src, width) {
    if (!src) return "";
    return src + (src.indexOf("?") === -1 ? "?" : "&") + "width=" + width;
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  async function product(root, handle) {
    try {
      var res = await fetch(root + "products/" + encodeURIComponent(handle) + ".js", { headers: { Accept: "application/json" } });
      return res.ok ? await res.json() : null;
    } catch (e) {
      return null;
    }
  }

  async function init(box) {
    if (box.dataset.ready) return;
    box.dataset.ready = "1";
    var d = box.dataset;
    var track = box.querySelector(".operator-rail__track");
    if (!d.endpoint || !track) return;

    var url = new URL(d.endpoint.replace(/\/+$/, "") + "/api/storefront/rail");
    url.searchParams.set("shop", d.shop);
    url.searchParams.set("count", d.count || "12");
    if (d.country) url.searchParams.set("country", d.country);
    if (d.category) url.searchParams.set("category", d.category);
    var preview = new URLSearchParams(location.search).get("operator_region");
    if (preview) url.searchParams.set("region", preview);
    // Set by the Operator pixel, and only for shoppers who allow analytics.
    try {
      var sid = window.localStorage.getItem("operator_sid");
      if (sid) url.searchParams.set("sid", sid);
    } catch (e) {}

    var data;
    try {
      var res = await fetch(url.toString(), { credentials: "omit" });
      if (!res.ok) throw new Error(res.status);
      data = await res.json();
    } catch (e) {
      box.hidden = true;
      return;
    }

    var root = d.root || "/";
    var money;
    try {
      money = new Intl.NumberFormat(d.locale || document.documentElement.lang || "en", { style: "currency", currency: d.currency || "USD" });
    } catch (e) {
      money = { format: function (n) { return n.toFixed(2); } };
    }
    var items = await Promise.all(
      data.items.map(async function (it) {
        var p = await product(root, it.handle);
        if (p && p.available === false) return null;
        var v = p && (p.variants.find(function (x) { return String(x.id) === it.variantId && x.available; }) ||
          p.variants.find(function (x) { return x.available; }) || p.variants[0]);
        return {
          title: p ? p.title : it.title,
          colour: it.color,
          badge: d.badges === "false" ? null : it.badge,
          image: (v && v.featured_image && v.featured_image.src) || (p && p.featured_image) || it.imageUrl,
          price: v ? v.price / 100 : it.price,
          href: root + "products/" + it.handle + (v ? "?variant=" + v.id : ""),
        };
      }),
    );

    track.textContent = "";
    items.filter(Boolean).forEach(function (it) {
      var card = el("a", "operator-card");
      card.href = it.href;
      card.setAttribute("role", "listitem");
      var media = el("div", "operator-card__media");
      if (it.image) {
        var img = el("img");
        img.src = sized(it.image, 600);
        img.alt = it.title + (it.colour ? ", " + it.colour : "");
        img.loading = "lazy";
        media.appendChild(img);
      }
      if (it.badge) media.appendChild(el("span", "operator-card__badge" + (/^Just sold/.test(it.badge) ? " is-hot" : ""), it.badge));
      card.appendChild(media);
      card.appendChild(el("span", "operator-card__title", it.title));
      if (it.price != null) card.appendChild(el("span", "operator-card__price", money.format(it.price)));
      track.appendChild(card);
    });
    track.removeAttribute("aria-busy");
    if (!track.children.length) box.hidden = true;
  }

  function initAll() {
    document.querySelectorAll("[data-operator-rail]").forEach(init);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initAll);
  else initAll();
  document.addEventListener("shopify:section:load", initAll);
})();
