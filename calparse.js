// Daily Digest: turn an iCloud calendar (.ics text) into the Calendar tile's data,
// today and the next 7 days in Sydney time, repeats included. Same output as email/digest_cal.py.
const TZ = 'Australia/Sydney';
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(date) {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).forEach(x => { p[x.type] = x.value; });
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}
const pad = n => String(n).padStart(2, '0');
const dstr = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const sydDate = date => { const p = parts(date); return dstr(p.y, p.m, p.d); };
function addDays(ds, n) { const [y, m, d] = ds.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return dstr(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); }
function wallToInstant(y, m, d, h = 0, mi = 0, s = 0) { // Sydney wall time -> instant
  const guess = Date.UTC(y, m - 1, d, h, mi, s);
  let t = guess;
  for (let i = 0; i < 3; i++) { const p = parts(new Date(t)); const off = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - t; t = guess - off; }
  return new Date(t);
}
function hm(date) { const p = parts(date); const h = p.h % 12 || 12; return `${h}:${pad(p.mi)}${p.h < 12 ? 'am' : 'pm'}`; }
function wdOf(ds) { const [y, m, d] = ds.split('-').map(Number); return WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]; }
function label(ds, today) {
  const [, m, d] = ds.split('-').map(Number);
  const base = `${wdOf(ds)} ${d} ${MO[m - 1]}`;
  if (ds === today) return 'Today · ' + base;
  if (ds === addDays(today, 1)) return 'Tomorrow · ' + base;
  return base;
}
function instant(t) { // ICAL.Time (timed) -> Date; floating times are Sydney wall time
  const z = t.zone && t.zone.tzid;
  if (!z || z === 'floating') return wallToInstant(t.year, t.month, t.day, t.hour, t.minute, t.second);
  return t.toJSDate();
}
const icalDate = t => dstr(t.year, t.month, t.day);

