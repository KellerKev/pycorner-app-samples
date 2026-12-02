# Sales by region: a dashboard written in Python and compiled to a small JavaScript app by
# PyLevate. Nothing runs on a server and no Python runtime is downloaded: it opens instantly.
# Pick a period, drag the forecast slider, hover a bar.
from pylevate import Component, h, state, css, mount

REGIONS = ['North', 'East', 'South', 'West', 'Benelux', 'Nordics']

# Monthly revenue in thousands of euros, January to December, per region.
REVENUE = {
    'North':   [31, 29, 34, 36, 38, 41, 37, 35, 40, 44, 47, 52],
    'East':    [18, 17, 19, 21, 22, 22, 20, 19, 23, 25, 27, 30],
    'South':   [42, 40, 45, 47, 51, 55, 61, 58, 56, 56, 60, 66],
    'West':    [12, 13, 12, 14, 15, 15, 14, 13, 16, 17, 18, 20],
    'Benelux': [24, 23, 26, 27, 29, 31, 28, 27, 30, 33, 35, 38],
    'Nordics': [9, 9, 10, 11, 12, 13, 12, 11, 13, 14, 15, 17],
}
AVG_BASKET = 37.5          # euros per order

PERIODS = {'Q1': [0, 3], 'Q2': [3, 6], 'Q3': [6, 9], 'Q4': [9, 12], 'Year': [0, 12]}
PREVIOUS = {'Q1': None, 'Q2': 'Q1', 'Q3': 'Q2', 'Q4': 'Q3', 'Year': None}


def thousands(n):
    digits = str(n)
    out = ''
    while len(digits) > 3:
        out = ',' + digits[len(digits) - 3:] + out
        digits = digits[:len(digits) - 3]
    return digits + out


def total(region, period):
    span = PERIODS[period]
    return sum(REVENUE[region][span[0]:span[1]])


