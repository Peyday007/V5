"""Controlled no-effects SQLite replay of the exact scopedGoalMoneyTotals SQL.
Run from V5 repository root. Synthetic rows distinguish windows and currencies.
"""
from pathlib import Path
import json
import re
import sqlite3

source = Path("server/repos/cashLedger.ts").read_text()
query = re.search(r"scopedGoalMoneyTotals.*?`(SELECT opportunity_id, kind,.*?)`", source, re.S).group(1)
query = query.replace("${slice.map(() => '?').join(', ')}", "?, ?")
db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE cash_money_entries (project_id TEXT, currency TEXT, opportunity_id TEXT, kind TEXT, amount_cents INTEGER, occurred_at TEXT)")
rows = [("p", "USD", "old", "COST", 1, "2026-12-03")] * 2001 + [
    ("p", "USD", "old", "COST", 500, "2026-11-30"),
    ("p", "USD", "old", "CUSTOMER_PAYMENT", 450, "2026-12-25"),
    ("p", "USD", "old", "REFUND", 100, "2026-12-25"),
    ("p", "USD", "old", "UNPAID_COMMITMENT", 90, "2026-11-30"),
    ("p", "USD", "old", "COMMITMENT_PAID", 40, "2026-12-03"),
    ("p", "CAD", "old", "COST", 9999, "2026-12-03"),
    ("other", "USD", "old", "COST", 9999, "2026-12-03"),
    ("p", "USD", None, "COST", 9999, "2026-12-03"),
    ("p", "USD", "new", "COST", 30, "2026-12-11"),
]
db.executemany("INSERT INTO cash_money_entries VALUES (?,?,?,?,?,?)", rows)
got = db.execute(query, ("2026-12-01", "2026-12-10", "p", "USD", "old", "new")).fetchall()
expected = [
    ("new", "COST", 30, 30, 30),
    ("old", "COMMITMENT_PAID", 40, 40, 0),
    ("old", "COST", 2501, 2001, 0),
    ("old", "CUSTOMER_PAYMENT", 450, 450, 450),
    ("old", "REFUND", 100, 100, 100),
    ("old", "UNPAID_COMMITMENT", 90, 0, 0),
]
assert sorted(got) == sorted(expected), (got, expected)
print(json.dumps(got))
