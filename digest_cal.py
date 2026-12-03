#!/usr/bin/env python3
"""Turn a published iCloud calendar (.ics) into the Daily Digest's calendar section.

Usage: python3 digest_cal.py CALENDAR.ics [YYYY-MM-DD] > calendar.json
Prints {"days": [...], "note": ...} covering today and the next 7 days in Sydney time,
with repeating events expanded. Needs: pip install --break-system-packages icalendar recurring-ical-events
"""
import json, sys
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import icalendar
import recurring_ical_events

SYD = ZoneInfo("Australia/Sydney")


def hm(dt):
    h = dt.hour % 12 or 12
    return f"{h}:{dt.minute:02d}{'am' if dt.hour < 12 else 'pm'}"


def label(d, today):
    base = f"{d.strftime('%a')} {d.day} {d.strftime('%b')}"
    if d == today:
        return "Today · " + base
    if d == today + timedelta(days=1):
        return "Tomorrow · " + base
    return base


def local(dt):
    if dt.tzinfo is None:
        return dt.replace(tzinfo=SYD)
    return dt.astimezone(SYD)


def main():
    cal = icalendar.Calendar.from_ical(open(sys.argv[1], "rb").read())
    today = date.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 else datetime.now(SYD).date()
    start = datetime.combine(today, time.min, SYD)
    end = start + timedelta(days=8)
    days = {today + timedelta(days=i): [] for i in range(8)}
    seen = set()
    for ev in recurring_ical_events.of(cal).between(start, end):
        if str(ev.get("STATUS", "")).upper() == "CANCELLED":
            continue
        title = str(ev.get("SUMMARY", "")).strip() or "(No title)"
        loc = str(ev.get("LOCATION", "")).strip().splitlines()
        loc = loc[0].strip() if loc else ""
        ds = ev.get("DTSTART").dt
        de = ev.get("DTEND").dt if ev.get("DTEND") else None
        if not isinstance(ds, datetime):  # all-day
            last = (de - timedelta(days=1)) if isinstance(de, date) and not isinstance(de, datetime) and de > ds else ds
            d = ds
            while d <= last:
                if d in days and (title, d, "all") not in seen:
                    seen.add((title, d, "all"))
                    days[d].append({"sort": "", "allDay": True, "title": title, "location": loc})
                d += timedelta(days=1)
            continue
        s = local(ds)
        e = local(de) if isinstance(de, datetime) else None
        d = s.date()
        item = {"title": title, "location": loc}
        if d < today:  # started before today and still running
            d = today
            item.update(sort="00:00", time="Ongoing", end=(hm(e) if e and e.date() == today else (e.strftime("%a %-d %b") if e else "")))
        else:
            item.update(sort=s.strftime("%H:%M"), time=hm(s))
            if e and e > s:
                item["end"] = hm(e) if e.date() == s.date() else f"{e.strftime('%a')} {hm(e)}"
        key = (title, d, item.get("time"))
        if d in days and key not in seen:
            seen.add(key)
            days[d].append(item)
    out = []
    for d in sorted(days):
        evs = sorted(days[d], key=lambda x: (not x.get("allDay", False), x.get("sort", ""), x["title"]))
        if not evs:
            continue
        clean = []
        for x in evs:
            x.pop("sort", None)
            clean.append({k: v for k, v in x.items() if v not in ("", None)})
        out.append({"label": label(d, today), "events": clean})
    res = {"days": out}
    if not out:
        res["note"] = "Nothing on in the next 7 days."
    print(json.dumps(res, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
