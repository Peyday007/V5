"""Controlled SQLite execution of the exact native measuredPlanChance SQL, not real outcomes."""
import re, sqlite3, sys, json
from pathlib import Path
p=Path(sys.argv[1])/'server/services/goals/plan.ts'
s=p.read_text(); f=s[s.index('export async function measuredPlanChance'):]; f=f[:f.index('\n}')]
sql=re.search(r'`(SELECT .*?)`',f,re.S).group(1)
db=sqlite3.connect(':memory:')
db.executescript("CREATE TABLE goal_outcomes(workstream_id TEXT,reading_id TEXT,kind TEXT,target_cents INTEGER); CREATE TABLE goal_plan_readings(id TEXT,workstream_id TEXT,verdict TEXT,forecast TEXT);")
def reading(goal,r,adopted=True,constructed=False):
 db.execute('INSERT INTO goal_plan_readings VALUES (?,?,?,?)',(r,goal,'RECOMMENDABLE' if adopted else 'CANDIDATE_ONLY','{"verdict":"QUANTITATIVELY_CONSTRUCTED"}' if constructed else ''))
def outcomes(rows):
 db.execute('DELETE FROM goal_outcomes')
 db.executemany('INSERT INTO goal_outcomes VALUES (?,?,?,?)',rows)
 return sorted(r[0] for r in db.execute(sql,('%"verdict":"QUANTITATIVELY_CONSTRUCTED"%',)).fetchall())
def r(g,i,k,t=1000): return g,i,k,t
for g,i,adopted,constructed in [('a','a1',True,False),('a','a2',True,False),('a','a3',False,False),('b','b1',True,False),('b','b2',False,True),('c','c1',False,False),('d','d1',True,False),('e','e1',False,True),('f','f1',True,False)]:
 reading(g,i,adopted,constructed)
tests=[
 ('same objective across re-reads only one achievement',[r('a','a1','ACHIEVED'),r('a','a2','ACHIEVED')],['ACHIEVED']),
 ('cross-reading conflict held',[r('a','a1','ACHIEVED'),r('a','a2','MISSED')],[]),
 ('conflicting candidate reading cannot be filtered out',[r('a','a1','ACHIEVED'),r('a','a3','MISSED')],[]),
 ('same-reading duplication retained as one',[r('a','a1','ACHIEVED')]*2,['ACHIEVED']),
 ('same-reading conflicting correction held',[r('a','a1','ACHIEVED'),r('a','a1','MISSED')],[]),
 ('candidate only never admitted',[r('c','c1','ACHIEVED')],[]),
 ('separate genuine adopted goals retained',[r('a','a1','ACHIEVED'),r('b','b1','MISSED'),r('e','e1','ACHIEVED')],['ACHIEVED','ACHIEVED','MISSED']),
 ('duplicate constructed and recommended readings counted once',[r('b','b1','MISSED'),r('b','b2','MISSED')],['MISSED']),
 ('changed target amount for same workstream not presumed comparable',[r('a','a1','ACHIEVED'),r('a','a2','ACHIEVED',2000)],[]),
 ('mismatched reading owner withheld',[r('a','d1','ACHIEVED')],[]),
 ('missing reading holds conflicting receipt',[r('a','a1','ACHIEVED'),r('a','missing','MISSED')],[]),
 ('invalid kind cannot be a miss',[r('f','f1','UNKNOWN')],[]),
 ('null kind cannot be silently ignored',[r('a','a1','ACHIEVED'),r('a','a2',None)],[]),
 ('null target cannot be silently ignored',[r('a','a1','ACHIEVED'),r('a','a2','ACHIEVED',None)],[]),
 ('unadopted consistent receipt does not create another observation',[r('a','a1','ACHIEVED'),r('a','a3','ACHIEVED')],['ACHIEVED']),
]
rows=[]
for name,ins,expected in tests:
 got=outcomes(ins); rows.append({'name':name,'actual':got,'expected':expected,'pass':got==expected})
print(json.dumps({'pass':sum(x['pass'] for x in rows),'total':len(rows),'cases':rows},indent=2))
if sys.argv[2]=='green': assert all(x['pass'] for x in rows)
else: assert any(not x['pass'] for x in rows)
