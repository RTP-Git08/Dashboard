"""KV helper: python3 kv.py get KEY | put KEY VALUE | putfile KEY FILE"""
import sys, os, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from cf import call
nid = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "kv_id.txt")).read().strip()
op, key = sys.argv[1], sys.argv[2]; path = f"/storage/kv/namespaces/{nid}/values/" + urllib.parse.quote(key, safe="")
if op == "get": import json; r = call("GET", path); print(r if isinstance(r, str) else json.dumps(r))
elif op == "put": print(call("PUT", path, raw=sys.argv[3].encode(), ctype="text/plain"))
elif op == "putfile": print(call("PUT", path, raw=open(sys.argv[3], "rb").read(), ctype="text/plain"))
