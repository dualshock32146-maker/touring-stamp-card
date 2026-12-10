"""国交省「ダムカード配布場所一覧」（xlsx）の新しい版で data/damcards.json の配布情報を更新する。
使い方: python3 tools/update_damcards.py damcard_261001_update.xlsx
- 対象ダムの増減はしない（新しい版で増えた行は一覧表示するので、追加するかは手で判断する。湖沼・水路・調節池・田代ダムは対象外）
- 更新するのは 一覧の番号 no、配布場所 card_places、注意 card_notes、URL、版 ver
- 一覧の番号は版ごとにずれるので、W01 と対応しないダムのスポットid（dk○○）は sid に固定して残す
- data/spots.json の k（ダムカード配布の説明）も更新する（raw/ がなくても使える）"""
import json,pathlib,re,sys,unicodedata
import openpyxl
root=pathlib.Path(__file__).resolve().parent.parent
P=['茨城県','栃木県','群馬県','埼玉県','千葉県','東京都','神奈川県','山梨県','静岡県']
NK=lambda t:re.sub(r'[\s　]|\[.*?\]|\(.*?\)|（.*?）','',unicodedata.normalize('NFKC',str(t or '')))
CIRC='①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'
def places(cell):
  t=str(cell or '').replace('\r','')
  parts=[p for p in re.split('['+CIRC+']',t) if p.strip()] if any(c in t for c in CIRC) else [t]
  out=[]
  for p in parts:
    ls=[l.strip().replace('　',' ') for l in p.split('\n') if l.strip()]
    ls=[l for l in ls if not l.startswith('※')]
    if not ls: continue
    sub=[re.sub(r'^\d+[,.、]\s*','',l) for l in ls[1:] if re.match(r'^\d+[,.、]',l)]
    if sub: out.append(ls[0]+'（'+'・'.join(sub)+'）')
    else: out.append(''.join(ls))
  return out
def notes(*cells):
  t=unicodedata.normalize('NFKC',' '.join(str(c or '') for c in cells))
  n=[]
  if re.search(r'冬',t) and re.search(r'閉鎖|休止|休業|休館|閉館|配布しない|配布しません|通行止|積雪',t): n.append('冬期は閉鎖・配布休止あり')
  if re.search(r'離れ',t): n.append('配布場所はダムから離れています')
  if re.search(r'写真',t): n.append('配布時にダムの写真提示が必要')
  return n
def main(xlsx):
  ws=openpyxl.load_workbook(xlsx,read_only=True).worksheets[0]
  rows=[];no=0
  for r in ws.iter_rows(min_row=4,values_only=True):
    if not r[3]: continue
    no+=1
    pref=NK(r[7])
    if pref in P: rows.append({'no':no,'pref':pref,'name':str(r[3]).strip(),'ver':r[4],'places':r[5],'hours':r[6],'url':r[9]})
  by={(x['pref'],NK(x['name'])):x for x in rows}
  p=root/'data/damcards.json'; D=json.loads(p.read_text(encoding='utf-8'))
  seen=set()
  for d in D:
    k=(d['pref'],NK(d['name'])); x=by.get(k)
    if not x: print('新しい版に見つからない:',d['name']); continue
    seen.add(k)
    if 'w01' not in d and 'sid' not in d: d['sid']='dk%d'%d['no']
    d['no']=x['no']; d['ver']=str(x['ver'] or '')
    d['card_places']=places(x['places']); d['card_notes']=notes(x['places'],x['hours'])
    d['url']=str(x['url'] or '')
  for k,x in by.items():
    if k not in seen: print('アプリにない行（対象にするか要判断）:',x['pref'],x['name'])
  p.write_text(json.dumps(D,ensure_ascii=False,indent=1),encoding='utf-8')
  # spots.json の k を更新
  sp=root/'data/spots.json'; S=json.loads(sp.read_text(encoding='utf-8')); bid={s['id']:s for s in S}
  for d in D:
    sid=d.get('w01') or d.get('sid') or 'dk%d'%d['no']
    if sid not in bid: print('spots.json にない:',sid,d['name']); continue
    bid[sid]['k']=kstr(d)
  sp.write_text(json.dumps(S,ensure_ascii=False,separators=(',',':')),encoding='utf-8')
def kstr(d):
  k='ダムカード配布：'+'、'.join(d['card_places'])
  if d['card_notes']: k+='（'+'／'.join(d['card_notes'])+'）'
  return k
if __name__=='__main__': main(sys.argv[1])
