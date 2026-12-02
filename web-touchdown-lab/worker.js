// Python for Touchdown Lab, off the page's thread: Pyodide runs the simulation (sim/engine.py)
// and the engine model (sim/surrogate.py), so the page stays smooth while thousands of events run.
// Pyodide comes from PyCorner's own mirror of the official build.
const PYODIDE = "https://cdn.pycorner.dev/pyodide/v0.29.4/full/";
importScripts(PYODIDE + "pyodide.js");

let py = null;
let numpyLoaded = false;

async function boot() {
  py = await loadPyodide({ indexURL: PYODIDE });
  py.FS.mkdirTree("/lab/sim");
  for (const f of ["sim/engine.py", "sim/surrogate.py"]) {
    const src = await (await fetch("./" + f)).text();
    py.FS.writeFile("/lab/" + f, src);
  }
  py.runPython("import sys; sys.path.insert(0, '/lab/sim'); import engine");
  return { version: py.version, catalogue: JSON.parse(py.runPython("engine.catalogue_json()")) };
}

const ready = boot();

function call(fn, arg) {
  py.globals.set("_arg", arg);
  return py.runPython(`${fn}(_arg)`);
}

self.onmessage = async (e) => {
  const { id, op, cfg } = e.data;
  try {
    const info = await ready;
    let result;
    if (op === "hello") {
      result = info;
    } else if (op === "run") {
      result = JSON.parse(call("engine.run_json", JSON.stringify(cfg)));
    } else if (op === "fit") {
      if (!numpyLoaded) {
        self.postMessage({ id, progress: { note: "Loading NumPy…" } });
        await py.loadPackage("numpy");
        py.runPython("import surrogate");
        numpyLoaded = true;
      }
      py.globals.set("_rep", JSON.stringify(cfg.report));
      result = JSON.parse(py.runPython(`surrogate.fit_json(_rep, ${Number(cfg.fit_until) || 15})`));
    } else {
      throw new Error("unknown op " + op);
    }
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
