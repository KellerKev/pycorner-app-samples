// Turning other formats into safe editor HTML and back: a sanitiser for imported or stored HTML,
// Markdown -> HTML (import, AI answers) and HTML -> Markdown (export).

import { esc } from "./lib/ui.js";

// ─── sanitising HTML: only what the editor knows survives ───────────────────

const KEEP = new Set(["P", "BR", "H1", "H2", "H3", "STRONG", "B", "EM", "I", "U", "S", "STRIKE", "DEL", "CODE", "PRE", "BLOCKQUOTE",
  "UL", "OL", "LI", "A", "IMG", "TABLE", "THEAD", "TBODY", "TR", "TD", "TH", "SPAN", "DIV"]);
const DROP = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "NOSCRIPT", "TEMPLATE", "SVG", "MATH", "FORM", "INPUT", "BUTTON",
  "SELECT", "TEXTAREA", "LINK", "META", "HEAD", "TITLE", "CANVAS", "VIDEO", "AUDIO", "SOURCE", "FRAME", "FRAMESET", "APPLET", "BASE"]);
const RENAME = { H4: "H3", H5: "H3", H6: "H3", INS: "U", MARK: "SPAN", KBD: "CODE", SAMP: "CODE", TT: "CODE" };
const SAFE_CLASS = /^ql-(align-(center|right|justify)|indent-[1-8]|code-block|code-block-container)$/;
const SAFE_IMG = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;

export function safeHref(href) {
  const h = String(href || "").trim();
  return /^(https?:|mailto:|tel:)/i.test(h) || /^#[\w-]*$/.test(h) ? h : "";
}

/** Any HTML -> HTML with only the editor's formats; scripts, styles, events and remote images are gone. */
export function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");   // nothing in here runs
  clean(doc.body, doc);
  return doc.body.innerHTML;
}

function clean(node, doc) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) { child.remove(); continue; }
    let el = child;
    if (DROP.has(el.tagName)) { el.remove(); continue; }
    if (RENAME[el.tagName]) {
      const n = doc.createElement(RENAME[el.tagName]);
      while (el.firstChild) n.append(el.firstChild);
      el.replaceWith(n);
      el = n;
    }
    // bold/italic written as styles (pasted from other programs) become tags
    const style = el.getAttribute("style") || "";
    if (el.tagName === "SPAN" && /font-weight:\s*(bold|[6-9]00)/i.test(style)) el = wrapIn(el, "STRONG", doc);
    if (el.tagName === "SPAN" && /font-style:\s*italic/i.test(style)) el = wrapIn(el, "EM", doc);
    if (!KEEP.has(el.tagName)) {
      clean(el, doc);
      const block = /^(SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|NAV|FIGURE|FIGCAPTION|ADDRESS|DL|DT|DD|CENTER)$/.test(el.tagName);
      if (block) { const p = doc.createElement("p"); while (el.firstChild) p.append(el.firstChild); el.replaceWith(p); }
      else el.replaceWith(...el.childNodes);
      continue;
    }
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const ok =
        (name === "href" && el.tagName === "A" && safeHref(attr.value)) ||
        (name === "src" && el.tagName === "IMG" && SAFE_IMG.test(attr.value)) ||
        (name === "alt" && el.tagName === "IMG") ||
        (name === "data-list" && el.tagName === "LI" && /^(bullet|ordered|checked|unchecked)$/.test(attr.value)) ||
        (name === "data-checked" && /^(true|false)$/.test(attr.value)) ||
        (name === "data-row" && (el.tagName === "TD" || el.tagName === "TH") && /^[\w-]{1,40}$/.test(attr.value)) ||
        (name === "class" && attr.value.split(/\s+/).every((c) => SAFE_CLASS.test(c)));
      if (!ok) el.removeAttribute(attr.name);
    }
    if (el.tagName === "IMG" && !el.getAttribute("src")) { el.remove(); continue; }   // remote pictures are never loaded
    if (el.tagName === "A") { el.setAttribute("rel", "noopener noreferrer"); el.setAttribute("target", "_blank"); }
    clean(el, doc);
  }
}
function wrapIn(el, tag, doc) {
  const w = doc.createElement(tag);
  el.replaceWith(w);
  w.append(el);
  el.removeAttribute("style");
  return el;
}

// ─── Markdown -> HTML (a small, safe subset: what the editor can show) ──────

function inlineMd(text) {
  const codes = [];
  let s = esc(text).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s
    .replace(/!\[([^\]]*)\]\((data:image\/[^)\s]+)\)/g, (_, alt, src) => (SAFE_IMG.test(src) ? `<img alt="${alt}" src="${src}">` : ""))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
      const h = safeHref(href.replace(/&amp;/g, "&"));
      return h ? `<a href="${esc(h)}">${label}</a>` : label;
    })
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_([^_\s][^_]*)_(?![_\w])/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<s>$1</s>")
    .replace(/&lt;u&gt;(.*?)&lt;\/u&gt;/g, "<u>$1</u>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
}