export function buildCalendar(ICAL, text, now = new Date(), span = 7) {
  const root = new ICAL.Component(ICAL.parse(text));
  root.getAllSubcomponents('vtimezone').forEach(tz => { try { ICAL.TimezoneService.register(tz); } catch (e) { } });
  // the calendar's own colour in iCloud (and any colour set on a single event)
  const calCol = String(root.getFirstPropertyValue('x-apple-calendar-color') || '').slice(0, 9), calName = String(root.getFirstPropertyValue('x-wr-calname') || '').slice(0, 60);
  const today = sydDate(now);
  const lastDay = addDays(today, span);
  const [ty, tm, td] = today.split('-').map(Number);
  const wStart = wallToInstant(ty, tm, td);
  const [ey, em, ed] = addDays(today, span + 1).split('-').map(Number);
  const wEnd = wallToInstant(ey, em, ed);
  const days = {}; for (let i = 0; i <= span; i++) days[addDays(today, i)] = [];
  const seen = new Set();
  const vevents = root.getAllSubcomponents('vevent');
  const exceptions = {};
  vevents.filter(v => v.hasProperty('recurrence-id')).forEach(v => { (exceptions[v.getFirstPropertyValue('uid')] ||= []).push(v); });

  const add = (comp, s, e) => {
    if (String(comp.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED') return;
    const title = String(comp.getFirstPropertyValue('summary') || '').trim() || '(No title)';
    const locRaw = String(comp.getFirstPropertyValue('location') || '').trim().split(/\r?\n/);
    const loc = (locRaw[0] || '').trim();
    // details for the event pop-up: full address, notes and link (kept short)
    const addr = locRaw.map(x => x.trim()).filter(Boolean).join(', ').slice(0, 200);
    const notes = String(comp.getFirstPropertyValue('description') || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 600);
    const url = String(comp.getFirstPropertyValue('url') || '').trim();
    const col = String(comp.getFirstPropertyValue('color') || comp.getFirstPropertyValue('x-apple-color') || calCol || '').trim();
    const extra = { ...(/^#?[0-9a-f]{6,8}$/i.test(col) ? { col: col.startsWith('#') ? col.slice(0, 7) : '#' + col.slice(0, 6) } : {}), ...(addr && addr !== loc ? { addr } : {}), ...(notes ? { notes } : {}), ...(/^https?:\/\//.test(url) ? { url: url.slice(0, 300) } : {}) };
    if (s.isDate) {
      const sd = icalDate(s);
      let last = sd;
      if (e && e.isDate) { const ld = addDays(icalDate(e), -1); if (ld > sd) last = ld; }
      for (let d = sd; d <= last; d = addDays(d, 1)) {
        if (d < today) continue; if (d > lastDay) break;
        const k = title + '|' + d + '|all'; if (seen.has(k)) continue; seen.add(k);
        days[d].push({ sort: '', allDay: true, title, location: loc, ...extra, ...(last > sd ? { span: [sd, last] } : {}) });
      }
      return;
    }
    const sJ = instant(s), eJ = e && !e.isDate ? instant(e) : null;
    const endJ = eJ || sJ;
    if (eJ ? !(sJ < wEnd && endJ > wStart) : !(sJ >= wStart && sJ < wEnd)) return;
    let d = sydDate(sJ);
    const item = { title, location: loc, ...extra, ...(eJ && eJ > sJ ? { mins: Math.round((eJ - sJ) / 60000) } : {}) };
    if (d < today) {
      d = today;
      item.sort = '00:00'; item.time = 'Ongoing';
      item.end = eJ ? (sydDate(eJ) === today ? hm(eJ) : (() => { const ds = sydDate(eJ); const [, m, dd] = ds.split('-').map(Number); return `${wdOf(ds)} ${dd} ${MO[m - 1]}`; })()) : '';
    } else {
      const p = parts(sJ); item.sort = `${pad(p.h)}:${pad(p.mi)}`; item.time = hm(sJ);
      if (eJ && eJ > sJ) item.end = sydDate(eJ) === d ? hm(eJ) : `${wdOf(sydDate(eJ))} ${hm(eJ)}`;
    }
    const k = title + '|' + d + '|' + item.time;
    if (days[d] && !seen.has(k)) { seen.add(k); days[d].push(item); }
  };

  vevents.filter(v => !v.hasProperty('recurrence-id')).forEach(v => {
    const ev = new ICAL.Event(v);
    (exceptions[ev.uid] || []).forEach(x => { try { ev.relateException(x); } catch (e) { } });
    if (!ev.isRecurring()) { add(v, ev.startDate, ev.endDate); return; }
    const it = ev.iterator();
    let next, n = 0;
    const dur = ev.duration;
    while ((next = it.next()) && n++ < 20000) {
      const det = ev.getOccurrenceDetails(next);
      const s = det.startDate, e = det.endDate;
      if (s.isDate) { if (icalDate(s) > lastDay) break; const endD = e ? icalDate(e) : icalDate(s); if (endD <= today && icalDate(s) < today) continue; }
      else { const sJ = instant(s); if (sJ >= wEnd) break; const eJ = e ? instant(e) : sJ; if (eJ <= wStart && sJ < wStart) continue; }
      add(det.item.component, s, e);
    }
  });
  // exceptions moved into the window from another date whose master didn't produce them are covered above via relateException
  const out = [];
  Object.keys(days).sort().forEach(d => {
    const evs = days[d].sort((a, b) => ((b.allDay ? 1 : 0) - (a.allDay ? 1 : 0)) || (a.sort || '').localeCompare(b.sort || '') || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
    if (!evs.length) return;
    out.push({ date: d, label: label(d, today), events: evs.map(x => { const o = {}; for (const [k, v] of Object.entries(x)) { if (k !== 'sort' && v !== '' && v != null) o[k] = v; } return o; }) });
  });
  const res = { days: out, ...(calName ? { calName } : {}), ...(calCol ? { calCol: calCol.slice(0, 7) } : {}) };
  if (!out.length) res.note = 'Nothing on in the next 7 days.';
  return res;
}
