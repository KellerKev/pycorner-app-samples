"""Touchdown Lab: the simulation core.

A deterministic, event-driven, multi-rate simulation of a lander, its engine, sensors and wind,
closed around a flight computer written in Python (controller.py).

* Time is kept in whole microseconds, so the event order never depends on floating point:
  the same seed gives the same run, bit for bit, on every machine.
* Every model has its own rate (wiring.json) and its own random stream, derived from the seed.
* Faults are events too: the injector wakes exactly at the moment a fault starts.
"""
from __future__ import annotations

import hashlib
import heapq
import json
import math
import random
import time
import traceback

US = 1_000_000          # microseconds per second
G0 = 9.80665            # for the rocket equation
SCHEMA = 1

# ------------------------------------------------------------------------------------------
# The vehicle and the world
# ------------------------------------------------------------------------------------------

VEHICLE = {
    "gravity": 1.62,            # m/s², the Moon
    "dry_mass": 1200.0,         # kg
    "fuel": 140.0,              # kg
    "max_thrust": 7000.0,       # N
    "isp": 300.0,               # s
    "engine_tau": 0.12,         # s, first-order lag of the engine
    "max_alpha": 0.6,           # rad/s², attitude thrusters at full command
    "drag": 9.0,                # N per m/s of air relative speed (a gentle stand-in)
    "pad_half_width": 12.0,     # m
}

NOMINAL = {"x": -120.0, "y": 800.0, "vx": 6.0, "vy": -24.0, "theta": 0.0, "wind_sigma": 1.0}

# What a touchdown must meet to count as a landing.
REQUIREMENTS = [
    {"id": "vy", "label": "Vertical speed", "limit": 2.0, "unit": "m/s"},
    {"id": "vx", "label": "Horizontal speed", "limit": 1.0, "unit": "m/s"},
    {"id": "tilt", "label": "Tilt", "limit": 8.0, "unit": "°"},
    {"id": "miss", "label": "Distance from pad centre", "limit": VEHICLE["pad_half_width"], "unit": "m"},
]

FAULTS = {
    "altimeter_bias": {"label": "Altimeter reads high", "unit": "m", "default": 15.0,
                       "help": "The radar altimeter adds a constant offset."},
    "altimeter_dropout": {"label": "Altimeter drops out", "unit": "", "default": 1.0,
                          "help": "The altimeter returns nothing (None) from then on."},
    "engine_loss": {"label": "Engine loses thrust", "unit": "%", "default": 35.0,
                    "help": "The engine delivers this much less thrust than commanded."},
    "throttle_stuck": {"label": "Throttle valve sticks", "unit": "s", "default": 3.0,
                       "help": "The engine ignores new commands for this many seconds."},
    "gyro_drift": {"label": "Gyro drifts", "unit": "°/s", "default": 0.4,
                   "help": "The attitude reading drifts away from the truth at this rate."},
    "gust": {"label": "Wind gust", "unit": "m/s", "default": 12.0,
             "help": "A sideways gust of this speed for ten seconds."},
    "nav_dropout": {"label": "Navigation drops out", "unit": "s", "default": 8.0,
                    "help": "Position and velocity stop updating for this many seconds."},
}

DEFAULT_WIRING = {
    "models": [
        {"id": "faults", "kind": "FaultInjector", "rate_hz": None},
        {"id": "wind", "kind": "Wind", "rate_hz": 10},
        {"id": "engine", "kind": "Engine", "rate_hz": 200},
        {"id": "dynamics", "kind": "Dynamics", "rate_hz": 200},
        {"id": "altimeter", "kind": "Altimeter", "rate_hz": 50},
        {"id": "imu", "kind": "Imu", "rate_hz": 100},
        {"id": "nav", "kind": "Nav", "rate_hz": 10},
        {"id": "fc", "kind": "FlightComputer", "rate_hz": 20},
        {"id": "telemetry", "kind": "Telemetry", "rate_hz": 20},
    ]
}


def clamp(v, lo, hi):
    return lo if v < lo else hi if v > hi else v


# ------------------------------------------------------------------------------------------
# The scheduler
# ------------------------------------------------------------------------------------------

