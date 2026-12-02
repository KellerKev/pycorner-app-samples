# Touchdown Lab

A closed-loop lander test bench that runs entirely in the browser. No server computes anything:
Python runs in the page (Pyodide, in a web worker), the page draws.

| Tab | What it shows |
|---|---|
| **Bench** | One flight: the scene, a dashboard, events. The whole flight is simulated first (a few hundred times faster than real time), then played back at the speed you pick. Inject faults with a start time and size. |
| **Flight computer** | `controller.py`, plain Python with phases, editable in the page. Apply flies it. On PyCorner: save it into the project, or ask AI to rewrite it. |
| **Verify** | A Monte Carlo campaign: dispersed starts, wind, vehicle and random faults, checked against the landing limits. Click a flight to replay it on the bench, identically. |
| **Learn** | A gray-box engine model (first-order lag) fitted with NumPy on the opening seconds of a flight, then run beside the rest: the residual flags an engine fault about a second after it starts. |
| **System** | The nine models and their rates (`wiring.json`) on one event-driven clock, and a determinism check: same seed, same telemetry hash. |
| **Dashboard** | The bench panel as JSON (`dashboard.json`): values, bars, text, charts of any telemetry column. |
| **Hardware** | On PyCorner: stream every telemetry sample as a JSON line to a device on your own network through a raw TCP tunnel (`pycorner.tunnel`). |

## How it works

- `sim/engine.py`: the scheduler and models. Time is whole microseconds in a heap, so the event
  order never depends on floating point; every model has its own random stream from the seed.
  Plant (engine 200 Hz, rigid body 200 Hz, wind 10 Hz), sensors (radar altimeter 50 Hz, IMU
  100 Hz, navigation 10 Hz), flight computer (`RATE_HZ`), telemetry 20 Hz, and a fault
  injector that wakes only when a fault starts or ends. The same file runs under CPython:
  `python -c "import sys; sys.path.insert(0,'sim'); import engine, json; print(json.loads(engine.run_json(json.dumps({'seed': 1, 'controller': open('controller.py').read()})))['digest'])"`
  prints the same digest as the browser.
- `sim/surrogate.py`: the engine model and the residual detector (NumPy, loaded on first use).
- `worker.js`: Pyodide from PyCorner's mirror (`cdn.pycorner.dev`), the Python files, and three calls: hello, run, fit.
- `app.js`, `scene.js`, `charts.js`, `editor.js`: the page, with no libraries.

The default flight computer lands every dispersed flight without faults, and fails two of the
seven faults (altimeter reads high, gyro drifts). Fixing those is the exercise.

## PyCorner services it uses, when it runs there

`pycorner.ai()` rewrites the flight computer on the app owner's AI, `pycorner.files.write()`
saves `controller.py` into the project, `pycorner.board("touchdown")` keeps a leaderboard
(`leaderboards.json`), `pycorner.tunnel()` streams to hardware. Elsewhere those buttons say so
and the rest works the same.

## Upload

```bash
cd web-touchdown-lab && zip -r ../touchdown-lab.zip . && cd ..
```

then **New project → Import an app**, or `pycorner import ./web-touchdown-lab`.
