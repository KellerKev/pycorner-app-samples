// Puts the app's name, logo and colour on the page: from app.config.json, overridden by the
// brand of the storefront the app was installed from (settings.brand).
//
//   applyBrand(settings)  sets <title>, the CSS variable --accent, and fills
//   [data-brand-name] (text) and [data-brand-logo] (an <img>, hidden without a logo).

export function brandOf(settings) {
  const config = settings.config || {};
  const brand = settings.brand || {};
  return {
    name: brand.name || config.title || document.title || "App",
    logo: brand.logo_url || config.logo || "",
    accent: validColor(brand.accent) || validColor(config.accent) || "#4f46e5",
  };
}

export function applyBrand(settings) {
  const b = brandOf(settings);
  const config = settings.config || {};
  document.title = config.title || b.name;
  const root = document.documentElement.style;
  root.setProperty("--accent", b.accent);
  root.setProperty("--accent-ink", readableOn(b.accent));
  for (const el of document.querySelectorAll("[data-brand-name]")) el.textContent = b.name;
  for (const el of document.querySelectorAll("[data-brand-logo]")) {
    if (b.logo) { el.src = b.logo; el.alt = b.name; el.hidden = false; } else { el.hidden = true; }
  }
  return b;
}

function validColor(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim() : "";
}

// White or near-black text, whichever reads better on the accent colour.
function readableOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.45 ? "#111318" : "#ffffff";
}
