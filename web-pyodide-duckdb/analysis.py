# Runs in Pyodide, in the browser. DuckDB queries pandas DataFrames directly.
import duckdb
import pandas as pd

sales = pd.DataFrame({
    "month": pd.date_range("2026-01-01", periods=12, freq="MS").strftime("%Y-%m"),
    "revenue": [120, 135, 150, 149, 170, 182, 190, 205, 199, 230, 245, 260],
})

print(duckdb.sql("""
    SELECT month, revenue,
           revenue - lag(revenue) OVER (ORDER BY month) AS change,
           round(avg(revenue) OVER (ORDER BY month ROWS 2 PRECEDING), 1) AS avg_3m
    FROM sales ORDER BY month
""").df().to_string(index=False))

print("\nDuckDB", duckdb.__version__)
