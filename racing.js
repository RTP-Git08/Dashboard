// Racing Tips (Lifestyle page).
// Data: Ladbrokes' public affiliate racing feed (documented at nedscode.github.io/affiliate-feeds; it asks callers to identify themselves).
// It gives each field's barriers, weights, jockeys, trainers, the bookmaker analysts' form comments and live fixed odds.
// The AI reads that for today's main Australian thoroughbred meetings and picks a tip, a danger and a value runner per race.
// Results are settled into a running record, so the tile shows how the tips are actually going.
const LB = "https://api-affiliates.ladbrokes.com.au/affiliates/v1";
export const LB_HEADERS = { From: "daily-digest9568@agentmail.to", "X-Partner": "Daily Dashboard (personal, non-commercial)", Accept: "application/json" };
const TZ = "Australia/Sydney";
const TRACKS = [
  [100, /randwick|rosehill|warwick farm|canterbury|kensington/i, "NSW"],
  [90, /flemington|caulfield|moonee valley|the valley|sandown/i, "VIC"],
  [70, /eagle farm|doomben|gold coast|sunshine coast/i, "QLD"],
  [60, /morphettville|ascot|belmont/i, ""],
  [50, /newcastle|kembla|gosford|hawkesbury|wyong|scone|muswellbrook|bathurst|wagga|albury|canberra|goulburn|mudgee|tamworth|dubbo|port macquarie|grafton|ballina|nowra/i, "NSW"],
  [40, /geelong|ballarat|bendigo|pakenham|cranbourne|mornington|kilmore|warrnambool|seymour|sale|echuca|kyneton|bairnsdale|wangaratta|swan hill/i, "VIC"],
];
const MAX_MEETINGS = 3, MAX_RACES = 26, PER_CALL = 3;
const sydParts = d => { const p = {}; new Intl.DateTimeFormat("en-AU", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", minute: "2-digit", hourCycle: "h12" }).formatToParts(d).forEach(x => p[x.type] = x.value); return p; };
export const sydYmd = (d = new Date()) => { const p = sydParts(d); return `${p.year}-${p.month}-${p.day}`; };
const clock = d => { const p = sydParts(d); return `${p.hour}:${p.minute}${(p.dayPeriod || "").toLowerCase().replace(/\./g, "")}`; };
const slug = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const num = v => { const n = parseFloat(v); return isFinite(n) && n > 1 ? Math.round(n * 100) / 100 : null; };
const clip = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : s; };
const startOf = r => { const t = r.advertised_start ? r.advertised_start * 1000 : Date.parse(r.start_time || r.advertised_start_string || ""); return isFinite(t) ? t : 0; };
async function lb(path, params = {}) {
  const q = new URLSearchParams({ enc: "json", ...params }).toString();
  const r = await fetch(`${LB}${path}?${q}`, { headers: LB_HEADERS, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`ladbrokes ${r.status} ${path}`);
  const j = await r.json();
  return j && j.data || {};
}
export async function lbEvent(id) { return lb(`/racing/events/${encodeURIComponent(id)}`); }
function trackScore(m) { for (const [s, re, st] of TRACKS) if (re.test(m.name || "") && (!st || !m.state || String(m.state).toUpperCase() === st)) return s; return 10; }
export async function todaysMeetings(now = new Date()) {
  const ymd = sydYmd(now);
  const d = await lb("/racing/meetings", { category: "T", country: "AUS", date_from: ymd, date_to: ymd, limit: "200" });
  const ms = (d.meetings || []).filter(m => (m.category || "T") === "T" && /^AU/i.test(m.country || "AUS") && String(m.date || "").slice(0, 10) === ymd && (m.races || []).length);
  return ms.map(m => ({ ...m, score: trackScore(m) })).sort((a, b) => b.score - a.score || (b.races.length - a.races.length));
}
function runnerLine(r) {
  const w = r.weight || {}, o = r.odds || {}, fl = (r.flucs || []).map(num).filter(Boolean);
  const win = num(o.fixed_win), open = fl.length ? fl[0] : null;
  return [`#${r.runner_number} ${r.name}`, `bar ${r.barrier ?? "?"}`, w.allocated || w.total ? `${w.allocated || w.total}kg` : "", r.jockey ? `J ${r.jockey}` : "",
    r.trainer_name ? `T ${r.trainer_name}` : "", r.age ? `${r.age}yo ${r.sex || ""}`.trim() : "", r.class_level ? `class ${r.class_level}` : "",
    win ? `$${win}${open && open !== win ? ` (opened $${open})` : ""}` : "no price", r.form_comment ? `form: ${clip(r.form_comment, 260)}` : "no form comment"].filter(Boolean).join(" | ");
}
function raceBlock(ev, experts) {
  const r = ev.race, field = (ev.runners || []).filter(x => !x.is_scratched);
  return `RACE id=${r.event_id} | R${r.race_number} ${r.meeting_name} ${clip(r.description, 70)} | ${r.distance || "?"}m | track ${r.track_condition || "unknown"} | weather ${r.weather || "unknown"}` +
    (r.comment || r.form_guide ? `\nRace preview: ${clip(r.comment || r.form_guide, 320)}` : "") + "\n" + field.map(runnerLine).join("\n") +
    (experts && experts.length ? "\nPublished expert tips: " + experts.map(t => `${t.source}: ${t.picks.join(", ")}`).join(" | ") : "");
}
const SYSTEM = `You are a careful Australian thoroughbred form analyst writing tips for one punter's personal dashboard.
For each race you get the field: barrier, weight, jockey, trainer, age, the current fixed win price (and its opening price), and a form comment by the bookmaker's form analysts. Use ONLY this information and never invent facts.
Where published expert tips are given, treat their consensus as another strong guide alongside the market (say so in the reason when several experts agree), but still check it against the form. Judge it the way a professional would. The market is the best single guide, so short-priced runners should usually be the tip; only oppose a favourite under $3 when the form comments give a concrete reason. Favour runners whose comments show strong recent form, suitability to the distance or track condition, a good barrier, a jockey upgrade or a price that has firmed from its opening.
For each race give: "tip" (runner number), "danger" (a different runner number), "value" (a runner priced $6 or longer with a genuine case in its form comment, else null), "confidence" (1 = open race, 2 = solid, 3 = strong), and "reason" (one plain sentence of at most 22 words, in your own words, citing the data).
Return {"races":[{"id":"<race id>","tip":0,"danger":0,"value":null,"confidence":1,"reason":""}]} with one entry for every race given.`;
function runnerOut(r) {
  if (!r) return null;
  const o = r.odds || {}, fl = (r.flucs || []).map(num).filter(Boolean);
  return { num: r.runner_number, name: String(r.name || "").slice(0, 40), barrier: r.barrier ?? null, jockey: String(r.jockey || "").slice(0, 40), price: num(o.fixed_win), open: fl.length ? fl[0] : null };
}
// Expert tips published elsewhere (racing.com, Racing NSW, Punters, Racenet, newspaper tipsters…), found by web search, one search per meeting
const EXPERT_SYS = `You collect published expert racing tips for one Australian race meeting today, using web search. Look at sites such as racing.com, Racing NSW, Racing Victoria, punters.com.au, racenet.com.au, racingandsports.com.au, Sky Racing and newspaper tipsters. Only report selections you actually found for THIS meeting TODAY; never guess.
Return {"races":[{"race":<race number>,"tips":[{"source":"<site or tipster>","picks":["<runner name>", "..."]}]}]} with each source's selections in order (best bet first).`;
async function expertTips(ai, L, m, ymd) {
  try {
    const j = await ai(EXPERT_SYS, `Meeting: ${m.name}${m.state ? " (" + m.state + ")" : ""}, ${ymd}. Races: ${(m.races || []).map(r => "R" + r.race_number + " " + clip(r.name || "", 40)).join("; ")}`, 2500, { web: 6 });
    const out = {}; for (const r of (j && j.races) || []) { const n = +r.race; if (n) out[n] = (r.tips || []).slice(0, 8).map(t => ({ source: clip(t.source, 30), picks: (t.picks || []).slice(0, 4).map(x => clip(x, 40)) })).filter(t => t.picks.length); }
    L("racing experts", m.name, Object.keys(out).length, "races");
    return out;
  } catch (e) { L("racing experts", m.name, e.message); return {}; }
}
export async function buildTips(ai, L, prev, now = new Date()) {
  const ymd = sydYmd(now);
  const meetings = await todaysMeetings(now);
  L("racing meetings", meetings.length, meetings.slice(0, 6).map(m => `${m.name}(${m.score})`).join(", "));
  if (!meetings.length) return { ymd, meetings: [], note: "No Australian thoroughbred meetings today.", record: prev && prev.record || null };
  const chosen = meetings.filter(m => m.score >= 50).slice(0, MAX_MEETINGS);
  if (!chosen.length) chosen.push(...meetings.slice(0, 2));
  const races = [];
  for (const m of chosen) for (const r of [...m.races].sort((a, b) => a.race_number - b.race_number)) {
    const at = startOf(r); if (races.length < MAX_RACES && (!at || at > now.getTime() - 5 * 60e3)) races.push({ m, r, at });
  }
  const events = [];
  for (const x of races) {
    try { const ev = await lbEvent(x.r.id); if (ev && ev.race && (ev.runners || []).some(r => !r.is_scratched)) events.push({ ...x, ev }); }
    catch (e) { L("racing event", x.r.id, e.message); }
  }
  L("racing fields", events.length);
  const EXP = {};
  for (const m of chosen) EXP[m.meeting || m.name] = await expertTips(ai, L, m, ymd);
  const picks = {};
  for (let i = 0; i < events.length; i += PER_CALL) {
    const chunk = events.slice(i, i + PER_CALL);
    try { const j = await ai(SYSTEM, chunk.map(x => raceBlock(x.ev, (EXP[x.m.meeting || x.m.name] || {})[+(x.ev.race.race_number || x.r.race_number)])).join("\n\n"), 900); for (const p of (j && j.races) || []) if (p && p.id) picks[String(p.id)] = p; }
    catch (e) { L("racing ai", e.message); }
  }
  const out = new Map();
  for (const { m, r, ev } of events) {
    const p = picks[String(ev.race.event_id || r.id)]; if (!p) continue;
    const field = (ev.runners || []).filter(x => !x.is_scratched), by = n => field.find(x => +x.runner_number === +n);
    const tip = by(p.tip); if (!tip) continue;
    const danger = +p.danger !== +p.tip ? by(p.danger) : null, value = p.value != null && +p.value !== +p.tip ? by(p.value) : null;
    const key = m.meeting || m.name;
    if (!out.has(key)) out.set(key, { name: m.name, state: m.state || "", cond: ev.race.track_condition || r.track_condition || "", races: [] });
    out.get(key).races.push({
      id: ev.race.event_id || r.id, n: ev.race.race_number || r.race_number, name: clip(ev.race.description || r.name, 60), at: startOf(ev.race) || startOf(r),
      dist: ev.race.distance || r.distance || null, cond: ev.race.track_condition || r.track_condition || "", runners: field.length,
      tip: runnerOut(tip), danger: runnerOut(danger), value: value && num((value.odds || {}).fixed_win) >= 6 ? runnerOut(value) : null,
      conf: Math.min(3, Math.max(1, Math.round(+p.confidence || 1))), reason: clip(p.reason, 160),
      url: `https://www.ladbrokes.com.au/racing/${slug(m.name)}/${ev.race.event_id || r.id}`,
    });
  }
  const ms = [...out.values()].map(m => ({ ...m, races: m.races.sort((a, b) => a.n - b.n) }));
  const all = ms.flatMap(m => m.races.map(r => ({ m: m.name, r })));
  const rank = all.filter(x => x.r.tip.price).sort((a, b) => b.r.conf - a.r.conf || a.r.tip.price - b.r.tip.price);
  const ref = x => x && { id: x.r.id, meeting: x.m };
  return { ymd, made: clock(now), meetings: ms, best: ref(rank[0]), next: ref(rank[1]), record: prev && prev.record || null, note: ms.length ? "" : "Couldn't tip today's races." };
}
export async function settleTips(tips, L) {
  if (!tips || !tips.meetings) return { changed: false };
  let changed = false;
  for (const m of tips.meetings) for (const r of m.races) {
    if (r.res && r.res.final) continue;
    if (r.at && r.at > Date.now()) continue;
    try {
      const ev = await lbEvent(r.id), st = String(ev.race && ev.race.status || "");
      if (/abandon/i.test(st)) { r.res = { final: true, abandoned: true }; changed = true; continue; }
      const res = ev.results || []; if (!res.length) continue;
      const pos = n => { const x = res.find(y => +y.runner_number === +n); return x ? +x.position || 0 : 0; };
      const win = res.find(y => +y.position === 1);
      const scr = !!(ev.runners || []).find(x => +x.runner_number === +r.tip.num && x.is_scratched);
      r.res = { final: /final/i.test(st), pos: scr ? -1 : pos(r.tip.num), danger: r.danger ? pos(r.danger.num) : 0, value: r.value ? pos(r.value.num) : 0, winner: win ? { num: win.runner_number, name: String(win.name || "").slice(0, 40) } : null };
      changed = true;
    } catch (e) { L("racing settle", r.id, e.message); }
  }
  return { changed };
}
export function recordDay(hist, tips) {
  const day = { ymd: tips.ymd, tips: 0, wins: 0, places: 0, ret: 0 };
  for (const m of tips.meetings || []) for (const r of m.races) {
    if (!r.res || !r.res.final || r.res.abandoned || r.res.pos === -1 || !r.tip.price) continue;
    day.tips++; if (r.res.pos === 1) { day.wins++; day.ret += r.tip.price; } if (r.res.pos >= 1 && r.res.pos <= 3) day.places++;
  }
  const h = (hist || []).filter(x => x.ymd !== day.ymd); if (day.tips) h.push(day);
  h.sort((a, b) => a.ymd < b.ymd ? -1 : 1);
  const kept = h.slice(-60);
  return { hist: kept, summary: summarise(kept) };
}
export function summarise(hist) {
  const cut = sydYmd(new Date(Date.now() - 30 * 864e5)), last = (hist || []).filter(x => x.ymd > cut);
  const sum = k => last.reduce((s, x) => s + x[k], 0), n = sum("tips");
  return n ? { days: last.length, tips: n, wins: sum("wins"), places: sum("places"), profit: Math.round((sum("ret") - n) * 100) / 100 } : null;
}
