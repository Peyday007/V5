"""Exact totalsByKind SQL on controlled SQLite timeline, not market receipts."""
import hashlib,json,re,sqlite3
from pathlib import Path
s=Path("server/repos/cashLedger.ts").read_text()
part=s[s.index("export async function totalsByKind"):s.index("/** Material goal money")]
template=re.search(r'`(SELECT kind, COALESCE\(SUM\(amount_cents\), 0\) AS total.*?ORDER BY kind ASC)`',part,re.S).group(1)
clause=re.search(r"where.push\('occurred_at <= \?', 'created_at <= \?'\)",part)
assert clause is not None
db=sqlite3.connect(':memory:')
db.execute('CREATE TABLE cash_money_entries (id TEXT PRIMARY KEY, project_id TEXT, currency TEXT, kind TEXT, amount_cents INTEGER, occurred_at TEXT, created_at TEXT)')
rows=[
 ("early","p","USD","CUSTOMER_PAYMENT",100,"2026-12-20T00:00:00.000Z","2026-12-20T00:00:00.000Z"),
 ("known","p","USD","CUSTOMER_PAYMENT",500,"2026-12-23T00:00:00.000Z","2026-12-23T00:00:00.000Z"),
 ("delayed","p","USD","CUSTOMER_PAYMENT",400,"2026-12-23T00:00:00.000Z","2026-12-25T12:00:00.000Z"),
 ("future","p","USD","CUSTOMER_PAYMENT",1000,"2026-12-26T00:00:00.000Z","2026-12-23T12:00:00.000Z"),
 ("refund","p","USD","REFUND",200,"2026-12-24T12:00:00.000Z","2026-12-24T12:00:00.000Z"),
 ("other","other","USD","CUSTOMER_PAYMENT",2000,"2026-12-24T00:00:00.000Z","2026-12-24T00:00:00.000Z"),
 ("cad","p","CAD","CUSTOMER_PAYMENT",9000,"2026-12-24T00:00:00.000Z","2026-12-24T00:00:00.000Z")]
db.executemany('INSERT INTO cash_money_entries VALUES (?,?,?,?,?,?,?)',rows)
base=['project_id = ?','currency = ?','occurred_at >= ?'];params=['p','USD','2026-12-21T00:00:00.000Z']
def run(at=None):
    clauses=base+(['occurred_at <= ?','created_at <= ?'] if at else [])
    sql=template.replace("${where.join(' AND ')}",' AND '.join(clauses))
    totals=dict(db.execute(sql,params+([at,at] if at else [])))
    return dict(totals=totals,net=totals.get('CUSTOMER_PAYMENT',0)-totals.get('REFUND',0))
timeline={at:run(at) for at in ["2026-12-24T23:00:00.000Z","2026-12-25T23:00:00.000Z","2026-12-26T00:00:00.000Z"]}
assert [x["net"] for x in timeline.values()]==[300,700,1700]
assert run()["net"]==1700
print(json.dumps({"authority":"CONTROLLED SQL QUERY REPLAY; NOT REAL MARKET OR DB RECEIPTS","sql_template_sha256":hashlib.sha256(template.encode()).hexdigest(),"timeline":timeline,"previous_unbounded":run(),"project_currency_and_since_filtered":True},sort_keys=True,indent=2))
