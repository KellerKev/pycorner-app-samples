---
title: Writing slides, not drawing them
author: Ada Example
theme: brand
aspect: 16:9
---

# Writing slides, not drawing them

A ten-slide tour of a deck that is nothing but a Markdown file.

Ada Example · Acme Studio

Note: Welcome everyone. This whole deck lives in one file, slides.md. Press the arrow keys or space to move on, "o" for the overview, "f" for full screen and "s" for this speaker view.

---

## Why write slides?

Text is quick to change, easy to review, and opens in any editor.

Note: A slide with only a heading (and one short line) becomes a section title like this one.

---

## What you get

- **Plain text**: one file, readable anywhere, easy to keep in version control
- **Good looks by default**: type, spacing and colours are taken care of
- **Charts from numbers**: a few lines of CSV become a chart
- **Live polls**: the audience votes from their phones
- **Speaker view**: notes, the next slide and a timer in a second window

Note: Bullets are ordinary Markdown lists. Bold text gets the accent colour.

---

## Two columns

Split a slide with a line that holds only `|||`.

- The heading above the first column spans the slide
- Each column takes its share of the width
- Charts, code and images work in a column too

|||

```chart
type: line
title: Weekly sign-ups
Week, Trial, Paid
W1, 120, 18
W2, 160, 26
W3, 150, 31
W4, 210, 44
W5, 260, 52
W6, 300, 67
```

Note: The chart on the right is a line chart: "type: line" on the first line of the block.

---

## Code looks right

```python
from dataclasses import dataclass

@dataclass
class Order:
    item: str
    quantity: int
    unit_price: float

    def total(self) -> float:
        return round(self.quantity * self.unit_price, 2)

print(Order("Laptop 14", 3, 899.0).total())   # 2697.0
```

Python, JavaScript, SQL, Bash, JSON, HTML and CSS are highlighted.

Note: Put the language after the three backticks: python, js, sql, bash, json, html or css.

---

## Numbers become charts

```chart
title: Revenue per quarter (k€)
Quarter, 2025, 2026
Q1, 42, 51
Q2, 48, 63
Q3, 45, 70
Q4, 61, 84
```

Note: A chart block is CSV: the first column holds the labels, every other column is a series. Bars are the default.

---

## Quick question

```poll
Which part would you use first?
- Charts from CSV
- Live polls
- Speaker view
- Printing to PDF
```

Note: The audience scans the code and votes on their phones. One vote per browser; the bars move as votes come in.

---

## Images fill the slide

![A calm horizon at dusk](images/horizon.svg)

Note: An image on its own (with at most a heading) fills the whole slide. Put image files next to slides.md, for example in images/.

---

## How to write it

```markdown
---
title: My talk
theme: light
---
# Title slide
---
## A slide
- a bullet
Note: only the speaker sees this
```

|||

| Key | Does |
| --- | --- |
| ← → space | Previous / next |
| o | Overview of all slides |
| f | Full screen |
| s | Speaker view |
| ? | All shortcuts |

Add `?print-pdf` to the address to print one slide per page.

Note: The front matter at the top is optional. Theme can be light, dark or brand; aspect 16:9 or 4:3.

---

# Thank you

Questions? Press **o** for the overview, or **Edit** to change this deck.

Note: That's it. Open the Edit panel to change any of this, then save it into the app or download the .md file.
