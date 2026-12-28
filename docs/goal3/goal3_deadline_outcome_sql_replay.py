"""Exact source SQL on an in-memory SQLite-controlled learning cohort."""
import re,sqlite3,sys
from pathlib import Path
p=Path(sys.argv[1])/'server/services/goals/plan.ts'
s=p.read_text();f=s[s.index('export async function measuredPlanChance'):]; f=f[:f.index('\n}')]
sql=re.search(r'`(SELECT .*?)`',f,re.S).group(1)
db=sqlite3.connect(':memory:')
db.executescript("CREATE TABLE goal_outcomes(reading_id TEXT,kind TEXT); CREATE TABLE goal_plan_readings(id TEXT,verdict TEXT,forecast TEXT);")
for key,verdict,forecast in [('valid-a','RECOMMENDABLE',''),('valid-m','RECOMMENDABLE',''),('late-corrected','RECOMMENDABLE',''),('duplicate-identical','RECOMMENDABLE',''),('unadopted','CANDIDATE_ONLY',''),('constructed','CANDIDATE_ONLY','{\"verdict\":\"QUANTITATIVELY_CONSTRUCTED\"}')]:
 db.execute('INSERT INTO goal_plan_readings VALUES (?,?,?)',(key,verdict,forecast))
db.executemany('INSERT INTO goal_outcomes VALUES (?,?)',[('valid-a','ACHIEVED'),('valid-m','MISSED'),('late-corrected','MISSED'),('late-corrected','ACHIEVED'),('duplicate-identical','ACHIEVED'),('duplicate-identical','ACHIEVED'),('unadopted','ACHIEVED'),('constructed','ACHIEVED')])
rows=db.execute(sql,('%"verdict":"QUANTITATIVELY_CONSTRUCTED"%',)).fetchall()
counts={x:sum(r[0]==x for r in rows) for x in ('ACHIEVED','MISSED')}
print(counts,len(rows))
assert counts == {'ACHIEVED':3,'MISSED':1} and len(rows)==4
