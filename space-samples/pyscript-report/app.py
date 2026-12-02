# A monthly report with PyScript: Python in the page builds the table and the summary.
from pyscript import display, HTML

REVENUE = {
    "North":   [31, 29, 34, 36, 38, 41, 37, 35, 40, 44, 47, 52],
    "East":    [18, 17, 19, 21, 22, 22, 20, 19, 23, 25, 27, 30],
    "South":   [42, 40, 45, 47, 51, 55, 61, 58, 56, 56, 60, 66],
    "West":    [12, 13, 12, 14, 15, 15, 14, 13, 16, 17, 18, 20],
    "Benelux": [24, 23, 26, 27, 29, 31, 28, 27, 30, 33, 35, 38],
    "Nordics": [9, 9, 10, 11, 12, 13, 12, 11, 13, 14, 15, 17],
}
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

totals = [sum(v[m] for v in REVENUE.values()) for m in range(12)]
best = max(range(12), key=lambda m: totals[m])
rows = "".join(
    f"<tr><td>{MONTHS[m]}</td><td>€{totals[m]}k</td>"
    f"<td><div style='background:#6366f1;height:10px;border-radius:3px;width:{totals[m] / totals[best] * 160:.0f}px'></div></td></tr>"
    for m in range(12)
)
display(HTML(f"""
<div style="font-family: system-ui, sans-serif; max-width: 520px">
  <h2 style="margin:0 0 4px">Monthly report</h2>
  <p style="margin:0 0 12px;opacity:.7">Built by Python in your browser with PyScript.</p>
  <p>Year: <b>€{sum(totals)}k</b> · best month: <b>{MONTHS[best]}</b> (€{totals[best]}k)</p>
  <table style="border-collapse:collapse;font-size:14px">{rows}</table>
</div>
"""))
