// Loads the platform SDK (/sdk.js) when the app runs on the platform, and the in-browser demo
// SDK (local-sdk.js, same calls, everything kept in this browser) anywhere else. In demo mode
// a small note says so in the corner of the page.
export async function loadSdk() {
  try {
    const m = await import("/sdk.js");
    if (m.default && m.default.token) return m.default;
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
