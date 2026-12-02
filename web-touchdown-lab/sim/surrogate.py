"""A gray-box model of the engine, learned from telemetry, and a fault detector built on it.

Gray box: the structure comes from physics (the delivered thrust follows the command with a
first-order lag), the numbers are fitted from data:

    T[k+1] = a * T[k] + b * u[k]          time constant tau = -dt / ln(a), gain K = b / (1 - a)

T is the thrust the IMU implies (measured acceleration x mass) and u the throttle command.
The model is fitted on the opening part of a run, then run alongside the rest of it: where the
real engine stops matching the model (the residual), something has changed.
"""
from __future__ import annotations

import json
import math

import numpy as np


def fit_json(report_json: str, fit_until: float = 15.0) -> str:
    rep = json.loads(report_json)
    cols = rep["columns"]
    rows = rep["rows"]
    if len(rows) < 40:
        return json.dumps({"error": "The run is too short to learn from."})
    data = {c: np.array([r[i] if r[i] is not None else np.nan for r in rows], dtype=float)
            for i, c in enumerate(cols) if c != "phase"}
    t, u = data["t"], data["throttle_cmd"]
    thrust_meas = data["accel_meas"] * data["mass"]
    dt = float(np.median(np.diff(t)))

    train = t < min(fit_until, t[-1] * 0.6)
    X = np.column_stack([thrust_meas[:-1], u[:-1]])[train[:-1]]
    y = thrust_meas[1:][train[:-1]]
    (a, b), *_ = np.linalg.lstsq(X, y, rcond=None)
    a = float(np.clip(a, 1e-6, 0.999999))
    tau = -dt / math.log(a)
    gain = float(b / (1 - a))

    # Run the model open-loop next to the measurements.
    pred = np.empty_like(thrust_meas)
    pred[0] = thrust_meas[0]
    for k in range(len(u) - 1):
        pred[k + 1] = a * pred[k] + b * u[k]
    resid = thrust_meas - pred

    # A threshold from the training window, then a smoothed residual and a persistence rule.
    sigma = float(np.std(resid[train])) or 1.0
    threshold = max(4.0 * sigma, 0.06 * gain)
    win = max(3, int(round(0.5 / dt)))
    smooth = np.convolve(resid, np.ones(win) / win)[:len(resid)]   # trailing: only the past counts
    alarm_at = None
    hold = max(2, int(round(1.0 / dt)))
    over = np.abs(smooth) > threshold
    run = 0
    for k in range(int(train.sum()), len(over)):
        run = run + 1 if over[k] else 0
        if run >= hold:
            alarm_at = float(t[k])        # confirmed: over the threshold for `hold` samples
            break

    v = rep.get("vehicle", {})
    truth = {"tau": v.get("engine_tau"), "gain": v.get("max_thrust")}
    injected = [f for f in rep.get("faults", []) if f["type"] in ("engine_loss", "throttle_stuck")]
    step = max(1, len(t) // 600)
    return json.dumps({
        "dt": dt, "a": a, "b": float(b), "tau": tau, "gain": gain, "truth": truth,
        "trained_until": float(t[train][-1]), "threshold": threshold, "sigma": sigma,
        "rmse_train": float(np.sqrt(np.mean(resid[train] ** 2))),
        "alarm_at": alarm_at, "injected": injected,
        "series": {
            "t": t[::step].round(3).tolist(),
            "measured": np.nan_to_num(thrust_meas[::step]).round(1).tolist(),
            "predicted": pred[::step].round(1).tolist(),
            "residual": np.nan_to_num(smooth[::step]).round(1).tolist(),
        },
    })
