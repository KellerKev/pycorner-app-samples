// Loads the platform SDK (/sdk.js) when the app runs on the platform, and the in-browser demo
// SDK (local-sdk.js, same calls, everything kept in this browser) anywhere else. In demo mode
// a small note says so in the corner of the page.
export async function loadSdk() {
  try {
    const m = await import("/sdk.js");
    if (m.default && m.default.token) { watchOutbox(m.default); return m.default; }
  } catch {
    // not on the platform: fall through to the demo SDK
  }
  const m = await import("./local-sdk.js");
  showDemoNote();
  return m.default;
}

function showDemoNote() {
  const note = document.createElement("div");
  note.className = "demo-note";
  note.setAttribute("role", "status");
  note.textContent = "Demo mode: what you enter stays in this browser.";
  const close = Object.assign(document.createElement("button"), { type: "button", textContent: "×", title: "Hide" });
  close.setAttribute("aria-label", "Hide this note");
  close.addEventListener("click", () => note.remove());
  note.append(close);
  document.body.append(note);
}

// Without a connection the platform SDK keeps what people send (and changes) in this browser
// and sends it when the connection is back: say so while something waits, and say it when the
// server refused something (a full event, a closed form). Override the words in app.config.json
// "texts": waiting_one, waiting_many ("{n}"), not_sent.
const WORDS = { waiting_one: "1 change waits for a connection; it is sent by itself.",
                waiting_many: "{n} changes wait for a connection; they are sent by themselves.",
                not_sent: "Not sent: {why}" };
async function watchOutbox(sdk) {
  if (!sdk.outbox) return;
  let words = WORDS;
  try { words = { ...WORDS, ...(((await sdk.settings()).config || {}).texts || {}) }; } catch { /* the defaults */ }
  const note = document.createElement("div");
  note.className = "outbox-note";
  note.setAttribute("role", "status");
  note.hidden = true;
  document.body.append(note);
  const show = (n) => {
    note.hidden = !n;
    note.textContent = n === 1 ? words.waiting_one : String(words.waiting_many).replace("{n}", n);
  };
  sdk.outbox.on((e) => {
    show(e.pending);
    if (e.type === "failed") {
      const why = String(e.error?.message || "").replace(/^pycorner: /, "").replace(/ \(\d+\)$/, "");
      const t = document.createElement("div");
      t.className = "toast bad";
      t.textContent = String(words.not_sent).replace("{why}", why);
      let box = document.querySelector(".toasts");
      if (!box) { box = Object.assign(document.createElement("div"), { className: "toasts" }); document.body.append(box); }
      box.append(t);
      setTimeout(() => t.remove(), 8000);
    }
  });
  show(await sdk.outbox.pending());
}
