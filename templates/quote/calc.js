// The quote arithmetic. All amounts are whole minor units (cents) so nothing is lost to
// floating point; percentages and VAT rates are handled in hundredths of a percent.

/** Money helpers for one currency and locale. */
export function makeMoney(currency, locale) {
  const fmt = new Intl.NumberFormat(locale || undefined, { style: "currency", currency });
  const digits = fmt.resolvedOptions().maximumFractionDigits;   // 2 for EUR, 0 for JPY, 3 for KWD
  const factor = 10 ** digits;
  return {
    currency,
    digits,
    /** 24.5 -> 2450 */
    toMinor: (major) => Math.round(Number((Number(major) * factor).toPrecision(12))),
    /** 2450 -> "€24.50" (in the chosen locale) */
    format: (minor) => fmt.format(minor / factor),
    /** 2450 -> "24.50" (for CSV and plain text) */
    plain: (minor) => (minor / factor).toFixed(digits),
  };
}

/** a / b rounded half away from zero, for integers. */
export function divRound(a, b) {
  const sign = Math.sign(a) * Math.sign(b);
  const x = Math.abs(a), y = Math.abs(b);
  return sign * Math.floor((x * 2 + y) / (y * 2));
}

/** 21 -> 2100, 7.7 -> 770 (hundredths of a percent) */
const bp = (percent) => Math.round(Number(percent || 0) * 100);

/** Percentage of an amount in minor units, rounded to the cent. */
export const percentOf = (minor, percent) => divRound(minor * bp(percent), 10000);

/** The tier that applies to a value (tiers: [{from, percent}]), or null. */
export function tierFor(tiers, value) {
  let best = null;
  for (const t of tiers || []) if (value >= Number(t.from) && (!best || Number(t.from) > Number(best.from))) best = t;
  return best;
}

/** The next tier above a value, or null. */
export function nextTier(tiers, value) {
  return (tiers || []).filter((t) => Number(t.from) > value).sort((a, b) => a.from - b.from)[0] || null;
}

/**
 * Work out a quote.
 *   lines:  [{unit_minor, qty, rate}]   rate = VAT percent of that line
 *   opts:   {volume: {applies_to, tiers}, extra_percent, toMajor}
 * Returns the amount of every line and the totals, all in minor units.
 */
export function calculate(lines, { volume = {}, extra_percent = 0, toMajor = (m) => m / 100 } = {}) {
  const perLine = volume.applies_to === "quantity";
  const out = lines.map((l) => {
    const qtyMilli = Math.round(Number(l.qty || 0) * 1000);
    const gross = divRound(l.unit_minor * qtyMilli, 1000);
    const tier = perLine ? tierFor(volume.tiers, Number(l.qty || 0)) : null;
    const discount = tier ? percentOf(gross, tier.percent) : 0;
    return { gross, discount, discount_percent: tier ? Number(tier.percent) : 0, amount: gross - discount, rate: Number(l.rate || 0) };
  });

  const subtotal = out.reduce((s, l) => s + l.amount, 0);
  const subTier = perLine ? null : tierFor(volume.tiers, toMajor(subtotal));
  const volumeDiscount = subTier ? percentOf(subtotal, subTier.percent) : 0;
  const extraDiscount = percentOf(subtotal - volumeDiscount, extra_percent);
  const net = subtotal - volumeDiscount - extraDiscount;

  // VAT per rate: the order-wide discounts are shared out over the rates in proportion.
  const groups = new Map();
  for (const l of out) groups.set(l.rate, (groups.get(l.rate) || 0) + l.amount);
  const shares = allocate(volumeDiscount + extraDiscount, [...groups.values()]);
  const vat = [...groups.keys()].map((rate, i) => {
    const base = [...groups.values()][i] - shares[i];
    return { rate, base, amount: percentOf(base, rate) };
  }).sort((a, b) => b.rate - a.rate);
  const vatTotal = vat.reduce((s, v) => s + v.amount, 0);

  return {
    lines: out,
    subtotal,
    volume_percent: subTier ? Number(subTier.percent) : 0,
    volume_discount: volumeDiscount,
    extra_percent: Number(extra_percent || 0),
    extra_discount: extraDiscount,
    net,
    vat,
    vat_total: vatTotal,
    total: net + vatTotal,
  };
}

/** Split an amount over weights so the parts add up exactly (largest remainder). */
export function allocate(amount, weights) {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (!sum || !amount) return weights.map(() => 0);
  const raw = weights.map((w) => (amount * w) / sum);
  const parts = raw.map(Math.floor);
  let left = amount - parts.reduce((s, p) => s + p, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length; k++, left--) parts[order[k][1]]++;
  return parts;
}
