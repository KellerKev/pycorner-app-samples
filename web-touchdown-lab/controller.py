"""The flight computer.

It runs inside the simulation at RATE_HZ and sees only what the sensors report: noisy, a little
late, and sometimes wrong when a fault is injected. Every step it returns two commands:

    throttle  0..1   the main engine (it follows with a short lag)
    torque   -1..1   the attitude thrusters (positive tilts the lander to the right)

Anything else it returns that is a number shows up in the telemetry as fc_<name>, and
`self.phase` is logged whenever it changes. Edit it, press Apply, and fly it again.

The sensors, `s`:
    alt       radar altitude in m (None when the altimeter drops out)
    nav_alt   navigation altitude in m (coarser, about ±3 m)
    x, vx     position from the pad centre in m and horizontal speed in m/s
    vy        vertical speed in m/s (negative is down)
    theta     tilt in radians (positive is to the right), omega its rate in rad/s
    accel     measured acceleration along the engine axis in m/s²
"""
import math

RATE_HZ = 20

KX = 0.1           # 1/s: how quickly to close the distance to the pad
VX_MAX = 8.0       # m/s: the fastest sideways speed asked for
KV = 0.4           # 1/s: how hard to chase that speed
LEAN_RATE = 8.0    # °/s: how fast the lean command may change


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


class FlightComputer:
    def __init__(self, params):
        self.g = params["gravity"]
        self.max_thrust = params["max_thrust"]
        self.mass = params["mass_full"]           # an estimate: it falls as fuel burns
        self.dt = 1.0 / params["rate_hz"]
        self.phase = "DESCENT"
        self.vy_integral = 0.0
        self.theta_ref = 0.0

    def step(self, t, s):
        # Altitude: trust the radar altimeter; fall back to navigation when it is silent.
        alt = s["alt"] if s["alt"] is not None else s["nav_alt"]

        # Vertical: follow a speed profile that brakes as the ground comes up.
        # Phases only move forward, so sensor noise cannot flip them back and forth.
        if self.phase == "DESCENT" and alt < 60:
            self.phase = "BRAKE"
        if self.phase == "BRAKE" and alt < 8:
            self.phase = "TERMINAL"
        if self.phase == "DESCENT":
            vy_ref = -min(26.0, math.sqrt(2 * 0.9 * alt))
        elif self.phase == "BRAKE":
            vy_ref = -max(2.0, 0.25 * alt)
            if alt < 25 and (abs(s["x"]) > 4 or abs(s["vx"]) > 0.5):
                vy_ref = -0.2               # nearly hover until we are over the pad and steady
        else:
            vy_ref = -1.0

        err = vy_ref - s["vy"]
        self.vy_integral = clamp(self.vy_integral + err * self.dt, -5, 5)
        accel_wanted = self.g + 1.2 * err + 0.3 * self.vy_integral
        tilt = math.cos(clamp(s["theta"], -0.6, 0.6))
        throttle = accel_wanted * self.mass / (self.max_thrust * tilt)
        self.mass -= throttle * self.max_thrust / (300 * 9.80665) * self.dt

        # Horizontal: the pad sets a sideways speed, the speed error sets a lean angle,
        # and the lean may only change as fast as the thrusters can follow.
        vx_ref = clamp(-KX * s["x"], -VX_MAX, VX_MAX)
        ax_wanted = KV * (vx_ref - s["vx"])
        limit = math.radians(20 if alt > 40 else 8 if alt > 6 else 1.5)
        lean = clamp(math.atan2(ax_wanted, self.g), -limit, limit)
        step = math.radians(LEAN_RATE) * self.dt
        self.theta_ref += clamp(lean - self.theta_ref, -step, step)
        theta_ref = self.theta_ref
        torque = 2.5 * (theta_ref - s["theta"]) - 2.2 * s["omega"]

        return {"throttle": clamp(throttle, 0.0, 1.0), "torque": clamp(torque, -1.0, 1.0),
                "vy_ref": vy_ref, "theta_ref_deg": math.degrees(theta_ref)}
