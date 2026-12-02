import marimo

__generated_with = "0.9.0"
app = marimo.App(width="medium")


@app.cell
def __():
    import marimo as mo
    return (mo,)


@app.cell
def __(mo):
    mo.md(
        """
        # Sales by region
        A reactive **marimo** notebook in your browser: change the period or the slider and every
        cell that depends on it runs again. No server involved.
        """
    )
    return


@app.cell
def __():
    REVENUE = {
        "North":   [31, 29, 34, 36, 38, 41, 37, 35, 40, 44, 47, 52],
        "East":    [18, 17, 19, 21, 22, 22, 20, 19, 23, 25, 27, 30],
        "South":   [42, 40, 45, 47, 51, 55, 61, 58, 56, 56, 60, 66],
        "West":    [12, 13, 12, 14, 15, 15, 14, 13, 16, 17, 18, 20],
        "Benelux": [24, 23, 26, 27, 29, 31, 28, 27, 30, 33, 35, 38],
        "Nordics": [9, 9, 10, 11, 12, 13, 12, 11, 13, 14, 15, 17],
    }
    PERIODS = {"Q1": (0, 3), "Q2": (3, 6), "Q3": (6, 9), "Q4": (9, 12), "Year": (0, 12)}
    return PERIODS, REVENUE


@app.cell
def __(PERIODS, mo):
    period = mo.ui.radio(options=list(PERIODS), value="Year", label="Period", inline=True)
    growth = mo.ui.slider(0, 50, value=10, label="What if we grow (%)")
    mo.hstack([period, growth], justify="start", gap=2)
    return growth, period


@app.cell
def __(PERIODS, REVENUE, growth, mo, period):
    a, b = PERIODS[period.value]
    totals = sorted(((r, sum(v[a:b])) for r, v in REVENUE.items()), key=lambda x: -x[1])
    revenue = sum(t for _, t in totals)
    top = totals[0][1] * (100 + growth.value) / 100
    bars = "".join(
        f'<div style="display:flex;align-items:center;gap:8px;margin:4px 0">'
        f'<span style="width:70px;font-size:13px">{r}</span>'
        f'<div style="height:16px;width:{t / top * 100:.0f}%;background:#6366f1;border-radius:4px"></div>'
        f'<span style="font-size:12px;opacity:.7">€{t}k</span></div>'
        for r, t in totals
    )
    mo.vstack([
        mo.hstack([
            mo.stat(value=f"€{revenue}k", label="Revenue"),
            mo.stat(value=f"{round(revenue * 1000 / 37.5):,}", label="Orders"),
            mo.stat(value=totals[0][0], label="Top region"),
            mo.stat(value=f"€{round(revenue * (100 + growth.value) / 100)}k", label=f"Forecast at +{growth.value}%"),
        ], justify="start"),
        mo.Html(bars),
    ])
    return


if __name__ == "__main__":
    app.run()
