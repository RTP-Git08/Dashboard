#!/usr/bin/env python3
"""Daily Digest: render data.json into an email for iPhone Mail.

Usage: python3 render.py data.json OUTDIR
Writes OUTDIR/email.html, OUTDIR/email.txt and OUTDIR/cids.json
(the list of image content-ids the HTML uses, e.g. ["news-abc", "mode-train"]).
Images are referenced as cid:<name>; the sender attaches them inline.
"""
import json, sys, os, re, math, html as H
from datetime import datetime, timezone, timedelta
from urllib.parse import quote
try:
    from zoneinfo import ZoneInfo
    ZoneInfo("Australia/Sydney")
except Exception:  # some runtimes ship without the time-zone database
    def ZoneInfo(name):
        # Sydney: +11 during daylight saving (first Sun Oct to first Sun Apr), else +10
        now = datetime.now(timezone.utc)
        y = now.year
        def first_sun(m):
            d = datetime(y, m, 1, tzinfo=timezone.utc)
            return d + timedelta(days=(6 - d.weekday()) % 7)
        dst = now >= first_sun(10) - timedelta(hours=16) or now < first_sun(4) - timedelta(hours=16)
        return timezone(timedelta(hours=11 if dst else 10))

PAGE = "https://digest-d4j5yoxs.pages.dev"
INBOX = "daily-digest9568@agentmail.to"
WX = {"sun": "☀️", "hot": "🌡️", "cloud": "☁️", "partcloud": "⛅", "showers": "🌦️", "storm": "⛈️"}
CODE = {"baseball": "⚾", "afl": "🏉", "cricket": "🏏", "soccer": "⚽", "golf": "⛳", "racing": "🏇"}
KIND = {"Concert": "#2563c9", "Festival": "#d9532c", "Comedy": "#6a4bb0"}
LOGO = {"ABC": "news-abc", "SMH": "news-smh", "AGE": "news-age", "CT": "news-ct", "OZ": "news-oz",
        "AFR": "news-afr", "TELE": "news-tele", "7": "news-7", "9": "news-9", "GDN": "news-gdn"}
MODES = [("train", "Trains"), ("metro", "Metro"), ("bus", "Buses"), ("ferry", "Ferries"), ("lightrail", "Light Rail")]
used = []


def e(s):
    return H.escape("" if s is None else str(s), quote=True)


def u(x):
    x = str(x or "")
    return e(x) if x.startswith("https://") else "#"


def cid(name):
    if name not in used:
        used.append(name)
    return "cid:" + name


def a(url, text, cls=""):
    c = f' class="{cls}"' if cls else ""
    return f'<a href="{u(url)}"{c}>{text}</a>'


# The site is the source of truth: tile order, titles, nav labels and how many items each tile shows
# at first all come from the layout block in the site's index.html. The email shows the same.
DEFAULT_LAYOUT = '{"sections": [{"id": "alerts", "title": "Critical Alerts", "nav": "", "emoji": "⚠️"}, {"id": "election", "title": "Election", "nav": "Election", "emoji": "🗳️"}, {"id": "weather", "title": "Weather", "nav": "Weather", "emoji": "🌤️"}, {"id": "transport", "title": "Transport", "nav": "Transport", "emoji": "🚆", "days": 1, "boardRows": 8, "dashRows": 3}, {"id": "calendar", "title": "Calendar", "nav": "Calendar", "emoji": "📅", "days": 2}, {"id": "reminders", "title": "Reminders", "nav": "Reminders", "emoji": "✅", "items": 6}, {"id": "news", "title": "News", "nav": "News", "emoji": "📰", "perOutlet": 3, "world": 5}, {"id": "scores", "title": "Scoreboard", "nav": "Scoreboard", "emoji": "🏆", "logos": {"Philadelphia Phillies": "https://www.mlbstatic.com/team-logos/143.svg", "Seattle Mariners": "https://digest-d4j5yoxs.pages.dev/img/team-mariners.png|||1", "Sydney Swans AFLW": "https://logotyp.us/file/sydney-swans.svg|||1.35", "Sydney Swans": "https://logotyp.us/file/sydney-swans.svg|||1.35", "Sydney Sixers": "https://resources.sydney-sixers.pulselive.com/sydney-sixers/document/2023/04/26/ff4d98fc-a5af-4030-97d8-647b6d8fb6d6/sydney-sixers.svg", "NSW Blues": "https://logotyp.us/file/south-wales.svg|||1.4", "Australia": "https://logowik.com/content/uploads/images/cricket-australia4901.jpg||cover|1.35", "Australia Women": "https://logowik.com/content/uploads/images/cricket-australia4901.jpg||cover|1.35", "NSW Breakers": "https://logotyp.us/file/south-wales.svg|||1.4", "Sydney Blue Sox": "https://digest-d4j5yoxs.pages.dev/img/team-bluesox.png|||1.12"}}, {"id": "sportsnews", "title": "Sports News", "nav": "Sports News", "emoji": "🗞️", "first": 4, "others": 2}, {"id": "matches", "title": "Upcoming Matches", "nav": "Upcoming Matches", "emoji": "🏟️", "items": 6, "teamsMax": 6, "teams": "Swans|Sixers|Blue Sox|NSW|New South Wales|Australia"}, {"id": "shows", "title": "Upcoming Shows", "nav": "Upcoming Shows", "emoji": "🎶", "forYou": 6, "items": 6, "perKind": 6}, {"id": "eat", "title": "Eat & Drink", "nav": "Eat & Drink", "emoji": "🍽️", "picks": 3, "near": 3}, {"id": "happyhours", "title": "Bars Near Me", "nav": "Bars", "emoji": "🍻", "items": 4, "walkMax": 10, "walkFactor": 1.25, "walkSpeed": 80}, {"id": "bottleo", "title": "Bottle-O\'s Near Me", "nav": "Bottle-O\'s", "emoji": "🍺", "chains": 1}, {"id": "fuel", "title": "Fuel Prices", "nav": "Fuel Prices", "emoji": "⛽", "items": 4, "driveKm": 6}, {"id": "steam", "title": "Steam Deals", "nav": "Steam Deals", "emoji": "🎮", "items": 4}, {"id": "word", "title": "Word of the Day", "nav": "Word of the Day", "emoji": "📖"}, {"id": "fact", "title": "Fun Fact of the Day", "nav": "Fun Fact", "emoji": "💡"}, {"id": "poem", "title": "Poem of the Day", "nav": "Poem", "emoji": "📜", "lines": 16}]}'
def load_layout():
    here = os.path.dirname(os.path.abspath(__file__))
    for path in [*(sys.argv[3:4]), "/tmp/index.html", os.path.join(here, "..", "index.html"), "index.html"]:
        try:
            m = re.search(r'<script type="application/json" id="layout">([\s\S]*?)</script>', open(path, encoding="utf-8").read())
            if m:
                return json.loads(m.group(1))
        except (OSError, ValueError):
            pass
    return json.loads(DEFAULT_LAYOUT)


LAYOUT = load_layout()
LS = {x["id"]: x for x in LAYOUT["sections"]}