class Model:
    """Something that wakes up at its own rate. Lower `priority` runs first at the same instant:
    the plant moves, then sensors read it, then the flight computer decides, then we record."""
    priority = 50

    def __init__(self, sim, spec):
        self.sim = sim
        self.id = spec["id"]
        rate = spec.get("rate_hz")
        self.period_us = int(round(US / rate)) if rate else 0
        self.rng = random.Random(f"{sim.seed}:{self.id}")

    def start(self):
        if self.period_us:
            self.sim.schedule(self, 0)

    def wake(self, t_us):
        self.tick(t_us / US, self.period_us / US)
        if self.period_us:
            self.sim.schedule(self, t_us + self.period_us)

    def tick(self, t, dt):
        pass


class Sim:
    def __init__(self, *, seed=1, scenario=None, faults=(), controller_src="", wiring=None,
                 vehicle=None, max_time=180.0):
        self.seed = int(seed)
        self.vehicle = dict(VEHICLE, **(vehicle or {}))
        self.scenario = dict(NOMINAL, **(scenario or {}))
        self.fault_plan = sorted(
            [dict(f) for f in faults if f.get("type") in FAULTS],
            key=lambda f: (float(f.get("t", 0)), f["type"]))
        self.active = {}            # fault type -> value, while active
        self.max_us = int(max_time * US)
        self.queue = []
        self.seq = 0
        self.t_us = 0
        self.events_done = 0
        self.bus = {}               # the latest value of every signal
        self.log = []               # discrete events: faults, phases, touchdown
        self.done = None            # the outcome once the run ends
        self.controller_src = controller_src
        kinds = {c.__name__: c for c in MODELS}
        self.models = []
        self.by_kind = {}
        for spec in (wiring or DEFAULT_WIRING)["models"]:
            cls = kinds.get(spec.get("kind"))
            if cls is None:
                raise ValueError(f"wiring: unknown model kind {spec.get('kind')!r}")
            m = cls(self, spec)
            self.models.append(m)
            self.by_kind[cls.__name__] = m

    def schedule(self, model, t_us):
        heapq.heappush(self.queue, (t_us, model.priority, self.seq, model))
        self.seq += 1

    def event(self, kind, text, **extra):
        self.log.append({"t": round(self.t_us / US, 3), "kind": kind, "text": text, **extra})

    def run(self):
        wall = time.perf_counter()
        for m in self.models:
            m.start()
        while self.queue and self.done is None:
            t_us, _, _, model = heapq.heappop(self.queue)
            if t_us > self.max_us:
                self.finish("timeout", "Still flying when the time ran out.")
                break
            self.t_us = t_us
            model.wake(t_us)
            self.events_done += 1
        if self.done is None:
            self.finish("timeout", "Still flying when the time ran out.")
        wall_ms = (time.perf_counter() - wall) * 1000
        return self.report(wall_ms)

    def finish(self, status, text, **extra):
        if self.done is None:
            self.done = {"status": status, "text": text, **extra}

    def report(self, wall_ms):
        tel = self.by_kind["Telemetry"]
        out = {
            "schema": SCHEMA,
            "seed": self.seed,
            "scenario": self.scenario,
            "faults": self.fault_plan,
            "vehicle": self.vehicle,
            "outcome": self.done,
            "events": self.log,
            "columns": tel.columns,
            "rows": tel.rows,
            "stats": {
                "sim_time": round(self.t_us / US, 3),
                "wall_ms": round(wall_ms, 1),
                "events": self.events_done,
                "rates": {m.id: (US / m.period_us if m.period_us else None) for m in self.models},
            },
        }
        out["digest"] = hashlib.sha256(json.dumps(
            [tel.rows, self.done, self.log], sort_keys=True, default=str).encode()).hexdigest()[:16]
        return out


# ------------------------------------------------------------------------------------------
# The models
# ------------------------------------------------------------------------------------------

class FaultInjector(Model):
    """Not periodic: it wakes exactly when a fault begins or ends."""
    priority = 0

    def start(self):
        for f in self.sim.fault_plan:
            self.sim.schedule(self, int(float(f.get("t", 0)) * US))

    def wake(self, t_us):
        for f in self.sim.fault_plan:
            begin = int(float(f.get("t", 0)) * US)
            kind, value = f["type"], float(f.get("value", FAULTS[f["type"]]["default"]))
            if begin == t_us and kind not in self.sim.active:
                self.sim.active[kind] = value
                spec = FAULTS[kind]
                shown = f" ({value:g} {spec['unit']})".replace(" )", ")") if spec["unit"] else ""
                self.sim.event("fault", spec["label"] + shown, fault=kind)
                ends = {"throttle_stuck": value, "gust": 10.0, "nav_dropout": value}.get(kind)
                if ends:
                    f["_end"] = t_us + int(ends * US)
                    self.sim.schedule(self, f["_end"])
            elif f.get("_end") == t_us and kind in self.sim.active:
                del self.sim.active[kind]
                self.sim.event("fault-end", FAULTS[kind]["label"] + " ends", fault=kind)


