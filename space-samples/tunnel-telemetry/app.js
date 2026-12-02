// Machine telemetry over PyCorner's raw TCP tunnel (pycorner.tunnel), with a simulated machine
// until you connect your own. The protocol is one text line per reading:
//   temp=61.2;rpm=1480;parts=1203
// Your device (or a small bridge next to it) answers "READ\n" with such a line.
// Setup: run the tunnel agent next to the machine, add a Raw TCP resource named "plc" to this
// app pointing at the device's host and port, then press "Connect to my machine".
const $ = (id) => document.getElementById(id);
const points = [];
const ALARM = 75;

function show(line, source) {
  const v = Object.fromEntries(line.trim().split(";").map((kv) => kv.split("=")).map(([k, x]) => [k, Number(x)]));
  if (!isFinite(v.temp)) return;
  points.push(v); if (points.length > 120) points.shift();
  $("temp").textContent = v.temp.toFixed(1) + " °C";
  $("rpm").textContent = Math.round(v.rpm) + " rpm";
  $("parts").textContent = Math.round(v.parts).toLocaleString();
  $("t-temp").classList.toggle("alarm", v.temp > ALARM);
  const log = $("log"); log.textContent = `${new Date().toLocaleTimeString()}  ${source}  ${line.trim()}\n` + log.textContent.slice(0, 4000);
  draw();
}

function draw() {
  const c = $("chart"), dpr = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  c.width = w * dpr; c.height = h * dpr;
  const g = c.getContext("2d"); g.scale(dpr, dpr);
  const y = (t) => h - 10 - ((t - 40) / 50) * (h - 20);
  g.strokeStyle = "#f8717188"; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(0, y(ALARM)); g.lineTo(w, y(ALARM)); g.stroke(); g.setLineDash([]);
  g.fillStyle = "#f87171"; g.font = "11px system-ui"; g.fillText(`alarm ${ALARM} °C`, 8, y(ALARM) - 4);
  g.strokeStyle = "#35d0ba"; g.lineWidth = 2; g.beginPath();
  points.forEach((p, i) => { const x = (i / 119) * w; i ? g.lineTo(x, y(p.temp)) : g.moveTo(x, y(p.temp)); });
  g.stroke();
}

// --- the simulated machine (mock data) ------------------------------------------------------
let sim = { temp: 58, rpm: 1500, parts: 1200, t: 0 };
let simTimer = setInterval(() => {
  sim.t += 1;
  sim.temp += (Math.random() - 0.45) * 1.2 + (sim.t % 60 > 45 ? 1.4 : -0.3);   // heats up now and then
  sim.temp = Math.max(48, Math.min(88, sim.temp));
  sim.rpm = 1480 + Math.sin(sim.t / 7) * 40 + (Math.random() - 0.5) * 20;
  sim.parts += Math.random() < 0.6 ? 1 : 0;
  show(`temp=${sim.temp.toFixed(1)};rpm=${sim.rpm.toFixed(0)};parts=${sim.parts}`, "mock");
}, 1000);
$("note").innerHTML = "<b>Mock data</b> from a simulated machine. On PyCorner, add a Raw TCP resource for your device and press Connect: the same page then reads the real machine through the tunnel agent, with no open port in your network.";

// --- the real machine, through the tunnel ---------------------------------------------------
let pycorner = null;
try { const m = await import("/pycorner.js"); if (m.default && m.default.token) pycorner = m.default; } catch { /* not on PyCorner */ }
$("connect").onclick = () => {
  if (!pycorner) { $("note").textContent = "Connecting needs PyCorner: open your own copy of this app there."; return; }
  const ws = pycorner.tunnel($("name").value.trim() || "plc");
  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = "", poll = null;
  ws.onopen = () => {
    clearInterval(simTimer); points.length = 0;
    $("note").className = "note live"; $("note").textContent = "Live: reading your machine through the tunnel.";
    poll = setInterval(() => ws.send(enc.encode("READ\n")), 1000);
  };
  ws.onmessage = (e) => {
    buf += dec.decode(e.data);
    let i; while ((i = buf.indexOf("\n")) >= 0) { show(buf.slice(0, i), "tunnel"); buf = buf.slice(i + 1); }
  };
  ws.onerror = () => { $("note").className = "note"; $("note").textContent = "The tunnel did not open. Is the Raw TCP resource set up and the agent running? Showing mock data."; };
  ws.onclose = () => clearInterval(poll);
};
