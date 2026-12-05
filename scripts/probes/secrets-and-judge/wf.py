# Every job on production that reads a non-GITHUB_TOKEN secret declares environment: production.
import yaml,subprocess,re,sys
R=subprocess.run(['git','rev-parse','--show-toplevel'],capture_output=True,text=True,check=True).stdout.strip()
subprocess.run(['git','-C',R,'fetch','-q','origin','production'],check=True)
files=subprocess.run(['git','-C',R,'ls-tree','--name-only','origin/production','.github/workflows/'],capture_output=True,text=True,check=True).stdout.split()
jobs=0;bad=[]
for f in files:
    if not f.endswith(('.yml','.yaml')): continue
    src=subprocess.run(['git','-C',R,'show','origin/production:'+f],capture_output=True,text=True,check=True).stdout
    d=yaml.safe_load(src) or {}
    for name,job in (d.get('jobs') or {}).items():
        body=yaml.safe_dump(job)
        names=set(re.findall(r'secrets\.([A-Za-z_0-9]+)',body))-{'GITHUB_TOKEN'}
        if 'secrets: inherit' in body: names.add('inherit')
        if not names: continue
        jobs+=1
        env=job.get('environment')
        env=env.get('name') if isinstance(env,dict) else env
        if env!='production': bad.append(f'{f}:{name}:{sorted(names)}')
print(f'{jobs} secret-reading jobs; unbound: {bad}')
sys.exit(1 if bad or jobs==0 else 0)