class Wind(Model):
    priority = 5

    def __init__(self, sim, spec):
        super().__init__(sim, spec)
        self.w = 0.0

    def tick(self, t, dt):
        sigma = self.sim.scenario.get("wind_sigma", 1.0)
        tau = 4.0                    # an Ornstein-Uhlenbeck process: gusty, but it comes back
        self.w += -self.w / tau * dt + sigma * math.sqrt(2 * dt / tau) * self.rng.gauss(0, 1)
        self.sim.bus["wind"] = self.w + self.sim.active.get("gust", 0.0)


class Engine(Model):
    priority = 10

    def __init__(self, sim, spec):
        super().__init__(sim, spec)
        self.level = 0.0             # the throttle the engine actually delivers, 0..1
        self.held = None
        self.empty = False

    def tick(self, t, dt):
        v, bus = self.sim.vehicle, self.sim.bus
        cmd = bus.get("throttle_cmd", 0.0)
        if "throttle_stuck" in self.sim.active:
            if self.held is None:
                self.held = self.level
            cmd = self.held
        else:
            self.held = None
        self.level += (cmd - self.level) * min(1.0, dt / v["engine_tau"])
        fuel = bus.get("fuel", v["fuel"])
        health = 1.0 - self.sim.active.get("engine_loss", 0.0) / 100.0
        thrust = self.level * v["max_thrust"] * health if fuel > 0 else 0.0
        burn = self.level * v["max_thrust"] / (v["isp"] * G0) * dt if fuel > 0 else 0.0
        bus["fuel"] = max(0.0, fuel - burn)
        bus["thrust"] = thrust
        if bus["fuel"] <= 0 and not self.empty:
            self.empty = True
            self.sim.event("fuel", "Out of fuel")


class Dynamics(Model):
    priority = 20

    def __init__(self, sim, spec):
        super().__init__(sim, spec)
        s = sim.scenario
        self.x, self.y, self.vx, self.vy = s["x"], s["y"], s["vx"], s["vy"]
        self.theta, self.omega = math.radians(s.get("theta", 0.0)), 0.0
        sim.bus.update(x=self.x, y=self.y, vx=self.vx, vy=self.vy, theta=self.theta, omega=0.0,
                       fuel=sim.vehicle["fuel"], ax=0.0, ay=0.0, specific_force=0.0)

    def tick(self, t, dt):
        v, bus = self.sim.vehicle, self.sim.bus
        mass = v["dry_mass"] + bus.get("fuel", v["fuel"])
        thrust = bus.get("thrust", 0.0)
        drag = v["drag"] * (bus.get("wind", 0.0) - self.vx)
        ax = (thrust * math.sin(self.theta) + drag) / mass
        ay = thrust * math.cos(self.theta) / mass - v["gravity"]
        alpha = clamp(bus.get("torque_cmd", 0.0), -1.0, 1.0) * v["max_alpha"]
        # semi-implicit Euler: velocities first, then positions
        self.omega += alpha * dt
        self.theta += self.omega * dt
        self.vx += ax * dt
        self.vy += ay * dt
        self.x += self.vx * dt
        self.y += self.vy * dt
        bus.update(x=self.x, y=self.y, vx=self.vx, vy=self.vy, theta=self.theta,
                   omega=self.omega, ax=ax, ay=ay, specific_force=thrust / mass, mass=mass)
        if self.y <= 0.0:
            self.touchdown()

    def touchdown(self):
        v = self.sim.vehicle
        got = {"vy": abs(self.vy), "vx": abs(self.vx), "tilt": abs(math.degrees(self.theta)),
               "miss": abs(self.x)}
        checks = [{**r, "value": round(got[r["id"]], 3), "ok": got[r["id"]] <= r["limit"]}
                  for r in REQUIREMENTS]
        ok = all(c["ok"] for c in checks)
        fuel_left = self.sim.bus.get("fuel", 0.0)
        score = 0
        if ok:
            score = int(round(500 + 300 * fuel_left / v["fuel"]
                              + 120 * (1 - got["vy"] / 2.0) + 80 * (1 - got["miss"] / v["pad_half_width"])))
        self.y = 0.0
        self.sim.bus["y"] = 0.0
        self.sim.event("touchdown", "Landed" if ok else "Touchdown outside limits")
        self.sim.finish("landed" if ok else "crashed",
                        "A clean landing." if ok else "Touchdown outside the limits.",
                        checks=checks, fuel_left=round(fuel_left, 2), score=score)