export function mdToHtml(md) {
  const lines = String(md).replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  const listStack = [];          // [{type, indent}]
  const closeLists = (indent = -1) => {
    while (listStack.length && listStack[listStack.length - 1].indent > indent) out.push(`</${listStack.pop().type}>`);
  };
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (/^\s*```/.test(line)) {                       // a code block
      closeLists();
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      i++;
      out.push(`<pre>${esc(code.join("\n"))}</pre>`);
      continue;
    }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      closeLists();
      const level = Math.min(3, m[1].length);
      out.push(`<h${level}>${inlineMd(m[2].replace(/\s+#+\s*$/, ""))}</h${level}>`);
      i++; continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { closeLists(); out.push("<p><br></p>"); i++; continue; }
    if (/^\s*>/.test(line)) {
      closeLists();
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      for (const q of quote) out.push(`<blockquote>${inlineMd(q)}</blockquote>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || "")) {   // a table
      closeLists();
      const row = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = row(line);
      i += 2;
      let html = "<table><tbody>" + `<tr>${head.map((c) => `<td><strong>${inlineMd(c)}</strong></td>`).join("")}</tr>`;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) html += `<tr>${row(lines[i++]).map((c) => `<td>${inlineMd(c)}</td>`).join("")}</tr>`;
      out.push(html + "</tbody></table>");
      continue;
    }
    if ((m = /^(\s*)([-*+]|\d+[.)])\s+(\[( |x|X)\]\s+)?(.*)$/.exec(line))) {
      const indent = m[1].replace(/\t/g, "    ").length;
      const type = /\d/.test(m[2]) ? "ol" : "ul";
      closeLists(indent);
      const top = listStack[listStack.length - 1];
      if (!top || top.indent < indent) { listStack.push({ type, indent }); out.push(`<${type}>`); }
      else if (top.type !== type) { out.push(`</${listStack.pop().type}>`); listStack.push({ type, indent }); out.push(`<${type}>`); }
      const check = m[3] ? (m[4].trim() ? ' data-list="checked"' : ' data-list="unchecked"') : "";
      out.push(`<li${check}>${inlineMd(m[5])}</li>`);
      i++; continue;
    }
    if (!line.trim()) { closeLists(); i++; continue; }
    closeLists();
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !/^(\s*([-*+]|\d+[.)])\s|#{1,6}\s|\s*>|\s*```|\s*\|)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${para.map(inlineMd).join("<br>")}</p>`);
  }
  closeLists();
  return out.join("");
}

/** Plain text -> paragraphs */
export function textToHtml(text) {
  return String(text).replace(/\r\n?/g, "\n").split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
}

// ─── HTML -> Markdown (export) ──────────────────────────────────────────────

export function htmlToMd(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  return blocks(doc.body, 0).replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function inline(node) {
  let s = "";
  for (const n of node.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) { s += n.textContent.replace(/ /g, " ").replace(/([*_`[\]\\~])/g, "\\$1"); continue; }
    if (n.nodeType !== Node.ELEMENT_NODE) continue;
    const t = n.tagName;
    const inner = inline(n);
    if (t === "STRONG" || t === "B") s += wrapMd(inner, "**");
    else if (t === "EM" || t === "I") s += wrapMd(inner, "*");
    else if (t === "S" || t === "DEL" || t === "STRIKE") s += wrapMd(inner, "~~");
    else if (t === "U") s += inner ? `<u>${inner}</u>` : "";
    else if (t === "CODE") s += "`" + n.textContent.replace(/`/g, "'") + "`";
    else if (t === "A") s += `[${inner}](${n.getAttribute("href") || ""})`;
    else if (t === "IMG") s += `![${n.getAttribute("alt") || ""}](${n.getAttribute("src") || ""})`;
    else if (t === "BR") s += "  \n";
    else if (t === "INPUT") continue;
    else s += inner;
  }
  return s;
}
function wrapMd(text, mark) {
  if (!text.trim()) return text;
  const lead = text.match(/^\s*/)[0], trail = text.match(/\s*$/)[0];
  return lead + mark + text.trim() + mark + trail;
}

function blocks(node, depth) {
  let out = "";
  for (const n of node.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) { if (n.textContent.trim()) out += inline({ childNodes: [n] }) + "\n\n"; continue; }
    if (n.nodeType !== Node.ELEMENT_NODE) continue;
    const t = n.tagName;
    if (/^H[1-6]$/.test(t)) out += "#".repeat(+t[1]) + " " + inline(n).trim() + "\n\n";
    else if (t === "P" || t === "DIV") { const s = inline(n).trim(); out += (s ? s : "") + "\n\n"; }
    else if (t === "BLOCKQUOTE") out += inline(n).split("\n").map((l) => "> " + l).join("\n") + "\n\n";
    else if (t === "PRE") out += "```\n" + n.textContent.replace(/ /g, " ").replace(/\n$/, "") + "\n```\n\n";
    else if (t === "UL" || t === "OL") out += list(n, depth) + (depth ? "" : "\n");
    else if (t === "TABLE") out += table(n) + "\n\n";
    else if (t === "HR") out += "---\n\n";
    else if (t === "IMG") out += inline({ childNodes: [n] }) + "\n\n";
    else out += blocks(n, depth);
  }
  return out;
}
function list(el, depth) {
  let out = "", n = 1;
  for (const li of el.children) {
    if (li.tagName !== "LI") continue;
    const kind = li.getAttribute("data-list");
    const box = li.querySelector(":scope > input[type=checkbox]");
    let marker = el.tagName === "OL" || kind === "ordered" ? `${n++}.` : "-";
    if (kind === "checked" || box?.checked) marker = "- [x]";
    else if (kind === "unchecked" || box) marker = "- [ ]";
    const nested = [...li.children].filter((c) => c.tagName === "UL" || c.tagName === "OL");
    const clone = li.cloneNode(true);
    for (const c of [...clone.children]) if (c.tagName === "UL" || c.tagName === "OL") c.remove();
    out += "  ".repeat(depth) + marker + " " + inline(clone).trim() + "\n";
    for (const sub of nested) out += list(sub, depth + 1);
  }
  return out;
}
function table(el) {
  const rows = [...el.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => inline(c).trim().replace(/\|/g, "\\|").replace(/\n/g, " ")));
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r) => [...r, ...Array(width - r.length).fill("")];
  const line = (r) => "| " + pad(r).join(" | ") + " |";
  return [line(rows[0]), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join("\n");
}
