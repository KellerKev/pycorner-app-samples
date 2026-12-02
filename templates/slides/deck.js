// Markdown deck -> slides.
//
//   ---                      optional front matter: title, author, theme, aspect
//   title: My talk
//   theme: light             light | dark | brand
//   aspect: 16:9             16:9 | 4:3
//   ---
//   # First slide
//   ---                      a line with only --- starts the next slide
//   ## Two columns
//   Left side
//   |||                      a line with only ||| starts the next column
//   Right side
//   Note: speaker notes      everything after a line starting with "Note:" is for the speaker
//
// Layouts follow from the content: the first slide with a big heading is the title slide, a
// slide with only a heading (and maybe one short line) is a section title, a slide with only an
// image (and maybe a heading) shows the image across the whole slide.

import hljs from "./lib/hljs/core.min.js";
import python from "./lib/hljs/python.min.js";
import javascript from "./lib/hljs/javascript.min.js";
import sql from "./lib/hljs/sql.min.js";
import bash from "./lib/hljs/bash.min.js";
import json from "./lib/hljs/json.min.js";
import xml from "./lib/hljs/xml.min.js";
import css from "./lib/hljs/css.min.js";
import { esc } from "./lib/ui.js";
import { renderChart } from "./chart.js";

for (const [name, lang] of Object.entries({ python, javascript, sql, bash, json, xml, css })) hljs.registerLanguage(name, lang);

// markdown-it is loaded by index.html (lib/markdown-it.min.js). Raw HTML in a deck is shown as
// text, never run (html: false).
const md = window.markdownit({
  html: false,
  linkify: true,
  typographer: true,
  highlight(code, lang) {
    if (lang && hljs.getLanguage(lang)) {
      try { return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value; } catch { /* plain below */ }
    }
    return esc(code);
  },
});

// Links open in a new tab, so the deck stays where it is.
const defaultLink = md.renderer.rules.link_open || ((tokens, i, opts, env, self) => self.renderToken(tokens, i, opts));
md.renderer.rules.link_open = (tokens, i, opts, env, self) => {
  tokens[i].attrSet("target", "_blank");
  tokens[i].attrSet("rel", "noopener");
  return defaultLink(tokens, i, opts, env, self);
};

// ```chart and ```poll blocks become a chart and a poll; other fences are code.
const defaultFence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, i, opts, env, self) => {
  const tok = tokens[i];
  const kind = tok.info.trim().split(/\s+/)[0].toLowerCase();
  if (kind === "chart") {
    const inner = env.width - 176;                               // the slide minus its side padding
    return renderChart(tok.content, env.columns > 1
      ? { w: Math.round((inner - 56 * (env.columns - 1)) / env.columns), h: 400 }
      : { w: inner, h: 430 });
  }
  if (kind === "poll") {
    const poll = parsePoll(tok.content);
    env.polls.push(poll);
    return renderPoll(poll, env.texts);
  }
  // long code gets a smaller font so it still fits on the slide
  const lines = tok.content.replace(/\n$/, "").split("\n").length;
  const fit = lines > 15 ? " code-xs" : lines > 11 ? " code-s" : lines > 8 ? " code-m" : "";
  const html = defaultFence(tokens, i, opts, env, self);
  return html.replace("<pre>", `<pre class="code${fit}"${kind ? ` data-lang="${esc(kind)}"` : ""}>`);
};

// ─── front matter and splitting ─────────────────────────────────────────────