class Altimeter(Model):
    priority = 30

    def tick(self, t, dt):
        bus = self.sim.bus
        if "altimeter_dropout" in self.sim.active:
            bus["alt"] = None
            return
        h = bus["y"]
        noise = self.rng.gauss(0, 0.2 + 0.004 * h)
        bus["alt"] = max(0.0, h + noise) + self.sim.active.get("altimeter_bias", 0.0)


class Imu(Model):
    priority = 30

    def __init__(self, sim, spec):
        super().__init__(sim, spec)
        self.drift = 0.0

    def tick(self, t, dt):
        bus = self.sim.bus
        self.drift += math.radians(self.sim.active.get("gyro_drift", 0.0)) * dt
        bus["theta_meas"] = bus["theta"] + self.drift + self.rng.gauss(0, 0.002)
        bus["omega_meas"] = bus["omega"] + self.rng.gauss(0, 0.004)
        bus["accel_meas"] = bus.get("specific_force", 0.0) + self.rng.gauss(0, 0.03)


class Nav(Model):
    """A coarse position and velocity fix, like a beacon or terrain-relative navigation."""
    priority = 30

    def tick(self, t, dt):
        bus = self.sim.bus
        if "nav_dropout" in self.sim.active and "nav_x" in bus:
            return
        g = self.rng.gauss
        bus.update(nav_x=bus["x"] + g(0, 0.8), nav_alt=bus["y"] + g(0, 3.0),
                   nav_vx=bus["vx"] + g(0, 0.15), nav_vy=bus["vy"] + g(0, 0.15))


class FlightComputer(Model):
    priority = 40

    SENSORS = {"alt": "alt", "nav_alt": "nav_alt", "x": "nav_x", "vx": "nav_vx", "vy": "nav_vy",
               "theta": "theta_meas", "omega": "omega_meas", "accel": "accel_meas"}

    def __init__(self, sim, spec):
        ns = {"__name__": "controller"}
        try:
            exec(compile(sim.controller_src, "controller.py", "exec"), ns)
        except Exception as e:
            raise ControllerError(_short_tb(e)) from None
        if "FlightComputer" not in ns:
            raise ControllerError("controller.py needs a class called FlightComputer.")
        rate = ns.get("RATE_HZ") or spec.get("rate_hz") or 20
        super().__init__(sim, dict(spec, rate_hz=rate))
        v = sim.vehicle
        params = {"gravity": v["gravity"], "max_thrust": v["max_thrust"],
                  "mass_full": v["dry_mass"] + v["fuel"], "dry_mass": v["dry_mass"],
                  "fuel": v["fuel"], "pad_half_width": v["pad_half_width"],
                  "rate_hz": US / self.period_us}
        try:
            self.fc = ns["FlightComputer"](params)
        except Exception as e:
            raise ControllerError(_short_tb(e)) from None
        self.phase = None
        self.extra_keys = []

    def tick(self, t, dt):
        bus = self.sim.bus
        s = {k: bus.get(src) for k, src in self.SENSORS.items()}
        try:
            out = self.fc.step(t, s) or {}
        except Exception as e:
            self.sim.event("error", "Flight computer raised: " + str(e).splitlines()[0][:120])
            self.sim.finish("error", "The flight computer raised an exception.", traceback=_short_tb(e))
            return
        bus["throttle_cmd"] = clamp(float(out.get("throttle", 0.0)), 0.0, 1.0)
        bus["torque_cmd"] = clamp(float(out.get("torque", 0.0)), -1.0, 1.0)
        phase = getattr(self.fc, "phase", None)
        if phase is not None and phase != self.phase:
            self.phase = phase
            self.sim.event("phase", f"Phase: {phase}", phase=str(phase))
        bus["phase"] = str(phase) if phase is not None else ""
        for k, val in out.items():           # anything else the controller returns is telemetry
            if k in ("throttle", "torque") or not isinstance(val, (int, float)):
                continue
            key = "fc_" + k
            if key not in self.extra_keys:
                self.extra_keys.append(key)
            bus[key] = float(val)


