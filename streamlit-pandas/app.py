"""A Streamlit data explorer running entirely in the browser (PyCorner's Streamlit type, stlite).

Upload a CSV, or use the sample table, then filter, group and chart it with pandas.
Nothing leaves the browser.
"""
import numpy as np
import pandas as pd
import streamlit as st

st.set_page_config(page_title="Streamlit data explorer", layout="wide")
st.title("📊 Streamlit data explorer, in your browser")
st.caption("Streamlit and pandas in Pyodide — all client-side.")

uploaded = st.file_uploader("A CSV file (optional)", type=["csv"])
if uploaded is not None:
    df = pd.read_csv(uploaded)
    st.success(f"Loaded {uploaded.name}: {len(df)} rows.")
else:
    i = np.arange(1, 49)
    df = pd.DataFrame({"id": i, "region": np.array(["north", "south", "east", "west"])[i % 4],
                       "revenue": np.round(100 + 50 * np.sin(i / 3.0) + i, 2)})
    st.info("Using a sample table (id, region, revenue).")

cols = list(df.columns)
text_cols = [c for c in cols if df[c].dtype == object] or cols
num_cols = list(df.select_dtypes("number").columns)
left, right = st.columns(2)
group = left.selectbox("Group by", text_cols)
value = right.selectbox("Sum of", num_cols or cols, index=max(len(num_cols or cols) - 1, 0))
query = st.text_input("Filter (pandas query, e.g. revenue > 120)", "")

view = df.query(query) if query.strip() else df
try:
    summary = view.groupby(group, as_index=False)[value].sum().sort_values(value, ascending=False)
    st.dataframe(summary, use_container_width=True)
    st.bar_chart(summary.set_index(group)[value])
except Exception as e:  # noqa: BLE001
    st.error(str(e))

# A real database instead? Add a Database resource in PyCorner (Resources), then:
#   import pycorner
#   rows = pycorner.connect("mydb").cursor().execute("select * from orders").fetchall()
