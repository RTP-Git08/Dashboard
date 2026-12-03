"""Deploy the Daily Digest engine to Cloudflare Workers (no email is built or sent).
Secrets are read from the environment (GROQ_KEY, AGENTMAIL_KEY, TFNSW_KEY, CAL_URL, RAPIDAPI_KEY, REMINDERS_TOKEN, VAPID_KEY), never from files."""
import os, sys, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from cf import call, upload_worker
D = os.path.dirname(os.path.abspath(__file__)); nid = open(f"{D}/kv_id.txt").read().strip()
binds = [{"type": "kv_namespace", "name": "KV", "namespace_id": nid}]
binds += [{"type": "secret_text", "name": k, "text": os.environ[k]} for k in ("GROQ_KEY", "AGENTMAIL_KEY", "TFNSW_KEY", "CAL_URL", "RAPIDAPI_KEY", "REMINDERS_TOKEN", "VAPID_KEY") if os.environ.get(k)]
r = upload_worker("digest-engine", "engine.js", [("engine.js", f"{D}/engine.js", "application/javascript+module"), ("calparse.js", f"{D}/calparse.js", "application/javascript+module"),
                  ("ical.min.js", f"{D}/ical.min.js", "application/javascript+module"), ("push.js", f"{D}/push.js", "application/javascript+module"), ("racing.js", f"{D}/racing.js", "application/javascript+module"), ("mail.js", f"{D}/mail.js", "application/javascript+module"), ("paperparse.bundle.js", f"{D}/paperparse.bundle.js", "application/javascript+module")], {"compatibility_date": "2025-09-01", "bindings": binds, "keep_bindings": ["secret_text"]})
print("engine:", r.get("success"))
call("POST", "/workers/scripts/digest-engine/subdomain", {"enabled": True, "previews_enabled": False})
want = ["* * * * *", "10 18 * * *", "10 19 * * *"]
have = sorted(x["cron"] for x in call("GET", "/workers/scripts/digest-engine/schedules")["result"]["schedules"])
if have != sorted(want):  # re-saving schedules restarts them, so only touch them when they differ
    call("PUT", "/workers/scripts/digest-engine/schedules", [{"cron": c} for c in want])
print("schedules:", want)
