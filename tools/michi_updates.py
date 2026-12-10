"""data/michi_updates.json（2018年以降の道の駅の新規登録・改名・登録終了）を spots に反映する。
build_data.py から呼ばれる。何度実行しても同じ結果になる（既存のidは変えない）。
単体で実行すると data/spots.json をその場で更新する（raw/ がなくても使える）"""
import json,pathlib
root=pathlib.Path(__file__).resolve().parent.parent
def apply(spots):
  u=json.load(open(root/'data/michi_updates.json',encoding='utf-8'))
  by={s['id']:s for s in spots}
  for sid,ch in u['rename'].items():
    if sid in by: by[sid].update(ch)
  for sid,why in u['closed'].items():
    if sid in by: by[sid]['z']=1; by[sid]['x']=why
  for a in u['add']:
    e={'id':a['id'],'c':'m','n':a['n'],'p':a['p'],'t':a['t'],'la':a['la'],'lo':a['lo'],'r':400,'u':a['u']}
    if a.get('x'): e['x']=a['x']
    if a['id'] in by: by[a['id']].clear(); by[a['id']].update(e)
    else: spots.append(e); by[a['id']]=e
  return spots
if __name__=='__main__':
  p=root/'data/spots.json'
  s=apply(json.loads(p.read_text(encoding='utf-8')))
  p.write_text(json.dumps(s,ensure_ascii=False,separators=(',',':')),encoding='utf-8')
  print(len(s),'spots')
