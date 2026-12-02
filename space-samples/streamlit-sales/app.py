"""Sales by region, in Streamlit. The same dashboard as the PyLevate sample, for comparison:
Streamlit runs on Pyodide in your browser, so the first load fetches Python itself."""
import pandas as pd
import streamlit as st

REVENUE = {
    "North":   [31, 29, 34, 36, 38, 41, 37, 35, 40, 44, 47, 52],
    "East":    [18, 17, 19, 21, 22, 22, 20, 19, 23, 25, 27, 30],
    "South":   [42, 40, 45, 47, 51, 55, 61, 58, 56, 56, 60, 66],
    "West":    [12, 13, 12, 14, 15, 15, 14, 13, 16, 17, 18, 20],
    "Benelux": [24, 23, 26, 27, 29, 31, 28, 27, 30, 33, 35, 38],
    "Nordics": [9, 9, 10, 11, 12, 13, 12, 11, 13, 14, 15, 17],
}
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
PERIODS = {"Q1": (0, 3), "Q2": (3, 6), "Q3": (6, 9), "Q4": (9, 12), "Year": (0, 12)}
AVG_BASKET = 37.5

df = pd.DataFrame(REVENUE, index=MONTHS)

st.title("Sales by region")
st.caption("Streamlit on Pyodide, running in your browser")

period = st.radio("Period", list(PERIODS), index=4, horizontal=True)
a, b = PERIODS[period]
by_region = df.iloc[a:b].sum().sort_values(ascending=False)
revenue = int(by_region.sum())

c1, c2, c3 = st.columns(3)
c1.metric("Revenue", f"€{revenue}k")
c2.metric("Orders", f"{round(revenue * 1000 / AVG_BASKET):,}")
c3.metric("Top region", by_region.index[0])

st.bar_chart(by_region, horizontal=False)

growth = st.slider("What if we grow (%)", 0, 50, 10)
st.write(f"Forecast for {period}: **€{round(revenue * (100 + growth) / 100)}k**")

with st.expander("The data"):
    st.dataframe(df.iloc[a:b])
