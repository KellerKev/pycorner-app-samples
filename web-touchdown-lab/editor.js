// A light code editor: a textarea over a highlighted copy, line numbers, Tab and Ctrl+Enter.

const KW = new Set("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(" "));
const BUILTIN = new Set("True False None abs min max round int float str len range print isinstance dict list tuple set sum any all enumerate zip sorted getattr".split(" "));

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function highlightPython(src) {
  const re = /("""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(#[^\n]*)|\b(\d+\.?\d*(?:e[+-]?\d+)?)\b|\b([A-Za-z_]\w*)\b/g;
  let out = "", last = 0, m, prev = "";
  while ((m = re.exec(src))) {
    out += esc(src.slice(last, m.index));
    const [tok, str, com, num, word] = m;
    if (str) out += `<span class="tok-s">${esc(tok)}</span>`;
    else if (com) out += `<span class="tok-c">${esc(tok)}</span>`;
    else if (num) out += `<span class="tok-n">${tok}</span>`;
    else if (KW.has(word)) out += `<span class="tok-k">${word}</span>`;
    else if (word === "self") out += `<span class="tok-self">self</span>`;
    else if (prev === "def" || prev === "class") out += `<span class="tok-f">${word}</span>`;
    else if (BUILTIN.has(word)) out += `<span class="tok-b">${word}</span>`;
    else out += esc(tok);
    if (word) prev = word; else if (!/^\s*$/.test(tok)) prev = "";
    last = m.index + tok.length;
  }
  return out + esc(src.slice(last));
}

function highlightJSON(src) {
  return esc(src)
    .replace(/(&quot;|")((?:\\.|[^"\\])*)"(\s*:)/g, '<span class="tok-f">"$2"</span>$3')
    .replace(/:\s*"((?:\\.|[^"\\])*)"/g, (m0, s) => m0.replace(`"${s}"`, `<span class="tok-s">"${s}"</span>`))
    .replace(/\b(true|false|null)\b/g, '<span class="tok-k">$1</span>')
    .replace(/(?<![\w"])(-?\d+\.?\d*)(?![\w"])/g, '<span class="tok-n">$1</span>');
}

export function makeEditor(host, { value = "", lang = "python", onRun } = {}) {
  host.innerHTML = `<div class="gutter"></div><div class="code"><pre aria-hidden="true"></pre><textarea spellcheck="false" autocapitalize="off" autocomplete="off"></textarea></div>`;
  const gutter = host.querySelector(".gutter"), pre = host.querySelector("pre"), ta = host.querySelector("textarea");
  const hl = lang === "json" ? highlightJSON : highlightPython;
  const paint = () => {
    pre.innerHTML = hl(ta.value) + "\n";
    const n = ta.value.split("\n").length;
    if (gutter.childElementCount !== n) gutter.innerHTML = Array.from({ length: n }, (_, i) => `<div>${i + 1}</div>`).join("");
  };
  ta.addEventListener("input", paint);
  ta.addEventListener("scroll", () => { pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft; gutter.scrollTop = ta.scrollTop; });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onRun && onRun(); return; }
    if (e.key === "Tab") {
      e.preventDefault();
      const { selectionStart: a, selectionEnd: b, value: v } = ta;
      if (a === b && !e.shiftKey) { ta.setRangeText("    ", a, b, "end"); }
      else {
        const start = v.lastIndexOf("\n", a - 1) + 1;
        const block = v.slice(start, b);
        const next = e.shiftKey ? block.replace(/^ {1,4}/gm, "") : block.replace(/^/gm, "    ");
        ta.setRangeText(next, start, b, "select");
      }
      paint();
    }
    if (e.key === "Enter" && !e.shiftKey) {     // keep the indentation, one more after a colon
      const { selectionStart: a, value: v } = ta;
      const line = v.slice(v.lastIndexOf("\n", a - 1) + 1, a);
      let indent = line.match(/^\s*/)[0];
      if (lang === "python" && /:\s*$/.test(line)) indent += "    ";
      e.preventDefault(); ta.setRangeText("\n" + indent, a, ta.selectionEnd, "end"); paint();
    }
  });
  const ed = {
    get value() { return ta.value; },
    set value(v) { ta.value = v; paint(); },
    focus() { ta.focus(); },
  };
  ed.value = value;
  return ed;
}