SMALLW = {"a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "nor", "of", "on", "or", "per", "the", "to", "v", "vs", "via", "with"}


def tc(v):
    """Title-case a heading that comes from the data (keeps AFL, UV, numbers and names as they are)."""
    words = str(v if v is not None else "").split(" ")
    out = []
    for i, x in enumerate(words):
        if not x or re.search(r"[A-Z]", x[1:]) or re.search(r"\d", x):
            out.append(x)
        elif 0 < i < len(words) - 1 and x.lower() in SMALLW:
            out.append(x.lower())
        else:
            out.append("-".join(re.sub(r"^([^A-Za-z]*)([a-z])", lambda m: m.group(1) + m.group(2).upper(), q) for q in x.split("-")))
    return " ".join(out)


def lim(sid, key, default):
    v = LS.get(sid, {}).get(key)
    return v if isinstance(v, int) else default


def title(sid, default):
    x = LS.get(sid, {})
    return f'{x.get("emoji", "")} {e(x.get("title", default))}'.strip()


def section(sid, title, body, cls="", more=False):
    more = f'<a class="seemore" href="{PAGE}#more-{sid}">See more</a>' if more else ""
    return (f'<tr><td class="card{" " + cls if cls else ""}" id="{sid}"><a name="{sid}"></a>'
            f'<h2>{more}{title}</h2>{body}</td></tr><tr><td class="gap"></td></tr>')


def cal(i):
    return (f'<td class="cal" width="46"><div class="m">{e(i.get("mon"))}</div>'
            f'<div class="d">{e(i.get("day"))}</div><div class="w">{e(i.get("dow"))}</div></td>')


def alerts(d):
    lst = d.get("alerts") or []
    if not lst:
        return ""
    rows = ""
    for x in lst:
        lvl = x.get("level", "info")
        near = ' <span class="pill">Near you</span>' if x.get("near") else ""
        t = f'<b>{e(x["title"])}</b>{near}<br><span class="mut">{e(x.get("text"))}</span>'
        body = a(x["url"], t) if x.get("url") else t
        keys = [k for k, _ in MODES]
        md = x.get("mode") if x.get("mode") in keys else (x.get("icon") if x.get("icon") in keys else "")
        if md:
            body = (f'<table width="100%" cellpadding="0" cellspacing="0"><tr><td width="38" valign="top">'
                    f'<img src="{cid("mode-" + md)}" width="28" height="28" alt="" style="display:block;margin-top:2px"></td>'
                    f'<td valign="top">{body}</td></tr></table>')
        rows += f'<div class="al {e(lvl)}">{body}</div>'
    return section("alerts", title("alerts", "Critical alerts"), rows, "crit")


def weather(d):
    w = d["weather"]
    hero = (f'<table width="100%"><tr><td class="wxi">{WX.get(w.get("icon"), "")}</td>'
            f'<td><div class="big">{e(w["max"])}°<span class="mut"> / {e(w["min"])}°</span></div>'
            f'<div class="mut">Today</div></td></tr></table><p>{e(w.get("summary"))}</p>')
    cells = ""
    for i, s in enumerate(w.get("stats", [])):
        if i % 2 == 0:
            cells += "<tr>"
        cells += (f'<td class="stat" width="50%"><div class="k">{e(tc(s["k"]))}</div><div class="v">{e(s["v"])}</div>'
                  f'<div class="s">{e(s.get("sub"))}</div></td>')
        if i % 2 == 1:
            cells += "</tr>"
    if len(w.get("stats", [])) % 2:
        cells += "<td></td></tr>"
    stats = f'<table width="100%" class="stats">{cells}</table>'
    wk = "".join(
        f'<td class="wd"><b>{e(x["d"])}</b><br><span class="wdi">{WX.get(x.get("icon"), "")}</span><br>'
        f'<b>{e(x["max"])}°</b><br><span class="mut">{e(x["min"])}°</span><br><span class="rain">{e(x.get("rain"))}%</span></td>'
        for x in w.get("week", []))
    week = f'<table width="100%" class="week"><tr>{wk}</tr></table>'
    btns = f'<p>{a(w.get("radar"), "BOM radar ↗", "btn")} {a(w.get("forecastUrl"), "Full forecast ↗", "btn ghost")}</p>'
    return section("weather", title("weather", "Weather"), hero + stats + week + btns)


def calendar(d):
    c = d.get("calendar")
    if not c:
        return ""
    days = list(c.get("days") or [])
    # always Today and Tomorrow (even when empty), then any other day in the next 7 that has something on
    from datetime import timedelta
    now = datetime.now(ZoneInfo("Australia/Sydney"))
    for k, w in enumerate(["Today", "Tomorrow"]):
        if not any(str(x.get("label", "")).startswith(w) for x in days):
            dt = now + timedelta(days=k)
            days.insert(k, {"label": f'{w} · {dt.strftime("%a")} {dt.day} {dt.strftime("%b")}', "events": []})
    out = ""
    n = len(days)
    for day in days:
        out += f'<div class="lab">{e(tc(day.get("label")))}</div>'
        if not day.get("events"):
            out += '<p class="mut sm" style="margin:2px 0 8px">Nothing on</p>'
        for ev in day.get("events") or []:
            when = "All day" if ev.get("allDay") else e(ev.get("time")) + (f'<br><span class="mut sm">to {e(ev["end"])}</span>' if ev.get("end") else "")
            sub = " · ".join(x for x in [ev.get("location"), ev.get("cal")] if x)
            out += (f'<table width="100%" class="ev"><tr><td width="74" class="ctime"><b>{when}</b></td>'
                    f'<td><b>{e(ev.get("title"))}</b>{f"""<div class="mut sm">{e(sub)}</div>""" if sub else ""}</td></tr></table>')
    return section("calendar", title("calendar", "Calendar"), out)


def news(d):
    out = ""
    off = []
    more = False
    per = lim("news", "perOutlet", 3)
    for o in d["news"]:
        logo = LOGO.get(o.get("short"))
        sz = 32
        img = (f'<img src="{cid(logo)}" width="{sz}" height="{sz}" alt="" class="logo" style="margin:{(32 - sz) // 2}px">' if logo
               else f'<span class="mono">{e(o.get("short"))}</span>')
        if o.get("status") == "unreadable" or not o.get("items"):
            off.append((img, o))
            continue
        items = "".join(
            f'<div class="story">{a(i["url"], f"<span class=tag>{e(i.get("tag"))}</span> <b>{e(i["title"])}</b>")}'
            + (f'<div class="mut sm">{e(i["summary"])}</div>' if i.get("summary") else "")
            + (f'<div class="src">{rt(i)}</div>' if rt(i) else "") + "</div>"
            for i in o["items"][:per])
        more = more or len(o["items"]) > per
        out += (f'<div class="outlet"><table width="100%"><tr><td width="40">{img}</td>'
                f'<td><b class="on">{e(o["outlet"])}</b></td><td align="right">{a(o.get("url"), "Open ↗", "sm")}</td></tr></table>'
                f'{items}</div>')
    if off:
        cells = "".join(f'<tr><td width="40">{img}</td><td>{a(o.get("url"), "<b>" + e(o["outlet"]) + "</b>")}'
                        f'<div class="mut sm">Today\'s stories couldn\'t be read automatically</div></td></tr>' for img, o in off)
        out += f'<table width="100%" class="offl">{cells}</table>'
    world = d.get("world") or []
    if world:
        out += '<h3>🌏 International News</h3>' + "".join(
            f'<div class="story">{a(i["url"], "<b>" + e(i["title"]) + "</b>")}'
            + (f'<div class="mut sm">{e(i["summary"])}</div>' if i.get("summary") else "")
            + f'<div class="src">{e(" · ".join(x for x in [i.get("source"), rt(i)] if x))}</div></div>' for i in world[:lim("news", "world", 5)])
        more = more or len(world) > lim("news", "world", 5)
    live = d.get("live") or []
    if live:
        out += "<p>" + " ".join(a(l["url"], f'🔴 {e(l["kind"])}: {e(l["name"])} ↗', "btn ghost") for l in live) + "</p>"
    return section("news", title("news", "News"), out, more=more)


def reminders(d):
    rm = d.get("reminders") or {}
    items = sorted(rm.get("items") or [], key=lambda i: i.get("due") or "9999")
    if not items:
        return ""
    rows = ""
    lists = []
    for i in items:
        if (i.get("list") or "Reminders") not in lists:
            lists.append(i.get("list") or "Reminders")
    for l in lists:
      if len(lists) > 1:
        rows += f'<div class="mut sm" style="margin-top:8px"><b>{e(l)}</b></div>'
      for i in [x for x in items if (x.get("list") or "Reminders") == l][:lim("reminders", "items", 6)]:
          due = ""
          if i.get("due"):
              try:
                  dt = datetime.fromisoformat(i["due"].replace("Z", "+00:00")).astimezone(ZoneInfo("Australia/Sydney"))
                  due = dt.strftime("%a %-d %b") + ("" if i.get("allDay") else " · " + dt.strftime("%-I:%M%p").lower())
              except Exception:
                  due = ""
          rows += f'<div class="story">☐ <b>{e(i["title"])}</b><div class="mut sm">{e(due)}</div></div>'
    return section("reminders", title("reminders", "Reminders"), rows)


def rt(i):
    return (("~" if i.get("minsEst") else "") + f'{i["mins"]} min read') if i.get("mins") else ""


def scores(d):
    lab = {"W": "WON", "L": "LOST", "D": "DRAW", "OFF": "OFF-SEASON", "NEXT": "NEXT", "LIVE": "LIVE"}
    out = ""
    def club(t):
        return {"NSW Breakers": "NSW Blues"}.get(t) or re.sub(r"\s+(AFLW|Women|Womens|W)$", "", str(t or ""), flags=re.I).strip()
    def women(x):
        return 1 if re.search(r"AFLW|WBBL|WNCL|women|Breakers", f'{x.get("team")} {x.get("comp")}', re.I) else 0
    for c in d["scores"]:
        out += f'<h3>{CODE.get(c.get("icon"), "")} {e(tc(c["code"]))}</h3>'
        order, by = [], {}
        for x in c["rows"]:
            if x.get("showWhen") == "match" and x.get("status") not in ("W", "L", "D", "NEXT", "LIVE"):
                continue
            k = club(x.get("team"))
            if k not in by:
                by[k] = []; order.append(k)
            by[k].append(x)
        for r in [x for k in order for x in sorted(by[k], key=women)]:
            lg = (LS.get("scores", {}).get("logos") or {}).get(r.get("team"))
            if lg:
                parts = lg.split("|")
                r["logo"] = parts[0]; r["logoBg"] = parts[1] if len(parts) > 1 and parts[1] else None
            sub = " · ".join(str(x) for x in [r.get("when"), r.get("note"), ("Next: " + r["next"]) if r.get("next") else "", r.get("until")] if x)
            st = r.get("status", "")
            chip = (f'<td width="44"><span class="chip logo" style="background:{e(r.get("logoBg") or "#ffffff")}"><img src="{e(r["logo"])}" width="30" height="30" alt="{e(r.get("abbr"))}" style="display:block;width:30px;height:30px;object-fit:contain;margin:0 auto"></span></td>' if r.get("logo") else f'<td width="44"><span class="chip" style="background:{e(r.get("color", "#555"))}">{e(r.get("abbr"))}</span></td>')
            out += (f'<table width="100%" class="srow"><tr>' + chip +
                    f'<td>{a(r.get("url"), "<b>" + e(r["team"]) + "</b>")} <span class="mut sm">{e(r.get("comp"))}</span>'
                    f'<div class="sm">{e(r.get("line"))}</div><div class="mut sm">{e(sub)}</div></td>'
                    f'<td width="70" align="right"><span class="res {e(st)}">{e(lab.get(st, st))}</span></td></tr></table>')
    return section("scores", title("scores", "Scores"), out)


def sportsnews(d):
    out = ""
    more = False
    for ci, c in enumerate(d["sportsNews"]):
        cap = lim("sportsnews", "first", 4) if ci == 0 else lim("sportsnews", "others", 2)
        shown = 0
        out += f'<h3>{CODE.get(c.get("icon"), "")} {e(tc(c["code"]))}</h3>'
        for g in c["groups"]:
            if g.get("label"):
                out += f'<div class="lab">{e(tc(g["label"]))}</div>'
            for i in g["items"]:
                if shown >= cap:
                    more = True
                    continue
                shown += 1
                out += (f'<div class="story">{a(i["url"], "<b>" + e(i["title"]) + "</b>")}'
                        f'<div class="mut sm">{e(i.get("summary"))}</div><div class="src">{e(" · ".join(x for x in [i.get("source"), rt(i)] if x))}</div></div>')
    return section("sportsnews", title("sportsnews", "Sports news"), out, more=more)


def matches(d):
    weeks = d.get("matches") or []
    allm = [i for w in weeks for i in w["items"]]
    tm = LS.get("matches", {}).get("teams", "")
    rx = re.compile(r"\b(" + tm + r")\b", re.I) if tm else None
    mine = [i for i in allm if rx and rx.search(i.get("title", ""))]
    show = (mine + [i for i in allm if i not in mine])[:lim("matches", "items", 6)]
    ids = {id(i) for i in show}
    out = ""
    for w in weeks:
        items = [i for i in w["items"] if id(i) in ids]
        if not items:
            continue
        out += f'<div class="lab">{e(tc(w["week"]))}</div>'
        for i in items:
            out += (f'<table width="100%" class="ev"><tr>{cal(i)}'
                    f'<td>{a(i.get("url"), CODE.get(i.get("sport"), "") + " <b>" + e(i["title"]) + "</b>")}'
                    f'<div class="mut sm">{e(" · ".join(x for x in [i.get("venue"), i.get("time")] if x))}</div></td></tr></table>')
    if not out:
        return ""
    return section("matches", title("matches", "Upcoming matches"), out, more=len(allm) > len(show))


def show_row(i, extra=""):
    k = i.get("kind", "")
    return (f'<table width="100%" class="ev"><tr>{cal(i)}'
            f'<td>{a(i.get("url"), "<b>" + e(i["title"]) + "</b>")}<div class="mut sm">{e(" · ".join(x for x in [i.get("venue"), ("with " + i["with"]) if i.get("with") else ""] if x))}</div>{extra}</td>'
            f'<td width="64" align="right"><span class="kind" style="color:{KIND.get(k, "#555")}">{e(k)}</span></td></tr></table>')


def shows(d):
    out = ""
    fy = d.get("showsForYou") or {}
    n = lim("shows", "forYou", 6)
    if fy.get("items"):
        out += "".join(show_row(i, f'<div class="why">{e(i.get("why"))}</div>') for i in fy["items"][:n])
    else:
        allshows = [i for w in d.get("shows", []) for i in w["items"]]
        out += "".join(show_row(i) for i in allshows[:n])
    return section("shows", title("shows", "Upcoming shows"), out, more=True)


def eat(d):
    ea = d["eat"]
    ico = {"bar": "🍸", "restaurant": "🍽️", "casual": "🥢", "grill": "🔥"}
    picks = "".join(
        f'<div class="story">{a(p["url"], ico.get(p.get("type"), "") + " <b>" + e(p["name"]) + "</b>")}'
        f' <span class="mut sm">{e(p.get("suburb"))}{" · " + e(p["source"]) if p.get("source") else ""}</span>'
        f'<div class="sm">{e(p.get("blurb"))}</div></div>' for p in ea["picks"][:lim("eat", "picks", 3)])
    near = "".join(f'<div class="story">{a(n["url"], "<b>" + e(n["name"]) + "</b>")} <span class="mut sm">{e(n.get("suburb"))}</span>'
                   f'<div class="sm">{e(n.get("blurb"))}</div></div>' for n in ea.get("near", [])[:lim("eat", "near", 3)])
    more = len(ea["picks"]) > lim("eat", "picks", 3) or len(ea.get("near", [])) > lim("eat", "near", 3)
    return section("eat", title("eat", "Eat & drink"), f'<div class="lab">{e(tc(ea.get("pickLabel", "This Week's Picks")))}</div>{picks}'
                   f'<div class="lab">{e(tc(ea.get("nearLabel", "Near You")))}</div>{near}', more=more)


def transport(d):
    days = d.get("transport") or []
    out = ""
    boards = ["Marrickville Metro", "333 to Bondi Beach", "438X/N to Five Dock", "Light rail to Moore Park"]
    links = " · ".join(f'<a href="{e(PAGE)}#transport">{e(x)}</a>' for x in boards)
    out += f'<p class="sm" style="margin:0 0 10px"><b>Live boards:</b> {links}</p>'
    for day in days[:lim("transport", "days", 1)]:
        out += f'<h3>{e(tc(day["day"]))}</h3>'
        for k, label in MODES:
            rows = [r for r in day["rows"] if (r.get("mode") or "train") == k]
            if not rows:
                continue
            out += f'<div class="mode"><img src="{cid("mode-" + k)}" width="20" height="20" alt="" class="mi"> {label}</div>'
            for r in rows:
                badge = f'<span class="lb{" near" if r.get("near") else ""}">{e(r["badge"])}</span> ' if r.get("badge") else ""
                near = ' <span class="pill">Near you</span>' if r.get("near") else ""
                out += (f'<div class="trow">{a(r.get("url"), badge + "<b>" + e(r["line"]) + "</b>")}{near}'
                        f'<div class="sm">{e(r.get("text"))}</div></div>')
    return section("transport", title("transport", "Transport"), out, more=len(days) > lim("transport", "days", 1))


def deal(x):
    was = f'<br><s class="mut sm">was {e(x["was"])}</s>' if x.get("was") else ""
    return (f'<table width="100%" class="deal"><tr><td>{a(x.get("url"), e(x["product"]))}'
            f'<div class="mut sm">{e(x.get("until"))}</div></td><td align="right" class="pr"><b>{e(x["price"])}</b>{was}</td></tr></table>')


HDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _hmin(t):
    h, m = (str(t).split(":") + ["0"])[:2]
    return int(h) * 60 + int(m)


def _t12(t):
    h, m = (str(t).split(":") + ["0"])[:2]
    h, m = int(h), int(m)
    ap = "pm" if (h % 24) >= 12 else "am"
    h = h % 12 or 12
    return f"{h}:{m:02d}{ap}" if m else f"{h}{ap}"


def _hh_status(v, now):
    best = None
    for dl in v.get("deals") or []:
        s, e_ = _hmin(dl["start"]), _hmin(dl["end"])
        for k in range(7):
            day = (now.weekday() + k) % 7
            if HDAYS[day] not in (dl.get("days") or []):
                continue
            m = now.hour * 60 + now.minute
            if k == 0:
                if s <= m < e_:
                    c = (0, s, f"On now · until {_t12(dl['end'])}", dl)
                elif m < s:
                    c = (1, s, f"Today {_t12(dl['start'])}–{_t12(dl['end'])}", dl)
                else:
                    continue
            else:
                c = (2, k * 1440 + s, f"{'Tomorrow' if k == 1 else HDAYS[day]} {_t12(dl['start'])}–{_t12(dl['end'])}", dl)
            if best is None or c[:2] < best[:2]:
                best = c
            break
    return best


def happyhours(d):
    # Bars Near Me: the closest bars within the walking rule, with any happy hour noted; 4 to 6pm leads with happy hours
    h = d.get("happyHours") or {}
    venues = h.get("venues") or []
    bars = (d.get("bars") or {}).get("list") or []
    if not venues and not bars:
        return ""
    x = LS.get("happyhours", {})
    mx, n = lim("happyhours", "walkMax", 10), lim("happyhours", "items", 4)
    f, sp = x.get("walkFactor", 1.25), x.get("walkSpeed", 80)
    loc = d.get("location") or {}
    now = datetime.now(ZoneInfo("Australia/Sydney"))
    head = title("happyhours", "Bars Near Me")

    def walk(v):
        if isinstance(loc.get("lat"), (int, float)) and isinstance(v.get("lat"), (int, float)):
            r = math.radians
            a_ = math.sin(r(v["lat"] - loc["lat"]) / 2) ** 2 + math.cos(r(loc["lat"])) * math.cos(r(v["lat"])) * math.sin(r(v["lon"] - loc["lon"]) / 2) ** 2
            return round(2 * 6371000 * math.asin(math.sqrt(a_)) * f / sp)
        return v.get("walk")

    def same(v, b):
        if "".join(ch for ch in str(v.get("name", "")).lower() if ch.isalnum()) == "".join(ch for ch in str(b.get("name", "")).lower() if ch.isalnum()):
            return True
        if all(isinstance(z.get(k), (int, float)) for z in (v, b) for k in ("lat", "lon")):
            r = math.radians
            q = math.sin(r(v["lat"] - b["lat"]) / 2) ** 2 + math.cos(r(v["lat"])) * math.cos(r(b["lat"])) * math.sin(r(v["lon"] - b["lon"]) / 2) ** 2
            return 2 * 6371000 * math.asin(math.sqrt(q)) < 40
        return False

    def card(name, url, sub, line, tag, on=False):
        return (f'<table width="100%" class="ev"><tr><td>{a(url, "🍻 <b>" + e(name) + "</b>")}'
                f'<div class="mut sm">{sub}</div><div class="sm">{line}</div></td>'
                f'<td width="96" align="right" class="sm"{" style=" + chr(34) + "color:#1d7a46" + chr(34) if on else ""}><b>{e(tag)}</b></td></tr></table>')

    if 16 <= now.hour < 18 and venues:
        rows = []
        for v in venues:
            w, st = walk(v), _hh_status(v, now)
            if isinstance(w, int) and w <= mx and st and st[0] <= 1:
                rows.append((st[0], st[1], w, v, st))
        rows.sort(key=lambda r: r[:3])
        if rows:
            out = '<p class="sm" style="margin:0 0 8px"><b>Happy hour</b> · 4 to 6pm</p>' + "".join(
                card(v["name"], v.get("url"), f'{w} min walk · {e(v.get("address"))}', e(st[3].get("text")), st[2], st[0] == 0) for _, _, w, v, st in rows[:n])
            return section("happyhours", head, out, more=len(rows) > n)

    allv = [dict(v, hh=v) for v in venues]
    for b in bars:
        if not any(same(v, b) for v in allv):
            allv.append(b)
    rows = []
    for v in allv:
        w = walk(v)
        if isinstance(w, int):
            rows.append((w, v))
    rows.sort(key=lambda r: r[0])
    near = [r for r in rows if r[0] <= mx]
    note = ""
    if not near:
        near, note = rows[:n], f'<p class="mut sm" style="margin:0 0 8px">Nothing within a {mx}-minute walk, so here are the closest.</p>'
    if not near:
        return section("happyhours", head, '<p class="mut">No bars found nearby.</p>')
    out = note
    for w, v in near[:n]:
        st = _hh_status(v["hh"], now) if v.get("hh") else None
        url = v.get("url") or "https://www.google.com/maps/search/?api=1&query=" + quote(", ".join(z for z in (v.get("name"), v.get("address"), v.get("suburb")) if z))
        line = f'Happy hour {e(st[2])} · {e(st[3].get("text"))}' if st else e(v.get("type") or "Bar")
        out += card(v["name"], url, f'{w} min walk' + (f' · {e(v.get("address"))}' if v.get("address") else ""), line, "", False)
    return section("happyhours", head, out, more=len(near) > n)


def bottleo(d):
    b = d["bottleo"]
    out = ""
    chains = b.get("chains", [])
    for c in chains[:lim("bottleo", "chains", 1)]:
        stores = " · ".join(f'{a(s.get("url"), e(s["address"]))} <span class="km">{e(s["km"])} km</span>' for s in c.get("stores", []))
        jd = [x for x in c.get("deals", []) if x.get("cat") == "jd"]
        beer = [x for x in c.get("deals", []) if x.get("cat") == "beer"]
        body = f'<div class="sm">{stores}</div>'
        if jd:
            body += '<div class="lab">Jack Daniel\'s</div>' + "".join(deal(x) for x in jd)
        if c.get("jdNone"):
            body += f'<div class="mut sm">{e(c["jdNone"])}</div>'
        bourbon = [x for x in c.get("deals", []) if x.get("cat") == "bourbon"]
        if bourbon:
            body += '<div class="lab">Bourbon</div>' + "".join(deal(x) for x in bourbon)
        if beer:
            body += '<div class="lab">Beer</div>' + "".join(deal(x) for x in beer)
        out += (f'<div class="outlet"><table width="100%"><tr><td><b class="on">{e(c["name"])}</b></td>'
                f'<td align="right">{a(c.get("url"), "All specials ↗", "sm")}</td></tr></table>{body}</div>')
    if b.get("foot"):
        out += f'<p class="mut sm">{e(b["foot"])}</p>'
    return section("bottleo", title("bottleo", "Bottle-O's"), out,
                   more=len(chains) > lim("bottleo", "chains", 1) or bool(b.get("local")))


def steam(d):
    st = d.get("steam") or {}
    if not st.get("deals"):
        return ""
    rows = "".join(f'<table width="100%" class="deal"><tr><td width="52"><span class="pct">-{e(g["pct"])}%</span></td>'
                   f'<td>{a(g["url"], "<b>" + e(g["name"]) + "</b>")}<div class="mut sm">{e(g.get("until"))}</div></td>'
                   f'<td align="right" class="pr"><b>{e(g["now"])}</b><br><s class="mut sm">was {e(g["was"])}</s></td></tr></table>'
                   for g in st["deals"][:lim("steam", "items", 4)])
    nxt = f'<p>{a(st["next"]["url"], "🎮 " + e(st["next"]["text"]) + " ↗", "btn ghost")}</p>' if st.get("next") else ""
    return section("steam", title("steam", "Steam Deals"), more=len(st["deals"]) > lim("steam", "items", 4), body=rows + nxt + f'<p class="mut sm">{e(st.get("foot"))} {a(st.get("url"), "All specials ↗")}</p>')


def fuel(d):
    f = d["fuel"]
    types = [t for t in f["types"] if t in ("U91", "E10", "U98", "PDSL")]
    best = {t: min([s["p"][t] for s in f["stations"] if isinstance(s["p"].get(t), (int, float))] or [None]) for t in types}
    head = "".join(f'<th>{"Diesel" if t == "PDSL" else t}</th>' for t in types)
    rows = ""
    for s in f["stations"][:lim("fuel", "items", 4)]:
        cells = ""
        for t in types:
            v = s["p"].get(t)
            cls = ' class="best"' if v is not None and v == best[t] else ""
            cells += f'<td{cls}>{"%.1f" % v if isinstance(v, (int, float)) else "–"}</td>'
        maps = "https://www.google.com/maps/search/?api=1&query=" + re.sub(r"\s+", "+", f'{s["name"]} {s["address"]}')
        rows += f'<tr><td class="st">{a(maps, "<b>" + e(s["name"]) + "</b>")}<div class="mut sm">{e(s["km"])} km</div></td>{cells}</tr>'
    tbl = f'<table width="100%" class="fuel"><tr><th align="left">Nearest</th>{head}</tr>{rows}</table>'
    return section("fuel", title("fuel", "Fuel"), more=len(f["stations"]) > lim("fuel", "items", 4), body=tbl + f'<p class="mut sm">{e(f.get("updated"))}, cents per litre. Green is cheapest nearby. Diesel = premium diesel. Source: {a(f.get("sourceUrl"), e(f.get("source")))}</p>')


def word(d):
    w = d["word"]
    return section("word", title("word", "Word of the day"),
                   f'<div class="wotd">{e(w["word"])}</div><div class="mut">{e(w.get("say"))} · {e(w.get("pos"))}</div>'
                   f'<p>{e(w.get("meaning"))}</p><p class="mut sm">{e(w.get("origin"))} {a(w.get("url"), "Source ↗")}</p>')


def election(d):
    # Same graphic as the site: big seat counts, the seat bar with the majority line, minor parties, seats changing hands
    el = d.get("election") or {}
    ps = el.get("parties") or []
    if len(ps) < 2:
        return ""
    cols = {"ptyred": "#e1251b", "ptyblue": "#1d4fa3", "ptylightgreen": "#22b14c", "ptygreen": "#0b7a3b", "ptyorange": "#f28c28", "ptyteal": "#0fa3a3", "ptypurple": "#7b3fa0", "ptyyellow": "#e0b400", "ptylightblue": "#3a8fd6", "ptybrown": "#8a5a2b", "ptypink": "#d6488e"}
    codes = {"ALP": "#e1251b", "LIB": "#1d4fa3", "LNP": "#1d4fa3", "L/NP": "#1d4fa3", "NAT": "#0b7a3b", "CLP": "#e37a1f", "GRN": "#22b14c", "ONP": "#f28c28", "IND": "#8b929c", "TEAL": "#0fa3a3", "KAP": "#8b1a1a", "UAP": "#e8b600", "LCA": "#7cb342", "AJP": "#1a8fa0", "SFF": "#8a5a2b", "LDP": "#d4a017", "OTH": "#6b7280"}
    def col(p):
        c = p.get("colour")
        if c in cols:
            return cols[c]
        k = str(p.get("code", "")).upper()
        return codes.get(k) or (codes["IND"] if k.startswith("IND") else cols.get(c, "#6b7280"))
    def num(x, dflt=0):
        try:
            return float(x)
        except (TypeError, ValueError):
            return dflt
    is_l = lambda p: str(p.get("code", "")).upper() == "ALP" or "labor" in str(p.get("name", "")).lower()
    is_c = lambda p: str(p.get("code", "")).upper() in ("L/NP", "LNP", "LIB", "NAT", "COA", "CLP") or any(w in str(p.get("name", "")).lower() for w in ("coalition", "liberal", "national"))
    a_ = next((p for p in ps if is_l(p)), ps[0])
    b_ = next((p for p in ps if p is not a_ and is_c(p)), next(p for p in ps if p is not a_))
    mid = [p for p in ps if p is not a_ and p is not b_]
    seats = lambda p: int(num(p.get("seats")))
    tot = int(num(el.get("totalSeats"))) or (sum(seats(p) for p in ps) + int(num(el.get("inDoubt"))))
    win = int(num(el.get("toWin"))) or tot // 2 + 1
    doubt = max(0, tot - sum(seats(p) for p in ps))
    cnt = num(el.get("counted"))
    live = not el.get("final")
    badge = (f'<span style="background:#d62828;color:#fff;font:800 11px Arial;letter-spacing:.08em;padding:3px 8px;border-radius:4px">LIVE</span>' if live
             else '<span style="background:#16181b;color:#fff;font:800 11px Arial;letter-spacing:.08em;padding:3px 8px;border-radius:4px">FINAL</span>')
    top = f'<p class="sm mut" style="margin:0 0 10px">{badge}&nbsp; {cnt:.{1 if cnt < 10 else 0}f}% counted</p>'
    def big(p, align):
        c = col(p)
        pred = f'<div class="mut sm">Predicted {e(str(p["predicted"]))}</div>' if p.get("predicted") is not None else ""
        return f'<td style="text-align:{align};vertical-align:bottom;padding:0"><div style="font:800 13px Arial;color:{c};text-transform:uppercase;letter-spacing:.06em">{e(p["name"])}</div><div style="font:900 52px/1 Arial;color:{c}">{seats(p)}</div>{pred}</td>'
    board = (f'<table role="presentation"><tr>{big(a_, "left")}<td style="text-align:center;vertical-align:bottom;padding:0 0 6px">'
             f'<div style="font:900 24px/1 Arial">{win}</div><div class="mut" style="font:600 11px Arial;text-transform:uppercase;letter-spacing:.08em">to win</div></td>{big(b_, "right")}</tr></table>')
    # the seat bar: largest party from the left, the other from the right, minor parties then seats in doubt in between
    # Labor against the Coalition only: everyone else and seats in doubt sit in the grey middle
    # (the Greens join the bar if they end up with more seats than Labor)
    g_ = next((p for p in mid if str(p.get("code", "")).upper() == "GRN" or "green" in str(p.get("name", "")).lower()), None)
    gin = bool(g_) and seats(g_) > seats(a_)
    segs = [(col(a_), seats(a_))] + ([(col(g_), seats(g_))] if gin else []) + [("#d9dde3", max(0, tot - seats(a_) - seats(b_) - (seats(g_) if gin else 0))), (col(b_), seats(b_))]
    segs = [(c, n) for c, n in segs if n > 0]
    cells = "".join(f'<td style="background:{c};width:{n / tot * 100:.2f}%;height:26px;font-size:0;line-height:0;padding:0">&nbsp;</td>' for c, n in segs) if tot else ""
    bar = f'<table role="presentation" style="width:100%;border-collapse:separate;border-spacing:1px 0;margin:12px 0 4px;border-radius:6px;overflow:hidden"><tr>{cells}</tr></table>'
    mark = f'<p class="mut" style="font:600 11px Arial;margin:0 0 8px;text-align:center">Majority: {win} of {tot} seats</p>'
    def chip(p):
        pred = f' ({e(str(p["predicted"]))})' if p.get("predicted") is not None else ""
        return f'<span style="white-space:nowrap"><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:{col(p)}"></span> {e(p["code"])} <b>{seats(p)}</b>{pred}</span>'
    chips = " &nbsp; ".join(chip(p) for p in mid)
    chips += f' &nbsp; <span style="white-space:nowrap"><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:#d9dde3"></span> In doubt <b>{doubt}</b></span>'
    # ABC-style tally: a bar per party, the majority marked three quarters across
    scale = max(win * 4 / 3, max(seats(p) for p in ps) * 1.12)
    order = [a_, b_] + mid
    rows = "".join(
        f'<tr><td width="56" style="background:{col(p)};color:#fff;font:800 14px Arial;text-align:center;border-radius:6px 0 0 6px">{e(p.get("code"))}</td>'
        f'<td style="padding:0;background:#efede8;border-radius:0 6px 6px 0"><table role="presentation" width="100%" style="border-collapse:collapse"><tr>'
        f'<td width="{max(1, round(min(1, seats(p) / scale) * 100))}%" style="background:{col(p)};height:30px;font-size:0">&nbsp;</td>'
        f'<td style="padding:0 8px;font:800 16px Arial">{seats(p)}</td></tr></table></td></tr><tr><td colspan="2" style="height:6px;font-size:0">&nbsp;</td></tr>'
        for p in order)
    body = top + f'<p class="sm" style="margin:0 0 8px"><b>{doubt}</b> seats in doubt · <b>{win}</b> to win</p><table role="presentation" width="100%" style="border-collapse:collapse">{rows}</table>'
    ch = [x for x in (el.get("seats") or []) if x.get("changing") and x.get("lead")][:5]
    if ch:
        def who(x):
            pt = (x.get("lead") or {}).get("party") or {}
            return f'<span style="color:{col(pt)};font-weight:700">{e(pt.get("short") or pt.get("code") or "")}</span>'
        rows = "".join(f'<tr><td style="padding:6px 0;border-top:1px solid #e5e2dc"><b>{e(x.get("name"))}</b><div class="mut sm">{e(str(x.get("counted") or 0))}% counted</div></td><td style="padding:6px 0;border-top:1px solid #e5e2dc;text-align:right">{who(x)}<div class="mut sm">from {e((x.get("holding") or {}).get("short") or (x.get("holding") or {}).get("code") or "")}</div></td></tr>' for x in ch)
        pass  # totals only; seat detail lives on the site
    body += f'<p class="mut sm" style="margin-top:10px">Live count and projections from {a(el.get("url"), "ABC News ↗")} · {a(PAGE + "#election", "full tally on the site ↗")}</p>'
    head = f'{LS.get("election", {}).get("emoji", "🗳️")} {e(re.sub(r"\b([a-z])", lambda m: m.group(1).upper(), el.get("name") or "Election"))}' + (f' {e(str(el.get("year")))}' if el.get("year") else "")
    return section("election", head, body)


def poem(d):
    p = d.get("poem") or {}
    lines = p.get("lines") or []
    if not lines:
        return ""
    n = lim("poem", "lines", 16) + 8
    body = "<br>".join(e(l) if l.strip() else "" for l in lines[:n])
    more = f'<p class="mut sm">{len(lines) - n} more lines: {a(PAGE + "#poem", "read the rest on the site ↗")}</p>' if len(lines) > n else ""
    by = e(p.get("poet") or "") + (f' · {p["year"]}' if p.get("year") else "")
    return section("poem", title("poem", "Poem of the Day"), f'<p style="margin:0;font:bold 18px Georgia,serif">{e(p.get("title"))}</p><p class="mut sm" style="margin:2px 0 10px">{by}</p><p style="margin:0;font:16px/1.55 Georgia,serif">{body}</p>{more}<p class="mut sm">Public domain · {a(p.get("url"), "Source ↗")}</p>')


def fact(d):
    f = d["fact"]
    return section("fact", title("fact", "Fun fact of the day"), f'<p class="fact">{e(f["text"])}</p><p class="mut sm">Source: {a(f.get("url"), e(f.get("source")) + " ↗")}</p>')


CSS = """
body{margin:0;padding:0;background:#f2f0eb;-webkit-text-size-adjust:100%}
table{border-collapse:collapse;width:100%}td{vertical-align:top}
.wrap{width:100%;background:#f2f0eb}
.main{max-width:640px;width:100%;margin:0 auto}
*{font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue',Helvetica,Arial,sans-serif}
a{color:#1f5fbf;text-decoration:none}
.hdr{background:#15171b;color:#fff;padding:22px 18px 16px}
.hdr h1{margin:0;font-size:26px;line-height:1.1;color:#fff}
.hdr .sub{color:#c9ccd1;font-size:14px;margin-top:4px}
.hdr .mini{color:#fff;font-size:15px;margin-top:10px}
.nav{background:#15171b;padding:0 12px 14px;font-size:13px}
.nav a{display:inline-block;color:#fff;background:#2a2e35;border-radius:999px;padding:3px 10px;margin:3px 2px;white-space:nowrap;line-height:1.6}
.card{background:#fff;border-radius:16px;padding:16px;color:#16181c;font-size:15px;line-height:1.4}
.gap{height:12px;line-height:12px;font-size:0}
h2{margin:0 0 10px;font-size:20px}
h3{margin:16px 0 6px;font-size:16px}
p{margin:8px 0}
.mut{color:#6b7078}.sm{font-size:13px}.src{font-size:12px;color:#6b7078}
.lab{font-size:12px;font-weight:700;color:#6b7078;text-transform:uppercase;letter-spacing:.04em;margin:14px 0 4px}
.story{padding:8px 0;border-top:1px solid #ecebe6}
.story a{color:#16181c}
.tag{font-size:10px;font-weight:700;color:#6b7078;background:#f1efe9;border-radius:4px;padding:1px 4px}
.outlet{border:1px solid #ecebe6;border-radius:12px;padding:10px 12px;margin:10px 0}
.on{font-size:16px}.logo{border-radius:8px;display:block}
.mono{display:inline-block;width:32px;height:32px;line-height:32px;text-align:center;border-radius:8px;background:#3d405b;color:#fff;font-size:11px;font-weight:700}
.offl td{padding:6px 0;border-top:1px solid #ecebe6;vertical-align:middle}
.offl a{color:#16181c}
.al{border-radius:12px;padding:10px 12px;margin:6px 0;background:#f4f3ef}
.al a{color:#16181c}.al.severe{background:#fdebe7}.al.warn{background:#fff6df}
.card.crit{background:#fdeceb;border:1px solid #f6c9c4}.crit h2{color:#a3271b}
.crit .al{background:#fff8f7;border-left:4px solid #3b82c4;border-radius:0 12px 12px 0}.crit .al.severe{border-left-color:#d64532}.crit .al.warn{border-left-color:#e0a100}
.seemore{float:right;font-size:13px;font-weight:600;margin-top:5px}.ctime{font-size:13px;white-space:nowrap}
.pill{font-size:10px;font-weight:700;color:#fff;background:#d9532c;border-radius:5px;padding:1px 5px}
.wxi{font-size:46px;width:64px;line-height:1}
.big{font-size:40px;font-weight:800;line-height:1}
.stats td.stat{background:#f4f3ef;border:4px solid #fff;border-radius:12px;padding:8px 10px}
.stat .k{font-size:12px;color:#6b7078}.stat .v{font-size:16px;font-weight:700}.stat .s{font-size:12px;color:#6b7078}
.week td.wd{text-align:center;font-size:13px;padding:8px 0;border-top:1px solid #ecebe6}
.wdi{font-size:20px}.rain{color:#1f5fbf;font-size:12px}
.btn{display:inline-block;background:#1f5fbf;color:#fff !important;border-radius:10px;padding:8px 12px;font-weight:600;font-size:14px;margin:4px 4px 0 0}
.btn.ghost{background:#f1efe9;color:#16181c !important}
.srow td{padding:8px 0;border-top:1px solid #ecebe6}
.srow a{color:#16181c}
.chip.logo{padding:4px;border:1px solid #e3e3e3;width:30px;height:30px;border-radius:9px}.chip{display:inline-block;color:#fff;font-size:11px;font-weight:800;border-radius:8px;padding:6px 4px;min-width:30px;text-align:center}
.res{font-size:11px;font-weight:800;border-radius:6px;padding:3px 6px;background:#f1efe9;color:#6b7078}
.res.W{background:#e3f4ea;color:#1d7a46}.res.L{background:#fdebe7;color:#b4402a}
.ev td{padding:7px 0;border-top:1px solid #ecebe6}
.ev a{color:#16181c}
.cal{text-align:center;background:#f4f3ef;border-radius:10px;padding:4px 0 !important;width:46px}
.cal .m{font-size:10px;font-weight:800;color:#d9532c;text-transform:uppercase}
.cal .d{font-size:16px;font-weight:800;line-height:1.1}.cal .w{font-size:10px;color:#6b7078}
.ev td+td{padding-left:10px}
.kind{font-size:11px;font-weight:700}
.why{font-size:12px;color:#1f5fbf}
.list td{padding:5px 0;border-top:1px solid #ecebe6;font-size:14px}
.list a{color:#16181c}
.dt{white-space:nowrap;color:#6b7078;font-size:12px;width:78px;padding-right:8px !important}
.mode{font-weight:700;font-size:14px;margin:8px 0 2px}
.mi{vertical-align:-5px}
.trow{padding:7px 0;border-top:1px solid #ecebe6}
.trow a{color:#16181c}
.lb{display:inline-block;font-size:11px;font-weight:800;color:#fff;background:#2b2f36;border-radius:6px;padding:2px 6px}
.lb.near{background:#d9532c}
.deal td{padding:7px 0;border-top:1px solid #ecebe6}
.deal a{color:#16181c}.pr{white-space:nowrap;padding-left:8px}
.km{font-size:12px;font-weight:700;color:#1f5fbf}
.pct{display:inline-block;font-size:13px;font-weight:800;color:#fff;background:#1d7a46;border-radius:7px;padding:3px 6px}
.fuel th{font-size:11px;color:#6b7078;text-align:right;padding:4px 3px;border-bottom:1px solid #ecebe6}
.fuel td{text-align:right;padding:7px 3px;border-top:1px solid #ecebe6;font-size:14px;white-space:nowrap}
.fuel td.st{text-align:left;white-space:normal}.fuel td.st a{color:#16181c}
.fuel td.best{color:#1d7a46;font-weight:800}
.wotd{font-size:34px;font-weight:800}
.fact{font-size:17px}
.foot{font-size:12px;color:#6b7078;padding:6px 18px 24px;line-height:1.5}
@media (prefers-color-scheme: dark){
 body,.wrap{background:#0f1114 !important}
 .card{background:#1b1e23 !important;color:#eceef1 !important}
 .story a,.srow a,.ev a,.list a,.deal a,.trow a,.offl a,.al a,.fuel td.st a{color:#eceef1 !important}
 a{color:#7fb0ff}
 .story,.srow td,.ev td,.list td,.deal td,.trow,.offl td,.fuel td,.week td.wd{border-color:#2c3037 !important}
 .outlet{border-color:#2c3037 !important}
 .stats td.stat{background:#24282e !important;border-color:#1b1e23 !important}
 .cal,.al,.tag,.btn.ghost,.res{background:#24282e !important}
 .btn.ghost{color:#eceef1 !important}
 .al.severe{background:#3a1f1a !important}.al.warn{background:#352b14 !important}
 .card.crit{background:#2b1719 !important;border-color:#4a2428 !important}.crit h2{color:#ffb4a8 !important}
 .crit .al{background:#3a2124 !important}
 .mut,.src,.lab,.stat .k,.stat .s,.cal .w,.dt,.fuel th{color:#9aa0a8 !important}
}
"""


def render(d):
    ed = d["edition"]
    w = d["weather"]
    R = {"alerts": alerts, "weather": weather, "calendar": calendar, "reminders": reminders, "news": news, "scores": scores, "sportsnews": sportsnews,
         "matches": matches, "shows": shows, "eat": eat, "transport": transport, "happyhours": happyhours, "bottleo": bottleo, "steam": steam,
         "fuel": fuel, "word": word, "fact": fact, "poem": poem, "election": election}
    parts = []
    for x in LAYOUT["sections"]:
        sid = x["id"]
        try:
            html = R[sid](d) if sid in R else section(sid, title(sid, sid), f'<p>{a(PAGE + "#more-" + sid, "Open it on the site ↗")}</p>')
        except Exception:
            html = section(sid, title(sid, sid), f'<p>{a(PAGE + "#more-" + sid, "Open it on the site ↗")}</p>')
        if html:
            parts.append((x, html))
    body = "".join(h for _, h in parts)
    nav = " ".join(f'<a href="#{x["id"]}">{e(x["nav"])}</a>' for x, _ in parts if x.get("nav"))
    stat0 = w.get("stats", [{}])[0]
    head = (f'<tr><td class="hdr"><h1>Daily Digest</h1><div class="sub">{e(ed.get("label"))} · 📍 {e(ed.get("location"))}</div>'
            f'<div class="mini">{WX.get(w.get("icon"), "")} {e(w["max"])}° / {e(w["min"])}° · {e(tc(stat0.get("k", "")))} {e(stat0.get("v", ""))}'
            f'</div></td></tr>'
            f'<tr><td class="nav">{nav}</td></tr><tr><td class="gap"></td></tr>')
    foot = (f'<tr><td class="card" align="center" style="text-align:center"><a href="{PAGE}" class="btn">Open the interactive page ↗</a></td></tr><tr><td class="gap"></td></tr>'
            f'<tr><td class="foot"><b>Need an update?</b> Reply to this email, or write to {INBOX}, with what you want, '
            f'for example "any train problems now?", "refresh fuel prices" or "what\'s on tonight?". Digestbot2000 checks for '
            f'requests during the day and replies by email.</td></tr>')
    return ('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">'
            f'<title>Daily Digest</title><style>{CSS}</style></head><body><table class="wrap" width="100%"><tr><td>'
            f'<table class="main" align="center" width="100%">{head}{body}{foot}</table>'
            '</td></tr></table></body></html>')


def text(d):
    ed, w = d["edition"], d["weather"]
    L = [f'Daily Digest · {ed.get("label")} · {ed.get("location")}', PAGE, ""]
    for x in d.get("alerts") or []:
        L.append(f'ALERT: {x["title"]}: {x.get("text", "")}')
    L += ["", f'Weather: {w["max"]}°/{w["min"]}°. {w.get("summary", "")}',
          "Week: " + ", ".join(f'{x["d"]} {x["max"]}/{x["min"]} {x.get("rain")}%' for x in w.get("week", [])), ""]
    cal = d.get("calendar") or {}
    if cal.get("days"):
        L.append("Calendar:")
        for day in cal["days"]:
            for ev in day.get("events") or []:
                L.append(f'  {day.get("label")}: {"All day" if ev.get("allDay") else ev.get("time")} {ev.get("title")}')
        L.append("")
    for o in d["news"]:
        if o.get("items"):
            L.append(o["outlet"] + ": " + " | ".join(i["title"] for i in o["items"][:2]))
    L += ["", f"Reply to this email or write to {INBOX} for an update."]
    return "\n".join(L)


def build(data):
    """Return {html, text, cids} for one edition (used by the Cloudflare render worker)."""
    used.clear()
    html = render(data)
    html = re.sub(r'https://www\.google\.com/maps/search/\?api=1&(?:amp;)?query=([^"\s<]+)', r'https://maps.apple.com/?q=\1', html)
    html = html.replace(CSS, re.sub(r"\n\s*", "", CSS))
    html = html.replace("</tr>", "</tr>\n")
    return {"html": html, "text": text(data), "cids": list(used)}


if __name__ == "__main__":
    src, outdir = sys.argv[1], sys.argv[2]
    data = json.load(open(src, encoding="utf-8"))
    os.makedirs(outdir, exist_ok=True)
    html = render(data)
    # Map links open the Maps app on iPhone (and Apple Maps on a Mac)
    html = re.sub(r'https://www\.google\.com/maps/search/\?api=1&(?:amp;)?query=([^"\s<]+)', r'https://maps.apple.com/?q=\1', html)
    html = html.replace(CSS, re.sub(r"\n\s*", "", CSS))
    html = html.replace("</tr>", "</tr>\n")
    open(os.path.join(outdir, "email.html"), "w", encoding="utf-8").write(html)
    open(os.path.join(outdir, "email.txt"), "w", encoding="utf-8").write(text(data))
    json.dump(used, open(os.path.join(outdir, "cids.json"), "w"))
    print(f"email.html {len(html.encode('utf-8'))} bytes; images: {', '.join(used)}")