class Telemetry(Model):
    priority = 90
    BASE = ["t", "x", "y", "vx", "vy", "theta_deg", "omega", "thrust", "throttle_cmd", "torque_cmd",
            "fuel", "mass", "wind", "alt", "nav_alt", "accel_meas", "phase"]

    def __init__(self, sim, spec):
        super().__init__(sim, spec)
        self.columns = list(self.BASE)
        self.rows = []

    def tick(self, t, dt):
        bus = self.sim.bus
        fc = self.sim.by_kind.get("FlightComputer")
        for k in (fc.extra_keys if fc else []):
            if k not in self.columns:
                self.columns.append(k)
                for r in self.rows:
                    r.append(None)
        row = []
        for c in self.columns:
            if c == "t":
                val = round(t, 3)
            elif c == "theta_deg":
                val = round(math.degrees(bus.get("theta", 0.0)), 4)
            elif c == "phase":
                val = bus.get("phase", "")
            else:
                val = bus.get(c)
                if isinstance(val, float):
                    val = round(val, 4)
            row.append(val)
        self.rows.append(row)


MODELS = [FaultInjector, Wind, Engine, Dynamics, Altimeter, Imu, Nav, FlightComputer, Telemetry]


class ControllerError(Exception):
    pass


def _short_tb(e):
    lines = traceback.format_exception(type(e), e, e.__traceback__)
    keep = [l for l in lines if "engine.py" not in l]
    return "".join(keep[-6:]).strip()


# ------------------------------------------------------------------------------------------
# What the page calls
# ------------------------------------------------------------------------------------------

def dispersed(seed: int) -> dict:
    """The scenario a verification run flies: starting point, wind and vehicle drawn from the seed."""
    r = random.Random(f"scenario:{seed}")
    scenario = {"x": r.uniform(-180, 180), "y": r.uniform(650, 950), "vx": r.uniform(-9, 9),
                "vy": r.uniform(-30, -16), "theta": r.uniform(-3, 3), "wind_sigma": r.uniform(0, 3)}
    vehicle = {"max_thrust": VEHICLE["max_thrust"] * r.uniform(0.96, 1.04),
               "dry_mass": VEHICLE["dry_mass"] * r.uniform(0.96, 1.04),
               "engine_tau": VEHICLE["engine_tau"] * r.uniform(0.8, 1.3)}
    return {"scenario": scenario, "vehicle": vehicle}


def random_fault(seed: int, rate: float) -> list:
    r = random.Random(f"fault:{seed}")
    if r.random() >= rate:
        return []
    kind = r.choice(sorted(FAULTS))
    return [{"type": kind, "t": round(r.uniform(5, 40), 1), "value": FAULTS[kind]["default"]}]


def run_json(cfg_json: str) -> str:
    cfg = json.loads(cfg_json)
    seed = int(cfg.get("seed", 1))
    kw = {}
    if cfg.get("dispersed"):
        kw = dispersed(seed)
    if cfg.get("scenario"):
        kw["scenario"] = dict(kw.get("scenario", {}), **cfg["scenario"])
    try:
        faults = cfg.get("faults")
        if faults is None:            # a verification run: maybe a fault, drawn from the seed
            faults = random_fault(seed, float(cfg.get("fault_rate", 0)))
        sim = Sim(seed=seed, faults=faults, controller_src=cfg["controller"],
                  wiring=cfg.get("wiring"), max_time=float(cfg.get("max_time", 180)), **kw)
        out = sim.run()
    except ControllerError as e:
        out = {"schema": SCHEMA, "outcome": {"status": "error", "text": "controller.py did not load.",
                                             "traceback": str(e)}, "columns": [], "rows": [], "events": []}
    if cfg.get("summary_only"):
        o = out["outcome"] or {}
        checks = {c["id"]: c["value"] for c in o.get("checks", [])}
        out = {"seed": seed, "status": o.get("status"), "text": o.get("text"), "score": o.get("score", 0),
               "fuel_left": o.get("fuel_left"), "checks": checks, "faults": out.get("faults", []),
               "stats": out.get("stats", {}), "traceback": o.get("traceback")}
    return json.dumps(out)


def catalogue_json() -> str:
    return json.dumps({"faults": FAULTS, "requirements": REQUIREMENTS, "vehicle": VEHICLE,
                       "nominal": NOMINAL, "wiring": DEFAULT_WIRING})