const FENCE = /^\s*(```|~~~)/;

export function parseDeck(source) {
  let text = String(source || "").replace(/\r\n?/g, "\n");
  let meta = {};
  let offset = 0;                                              // lines taken by the front matter
  const fm = text.match(/^---\n([\s\S]*?)\n---[ \t]*(\n|$)/);
  if (fm && fm[1].split("\n").every((l) => !l.trim() || /^[A-Za-z][\w-]*\s*:/.test(l))) {
    for (const line of fm[1].split("\n")) {
      const m = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
      if (m) meta[m[1].toLowerCase()] = m[2].trim().replace(/^["']|["']$/g, "");
    }
    offset = fm[0].split("\n").length - 1;
    text = text.slice(fm[0].length);
  }

  const chunks = [{ lines: [], start: offset }];
  let fence = null;
  text.split("\n").forEach((line, n) => {
    const f = line.match(FENCE);
    if (f) fence = fence ? (line.trim().startsWith(fence) ? null : fence) : f[1];
    if (!fence && /^---\s*$/.test(line)) chunks.push({ lines: [], start: offset + n + 1 });
    else chunks[chunks.length - 1].lines.push(line);
  });

  const slides = chunks
    .map((c) => ({ ...splitNotes(c.lines), start: c.start }))
    .filter((s, i, all) => s.body.trim() || s.notes.trim() || all.length === 1);
  return { meta, slides };
}

/** Body and speaker notes of one slide. */
function splitNotes(lines) {
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const f = lines[i].match(FENCE);
    if (f) fence = fence ? (lines[i].trim().startsWith(fence) ? null : fence) : f[1];
    const m = !fence && lines[i].match(/^Notes?:\s?(.*)$/i);
    if (m) return { body: lines.slice(0, i).join("\n"), notes: [m[1], ...lines.slice(i + 1)].join("\n").trim() };
  }
  return { body: lines.join("\n"), notes: "" };
}

/** The columns of a slide body (split at lines with only |||). */
function splitColumns(body) {
  const cols = [[]];
  let fence = null;
  for (const line of body.split("\n")) {
    const f = line.match(FENCE);
    if (f) fence = fence ? (line.trim().startsWith(fence) ? null : fence) : f[1];
    if (!fence && /^\s*\|\|\|\s*$/.test(line)) cols.push([]);
    else cols[cols.length - 1].push(line);
  }
  return cols.map((c) => c.join("\n"));
}

// ─── one slide to HTML ──────────────────────────────────────────────────────

/**
 * Render a parsed deck.  Returns [{html, layout, notesHtml, polls, title, start}].
 * texts: the words used on poll blocks (from app.config.json); width: the slide's design width.
 */
export function renderDeck(deck, texts = {}, width = 1280) {
  let titleUsed = false;
  return deck.slides.map((s, index) => {
    const cols = splitColumns(s.body);
    const env = { polls: [], texts, columns: cols.length, width };
    let layout = "content";
    let html;

    if (cols.length > 1) {
      // a heading at the top of the first column goes across all columns
      const m = cols[0].match(/^\s*(#{1,3} .*)\n?/);
      const head = m ? md.render(m[1], env) : "";
      if (m) cols[0] = cols[0].slice(m[0].length);
      html = `${head}<div class="columns cols-${cols.length}">${cols.map((c) => `<div class="column">${md.render(c, env)}</div>`).join("")}</div>`;
      layout = "columns";
    } else {
      const tokens = md.parse(s.body, env);
      const { kind, blocks } = classify(tokens);
      html = md.renderer.render(tokens, md.options, env);
      const titleLike = blocks[0]?.type === "heading" && firstHeading(tokens) === "h1"
        && blocks.every((b) => b.type === "heading" || b.type === "paragraph") && blocks.length <= 5;
      if (index === 0 && !titleUsed && titleLike) { layout = "title"; titleUsed = true; }
      else if (kind === "heading") layout = "section";
      else if (kind === "image") layout = "image";
    }
    return {
      html,
      layout,
      notesHtml: s.notes ? md.render(s.notes, { polls: [], texts }) : "",
      notes: s.notes,
      polls: env.polls,
      title: headingText(s.body) || `${index + 1}`,
      start: s.start,
    };
  });
}

/** kind: "heading" (only headings and at most one short paragraph), "image" (an image alone), or "content". */
function classify(tokens) {
  const blocks = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.level !== 0 || t.type.endsWith("_close")) continue;
    if (t.type === "heading_open") blocks.push({ type: "heading" });
    else if (t.type === "paragraph_open") {
      const inline = tokens[i + 1];
      const kids = (inline.children || []).filter((k) => !(k.type === "text" && !k.content.trim()) && k.type !== "softbreak");
      const imageOnly = kids.length === 1 && kids[0].type === "image";
      blocks.push({ type: imageOnly ? "image" : "paragraph", length: inline.content.length });
    } else blocks.push({ type: t.type });
  }
  const headings = blocks.filter((b) => b.type === "heading").length;
  const images = blocks.filter((b) => b.type === "image").length;
  const paras = blocks.filter((b) => b.type === "paragraph");
  const others = blocks.length - headings - images - paras.length;
  if (images === 1 && !paras.length && !others && headings <= 1) return { kind: "image", blocks };
  if (headings >= 1 && !images && !others && paras.length <= 1 && (paras[0]?.length ?? 0) < 140) return { kind: "heading", blocks };
  return { kind: "content", blocks };
}

function firstHeading(tokens) {
  return tokens.find((t) => t.type === "heading_open")?.tag || "";
}

function headingText(body) {
  const m = body.match(/^\s*#{1,6}\s+(.+)$/m);
  return m ? m[1].replace(/[*_`]/g, "").trim() : "";
}

// ─── polls ──────────────────────────────────────────────────────────────────
//
//   ```poll
//   id: lunch               (optional; otherwise made from the question and options)
//   Where do we eat?
//   - Pizza
//   - Salad
//   ```

export function parsePoll(src) {
  let id = "";
  const question = [];
  const options = [];
  for (const raw of src.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const idm = line.match(/^id\s*:\s*(.+)$/i);
    if (idm && !question.length && !options.length) { id = idm[1].trim(); continue; }
    const opt = line.match(/^(?:[-*+]|\d+[.)])\s+(.*)$/);
    if (opt) options.push(opt[1].trim());
    else question.push(line.replace(/^#+\s*/, ""));
  }
  const q = question.join(" ") || "Your vote";
  return { id: (id || `p-${hash(`${q}|${options.join("|")}`)}`).slice(0, 80), question: q, options };
}

function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

export function renderPoll(poll, texts = {}) {
  const opts = poll.options.map((o, i) => `
    <li><button type="button" class="poll-opt" data-opt="${i}">
      <span class="poll-bar" style="width:0%"></span>
      <span class="poll-label">${md.renderInline(o)}</span>
      <span class="poll-count"><b>0</b><small>0%</small></span>
    </button></li>`).join("");
  return `<div class="poll" data-poll="${esc(poll.id)}">
    <div class="poll-main">
      <div class="poll-q">${md.renderInline(poll.question)}</div>
      <ol class="poll-options">${opts}</ol>
      <div class="poll-total"><span data-total>0</span> <span data-word>${esc(texts.votes || "votes")}</span><span class="poll-mine" hidden> · ${esc(texts.you_voted || "You voted")}</span></div>
    </div>
    <div class="poll-qr" aria-hidden="true"><div class="qr" data-qr></div><div class="poll-scan">${esc(texts.scan_to_vote || "Scan to vote")}</div></div>
  </div>`;
}
