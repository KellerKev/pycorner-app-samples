"""DuckDB inside Streamlit, running entirely in the browser (stlite + Pyodide).

Upload a CSV or Parquet file, or play with the sample table, and query it with SQL.
Nothing leaves the browser.
"""
import duckdb
import pandas as pd
import streamlit as st

st.set_page_config(page_title="DuckDB + Streamlit", layout="wide")
st.title("🦆 DuckDB + Streamlit, in your browser")
st.caption("Pyodide runs Python, DuckDB runs the SQL — all client-side.")

con = duckdb.connect()

uploaded = st.file_uploader("A CSV or Parquet file (optional)", type=["csv", "parquet"])
if uploaded is not None:
    path = f"/tmp/{uploaded.name}"
    with open(path, "wb") as f:
        f.write(uploaded.getbuffer())
    reader = "read_parquet" if uploaded.name.endswith(".parquet") else "read_csv_auto"
    con.execute(f"CREATE OR REPLACE TABLE data AS SELECT * FROM {reader}('{path}')")
    st.success(f"Loaded {uploaded.name} as table `data`.")
else:
    con.execute("""
        CREATE OR REPLACE TABLE data AS
        SELECT i AS id,
               ['north', 'south', 'east', 'west'][1 + i % 4] AS region,
               round(100 + 50 * sin(i / 3.0) + i, 2) AS revenue
        FROM range(1, 49) t(i)
    """)
    st.info("Using a sample table `data` (id, region, revenue).")

sql = st.text_area("SQL", "SELECT region, count(*) AS orders, round(sum(revenue), 2) AS revenue\n"
                          "FROM data GROUP BY region ORDER BY revenue DESC", height=120)
try:
    df: pd.DataFrame = con.sql(sql).df()
    st.dataframe(df, use_container_width=True)
    num = df.select_dtypes("number").columns
    if len(df.columns) >= 2 and len(num):
        st.bar_chart(df.set_index(df.columns[0])[num[-1]])
except Exception as e:  # noqa: BLE001
    st.error(str(e))

# Want a real database instead? Add a Database resource in PyCorner (Resources), then:
#   import pycorner
#   rows = pycorner.connect("mydb").cursor().execute("select * from orders").fetchall()
