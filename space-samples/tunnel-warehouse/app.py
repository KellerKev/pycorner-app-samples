"""Warehouse stock, read from a database inside your own network through PyCorner's tunnel agent.

This copy shows MOCK data. To read your own table:
  1. Run the tunnel agent on a machine next to the database (Account → Tunnels). It connects
     out on port 443, so no port opens in your firewall.
  2. In this app's Resources, add a Database resource named "warehouse" that goes through it.
     Its password stays on PyCorner's server; the browser never sees it.
  3. Reload: the app below reads your rows instead of the mock ones.
"""
import pandas as pd
import streamlit as st

SQL = "select sku, item, on_hand, reorder_at from stock order by on_hand"
COLUMNS = ["sku", "item", "on_hand", "reorder_at"]
MOCK = [
    ("A-1007", "Pallet wrap 500 mm", 3, 20), ("B-2210", "M8 hex bolts (box)", 12, 40),
    ("C-0412", "Safety gloves L", 18, 25), ("A-1011", "Cardboard box 60x40", 160, 120),
    ("D-3300", "Label rolls 100x150", 44, 30), ("B-2214", "M10 nuts (box)", 75, 40),
    ("E-0901", "Forklift gas bottle", 2, 4), ("C-0415", "Safety glasses", 31, 20),
]

st.title("Warehouse stock")
st.caption("A database behind your firewall, read through the tunnel agent")

live = False
try:
    import pycorner                      # PyCorner's client: present when the app runs on PyCorner
    rows = pycorner.connect("warehouse").cursor().execute(SQL).fetchall()
    live = True
except Exception:
    rows = MOCK

df = pd.DataFrame(rows, columns=COLUMNS)
low = df[df.on_hand < df.reorder_at]

if live:
    st.success("Live: read from your database through the tunnel.")
else:
    st.info("**Mock data.** In your own copy, add a Database resource named `warehouse` that goes "
            "through the tunnel agent, and this page reads your table. See the notes at the top of app.py.")

c1, c2, c3 = st.columns(3)
c1.metric("Items", len(df))
c2.metric("Below reorder level", len(low))
c3.metric("Units on hand", int(df.on_hand.sum()))

st.subheader("Reorder now")
st.dataframe(low.assign(order=lambda d: d.reorder_at * 2 - d.on_hand), hide_index=True, use_container_width=True)

st.subheader("All stock")
st.bar_chart(df.set_index("item")["on_hand"])

with st.expander("How the data gets here"):
    st.code(SQL, language="sql")
    st.markdown("Browser → PyCorner data gateway (holds the password) → tunnel agent in your network "
                "(outbound 443) → your database. The query runs in your network; only the rows come back.")
