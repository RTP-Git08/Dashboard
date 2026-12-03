"""Tiny Cloudflare API helper for the Daily Digest engine. Credentials come from the environment."""
import json, os, time, urllib.request, urllib.error, uuid
ACC, TOK = os.environ["CF_ACC"], os.environ["CF_TOK"]
API = f"https://api.cloudflare.com/client/v4/accounts/{ACC}"

def call(method, path, body=None, raw=None, ctype="application/json", tries=4):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    for i in range(tries):
        req = urllib.request.Request(API + path, data=data, method=method, headers={"Authorization": "Bearer " + TOK, "Content-Type": ctype})
        try:
            txt = urllib.request.urlopen(req, timeout=120).read().decode()
            try: return json.loads(txt)
            except Exception: return txt
        except urllib.error.HTTPError as e:
            txt = e.read().decode()
            if e.code == 429 and i < tries - 1: time.sleep(30 * (i + 1)); continue
            raise SystemExit(f"{method} {path} -> {e.code} {txt[:800]}")

def multipart(parts):
    b = "----dd" + uuid.uuid4().hex; out = b""
    for name, filename, ctype, content in parts:
        out += f"--{b}\r\nContent-Disposition: form-data; name=\"{name}\"" .encode()
        if filename: out += f"; filename=\"{filename}\"".encode()
        out += f"\r\nContent-Type: {ctype}\r\n\r\n".encode() + (content if isinstance(content, bytes) else content.encode()) + b"\r\n"
    return out + f"--{b}--\r\n".encode(), "multipart/form-data; boundary=" + b

def upload_worker(name, main, modules, metadata):
    md = {"main_module": main, **metadata}
    parts = [("metadata", None, "application/json", json.dumps(md))] + [(fn, fn, ct, open(path, "rb").read()) for fn, path, ct in modules]
    raw, ct = multipart(parts)
    return call("PUT", f"/workers/scripts/{name}", raw=raw, ctype=ct)