class Dashboard(Component):

    period = state('Year')
    growth = state(10)

    style = css("""
        .dash { font-family: Inter, system-ui, -apple-system, 'Segoe UI', sans-serif; color: #e6ebf3;
                background: #0f131c; min-height: 100vh; padding: 20px 22px; }
        .top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
        .title { font-size: 18px; font-weight: 650; letter-spacing: -0.01em; }
        .sub { color: #6c778b; font-size: 12px; margin-top: 2px; }
        .seg { display: inline-flex; border: 1px solid #232938; border-radius: 9px; overflow: hidden; }
        .seg button { background: transparent; border: 0; color: #94a3b8; padding: 5px 10px; font-size: 12px; cursor: pointer; }
        .seg button.on { background: #6366f1; color: white; }
        .tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 16px 0 14px; }
        .tile { background: #151a25; border: 1px solid #232938; border-radius: 10px; padding: 9px 11px; }
        .label { font-size: 10.5px; color: #6c778b; text-transform: uppercase; letter-spacing: 0.06em; }
        .value { font-size: 19px; font-weight: 650; font-variant-numeric: tabular-nums; }
        .up { color: #34d399; font-size: 11px; margin-left: 5px; }
        .down { color: #f87171; font-size: 11px; margin-left: 5px; }
        .chart { display: flex; align-items: flex-end; gap: 10px; height: 150px; padding: 0 2px;
                 border-bottom: 1px solid #232938; }
        .col { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; height: 100%; }
        .bar { background: #6366f1; border-radius: 5px 5px 0 0; transition: height 0.35s ease; position: relative; }
        .bar.best { background: linear-gradient(180deg, #a5b4fc, #6366f1); }
        .ghost { background: repeating-linear-gradient(45deg, #6366f155, #6366f155 4px, transparent 4px, transparent 8px);
                 border: 1px dashed #6366f1aa; border-bottom: 0; border-radius: 5px 5px 0 0; transition: height 0.35s ease; }
        .names { display: flex; gap: 10px; padding: 6px 2px 0; }
        .names span { flex: 1; text-align: center; font-size: 10.5px; color: #6c778b; }
        .what { display: flex; align-items: center; gap: 10px; margin-top: 14px; font-size: 12px; color: #94a3b8; }
        .what input { flex: 1; accent-color: #6366f1; }
        .what b { color: #e6ebf3; font-variant-numeric: tabular-nums; min-width: 92px; text-align: right; }
    """)

    def set_period(self, p):
        self.period = p

    def set_growth(self, e):
        self.growth = int(e.target.value)

    def get_context(self, props):
        period = self.period
        rows = [{'name': r, 'value': total(r, period)} for r in REGIONS]
        top = max([row['value'] for row in rows])
        best = [row['name'] for row in rows if row['value'] == top][0]
        revenue = sum([row['value'] for row in rows])
        forecast = revenue * (100 + self.growth) / 100
        scale = top * (100 + self.growth) / 100
        for row in rows:
            row['height'] = round(row['value'] / scale * 100)
            row['ghost'] = round(row['value'] * self.growth / 100 / scale * 100)
            row['cls'] = 'bar best' if row['name'] == best else 'bar'
            row['tip'] = row['name'] + ': €' + str(row['value']) + 'k'
            row['bar_style'] = 'height:' + str(row['height']) + '%'
            row['ghost_style'] = 'height:' + str(row['ghost']) + '%'
        prev = PREVIOUS[period]
        change = None
        if prev is not None:
            before = sum([total(r, prev) for r in REGIONS])
            change = round((revenue - before) / before * 100)
        props['rows'] = rows
        props['periods'] = [{'name': p, 'cls': 'on' if p == period else ''} for p in PERIODS]
        props['revenue'] = str(revenue)
        props['orders'] = thousands(round(revenue * 1000 / AVG_BASKET))
        props['forecast'] = str(round(forecast))
        props['best'] = best
        props['has_change'] = change is not None
        props['change_cls'] = 'up' if change is not None and change >= 0 else 'down'
        props['change'] = ('+' if change is not None and change >= 0 else '') + str(change) + '%'
        return props

    template = {
        h.div(Class='dash'): {
            h.div(Class='top'): {
                h.div(): {
                    h.div(Class='title'): 'Sales by region',
                    h.div(Class='sub'): 'Python, compiled by PyLevate, running in your browser',
                },
                h.div(Class='seg'): {
                    h.Template(For='p in periods'): {
                        h.button(key={'p["name"]'}, Class={'p["cls"]'},
                                 onClick={'() => self.set_period(p["name"])'}): '[[p["name"]]]',
                    },
                },
            },
            h.div(Class='tiles'): {
                h.div(Class='tile'): {
                    h.div(Class='label'): 'Revenue',
                    h.div(Class='value'): {
                        h.span(): '€[[revenue]]k',
                        h.Template(If={'has_change'}): {
                            h.span(Class={'change_cls'}): '[[change]]',
                        },
                    },
                },
                h.div(Class='tile'): {
                    h.div(Class='label'): 'Orders',
                    h.div(Class='value'): '[[orders]]',
                },
                h.div(Class='tile'): {
                    h.div(Class='label'): 'Top region',
                    h.div(Class='value'): '[[best]]',
                },
            },
            h.div(Class='chart'): {
                h.Template(For='row in rows'): {
                    h.div(Class='col', key={'row["name"]'}, title={'row["tip"]'}): {
                        h.div(Class='ghost', style={'row["ghost_style"]'}): None,
                        h.div(Class={'row["cls"]'}, style={'row["bar_style"]'}): None,
                    },
                },
            },
            h.div(Class='names'): {
                h.Template(For='row in rows'): {
                    h.span(key={'row["name"]'}): '[[row["name"]]]',
                },
            },
            h.div(Class='what'): {
                h.span(): 'What if we grow',
                h.input(type='range', min='0', max='50', value={'self.growth'},
                        onInput={'self.set_growth'}): None,
                h.b(): '+[[self.growth]]% → €[[forecast]]k',
            },
        }
    }


mount(Dashboard, '#app')
