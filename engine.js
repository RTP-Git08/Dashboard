// Daily Digest engine (Cloudflare Worker). Builds the morning edition, refreshes it hourly,
// sends the email through AgentMail and answers email replies. Free APIs do the work; a small
// free AI model (Groq) only ranks news and writes reply emails. No Claude needed day to day.
import { buildTips, settleTips, recordDay } from "./racing.js";
import { mailJob } from "./mail.js";
import { pdfLines, parsePaper, classify } from "./paperparse.bundle.js";
import ICAL from "./ical.min.js";
import { buildCalendar } from "./calparse.js";
import { pushAll, drainQueue } from "./push.js";

const TZ = "Australia/Sydney";
const INBOX = "daily-digest9568@agentmail.to";
const OWNER = "rhys.patton@icloud.com";
const PAGE = "https://digest-d4j5yoxs.pages.dev";
const HOME = { lat: -33.91679, lon: 151.1527 };
const NTFY = "https://ntfy.sh/dd-uvbzwlmw06d029rh3p6hdp/json?poll=1&since=12h";
const MODEL = "openai/gpt-oss-20b";
const UA = { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15 DailyDigest/2.0" };
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], WDL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], MOL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- time ----------
function syd(d = new Date()) {
  const p = {}; new Intl.DateTimeFormat("en-AU", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" })
    .formatToParts(d).forEach(x => p[x.type] = x.value);
  const y = +p.year, m = +p.month, day = +p.day;
  return { y, m, d: day, h: +p.hour % 24, min: +p.minute, dow: new Date(Date.UTC(y, m - 1, day)).getUTCDay(), ymd: `${p.year}${p.month}${p.day}`, dmy: `${p.day}-${p.month}-${p.year}`, hm: `${p.hour}${p.minute}`, ord: Date.UTC(y, m - 1, day) / 864e5 };
}
const clock = d => { const t = syd(d); const h = t.h % 12 || 12; return `${h}:${String(t.min).padStart(2, "0")}${t.h >= 12 ? "pm" : "am"}`; };
const dayLabel = t => `${WDL[t.dow]} ${t.d} ${MOL[t.m - 1]} ${t.y}`;
const short = t => `${WD[t.dow]} ${t.d} ${MO[t.m - 1]}`;

// ---------- helpers ----------
const log = [];
const L = (...a) => { const s = a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" "); log.push(`${new Date().toISOString().slice(11, 19)} ${s}`.slice(0, 2000)); };
async function get(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { ...UA, ...(opt.headers || {}) }, cf: { cacheTtl: 0 } });
  if (!r.ok) throw new Error(`${r.status} ${url.slice(0, 90)}`);
  return r;
}
const getJSON = async (u, o) => (await get(u, o)).json();
const getText = async (u, o) => (await get(u, o)).text();
const ent = s => String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;|&#8217;|&rsquo;/g, "'").replace(/&#8216;|&lsquo;/g, "'").replace(/&#822[01];|&[lr]dquo;/g, '"').replace(/&#8211;|&ndash;/g, "–").replace(/&#8212;|&mdash;/g, "—")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const clip = (s, n) => { s = ent(s); return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : s; };
function km(a, b, c, d) { const R = 6371, r = x => x * Math.PI / 180; const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
function rss(xml, src) {
  const out = [], blocks = xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/g) || [];
  for (const b of blocks) {
    const tag = t => { const m = new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, "i").exec(b); return m ? m[1] : ""; };
    let link = ent(tag("link")); if (!/^https?:/.test(link)) { const m = /<link[^>]*href="([^"]+)"/i.exec(b); link = m ? m[1] : ""; }
    if (!/^https?:/.test(link)) { const g = ent(tag("guid")); if (/^https?:/.test(g)) link = g; }
    const when = Date.parse(ent(tag("pubDate") || tag("published") || tag("updated") || tag("dc:date"))) || 0;
    const title = ent(tag("title"));
    const im = /<News:Image>([^<]+)</i.exec(b) || /<media:(?:content|thumbnail)[^>]+url="([^"]+)"/i.exec(b) || /<enclosure[^>]+url="([^"]+\.(?:jpe?g|png|webp)[^"]*)"/i.exec(b);
    const img = im ? ent(im[1]).trim().replace(/&amp;/g, "&").replace(/^http:/, "https:") : "";
    if (title && link) out.push({ title, link: link.replace(/^http:/, "https:"), desc: clip(tag("description") || tag("summary") || tag("content"), 220), when, src, ...(/^https:\/\//.test(img) ? { img } : {}) });
  }
  return out;
}
async function feed(url, src) {
  for (const accept of ["application/rss+xml, application/xml, text/xml, */*", "*/*"]) {
    try { return rss(await getText(url, { headers: { Accept: accept } }), src); } catch (e) { if (!/^406/.test(e.message) || accept === "*/*") { L("feed fail", src, String(e.message)); return []; } }
  }
  return [];
}


// ---------- reading web pages: article links in page order ----------
function pageLinks(html, base, re) {
  const out = [], seen = new Map(), host = new URL(base).host.replace(/^www\./, "");
  html = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, " ");
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const hm = /href\s*=\s*["']([^"'#]+)["']/i.exec(m[1]); if (!hm) continue;
    let u; try { u = new URL(ent(hm[1]), base); } catch (e) { continue; }
    if (u.host.replace(/^www\./, "") !== host || (re && !re.test(u.pathname))) continue;
    const href = u.origin + u.pathname;
    let text = ent(m[2]); if (text.length < 20) { const t = /(?:aria-label|title)\s*=\s*["']([^"']{20,})["']/i.exec(m[1]); if (t) text = ent(t[1]); }
    if (seen.has(href)) { const o = seen.get(href); if (text.length > o.title.length && text.length < 220) o.title = text; continue; }
    const o = { title: text, link: href }; seen.set(href, o); out.push(o);
  }
  return out.filter(o => o.title.length >= 20 && o.title.length <= 220);
}
const pageText = html => ent(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<svg[\s\S]*?<\/svg>/gi, " "));

// ---------- Groq (free model) ----------
let lastGroq = 0;
// Groq's free limits are per model (gpt-oss-20b: about 200K tokens a day). The editorial jobs use gpt-oss-20b; the
// all-day jobs (page details, show names, half-hourly news re-ranks) use Qwen 3.8, which has its own daily
// allowance; gpt-oss-120b is the spare. If a model is out of quota for the day, the call moves to the next model instead of waiting.
const LIGHT = "qwen/qwen3.8-27b", SPARE = "openai/gpt-oss-120b";
const groqOut = {};
async function groq(env, system, user, maxTokens = 1500, light = false) {
  if (!env.GROQ_KEY) throw new Error("no GROQ_KEY");
  const chain = (light ? [LIGHT, MODEL, SPARE] : [MODEL, LIGHT, SPARE]).filter(m => !(groqOut[m] > Date.now()));
  for (const model of chain) {
    const oss = /gpt-oss/.test(model);
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = lastGroq + (oss ? 21000 : 8000) - Date.now(); if (wait > 0) await sleep(wait);
      lastGroq = Date.now();
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST", headers: { Authorization: `Bearer ${env.GROQ_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, temperature: 0.2, max_tokens: oss ? Math.max(maxTokens * 3, 3000) : Math.min(Math.max(maxTokens * 2, 1500), 8000), ...(oss ? { reasoning_effort: "low" } : {}), ...(attempt < 2 ? { response_format: { type: "json_object" } } : {}),
          messages: [{ role: "system", content: system + " Reply with the JSON object only." }, { role: "user", content: user }] })
      });
      if (r.status === 429 || r.status >= 500) {
        const ra = parseFloat(r.headers.get("retry-after")) || 30;
        if (ra > 70) { groqOut[model] = Date.now() + ra * 1000; L("groq", model, "out of quota for", Math.round(ra / 60), "min, trying next model"); break; }
        L("groq wait", r.status, ra); await sleep(ra * 1000); continue;
      }
      const j = await r.json();
      if ((r.status === 400 || r.status === 404) && /model/i.test(JSON.stringify(j)) && !/json_validate/.test(JSON.stringify(j))) { L("groq model unavailable", model); break; }
      if (r.status === 400 && /json_validate_failed/.test(JSON.stringify(j))) { L("groq json retry"); attempt = Math.max(attempt, 1); continue; }
      if (!r.ok) throw new Error("groq " + r.status + " " + JSON.stringify(j).slice(0, 200));
      const txt = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || "{}";
      const clean = txt.replace(/<think>[\s\S]*?<\/think>/g, "");
      try { return JSON.parse(clean); } catch (e) { const m = /\{[\s\S]*\}/.exec(clean); if (m) { try { return JSON.parse(m[0]); } catch (e2) { } } if (attempt >= 3) throw e; attempt = Math.max(attempt, 1); }
    }
  }
  throw new Error("groq gave up");
}

// ---------- location ----------
// ---- AI router (OpenRouter). "smart" jobs use Claude Sonnet 5.5; "cheap" jobs (news, tips, extraction) use DeepSeek V4.1 Flash.
// Spend is tracked per month from OpenRouter's own cost figures. At US$25 a month the bell sends one notification and paid AI stops
// until the 1st: jobs then use free Groq so the dashboard keeps working. Without an OpenRouter key on this worker, Groq is used.
const QONWEB_SYS = `You find NSW Parliament Questions on Notice for a ministerial office. Search the web (parliament.nsw.gov.au pages, Questions and Answers papers, Hansard, news) for questions on notice that match the request.
Report ONLY questions you actually found in search results, with the source URL where you saw them; never guess or invent numbers, titles or members. If nothing recent is found, return an empty list.
Return {"questions":[{"num":"question number if shown","title":"question title","asker":"member who asked","house":"LA or LC","portfolio":"AAT|GR|VET|MR|CC","date":"YYYY-MM-DD lodged or published, if shown","url":"source URL"}],"note":"one line on what you searched and how fresh the results were"}`;
const OR_SMART = "anthropic/claude-sonnet-5.5", OR_CHEAP = "deepseek/deepseek-v4.1-flash";
// monthly AI cap in US$: December 2026 is raised to $35 (setup day used $11), back to $25 from January
const AI_BUDGETS = { "2026-12": 60 };

const orKey = env => env.OPENROUTER_KEY || env["OPENROUTER-KEY"] || env.OPENNROUTER_KEY;
const aiMonth = () => { const t = syd(); return `${t.y}-${String(t.m).padStart(2, "0")}`; };
function aiBudget() { return AI_BUDGETS[aiMonth()] || 30; }
async function aiSpent(env) { return +(await env.KV.get("aicost:" + aiMonth()) || 0); }
let CURJOB = "";
async function aiAddCost(env, c) { if (!(c > 0)) return; const k = "aicost:" + aiMonth(); const v = +(await env.KV.get(k) || 0) + c; await env.KV.put(k, v.toFixed(5), { expirationTtl: 120 * 86400 });
  try { const dk = "aicostday:" + syd().ymd; await env.KV.put(dk, (+(await env.KV.get(dk) || 0) + c).toFixed(5), { expirationTtl: 40 * 86400 }); } catch (e) { }
  try { const bk = "aicostjob:" + aiMonth(), b = JSON.parse(await env.KV.get(bk) || "{}"), j = String(CURJOB || "other").split(":")[0] + (/^(tick|refresh|morning|build|midnight)$/.test(CURJOB) && CURSTEP ? "/" + CURSTEP.replace(/\s*\(.*$/, "") : ""); b[j] = +((b[j] || 0) + c).toFixed(4); await env.KV.put(bk, JSON.stringify(b), { expirationTtl: 120 * 86400 }); } catch (e) { } if (v >= aiBudget()) await aiBudgetAlert(env, v); }
// what the rest of the month should need: the median daily spend over the last 7 days (so a one-off heavy day doesn't skew it), times the days left; ~US$0.80/day until there are 3 days of history
async function aiRestEstimate(env) {
  const t = syd(), days = []; for (let i = 1; i <= 7; i++) { const d = new Date((t.ord - i) * 864e5).toISOString().slice(0, 10).replace(/-/g, ""); const v = await env.KV.get("aicostday:" + d); if (v != null) days.push(+v); }
  const per = days.length >= 3 ? days.sort((a, b) => a - b)[Math.floor(days.length / 2)] : 0.8;
  const dim = new Date(Date.UTC(t.y, t.m, 0)).getUTCDate(), left = dim - t.d + 1;
  return { per: +per.toFixed(2), left, need: +(per * left).toFixed(2) };
}
async function aiBudgetAlert(env, v) {
  const k = "aialert:" + aiMonth(); if (await env.KV.get(k)) return; await env.KV.put(k, "1", { expirationTtl: 40 * 86400 });
  const est = await aiRestEstimate(env);
  try { await pushAll(env, { title: "AI budget reached", body: `This month's AI spend reached US$${v.toFixed(2)} of $${aiBudget()}. Sonnet and DeepSeek are paused; free Groq is covering. To keep everything running to the end of the month, allow about US$${est.need.toFixed(2)} more (${est.left} days at about $${est.per.toFixed(2)} a day): raise the cap to about $${Math.ceil(v + est.need)}.`, url: "https://digest-d4j5yoxs.pages.dev/" }); } catch (e) { L("budget push", e.message); }
}
async function ai(env, system, user, maxTokens = 1500, tier = "cheap", opts = {}) {
  if (tier === true || tier === false || tier == null) tier = "cheap";
  const key = orKey(env), spent = key ? await aiSpent(env) : 0;
  if (!key || spent >= aiBudget()) { if (opts.strict) throw new Error("Sonnet unavailable (no key or over the monthly cap): keeping the last analysis"); return groq(env, system, user, maxTokens, tier !== "smart"); }
  const models = opts.only && opts.model ? [opts.model] : opts.model ? [opts.model, OR_SMART] : opts.file ? ["google/gemini-3.5-flash-lite", OR_SMART] : tier === "smart" ? [OR_SMART, OR_CHEAP] : [OR_CHEAP, OR_SMART];
  let last;
  for (const model of models) {
    try {
      const body = { model, temperature: 0.2, max_tokens: Math.min(Math.max(maxTokens * 2, 1200), maxTokens > 8000 ? 40000 : 16000), usage: { include: true }, response_format: { type: "json_object" },
        messages: [{ role: "system", content: system + " Reply with the JSON object only." }, { role: "user", content: opts.file ? [{ type: "text", text: user }, { type: "file", file: { filename: opts.file.name || "paper.pdf", file_data: `data:${opts.file.mime || "application/pdf"};base64,${opts.file.b64}` } }] : user }] };
      if (/deepseek/.test(model)) body.reasoning = { effort: "low" };
      if (opts.web) body.plugins = [{ id: "web", max_results: opts.web }];
      const r = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", signal: AbortSignal.timeout(120000),
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", "HTTP-Referer": "https://digest-d4j5yoxs.pages.dev", "X-Title": "Daily Dashboard" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error("openrouter " + r.status + " " + JSON.stringify(j.error || j).slice(0, 160));
      // OpenRouter's own cost figure when given, otherwise worked out from tokens at list price (+5.5% fee, +1c per web search)
      const u = j.usage || {}, P = { [OR_SMART]: [2, 10], [OR_CHEAP]: [0.06, 0.22], "google/gemini-3.5-flash-lite": [0.3, 2.5] }[model] || [2, 10];
      const est = ((+u.prompt_tokens || 0) * P[0] + (+u.completion_tokens || 0) * P[1]) / 1e6 * 1.055 + (opts.web ? 0.01 * Math.max(1, +(u.server_tool_use && u.server_tool_use.web_search_requests) || 1) : 0);
      await aiAddCost(env, +u.cost > 0 ? +u.cost * 1.055 : est);
      if (!(+u.cost > 0)) L("ai cost est", model, JSON.stringify(u).slice(0, 200));
      const txt = String(j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || "{}").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^```(?:json)?\s*|\s*```$/g, "");
      try { return JSON.parse(txt); } catch (e) { const m = /\{[\s\S]*\}/.exec(txt); if (m) return JSON.parse(m[0]); throw e; }
    } catch (e) { last = e; L("ai", model, e.message); }
  }
  // OpenRouter refusing (no credit, key limit, outage): the free Groq model keeps everything that doesn't need a web search or a document running
  if (env.GROQ_KEY && !opts.web && !opts.file && !opts.strict && last && /openrouter (40[0-9]|429|5\d\d)/.test(last.message)) { L("ai", "OpenRouter unavailable, using Groq"); return groq(env, system, user, maxTokens, tier !== "smart"); }
  throw last || new Error("ai failed");
}

async function locate(env, prev) {
  let lat, lon, source = "home", time = null;
  try {
    const lines = (await getText(NTFY)).trim().split("\n").map(x => { try { return JSON.parse(x); } catch (e) { return null; } }).filter(x => x && x.event === "message");
    for (const m of lines.reverse()) { const mm = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(m.message || ""); if (mm) { lat = +mm[1]; lon = +mm[2]; source = "iphone"; time = new Date(m.time * 1000).toISOString(); break; } }
  } catch (e) { L("ntfy", e.message); }
  try { const pl = JSON.parse(await env.KV.get("pageloc") || "null"); if (pl && Date.now() - pl.t < 6 * 3600e3 && (lat == null || !time || pl.t > Date.parse(time))) { lat = pl.lat; lon = pl.lon; source = "page"; time = new Date(pl.t).toISOString(); } } catch (e) { }
  if (lat == null && prev && isFinite(prev.lat)) { lat = prev.lat; lon = prev.lon; source = "last"; time = prev.time; }
  if (lat == null) { lat = HOME.lat; lon = HOME.lon; source = "home"; }
  let suburb = prev && prev.suburb || "Marrickville", state = prev && prev.state || "NSW";
  try {
    const j = await getJSON(`https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode?location=${lon},${lat}&f=json&langCode=en`);
    const a = j.address || {}; suburb = a.Neighborhood || a.District || a.City || suburb; state = a.RegionAbbr || state;
  } catch (e) { L("revgeo", e.message); }
  return { suburb, state, lat, lon, source, time: time || new Date().toISOString() };
}


function isAway(loc) {
  if (!loc || !isFinite(loc.lat)) return false;
  const km = Math.hypot((loc.lat - HOME.lat) * 111, (loc.lon - HOME.lon) * 85);
  return km > 50;
}
// ---------- weather (Bureau of Meteorology) ----------
function geohash(lat, lon, prec = 6) {
  const b = "0123456789bcdefghjkmnpqrstuvwxyz"; let la = [-90, 90], lo = [-180, 180], s = "", bit = 0, ch = 0, even = true;
  while (s.length < prec) { const r = even ? lo : la, v = even ? lon : lat, m = (r[0] + r[1]) / 2; if (v > m) { ch |= 1 << (4 - bit); r[0] = m; } else r[1] = m; even = !even; if (bit < 4) bit++; else { s += b[ch]; bit = 0; ch = 0; } }
  return s;
}
const BOMI = { sunny: "sun", clear: "sun", mostly_sunny: "partcloud", partly_cloudy: "partcloud", hazy: "partcloud", cloudy: "cloud", fog: "cloud", windy: "cloud", dusty: "cloud", frost: "cloud", snow: "cloud", light_rain: "showers", light_shower: "showers", shower: "showers", heavy_shower: "showers", rain: "showers", storm: "storm", cyclone: "storm" };
const RADARS = [["IDR713", -33.70, 151.21], ["IDR043", -32.73, 152.03], ["IDR033", -34.26, 150.87], ["IDR403", -35.66, 149.51], ["IDR283", -29.62, 152.95], ["IDR553", -35.17, 147.47], ["IDR533", -29.50, 149.85], ["IDR023", -37.86, 144.76], ["IDR663", -27.72, 153.24], ["IDR643", -34.62, 138.47], ["IDR703", -32.39, 115.87], ["IDR763", -43.11, 147.81], ["IDR633", -12.46, 130.93]];
const cap = t => String(t || "").replace(/_/g, " ").replace(/^./, c => c.toUpperCase());
async function bom(loc) {
  const gh = geohash(loc.lat, loc.lon, 6), base = `https://api.weather.bom.gov.au/v1/locations/${gh}`;
  const g = async p => { try { return (await getJSON(base + p, { headers: { Accept: "application/json" } })).data; } catch (e) { L("bom", p, e.message); return null; } };
  const [place, daily, hourly, obs, warnings] = await Promise.all([g(""), g("/forecasts/daily"), g("/forecasts/hourly"), g("/observations"), g("/warnings")]);
  return { place, daily, hourly, obs, warnings: warnings || [] };
}
function weatherFrom(b, loc) {
  const dl = b.daily || [], t = dl[0], o = b.obs || {}, h0 = (b.hourly || [])[0] || {};
  if (!t) return null;
  const st = String((b.place && b.place.state) || loc.state || "nsw").toLowerCase(), place = (b.place && b.place.name) || loc.suburb;
  const ic = d => { const a = BOMI[d.icon_descriptor] || "partcloud"; return a === "sun" && d.temp_max >= 35 ? "hot" : a; };
  const amt = d => { const a = (d.rain && d.rain.amount) || {}; return a.max >= 1 ? `${a.min || 0}–${a.max}` : "0"; };
  const rain = t.rain || {}, ra = rain.amount || {}, uv = t.uv || {}, astro = t.astronomical || {}, wind = o.wind || h0.wind || {};
  const gust = (o.gust && o.gust.speed_kilometre) || (h0.wind && h0.wind.gust_speed_kilometre);
  const fd = (t.fire_danger_category && t.fire_danger_category.text) || t.fire_danger;
  let best = RADARS[0], bd = 1e9; RADARS.forEach(x => { const dd = (x[1] - loc.lat) ** 2 + (x[2] - loc.lon) ** 2; if (dd < bd) { bd = dd; best = x; } });
  const hum = o.humidity != null ? o.humidity : h0.relative_humidity;
  return {
    icon: ic(t), max: t.temp_max ?? "–", min: t.temp_min ?? (dl[1] && dl[1].temp_min) ?? "–", summary: t.extended_text || t.short_text || "", issued: `Bureau of Meteorology, ${clock(new Date())}`,
    stats: [{ k: "Rain", v: `${rain.chance ?? 0}%`, sub: ra.max > 0 ? `${ra.min || 0} to ${ra.max} mm possible` : "Little or none" },
    { k: "Wind", v: wind.speed_kilometre != null ? `${wind.direction || ""} ${wind.speed_kilometre} km/h`.trim() : "–", sub: gust ? `Gusts to ${gust} km/h` : "Now" },
    { k: "UV", v: uv.max_index != null ? `${uv.max_index} · ${cap(uv.category)}` : "–", sub: uv.start_time && uv.end_time ? `Cover up ${clock(new Date(uv.start_time))}–${clock(new Date(uv.end_time))}` : "Maximum today" },
    fd ? { k: "Fire danger", v: cap(fd), sub: "Today" } : { k: "Feels like", v: o.temp_feels_like != null ? Math.round(o.temp_feels_like) + "°" : "–", sub: "Now" },
    { k: "Humidity", v: hum != null ? hum + "%" : "–", sub: o.station && o.station.name ? String(o.station.name).replace(/\s+(AMO|AWS)$/i, "").toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : "Next hour" },
    { k: "Sun", v: astro.sunrise_time ? `${clock(new Date(astro.sunrise_time))} · ${clock(new Date(astro.sunset_time))}` : "–", sub: "Sunrise · sunset" }],
    alert: null, radar: `https://www.bom.gov.au/products/${best[0]}.loop.shtml`,
    forecastUrl: `https://www.bom.gov.au/places/${st}/${String(place).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}/forecast/`,
    week: dl.slice(1, 8).map(d => ({ d: WD[syd(new Date(d.date)).dow], icon: ic(d), max: d.temp_max ?? "–", min: d.temp_min ?? "–", rain: (d.rain && d.rain.chance) ?? 0, mm: amt(d) }))
  };
}
function uvAlert(uv, now) {
  if (!(uv.max_index >= 11)) return null;
  const st = uv.start_time ? Date.parse(uv.start_time) : null, en = uv.end_time ? Date.parse(uv.end_time) : null, cat = cap(uv.category || "extreme");
  const h = +new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", hourCycle: "h23" }).format(new Date(now));
  if (en ? now >= en : (h >= 17 || h < 7)) return null;
  if (st && now < st) return { title: `UV ${uv.max_index} (${cat}) later today`, text: `Sun protection needed from ${clock(new Date(st))} to ${clock(new Date(en))}.` };
  const left = en ? Math.round((en - now) / 60e3) : null;
  return { title: `UV ${uv.max_index} (${cat}) now`, text: en ? (left <= 60 ? `Easing soon: cover up until ${clock(new Date(en))}.` : `Cover up until ${clock(new Date(en))}: hat, sunscreen, shade.`) : "Cover up while you're outside." };
}
function weatherAlerts(b, loc) {
  const out = [], st = String(loc.state || "nsw").toLowerCase(), t = (b.daily || [])[0] || {};
  (b.warnings || []).filter(x => !/cancel/i.test(x.phase || "") && !/marine|sheep|surf|coastal_hazard/i.test(x.type || "") && /thunderstorm|flood|fire|severe|heat|tsunami|cyclone|wind|weather/i.test((x.type || "") + " " + (x.title || "")))
    .slice(0, 3).forEach(x => out.push({ level: /severe|emergency|catastrophic|extreme|major/i.test(x.title || "") ? "severe" : "warn", icon: /flood|rain/i.test(x.type) ? "showers" : /heat|fire/i.test(x.type) ? "hot" : "storm", title: x.short_title || x.title, text: x.title, near: true, url: `https://www.bom.gov.au/${st}/warnings/` }));
  const uv = t.uv || {};
  // no UV warning when it's raining: wet weather in the next couple of hours, or a rainy day (rain, showers or storms at 70%+)
  const wet = x => /rain|shower|storm/i.test((x && x.icon_descriptor) || ""), chance = x => (x && x.rain && x.rain.chance) || 0;
  const rainingNow = (b.hourly || []).slice(0, 2).some(x => (wet(x) && chance(x) >= 50) || chance(x) >= 70);
  const rainyDay = wet(t) && chance(t) >= 70;
  // UV: only while it matters. Before BOM's sun-protection window it says when to cover up; during it, until when; after it (evening, night) it's gone
  const uvA = null; // UV now shows only as the coloured UV box in the Weather tile
  if (uvA && !rainingNow && !rainyDay) out.push({ level: "info", icon: "sun", ...uvA, url: `https://www.bom.gov.au/places/${st}/${String(loc.suburb).toLowerCase().replace(/[^a-z0-9]+/g, "-")}/forecast/` });
  const fd = (t.fire_danger_category && t.fire_danger_category.text) || t.fire_danger || "";
  if (/extreme|catastrophic/i.test(fd)) out.push({ level: "severe", icon: "hot", title: `${cap(fd)} fire danger today`, text: "Check the NSW RFS fire danger ratings and your bush fire plan.", url: "https://www.rfs.nsw.gov.au/fire-information/fdr-and-tobans" });
  if (t.temp_max >= 38) out.push({ level: "warn", icon: "hot", title: `Very hot today, ${t.temp_max}°`, text: "Stay out of the sun in the afternoon and keep water handy.", url: `https://www.bom.gov.au/${st}/warnings/` });
  return out;
}

// ---------- Bars Near Me: bars and pubs around the edition's location, from OpenStreetMap (Nominatim) ----------
const OSM_UA = { "User-Agent": "DailyDigest/2.0 (personal dashboard; https://digest-d4j5yoxs.pages.dev)", "Accept": "application/json", "Accept-Language": "en-AU,en" };
async function barsNear(loc) {
  if (!loc || !isFinite(loc.lat)) return null;
  const d = 0.012, vb = `${(loc.lon - d * 1.2).toFixed(4)},${(loc.lat + d).toFixed(4)},${(loc.lon + d * 1.2).toFixed(4)},${(loc.lat - d).toFixed(4)}`, out = new Map();
  for (const [i, a] of ["bar", "pub"].entries()) {
    if (i) await new Promise(r => setTimeout(r, 1100));
    const r = await fetch("https://nominatim.openstreetmap.org/search?" + new URLSearchParams({ amenity: a, viewbox: vb, bounded: "1", format: "jsonv2", limit: "50", addressdetails: "1" }), { headers: OSM_UA, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error("nominatim " + r.status);
    for (const x of await r.json()) {
      if (!x.name || !/^(bar|pub|biergarten)$/.test(x.type || "")) continue;
      const ad = x.address || {}, lat = +x.lat, lon = +x.lon;
      out.set(x.osm_type + x.osm_id, { name: String(x.name).slice(0, 80), type: x.type === "pub" ? "Pub" : "Bar", lat, lon, address: [ad.house_number, ad.road].filter(Boolean).join(" ").slice(0, 80), suburb: String(ad.suburb || ad.city_district || "").slice(0, 40), walk: Math.round(km(loc.lat, loc.lon, lat, lon) * 1000 * 1.25 / 80) });
    }
  }
  const list = [...out.values()].sort((a, b) => a.walk - b.walk);
  L("bars", list.length, "nearest", list.slice(0, 3).map(b => b.name + " " + b.walk + "min").join(", "));
  return list.length ? { at: Date.now(), area: loc.suburb, list } : null;
}

// ---------- Transport for NSW ----------
async function tp(env, path, params) {
  const qs = new URLSearchParams({ outputFormat: "rapidJSON", coordOutputFormat: "EPSG:4326", version: "10.2.1.42", ...params });
  return getJSON(`https://api.transport.nsw.gov.au/v1/tp/${path}?${qs}`, { headers: { Authorization: `apikey ${env.TFNSW_KEY}`, Accept: "application/json" } });
}
const MODEOF = c => ({ 1: "train", 2: "metro", 4: "lightrail", 5: "bus", 7: "train", 9: "ferry", 11: "bus" })[c] || "train";
const PRI = { veryHigh: 0, high: 1, normal: 2, low: 3, veryLow: 4 };
async function transportNow(env, loc) {
  if (isAway(loc)) return { days: [], alerts: [], note: "Away from Sydney · commute alerts paused" };
  if (!env.TFNSW_KEY) return null;
  const now = syd(), j = await tp(env, "add_info", { filterPublicationStatus: "current", filterDateValid: now.dmy });
  let nearStops = new Set();
  try {
    const c = await tp(env, "coord", { coord: `${loc.lon}:${loc.lat}:EPSG:4326`, inclFilter: "1", type_1: "BUS_POINT", radius_1: "1500", PoisOnMapMacro: "true" });
    (c.locations || []).forEach(s => { nearStops.add(String(s.id)); if (s.parent && s.parent.id) nearStops.add(String(s.parent.id)); });
  } catch (e) { L("coord", e.message); }
  const list = ((j.infos && j.infos.current) || []).map(i => {
    const lines = (i.affected && i.affected.lines) || [], stops = (i.affected && i.affected.stops) || [];
    const cls = lines.map(l => l.product && l.product.class).filter(Boolean);
    const mode = MODEOF(cls.includes(2) ? 2 : cls.includes(1) ? 1 : cls.includes(4) ? 4 : cls.includes(9) ? 9 : cls[0] || 1);
    const codeOf = l => { const m = /\b(T\d|M\d|L\d|F\d+|BMT|CCN|SCO|SHL|HUN)\b/.exec(`${l.number || ""} ${l.name || ""}`); if (m) return m[1]; const n = String(l.number || "").replace(/^\d{3}(?=[A-Z0-9])/, ""); return /^\d{3}[A-Z]?$/.test(n) ? n : ""; };
    const badge = [...new Set(lines.map(codeOf).filter(Boolean))];
    const lname = l => clip(String(l.name || "").replace(/^(Sydney Trains|Sydney Metro|Sydney Ferries|Sydney Light Rail|NSW TrainLink|Sydney Buses)?\s*Network\s*/i, "").replace(/^(T\d|M\d|L\d|F\d+)\s+/, ""), 40);
    const near = stops.some(s => nearStops.has(String(s.id)) || (s.parent && nearStops.has(String(s.parent.id))));
    const names = lines.map(l => `${l.number || ""} ${l.name || ""}`).join(" ") + " " + (i.subtitle || "");
    const south = /\bSCO\b|South Coast|Kiama|Berry|Bomaderry|Wollongong|Illawarra/i.test(names);
    const regional = lines.length > 0 && lines.every(l => { const ic = l.product && l.product.iconId; return ic === 2 || ic === 3 || ic === 7 || ic === 17 || ic === 22; }) || /TrainLink|regional|interstate|XPT|Xplorer|Endeavour/i.test(names);
    const win = ((i.timestamps && i.timestamps.validity) || []).map(v => [Date.parse(v.from), Date.parse(v.to)]);
    return { id: i.id, south, regional, pri: PRI[i.priority] ?? 2, type: i.type, mode, badge: badge.slice(0, 1)[0], line: lines.length === 1 && lname(lines[0]) ? lname(lines[0]) : badge.length > 4 ? "Several lines" : badge.length ? badge.join(", ") : cap(mode), near, win,
      title: ent(i.subtitle).length >= 25 ? clip(i.subtitle, 110) : clip((i.properties && i.properties.smsText) || i.content || i.subtitle, 110), text: clip((i.properties && i.properties.smsText) || i.content || i.subtitle, 240), url: /^https:\/\//.test(i.url || "") ? i.url : "https://transportnsw.info/alerts" };
  }).filter(x => (!x.regional || x.south || x.near) && x.title && x.title.length >= 18 && !/^(now (ending|starting) at|running (late|early)|delayed|cancelled|this (service|train) (will|is))\b/i.test(x.title) && (x.mode !== "bus" || x.pri <= 1 || x.near));
  const dayStart = o => Date.UTC(now.y, now.m - 1, now.d + o) - 11 * 3600e3;
  const covers = (x, o) => !x.win.length ? o === 0 : x.win.some(([a, b]) => a < dayStart(o + 1) && (isNaN(b) || b > Math.max(dayStart(o), o === 0 ? Date.now() : 0)));
  const days = [];
  const label = o => { const t = syd(new Date(Date.now() + o * 864e5)); return (o === 0 ? "Today · " : o === 1 ? "Tomorrow · " : "") + short(t); };
  for (const o of [0, 1]) {
    const rows = list.filter(x => covers(x, o) && (o === 0 || !covers(x, 0))).sort((a, b) => (b.near - a.near) || a.pri - b.pri).slice(0, 12)
      .map(x => ({ line: x.line, mode: x.mode, ...(x.badge ? { badge: x.badge } : {}), near: x.near, text: x.title + (x.text && x.text !== x.title ? ". " + x.text : ""), url: x.url }));
    if (rows.length) days.push({ day: label(o), rows });
  }
  // Critical: Sydney Trains / Metro problems, plus the South Coast Line. Other regional and intercity services are never critical.
  const alerts = list.filter(x => covers(x, 0) && (x.mode === "train" || x.mode === "metro") && (!x.regional || x.south) && (x.pri === 0 || (x.pri <= 1 && (x.near || x.south || x.type === "bannerInfo"))))
    .slice(0, 4).map(x => ({ level: x.pri === 0 ? "severe" : "warn", icon: x.mode, mode: x.mode, title: x.title, text: clip(x.text, 160), near: x.near, url: x.url }));
  // candidates for the AI's judgement: everything affecting today, compact
  const cand = list.filter(x => covers(x, 0)).slice(0, 40).map(x => ({ id: String(x.id), mode: x.mode, line: x.line, badge: x.badge || "", pri: x.pri, near: x.near, south: x.south, regional: x.regional, type: x.type || "", title: x.title, text: clip(x.text, 200), url: x.url }));
  return { days, alerts, cand };
}

// The AI decides which of today's transport disruptions are critical, using the dashboard's rules. It only runs when the set changes.
const CRIT_SYS = `You decide which public transport disruptions are CRITICAL for one Sydney commuter's dashboard. He lives in Marrickville and uses Sydney Metro (M1, Marrickville to Martin Place, Central and Gadigal), the T2 Inner West line (Strathfield to Central), the South Coast Line, and buses 333, 374, 423 and 438.
Critical means it would disrupt his day right now or today: an outage, suspension, closure, no-services, major delays or significant reduced service on Sydney Metro or any Sydney Trains line he uses or the City Circle, the South Coast Line, a whole-network problem, or anything flagged near his location. Also critical: severe network-wide events (industrial action today, a major incident shutting a CBD station).
NOT critical: planned trackwork announced in advance that he can plan around (unless it shuts Metro or T2 today), minor delays under 15 minutes, lift or escalator outages, timetable notices, regional or intercity services other than the South Coast Line, bus stop moves, ferries and light rail unless network-wide.
Be strict: usually zero to two items qualify. For each critical item give "level" ("severe" for outage/suspension/no services, else "warn") and a short plain "title" of at most 12 words that says what's wrong and where.
Return {"critical":[{"id":"<id>","level":"severe|warn","title":""}]}.`;
async function criticalTransport(env, tr) {
  const cand = (tr && tr.cand) || [];
  if (!cand.length) return [];
  const key = cand.map(c => c.id + ":" + c.title).sort().join("|");
  let prev = null; try { prev = JSON.parse(await env.KV.get("critai") || "null"); } catch (e) { }
  let picks;
  if (prev && prev.key === key) picks = prev.picks;
  else {
    const j = await ai(env, CRIT_SYS, JSON.stringify(cand.map(({ url, ...c }) => c)), 500, "cheap");
    picks = ((j && j.critical) || []).filter(p => p && cand.some(c => c.id === String(p.id))).slice(0, 4);
    await env.KV.put("critai", JSON.stringify({ key, picks, at: Date.now() }), { expirationTtl: 2 * 86400 });
    L("critical transport", picks.length, picks.map(p => p.title).join(" | "));
  }
  return picks.map(p => { const c = cand.find(x => x.id === String(p.id)); return { level: p.level === "severe" ? "severe" : "warn", icon: c.mode, mode: c.mode, title: clip(p.title || c.title, 110), text: clip(c.text, 160), near: c.near, url: c.url }; });
}

// ---------- ABC breaking news (critical alerts only) ----------
async function breaking(env, prevAlerts) {
  const items = (await feed("https://www.abc.net.au/news/feed/45910/rss.xml", "ABC")).filter(i => Date.now() - i.when < 3 * 3600e3).slice(0, 15);
  const keep = (prevAlerts || []).filter(a => /^Breaking: /.test(a.title) && items.some(i => i.link === a.url));
  if (!items.length) return [];
  let seen = []; try { seen = JSON.parse(await env.KV.get("screened") || "[]"); } catch (e) { }
  const fresh = items.filter(i => !seen.includes(i.link));
  if (!fresh.length) return keep;
  await env.KV.put("screened", JSON.stringify([...fresh.map(i => i.link), ...seen].slice(0, 200)));
  const r = await ai(env, "You screen ABC News headlines for a personal dashboard's critical alerts. Almost nothing qualifies. Only flag a story of extraordinary national significance happening now: a prime minister or premier resigning or being removed, a terrorist attack, a mass-casualty event, a declared national emergency, an assassination, or war breaking out involving Australia. Ordinary politics, crime, court cases, weather, sport and economics never qualify. Reply as JSON {\"flag\": [indexes]} (usually empty).",
    fresh.map((x, i) => `${i}. ${x.title}`).join("\n"), 200);
  const hit = (r.flag || []).filter(i => fresh[i]).slice(0, 1).map(i => ({ level: "severe", icon: "news", title: "Breaking: " + fresh[i].title, text: fresh[i].desc || "ABC News is reporting this now.", url: fresh[i].link }));
  return hit.length ? hit : keep;
}

// ---------- news ----------
const OUTLETS = {
  ABC: ["https://www.abc.net.au/news/feed/51120/rss.xml", "https://www.abc.net.au/news/feed/45910/rss.xml"], SMH: ["https://www.smh.com.au/rss/feed.xml"], AGE: ["https://www.theage.com.au/rss/feed.xml"],
  CT: ["https://www.canberratimes.com.au/rss.xml"], OZ: ["https://www.theaustralian.com.au/feed/"], AFR: ["https://www.afr.com/rss/feed.xml"],
  TELE: ["https://www.dailytelegraph.com.au/news/breaking-news/rss", "https://www.dailytelegraph.com.au/feed/"], 7: ["https://7news.com.au/rss"], 9: ["https://www.9news.com.au/rss"],
  GDN: ["https://www.theguardian.com/australia-news/rss"],
  // News24 (formerly Sky News Australia): its own site only; it currently blocks automated readers, so it shows as "tap to open"
  N24: ["https://www.news24.com.au/feed", "https://www.news24.com.au/rss"]
};
// outlet order on the page: ABC, the Telegraph and the Herald first, the Canberra Times in the middle
const NEWS_ORDER = ["ABC", "TELE", "SMH", "OZ", "AGE", "CT", "AFR", "N24", "7", "9", "GDN"];
const NEWS_META = { N24: { short: "N24", outlet: "News24", url: "https://www.news24.com.au/", tone: "#1f3b73" } };
const HOMEPAGES = {
  ABC: ["https://www.abc.net.au/news", /^\/news\/\d{4}-\d{2}-\d{2}\/[^/]+\/\d+\/?$/], CT: ["https://www.canberratimes.com.au/", /^\/story\/\d+\//],
  7: ["https://7news.com.au/", /^\/(?!7you|lifestyle|entertainment|shopping|travel|video)[a-z0-9-]+\/.*-c-\d+$/], 9: ["https://www.9news.com.au/", /^\/(australia-news|world-news|world|politics|business-news|national)\/(?!a-current-affair|today-show|60-minutes)[a-z0-9\/-]*-\d{8}-p[0-9a-z]+\.html$/],
  GDN: ["https://www.theguardian.com/au", /^\/(australia-news|world|us-news|business|environment|technology|science|politics|society|media|law)\/\d{4}\/[a-z]{3}\/\d{2}\/(?!.*-live-)/],
  OZ: ["https://www.theaustralian.com.au/", /\/news-story\/[0-9a-f]+/], TELE: ["https://www.dailytelegraph.com.au/", /\/news-story\/[0-9a-f]+/]
};
const SOFT = /\bLIVE\b|live updates|as it happened|\bquiz\b|crossword|wordle|horoscope|podcast|black friday|deals? (to|you)|best .* (sales|deals)|recipe|tell us/i;
async function homepage(k) {
  const hp = HOMEPAGES[k]; if (!hp) return [];
  try { const html = await getText(hp[0], { headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Accept-Language": "en-AU,en;q=0.9" } }); return pageLinks(html, hp[0], hp[1]).filter(x => !SOFT.test(x.title)).slice(0, 22).map(x => ({ ...x, desc: "", when: 0, src: k, front: true })); }
  catch (e) { L("homepage", k, e.message); return []; }
}
// Exception: only when an outlet's own site blocks automated readers do its headlines come from Bing News's public feed for that site
const GNEWS = { OZ: ["theaustralian.com.au", "The Australian"], TELE: ["dailytelegraph.com.au", "(The )?Daily Telegraph"], 9: ["9news.com.au", "9News|9 News|Nine News|nine\\.com\\.au"],
  N24: ["news24.com.au", "News24|Sky News Australia"], ABC: ["abc.net.au", "ABC News|ABC"], SMH: ["smh.com.au", "The Sydney Morning Herald|SMH"], AGE: ["theage.com.au", "The Age"],
  CT: ["canberratimes.com.au", "The Canberra Times"], AFR: ["afr.com", "Australian Financial Review|AFR"], 7: ["7news.com.au", "7NEWS|7News"], GDN: ["theguardian.com", "The Guardian|Guardian Australia"] };
const HOMESTATE = { ABC: "national and NSW", SMH: "NSW and national", AGE: "Victorian and national", CT: "ACT and national", OZ: "national", AFR: "business and national", TELE: "NSW", 7: "national", 9: "national", GDN: "national", N24: "national" };
// Top 10 for the phone: the biggest breaking or hot stories across every outlet, one version of each story,
// preferring the SMH, Daily Telegraph and ABC versions where they have it
const TOP_PREF = ["SMH", "TELE", "ABC"];
const JUNK = /what you can expect with tomorrow|weather (forecast|warning) for|\bforecast\b.*\bweather\b|horoscope|crossword|quiz|wordle|lotto results|tv guide/i;
async function topNewsPick(env, news, prev, extra = []) {
  const all = [], have = new Set(), hk = t => String(t || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").slice(0, 60);
  (news || []).forEach(o => (o.items || []).filter(i => !JUNK.test(i.title)).forEach(i => { all.push({ ...i, src: o.short, outlet: o.outlet }); have.add(i.url); have.add(hk(i.title)); }));
  for (const x of extra) if (x.url && x.title && !JUNK.test(x.title) && !have.has(x.url) && !have.has(hk(x.title))) { have.add(x.url); have.add(hk(x.title)); all.push(x); }
  if (all.length < 10) return prev || null;
  // when each story was first seen, so the editor can tell breaking from stale
  let first = {}; try { first = JSON.parse(await env.KV.get("news:first") || "{}"); } catch (e) { }
  const now = Date.now(); for (const x of all) { const k = x.url || hk(x.title); if (!first[k]) first[k] = now; x.seenAt = first[k]; }
  for (const k of Object.keys(first)) if (now - first[k] > 48 * 3600e3) delete first[k];
  await env.KV.put("news:first", JSON.stringify(first)).catch(() => { });
  const age = x => { const m = Math.round((now - x.seenAt) / 60e3); return m < 60 ? `${m}m` : `${Math.round(m / 60)}h`; };
  const r = await ai(env, "You are the news editor of a Sydney news app picking the 10 biggest breaking or hot stories right now from headlines across outlets, biggest first. One entry per story: outlets often cover the same event, so choose one version. When SMH, TELE (The Daily Telegraph) or ABC has a story, use their version (prefer SMH, then TELE, then ABC); otherwise use the outlet that has it. Hard news first: breaking events, politics, crime and courts, disasters, major business; no lifestyle, opinion, quizzes or listicles. Reply as JSON {\"pick\": [indexes], \"breaking\": [indexes]} with exactly 10 pick indexes, most important first, from a spread of outlets (no more than 3 from any one outlet).",
    all.map((x, i) => `${i}. [${x.src}] ${x.title} (seen ${age(x)} ago${x.front ? ", on the front page now" : ""})`).join("\n") + "\n\nRank by importance right now: a major new development or breaking story (seen within the last hour or two and on front pages) goes to the top; stories more than about 6 hours old drop down unless they are still the dominant story. Also return \"breaking\": the indices (max 2) of genuinely breaking news from the last 2 hours, or [].", 2000, true);
  if (!Array.isArray(r.pick) || !r.pick.length) L("top 10 ai reply", JSON.stringify(r).slice(0, 300));
  const seen = new Set(), out = [], per = {};
  // a spread of outlets: no more than 3 stories from any one
  const add = x => { const k = x && (x.url || x.title); if (!x || seen.has(k) || (per[x.src] || 0) >= 3) return; seen.add(k); per[x.src] = (per[x.src] || 0) + 1; out.push(x); };
  (r.pick || []).map(i => typeof i === "string" ? parseInt(i, 10) : i).filter(i => Number.isInteger(i) && all[i]).forEach(i => add(all[i]));
  // short of 10: take each outlet's top story in turn (SMH, Telegraph and ABC first), then their second, and so on
  const order = [...TOP_PREF, ...NEWS_ORDER.filter(k => !TOP_PREF.includes(k))];
  for (let n = 0; n < 4 && out.length < 10; n++) for (const k of order) { const x = all.filter(y => y.src === k && !JUNK.test(y.title))[n]; if (x && out.length < 10) add(x); }
  const brk = new Set((r.breaking || []).filter(i => Number.isInteger(i) && all[i]).map(i => all[i].url || all[i].title));
  const items = out.slice(0, 10).map(({ src, outlet, tag, title, url, summary, img, mins, seenAt }) => ({ src, outlet, tag, title, url, ...(summary ? { summary } : {}), ...(img ? { img } : {}), ...(mins ? { mins } : {}), ...(seenAt ? { seen: seenAt } : {}), ...(brk.has(url || title) && now - seenAt < 3 * 3600e3 ? { breaking: 1 } : {}) }));
  // every top story gets a one- or two-sentence summary: the outlet's own description of the article where we don't already have one
  let sumc = {}; try { sumc = JSON.parse(await env.KV.get("news:sums") || "{}"); } catch (e) { }
  await Promise.all(items.filter(i => !i.summary && i.url).slice(0, 8).map(async i => {
    if (sumc[i.url]) { i.summary = sumc[i.url]; return; }
    try { const h = await getText(i.url, { headers: { Accept: "text/html" } }); const m = /<meta[^>]+(?:property|name)=["'](?:og:description|description|twitter:description)["'][^>]+content=["']([^"']{30,400})["']/i.exec(h) || /<meta[^>]+content=["']([^"']{30,400})["'][^>]+(?:property|name)=["'](?:og:description|description)["']/i.exec(h);
      if (m) { i.summary = ent(m[1]).replace(/\s+/g, " ").trim().slice(0, 260); sumc[i.url] = i.summary; }
      if (!i.img) { const g = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(h); if (g && /^https:/.test(g[1])) i.img = g[1]; } } catch (e) { }
  }));
  { const keys = Object.keys(sumc); if (keys.length > 300) keys.slice(0, keys.length - 300).forEach(k => delete sumc[k]); await env.KV.put("news:sums", JSON.stringify(sumc)).catch(() => { }); }
  L("top 10", items.map(i => i.src).join(" "));
  return items.length >= 6 ? { at: Date.now(), items } : prev || null;
}

async function newsSection(env, prev, light = false) {
  const pool = {};
  await Promise.all(Object.entries(OUTLETS).map(async ([k, urls]) => {
    const front = await homepage(k);
    if (front.length >= 6) { pool[k] = front; return; }
    let items = [];
    for (const u of urls) { items = items.concat(await feed(u, k)); if (items.length >= 15) break; }
    if (items.length < 6 && GNEWS[k]) { // the outlet's own site blocked us: the exception
      // the outlet blocks automated readers: use Google News's public headline feed for that site (links go back to the outlet)
      const g = (await feed(`https://www.bing.com/news/search?q=site%3a${GNEWS[k][0]}&qft=sortbydate%3d%221%22&format=rss`, k)).map(x => { const m = /[?&]url=([^&]+)/.exec(x.link); return m ? { ...x, link: decodeURIComponent(m[1]) } : x; }).filter(x => x.link.includes(GNEWS[k][0]) || (k === "9" && /nine\.com\.au/.test(x.link)));
      items = g.map(x => ({ ...x, title: x.title.replace(new RegExp("\\s+[-–]\\s+" + GNEWS[k][1] + "$", "i"), "").replace(/\s+[-–]\s+[^-–]{2,40}$/, ""), bing: true })).filter(x => !SOFT.test(x.title));
      if (items.length) L("news via Bing News", k, items.length);
    }
    if (k === "N24") items = items.map(x => ({ ...x, title: String(x.title || "").replace(/\s+[-–]\s+(News24|Sky News Australia)\s*$/i, "") }));
    const seen = new Set();
    pool[k] = items.filter(i => !seen.has(i.link) && seen.add(i.link) && (!i.when || Date.now() - i.when < (i.bing ? 72 : 30) * 3600e3) && !/\bLIVE\b|live updates|as it happened|\bquiz\b|crossword|wordle|horoscope|podcast/i.test(i.title)).sort((a, b) => b.when - a.when).slice(0, 22);
  }));
  const ask = Object.entries(pool).filter(([, v]) => v.length).map(([k, v]) => `## ${k} (${HOMESTATE[k]}; ${v[0].front ? "front page, in the order the outlet shows them" : "latest feed, newest first"})\n` + v.map((x, i) => `${i}. ${x.title}`).join("\n")).join("\n\n");
  let pick = {};
  if (ask) pick = (await ai(env, "You are a news editor. For each outlet below, choose its 4 to 6 most important HARD NEWS stories. Where a list is the outlet's front page, its order is the outlet's own ranking: keep it, skipping only items that break these rules. Choose of the last day (politics, courts, crime, economy, major events, the outlet's home-state big stories), most important first. At most one sport story per outlet. Skip recipes, travel, reviews, lifestyle, quizzes, horoscopes, puzzles, podcasts, opinion columns and live-blog roundups. Tag each with one of NSW, VIC, ACT, AUS, WORLD, BUSINESS, SPORT. Reply as JSON {\"OUTLET\": [[index, \"TAG\"], ...], ...} using the outlet codes given.", ask, 1400, light)) || {};
  const outlets = NEWS_ORDER.map(k => (prev.news || []).find(o => o.short === k) || NEWS_META[k]).filter(Boolean);
  return addSummaries(env, outlets.map(o => {
    const items = pool[o.short] || [], chosen = (pick[o.short] || []).filter(p => Array.isArray(p) && items[p[0]]).slice(0, 6);
    if (!items.length) return { ...o, status: "unreadable", items: [] };
    const list = chosen.length ? chosen.map(([i, tag]) => ({ tag: String(tag || "AUS").toUpperCase(), title: items[i].title, ...(items[i].desc ? { summary: items[i].desc } : {}), ...(items[i].img ? { img: items[i].img } : {}), url: items[i].link }))
      : items.slice(0, 5).map(x => ({ tag: "AUS", title: x.title, url: x.link }));
    const { status, ...rest } = o; return { ...rest, items: list };
  }));
}
// Every story: the engine opens the story page (once, cached by link) for its standfirst and length, so each story gets
// a summary line and a read time. Paywalled pages that can't be opened get the outlet's average read time.
function articleWords(html) {
  const wc = /"wordCount"\s*:\s*"?(\d{2,6})/.exec(html); if (wc) return +wc[1];
  const body = html.replace(/<(script|style|noscript|svg|nav|footer|header|aside|figure)[\s\S]*?<\/\1>/gi, " ");
  let n = 0; for (const m of body.matchAll(/<p[\s>][\s\S]*?<\/p>/gi)) { const t = ent(m[0]); if (t.length > 40) n += t.split(/\s+/).length; }
  return n;
}
async function addSummaries(env, outlets, key = "newsdesc") {
  let cache = {}; try { cache = JSON.parse(await env.KV.get(key) || "{}"); } catch (e) { }
  for (const k of Object.keys(cache)) if (typeof cache[k] === "string") cache[k] = { d: cache[k] };
  const need = outlets.flatMap(o => o.items).filter(i => i.url && (!cache[i.url] || cache[i.url].w === undefined || cache[i.url].img === undefined)).slice(0, 45);
  await Promise.all(need.map(async i => {
    const c = cache[i.url] = cache[i.url] || {};
    try {
      const r = await fetch(i.url, { headers: { ...UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-AU,en;q=0.9" }, redirect: "follow" });
      if (!r.ok) { c.w = 0; c.img = c.img || ""; return; }
      const h = (await r.text()).slice(0, 1500000);
      const m = /<meta[^>]+(?:property="og:description"|name="description")[^>]+content="([^"]{20,400})"/i.exec(h) || /<meta[^>]+content="([^"]{20,400})"[^>]+(?:property="og:description"|name="description")/i.exec(h);
      if (m && !c.d) c.d = clip(ent(m[1]), 220);
      c.w = articleWords(h);
      const im = /<meta[^>]+(?:property|name)="(?:og:image|twitter:image)(?::src)?"[^>]+content="([^"]+)"/i.exec(h) || /<meta[^>]+content="([^"]+)"[^>]+(?:property|name)="(?:og:image|twitter:image)"/i.exec(h);
      c.img = im && /^https:\/\//.test(ent(im[1]).trim()) ? ent(im[1]).trim().replace(/&amp;/g, "&").slice(0, 400) : "";
    } catch (e) { c.w = 0; c.img = c.img || ""; }
  }));
  // outlets that block article pages: the summary Bing News shows for the same headline (the approved fallback for blocked outlets)
  const noDesc = outlets.flatMap(o => o.items).filter(i => i.url && i.title && !i.summary && cache[i.url] && !cache[i.url].d && !cache[i.url].b).slice(0, 14);
  await Promise.all(noDesc.map(async i => { const c = cache[i.url]; c.b = 1;
    try { const x = await getText(`https://www.bing.com/news/search?q=${encodeURIComponent('"' + i.title.slice(0, 120) + '"')}&format=rss`, { headers: { Accept: "application/rss+xml,text/xml" } });
      const it = (x.match(/<item>[\s\S]*?<\/item>/g) || []).find(b => { const t = ent((/<title>([\s\S]*?)<\/title>/.exec(b) || [])[1] || "").toLowerCase(); return t.includes(i.title.toLowerCase().slice(0, 40)); });
      const d = it && /<description>([\s\S]*?)<\/description>/.exec(it); if (d) { const txt = ent(d[1].replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(); if (txt.length > 30) c.d = clip(txt, 220); } } catch (e) { } }));
  const live = new Set(outlets.flatMap(o => o.items.map(i => i.url))); for (const u of Object.keys(cache)) if (!live.has(u)) delete cache[u];
  await env.KV.put(key, JSON.stringify(cache));
  let n = 0;
  for (const o of outlets) {
    const known = o.items.map(i => cache[i.url] && cache[i.url].w).filter(w => w > 120), avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 700;
    for (const i of o.items) {
      const c = cache[i.url] || {};
      if (!i.summary && c.d && c.d.toLowerCase() !== i.title.toLowerCase()) { i.summary = c.d; n++; }
      const w = c.w > 120 ? c.w : avg; i.mins = Math.max(1, Math.round(w / 230)); if (!(c.w > 120)) i.minsEst = true;
      if (c.img && !i.img) i.img = c.img;
    }
  }
  L("news pages", "opened", need.length, "summaries added", n);
  return outlets;
}
const WORLD = [["SBS News", "https://www.sbs.com.au/news/topic/world/feed"], ["RNZ", "https://www.rnz.co.nz/rss/world.xml"],
["Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml"], ["NPR", "https://feeds.npr.org/1004/rss.xml"], ["BBC News", "https://feeds.bbci.co.uk/news/world/rss.xml"], ["The Guardian", "https://www.theguardian.com/world/rss"]];
async function worldSection(env, prev) {
  const all = (await Promise.all(WORLD.map(([n, u]) => feed(u, n)))).map(l => l.filter(i => !i.when || Date.now() - i.when < 30 * 3600e3).slice(0, 12)).flat();
  if (!all.length) return prev.world;
  const r = await ai(env, "You are a world news editor. Choose the 11 biggest international stories of the day from the list, biggest first. Use at least 5 different sources and at most 2 stories from any one source; don't pick two stories about the same event. Skip Australian domestic news, sport, lifestyle and opinion. Reply as JSON {\"pick\": [indexes]}.",
    all.map((x, i) => `${i}. [${x.src}] ${x.title}`).join("\n"), 400);
  const idx = (r.pick || []).filter(i => all[i]);
  const per = {}, out = [];
  for (const i of idx) { const x = all[i]; per[x.src] = (per[x.src] || 0) + 1; if (per[x.src] > 2) continue; out.push({ title: x.title, ...(x.desc ? { summary: x.desc } : {}), source: x.src, url: x.link }); if (out.length >= 12) break; }
  if (out.length >= 5) await addSummaries(env, [{ items: out }], "worlddesc");
  return out.length >= 5 ? out : prev.world;
}

// ---------- sport ----------
const SPORTFEEDS = [["AFL", "https://www.theguardian.com/sport/afl/rss"], ["ABC Sport", "https://www.abc.net.au/news/feed/2942460/rss.xml"], ["ESPNcricinfo", "https://www.espncricinfo.com/rss/content/story/feeds/0.xml"],
["The Guardian", "https://www.theguardian.com/sport/cricket/rss"], ["MLB.com", "https://www.mlb.com/feeds/news/rss.xml"], ["MLB.com", "https://www.mlb.com/phillies/feeds/news/rss.xml"], ["MLB.com", "https://www.mlb.com/mariners/feeds/news/rss.xml"]];
async function sportsNewsSection(env, prev) {
  const all = (await Promise.all(SPORTFEEDS.map(([n, u]) => feed(u, n)))).map(l => l.filter(i => !i.when || Date.now() - i.when < 72 * 3600e3).slice(0, 14)).flat();
  if (all.length < 6) return { news: prev.sportsNews, results: [] };
  const r = await ai(env, `You edit the sports section of a Sydney fan's digest. He follows the Sydney Swans (AFL and AFLW), NSW Blues and NSW Breakers and Sydney Sixers (WBBL and BBL) cricket, the Australian men's Test team and the Australian women's team, and the Philadelphia Phillies and Seattle Mariners (MLB).
His teams: Philadelphia Phillies, Seattle Mariners, Sydney Blue Sox, Sydney Swans (AFL and AFLW), NSW Blues and Breakers, Sydney Sixers (BBL and WBBL), and the Australian men's and women's cricket teams. Pick stories from the list: "afl" up to 9, "cricket" up to 8, "baseball" up to 5. In every code about half the stories are about his teams and the other half are the biggest general news from any league (injuries, trades, contracts, selection, results); most important first. Skip betting, fantasy and podcasts.
Also, ONLY if a story's headline or summary clearly states a completed match result for one of his teams, list it in "results" as {"i": index, "team": one of "Sydney Swans", "Sydney Swans AFLW", "Sydney Sixers", "NSW Blues", "NSW Breakers", "Australia", "Australia Women", plus "comp" (BBL or WBBL for the Sixers), "status": "W"|"L"|"D", "line": short result like "Sixers 4/161 d Stars 7/160"}. Never guess a result.
Reply as JSON {"afl": [indexes], "cricket": [indexes], "baseball": [indexes], "results": [...]}.`,
    all.map((x, i) => `${i}. [${x.src}] ${x.title} — ${x.desc.slice(0, 140)}`).join("\n"), 1200);
  const take = (k, n) => (r[k] || []).filter(i => all[i]).slice(0, n).map(i => ({ title: all[i].title, summary: all[i].desc, source: all[i].src, url: all[i].link }));
  const codes = [["AFL & AFLW", "afl", take("afl", 9)], ["Cricket", "cricket", take("cricket", 6)], ["Baseball", "baseball", take("baseball", 4)]];
  const news = codes.map(([code, icon, items], k) => items.length ? { code, icon, groups: [{ label: "", items }] } : prev.sportsNews.find(c => c.icon === icon) || null).filter(Boolean);
  // a result only counts if the story itself names the team (and, for the women's sides, says it's the women's game)
  const TEAMWORDS = { "Sydney Swans": [/\bswans\b|\bsydney\b/i], "Sydney Swans AFLW": [/\bswans\b|\bsydney\b/i, /\baflw\b|women/i], "Sydney Sixers": [/\bsixers\b/i], "NSW Blues": [/\bnsw\b|new south wales|\bblues\b/i], "NSW Breakers": [/\bbreakers\b|\bnsw\b/i, /women|wncl|breakers/i], "Australia": [/australia/i], "Australia Women": [/australia/i, /women/i] };
  const results = (r.results || []).filter(x => all[x.i] && x.team && /^[WLD]$/.test(x.status) && (TEAMWORDS[x.team] || [new RegExp(String(x.team).split(" ").pop(), "i")]).every(re => re.test(all[x.i].title + " " + all[x.i].desc)))
    .map(x => ({ ...x, url: all[x.i].link, when: all[x.i].when }));
  try { await addSummaries(env, news.flatMap(c => c.groups || []), "sportdesc"); } catch (e) { L("sport read times", e.message); }
  return { news, results };
}
// Sydney Blue Sox (Australian Baseball League) are in MLB's stats data as a winter-league team
async function blueSox() {
  for (const sport of [17, 0]) {
    try { const j = await getJSON(`https://statsapi.mlb.com/api/v1/teams?${sport ? "sportId=" + sport : "sportIds=17,51,22"}&season=${syd().y}`); const t = (j.teams || []).find(x => /blue sox/i.test(x.name)); if (t) return { id: t.id, sport: t.sport && t.sport.id || 17 }; } catch (e) { }
  }
  return null;
}
async function mlbRow(row, id, sportId = 1) {
  const t = syd(), from = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10), to = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  const j = await getJSON(`https://statsapi.mlb.com/api/v1/schedule?sportId=${sportId}&teamId=${id}&startDate=${from}&endDate=${to}&hydrate=linescore`);
  const games = (j.dates || []).flatMap(d => d.games || []);
  const done = games.filter(g => g.status && g.status.abstractGameState === "Final").pop(), live = games.find(g => g.status && g.status.abstractGameState === "Live"), next = games.find(g => g.status && g.status.abstractGameState === "Preview");
  const side = g => g.teams.home.team.id === id ? ["home", "away"] : ["away", "home"];
  if (live) { const [a, b] = side(live); const ls = live.linescore || {}; return { ...row, status: "LIVE", line: `${live.teams[a].score ?? 0}–${live.teams[b].score ?? 0} v ${live.teams[b].team.name}`, note: "Live" + (ls.currentInningOrdinal ? `, ${ls.inningState || ""} ${ls.currentInningOrdinal}`.replace(/\s+/g, " ") : ""), when: "Now" }; }
  if (done) { const [a, b] = side(done); const w = done.teams[a].isWinner; return { ...row, status: w ? "W" : "L", line: `${done.teams[a].score}–${done.teams[b].score} v ${done.teams[b].team.name}`, when: short(syd(new Date(done.gameDate))), note: "", next: next ? `${short(syd(new Date(next.gameDate)))} v ${next.teams[side(next)[1]].team.name}` : row.next, until: "" }; }
  if (next && syd(new Date(next.gameDate)).ord === t.ord) return { ...row, status: "NEXT", line: `0–0 v ${next.teams[side(next)[1]].team.name}`, when: `Today, starts ${clock(new Date(next.gameDate))}`, note: "" };
  if (next) return { ...row, status: "NEXT", line: `v ${next.teams[side(next)[1]].team.name}`, when: `${short(syd(new Date(next.gameDate)))}, ${clock(new Date(next.gameDate))}`, note: "" };
  return row;
}
async function swansRow(row) {
  const t = syd(), j = await getJSON(`https://api.squiggle.com.au/?q=games;year=${t.y};team=16`, { headers: { "User-Agent": "DailyDashboard/2.0 (daily-digest9568@agentmail.to)" } });
  const g = (j.games || []).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const done = g.filter(x => x.complete === 100).pop(), next = g.find(x => x.complete < 100);
  if (done && Date.now() - Date.parse(done.unixtime ? done.unixtime * 1000 : done.date) < 7 * 864e5) {
    const home = done.hteam === "Sydney", us = home ? done.hscore : done.ascore, them = home ? done.ascore : done.hscore, opp = home ? done.ateam : done.hteam;
    return { ...row, status: us > them ? "W" : us < them ? "L" : "D", line: `Swans ${us} ${us > them ? "d" : us < them ? "lost to" : "drew with"} ${opp} ${them}`, when: `${short(syd(new Date(done.unixtime * 1000)))} · ${done.venue}`, note: "" };
  }
  if (next && next.complete > 0) { const home = next.hteam === "Sydney", us = (home ? next.hscore : next.ascore) || 0, them = (home ? next.ascore : next.hscore) || 0; return { ...row, status: "LIVE", line: `Swans ${us} – ${them} ${home ? next.ateam : next.hteam}`, when: `Now · ${next.venue}`, note: `${next.complete}% through` }; }
  if (next && next.unixtime && next.unixtime * 1000 - Date.now() < 10 * 864e5) return { ...row, status: "NEXT", line: `v ${next.hteam === "Sydney" ? next.ateam : next.hteam}`, when: `${short(syd(new Date(next.unixtime * 1000)))} · ${next.venue}`, note: "" };
  return row;
}
const EXTRA_ROWS = [{ code: "Baseball", row: { team: "Sydney Blue Sox", abbr: "SYD", color: "#1f4e9c", comp: "ABL", status: "OFF", line: "No game on", when: "", showWhen: "match", url: "https://www.sydneybluesox.com.au/" } },{ code: "Cricket", row: { team: "Australia Women", abbr: "AUS", color: "#00843d", comp: "Women's internationals", status: "OFF", line: "No match on", when: "", showWhen: "match", url: "https://www.cricket.com.au/teams/australia-women" } },
  { code: "Cricket", row: { team: "NSW Breakers", abbr: "NSW", color: "#4aa3df", comp: "WNCL", status: "OFF", line: "No match on", when: "", showWhen: "match", url: "https://www.cricketnsw.com.au/nsw-breakers" } }];
// When none of your teams are playing, show the big finals instead
async function finalsRows(t) {
  const rows = [], from = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10), to = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  try {
    const j = await getJSON(`https://statsapi.mlb.com/api/v1/schedule?sportId=1&gameType=F,D,L,W&startDate=${from}&endDate=${to}`);
    const games = (j.dates || []).flatMap(d => d.games || []);
    const last = games.filter(g => g.status.abstractGameState === "Final").pop(), live = games.find(g => g.status.abstractGameState === "Live"), next = games.find(g => g.status.abstractGameState === "Preview");
    const g = live || next || last;
    if (g) { const h = g.teams.home, a = g.teams.away, stage = g.seriesDescription || "Postseason", done = g.status.abstractGameState === "Final";
      rows.push({ team: stage, abbr: "MLB", color: "#041e42", comp: "MLB", status: done ? "W" : live ? "LIVE" : "NEXT", line: done || live ? `${a.team.name} ${a.score ?? 0} – ${h.score ?? 0} ${h.team.name}` : `${a.team.name} v ${h.team.name}`, when: live ? "Live" : `${short(syd(new Date(g.gameDate)))}, ${clock(new Date(g.gameDate))}`, note: "", url: "https://www.mlb.com/postseason", finals: true }); }
  } catch (e) { L("mlb finals", e.message); }
  try {
    const j = await getJSON(`https://api.squiggle.com.au/?q=games;year=${t.y}`, { headers: { "User-Agent": "DailyDashboard/2.0 (daily-digest9568@agentmail.to)" } });
    const fin = (j.games || []).filter(g => /final/i.test(g.roundname || "") && Math.abs(g.unixtime * 1000 - Date.now()) < 7 * 864e5).sort((a, b) => a.unixtime - b.unixtime);
    for (const g of fin.slice(-2)) rows.push({ team: g.roundname, abbr: "AFL", color: "#0f1e5a", comp: "AFL", status: g.complete === 100 ? "W" : g.complete > 0 ? "LIVE" : "NEXT", line: g.complete ? `${g.hteam} ${g.hscore} – ${g.ascore} ${g.ateam}` : `${g.hteam} v ${g.ateam}`, when: `${short(syd(new Date(g.unixtime * 1000)))} · ${g.venue}`, note: g.complete > 0 && g.complete < 100 ? "Live" : "", url: "https://www.afl.com.au/fixture", finals: true });
  } catch (e) { L("afl finals", e.message); }
  return rows;
}
// ---------- page details: where a listing doesn't say enough, the AI opens its page and keeps the facts ----------
// Runs a few pages at a time through the day (to stay inside the free AI limits). The facts are stored with each listing
// (as "info") for the site, the email and the reply bot; they don't all have to be shown.
function detailTargets(d) {
  const out = [], seen = new Set();
  const add = (kind, name, url, where) => { if (!url || !name || !/^https?:/.test(url) || /google\.[a-z.]+\/maps/.test(url)) return; const key = url + "#" + name; if (seen.has(key)) return; seen.add(key); out.push({ key, kind, name: String(name), url, where: where || "" }); };
  (d.shows || []).forEach(w => (w.items || []).forEach(i => add(i.kind === "Comedy" ? "comedy show" : "gig", i.title, i.url, i.venue)));
  ((d.showsForYou || {}).items || []).forEach(i => add("gig", i.title, i.url, i.venue));
  const e = d.eat || {}; [...(e.picks || []), ...(e.near || [])].forEach(i => add(i.type === "bar" ? "bar" : "restaurant", i.name, i.url, i.suburb));
  ((d.happyHours || {}).venues || []).forEach(i => add("bar", i.name, i.url, i.address));
  (d.matches || []).forEach(w => (w.items || []).forEach(i => add("match", i.title, i.url, i.venue)));
  return out;
}
const DETAIL_KEYS = ["summary", "when", "price", "address", "hours", "more"];
function applyDetails(d, cache) {
  const put = (i, name) => { const c = i && i.url && cache[i.url + "#" + name]; if (!c || c.none) return; const info = {}; for (const k of DETAIL_KEYS) if (c[k]) info[k] = c[k]; if (Object.keys(info).length) i.info = info; };
  (d.shows || []).forEach(w => (w.items || []).forEach(i => put(i, i.title)));
  ((d.showsForYou || {}).items || []).forEach(i => put(i, i.title));
  const e = d.eat || {}; [...(e.picks || []), ...(e.near || [])].forEach(i => put(i, i.name));
  ((d.happyHours || {}).venues || []).forEach(i => put(i, i.name));
  (d.matches || []).forEach(w => (w.items || []).forEach(i => put(i, i.title)));
}
async function detailsJob(env, d, max = 5) {
  let cache = {}; try { cache = JSON.parse(await env.KV.get("details") || "{}"); } catch (e) { }
  const targets = detailTargets(d), live = new Set(targets.map(x => x.key));
  for (const k of Object.keys(cache)) if (!live.has(k) && Date.now() - (cache[k].at || 0) > 3 * 864e5) delete cache[k];
  const todo = targets.filter(x => !cache[x.key] || (cache[x.key].none && Date.now() - cache[x.key].at > 3 * 864e5)).slice(0, max);
  if (!todo.length) { L("details: all", targets.length, "listings have their page facts"); return cache; }
  const pages = {}, batch = [];
  for (const [n, x] of todo.entries()) {
    try {
      const html = pages[x.url] = pages[x.url] || await getText(x.url, { headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-AU,en;q=0.9" } });
      const ld = [...html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1].replace(/\s+/g, " ")).filter(j => /Event|Restaurant|BarOrPub|LocalBusiness|FoodEstablishment|Offer|address/i.test(j)).join(" ").slice(0, 1500);
      const tx = pageText(html), word = x.name.split(/[:—–(]/)[0].trim().slice(0, 30), at = word.length > 3 ? tx.toLowerCase().indexOf(word.toLowerCase()) : -1;
      const text = (at > 300 ? tx.slice(at - 300, at + 1500) : tx.slice(0, 1800));
      batch.push({ id: n, kind: x.kind, name: x.name, where: x.where, page_description: clip((/<meta[^>]+(?:og:description|name="description")[^>]+content="([^"]{0,300})/i.exec(html) || [])[1] || "", 300), structured: ld, text });
    } catch (e) { cache[x.key] = { at: Date.now(), none: true }; }
  }
  if (batch.length) {
    try {
      const r = await ai(env, `You read web pages for a Sydney what's-on digest. For each listing, pull the facts about THAT listing (its name and kind are given) from its page excerpt, structured data and description. A page may be a list of many places: use only the part about this listing. Never guess: leave a field "" when the page doesn't say.
Fields: "summary" one plain sentence on what it is (genre/cuisine/vibe), "when" date and start or doors time (gigs, shows, matches) or "", "price" ticket price or price range (e.g. "from $79", "$$"), "address" street address, "hours" opening hours or happy-hour times, "more" any other useful facts in under 25 words (support acts, booking, age limits, deals, sold out).
Return {"items":[{"id":0,"summary":"","when":"","price":"","address":"","hours":"","more":""}]} with every id.`, JSON.stringify(batch), 1800, true);
      for (const x of r.items || []) { const t = todo[x.id]; if (!t) continue; const c = { at: Date.now() }; for (const k of DETAIL_KEYS) if (x[k]) c[k] = clip(String(x[k]), k === "summary" ? 200 : 140); if (!DETAIL_KEYS.some(k => c[k])) c.none = true; cache[t.key] = c; }
    } catch (e) { L("details", e.message); }
  }
  // matches and shows must have a start time and a street address: search the web for any still missing one (a few per run)
  const gaps = targets.filter(x => /match|gig|comedy/.test(x.kind) && (!cache[x.key] || !cache[x.key].when || !/\d{1,2}[:.]?\d{0,2}\s?(am|pm)|\b\d{1,2}:\d{2}\b/i.test(cache[x.key].when) || !cache[x.key].address) && !(cache[x.key] && cache[x.key].webAt && Date.now() - cache[x.key].webAt < 2 * 864e5)).slice(0, 4);
  for (const x of gaps) {
    try {
      const r = await ai(env, `Find the start time and the venue's street address for this Sydney event. Use the web. Return ONLY JSON {"when":"<date and start time, e.g. Thu 3 Dec, 7:00pm>","address":"<street address, suburb>"}; leave a field "" if you can't confirm it. Never guess.`, `${x.kind}: ${x.name}${x.where ? " at " + x.where : ""}. Listing page: ${x.url}`, 400, "cheap", { web: 4 });
      const c = cache[x.key] && !cache[x.key].none ? cache[x.key] : { at: Date.now() }; c.webAt = Date.now();
      if (r.when && !c.when) c.when = clip(String(r.when), 140); else if (r.when && !/\d{1,2}[:.]?\d{0,2}\s?(am|pm)|\b\d{1,2}:\d{2}\b/i.test(c.when)) c.when = clip(String(r.when), 140);
      if (r.address && !c.address) c.address = clip(String(r.address), 140);
      delete c.none; cache[x.key] = c;
    } catch (e) { L("details web", e.message); }
  }
  await env.KV.put("details", JSON.stringify(cache));
  L("details: read", batch.length, "pages;", targets.filter(x => cache[x.key] && !cache[x.key].none).length, "of", targets.length, "listings have page facts");
  return cache;
}

// ---------- Elections: live tally from the ABC's results pages (federal and every state) ----------
// The ABC's results page carries its live count in the page data; the engine reads it every minute on election
// night from 6pm (every 10 minutes afterwards), and the tile shows while counting goes on and a week after.
const ELECTIONS = [{ state: "vic", year: 2026, date: "20261128", name: "Victorian election" }];
// Fixed-term elections: the law sets polling day, so the engine knows them years ahead.
// NSW 4th Sat in March, Vic last Sat in Nov, Qld last Sat in Oct, WA 2nd Sat in March, SA 3rd Sat in March,
// ACT 3rd Sat in Oct, NT 4th Sat in Aug (every 4 years). Federal and Tasmania aren't fixed: found from the ABC's pages.
const nthSat = (y, m, n) => { const d = new Date(Date.UTC(y, m, 1)); return new Date(Date.UTC(y, m, 1 + (6 - d.getUTCDay() + 7) % 7 + 7 * (n - 1))); };
const lastSat = (y, m) => { const d = new Date(Date.UTC(y, m + 1, 0)); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 1) % 7); return d; };
const FIXED = { nsw: [2027, y => nthSat(y, 2, 4)], vic: [2026, y => lastSat(y, 10)], qld: [2028, y => lastSat(y, 9)], wa: [2029, y => nthSat(y, 2, 2)], sa: [2026, y => nthSat(y, 2, 3)], act: [2028, y => nthSat(y, 9, 3)], nt: [2028, y => nthSat(y, 7, 4)] };
const ymdOf = d => d.toISOString().slice(0, 10).replace(/-/g, "");
// Dates moved from the usual rule (checked against official announcements)
const ELECTION_OVERRIDES = { nsw2027: "20270313" };   // NSW moved two weeks earlier to avoid Easter (27 March is Holy Saturday)
function fixedElections(t) {
  const out = [];
  for (const [st, [base, fn]] of Object.entries(FIXED)) for (let y = base; y <= t.y + 4; y += 4) if (y >= t.y - 1) out.push({ state: st, year: y, date: ELECTION_OVERRIDES[st + y] || ymdOf(fn(y)), name: ABC_STATES[st], fixed: true });
  return out;
}
// Once a day the AI checks the ABC's election pages for every state, territory and federal, this year and next,
// and reads the polling day off any it finds (snap and federal elections included).
async function detectElections(env, t, known) {
  const found = [];
  for (const st of Object.keys(ABC_STATES)) for (const y of [t.y, t.y + 1]) {
    const k = known.find(e => e.state === st && e.year === y);
    try {
      const r = await fetch(`https://www.abc.net.au/news/elections/${st}/${y}`, { headers: { ...UA, Accept: "text/html" }, redirect: "manual" });
      if (r.status !== 200) { if (k && k.date) found.push(k); continue; }
      const html = await r.text(); if (!/ElectionIntroduction|__NEXT_DATA__/.test(html)) continue;
      const text = pageText(html).slice(0, 4000);
      // the date the page states wins (elections can be moved, e.g. for Easter); the legal rule is the fallback
      let date = "";
      {
        const m = /(?:on|held on|polling day[^.]{0,20}|election day[^.]{0,20})\s+(?:Saturday,?\s+)?(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d\d)/i.exec(text);
        const ok = d => d && d.getUTCDay() === 6 && d.getTime() > Date.now() - 30 * 864e5 && (!k || !k.date || Math.abs(d - Date.parse(k.date.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3"))) <= 60 * 864e5);
        const md = m && new Date(Date.UTC(+m[3], MOL.indexOf(m[2][0].toUpperCase() + m[2].slice(1).toLowerCase()), +m[1]));
        if (ok(md)) date = ymdOf(md);
        else if (!(k && k.date)) { try { const j = await ai(env, `From this ABC election page, give the polling day of the ${ABC_STATES[st]} ${y} if the page states it. Return {"date":"YYYY-MM-DD"} or {"date":""} if it isn't stated. Never guess.`, text, 200, true); if (/^20\d\d-\d\d-\d\d$/.test(j.date || "") && ok(new Date(j.date + "T00:00:00Z"))) date = j.date.replace(/-/g, ""); } catch (e) { } }
      }
      if (!date && k && k.date) date = k.date;
      found.push({ state: st, year: y, date, name: ABC_STATES[st], abc: true });
      L("election found", st, y, date || "date not announced");
    } catch (e) { }
  }
  return found;
}
const ABC_STATES = { federal: "Federal election", nsw: "NSW election", vic: "Victorian election", qld: "Queensland election", wa: "WA election", sa: "SA election", tas: "Tasmanian election", act: "ACT election", nt: "NT election" };
function abcComponents(html) {
  const m = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(html); if (!m) return [];
  const out = []; (function walk(o) { if (o && typeof o === "object") { if (o.component && o.component.name) out.push(o.component); for (const v of Object.values(o)) walk(v); } })(JSON.parse(m[1]));
  return out;
}
const pty = p => p ? { code: String(p.code || ""), short: String(p.short || p.name || p.code || ""), colour: String(p.colour || "") } : null;
function candOf(c) {
  if (!c) return null;
  const p = c.party || c.candidateParty || {}, pct = c.predicted2CP?.pct ?? c.simple2CP?.pct ?? c.predicted?.pct ?? c.simple?.pct ?? c.pct ?? c.percent;
  return { name: String(c.name || c.candidateName || "").slice(0, 60), party: pty(p), ...(pct != null && pct !== "" ? { pct: String(pct) } : {}) };
}
async function abcElection(e) {
  const url = `https://www.abc.net.au/news/elections/${e.state}/${e.year}/results`;
  const comps = abcComponents(await getText(url, { headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-AU,en;q=0.9" } }));
  const ov = comps.find(c => c.name === "ElectionOverallResults"), intro = comps.find(c => c.props && c.props.results && c.props.results.electorates);
  if (!ov) throw new Error("no results on the page");
  const r = ov.props.results, meta = (intro && intro.props.meta) || {};
  const seats = ((intro && intro.props.results.electorates) || []).map(x => ({
    code: x.code, name: x.name, counted: x.counted, margin: x.margin, holding: pty(x.holdingParty), lead: candOf(x.leadingCandidate), trail: candOf(x.trailingCandidate),
    doubtful: !!x.isDoubtful, changing: !!x.isChanging, final: !!x.isFinalResult, call: (x.predicted && x.predicted.predictionString) || "", swing: (x.predicted && x.predicted.swingString) || "" }));
  return { name: e.name || ABC_STATES[e.state] || "Election", state: e.state, year: e.year, url, toWin: r.toWin || meta.toWin, totalSeats: r.totalSeats || meta.totalSeats, counted: String(r.counted ?? "0"), inDoubt: r.inDoubt, final: !!r.isFinalResult, updated: r.updated,
    parties: (r.results || []).map(p => ({ code: p.code, name: p.name, colour: p.colour, seats: +p.seats || 0, predicted: p.predicted == null ? null : +p.predicted })), seats, at: Date.now() };
}
// ---------- Legislative Council (Victoria): the VEC's region pages, read the way the ABC projects the upper house ----------
// Each region elects 5. A party's "indicative quota" is its vote ÷ (1/6 of the formal vote): every whole quota is a seat it holds
// on first preferences; the region's remaining seats are shown as "in play", projected to the largest leftover quotas.
const VEC_REGIONS = ["Eastern-Victoria", "North-Eastern-Metropolitan", "Northern-Metropolitan", "Northern-Victoria", "South-Eastern-Metropolitan", "Southern-Metropolitan", "Western-Metropolitan", "Western-Victoria"];
const lcParty = n => { n = String(n || "").replace(/\s+/g, " ").trim(); return /^Australian Labor/i.test(n) ? "Labor" : /^Liberal|Nationals/i.test(n) ? "Coalition" : /Greens/i.test(n) ? "Greens" : /One Nation/i.test(n) ? "One Nation" : /Legalise Cannabis/i.test(n) ? "Legalise Cannabis" : n.replace(/ Victoria$/, ""); };
// ---- Each parliament's rules, so the election tile is right for whichever count is on (no rebuild per election) ----
// lowerSeats/upperSeats: whole chamber; upperElected: filled at a normal election; upperUnit/upperUnits: how those are elected
// ---- Overseas elections (UK, US, NZ): dates found once a day; from the close of polls the broadcaster's / electoral commission's results are read every 10 minutes ----
const INTL = {
  uk: { country: "United Kingdom", flag: "🇬🇧", src: "BBC", urls: y => [`https://www.bbc.com/news/election/${y}/uk/results`, `https://www.bbc.co.uk/news/election/${y}/uk/results`], rules: "House of Commons: 650 seats, 326 for a majority, first past the post." },
  us: { country: "United States", flag: "🇺🇸", src: "ABC News (US)", urls: y => [`https://abcnews.go.com/Elections/${y}-us-election-results-live`, `https://abcnews.go.com/Elections/${y}-us-midterm-election-results-live`], rules: "President (when on the ballot): 538 electoral votes, 270 to win. House: 435 seats, 218 for control. Senate: 100 seats, about a third up; 51 for control (VP breaks 50-50)." },
  sc: { country: "Scotland", flag: "🏴󠁧󠁢󠁳󠁣󠁴󠁿", src: "BBC", urls: y => [`https://www.bbc.com/news/election/${y}/scotland/results`, `https://www.bbc.co.uk/news/election/${y}/scotland/results`], rules: "Scottish Parliament: 129 MSPs, 65 for a majority; 73 constituency seats (first past the post) and 56 regional list seats (AMS)." },
  fr: { country: "France", flag: "🇫🇷", src: "Ministère de l'Intérieur", urls: y => ["https://www.resultats-elections.interieur.gouv.fr/", "https://www.lemonde.fr/resultats-elections/"], rules: "Presidential: two rounds, top two go to the run-off. National Assembly (legislative): 577 seats, 289 for an absolute majority, two rounds by constituency." },
  ie: { country: "Ireland", flag: "🇮🇪", src: "RTÉ", urls: y => [`https://www.rte.ie/news/election-${y}/results/`, "https://www.rte.ie/news/elections/"], rules: "Dáil Éireann: 174 TDs (Ceann Comhairle returned automatically), 88 for a majority; single transferable vote in multi-member constituencies; counts run over several days. Presidential: single winner by STV." },
  nz: { country: "New Zealand", flag: "🇳🇿", src: "Electoral Commission", urls: y => ["https://www.electionresults.govt.nz/", `https://www.electionresults.govt.nz/electionresults_${y}/`], rules: "House of Representatives: about 120 seats (plus any overhang), MMP; 72 electorates (65 general, 7 Māori) and list seats; majority is half the total plus one." },
};
const INTL_SYS = `You turn an election results page into the data for a results graphic, like the ABC's election night coverage. Use ONLY what the page (or, if it's thin, the live coverage you find on the web from the named source) says; never invent numbers.
Return ONLY JSON {"headline":"one line: who's winning/won and how","winner":"party or person, only if called","called":true|false,"final":true|false,"counted":"e.g. 86.3% counted or 640 of 650 declared","updated":"time as the page shows it",
"chambers":[{"name":"House of Commons","total":650,"majority":326,"declared":0,"parties":[{"name":"","short":"3-5 letters","colour":"#hex (the party's usual colour)","seats":0,"change":0,"vote":0.0,"swing":0.0,"leader":""}]}],
"president":null or {"needed":270,"candidates":[{"name":"","party":"","colour":"#hex","ev":0,"vote":0.0,"called":true|false}],"states":[{"state":"","winner":"","called":true|false}]},
"keySeats":[{"seat":"","party":"","person":"","status":"won|ahead|gain|loss","note":"short, e.g. gain from Labour, majority 1,204"}]}
List parties largest first (max 10, group the rest as "Others"). keySeats: up to 10 notable results (leaders' seats, upsets, gains). Omit what isn't known.`;
async function intlLive(env, d, t) {
  let st = {}; try { st = JSON.parse(await env.KV.get("intl") || "{}"); } catch (e) { }
  // dates: once a month, or daily when one is within two weeks (or just held), so a month without an election costs next to nothing
  const soon = (st.next || []).some(e => Math.abs(e.closeUtc - Date.now()) < 14 * 864e5);
  if (st.day !== t.ymd && (soon || !st.next || t.d === 1)) {
    st.day = t.ymd;
    try { const r = await ai(env, `Find the next scheduled national election in each of: the United Kingdom (general election), the United States (general/midterm federal election), New Zealand (general election), Scotland (Scottish Parliament election), France (presidential or legislative election, whichever is next), the Republic of Ireland (general or presidential election, whichever is next). Use the web; include an election already held in the last 10 days. Return ONLY JSON {"items":[{"key":"uk|us|nz|sc|fr|ie","name":"e.g. 2029 UK general election","date":"YYYY-MM-DD local polling day (for France, the first round; add a second item for the run-off with its own date), or empty if not yet set","closeUtc":"ISO time polls close nationally (UK and Scotland 22:00 London; US 00:00 UTC the next day as the first major close; NZ 19:00 Auckland; France 20:00 Paris; Ireland 22:00 Dublin), empty if no date","confirmed":true|false}]}`, `Today is ${t.ymd}.`, 1200, "cheap", { web: 6, model: "google/gemini-3.5-flash-lite" });
      st.next = (r.items || []).filter(x => INTL[x.key] && /^\d{4}-\d{2}-\d{2}$/.test(x.date || "")).map(x => ({ key: x.key, name: String(x.name || "").slice(0, 80), date: x.date, closeUtc: Date.parse(x.closeUtc) || Date.parse(x.date + "T12:00:00Z"), confirmed: !!x.confirmed })); } catch (e) { L("intl dates", e.message); }
  }
  const now = Date.now(); let out = null;
  for (const e of st.next || []) {
    const k = e.key + e.date, s = st[k] = st[k] || {};
    if (now < e.closeUtc || now > e.closeUtc + 10 * 864e5 || s.final) continue;
    const gap = now - e.closeUtc < 16 * 3600e3 ? 10 * 60e3 : 60 * 60e3;
    if (now - (s.at || 0) >= gap) { s.at = now; try { s.r = await intlRead(env, e); s.final = !!s.r.final && now - e.closeUtc > 3 * 864e5; } catch (err) { L("intl", e.key, err.message); } }
    if (s.r) out = { ...s.r, key: e.key, name: e.name, date: e.date, country: INTL[e.key].country, flag: INTL[e.key].flag, src: INTL[e.key].src, at: s.at };
  }
  await env.KV.put("intl", JSON.stringify(st));
  return out;
}
async function intlRead(env, e) {
  const J = INTL[e.key], y = e.date.slice(0, 4); let text = "", used = "";
  for (const u of J.urls(y)) { try { const tx = pageText(await getText(u, { headers: { Accept: "text/html" } })); if (tx.length > 2500) { text = tx.slice(0, 60000); used = u; break; } } catch (err) { } }
  const r = await ai(env, INTL_SYS, `${e.name} (${J.country}), polling day ${e.date}. Rules: ${J.rules}\nSource: ${J.src}${used ? " — " + used : " (page didn't load: use the web, from " + J.src + " first, then the official count)"}\n\n${text}`, 4000, "cheap", text ? { model: "google/gemini-3.5-flash-lite" } : { web: 8, model: "google/gemini-3.5-flash-lite" });
  r.url = used || J.urls(y)[0];
  return r;
}

// ---- Australian by-elections (federal, state, territory): found daily; from the close of polls the ABC's page (else the electoral commission's) every 10 minutes ----
const BY_SYS = `You turn a by-election results page into data for a results graphic, like the ABC's. Use ONLY what the page (or the live coverage you find from the ABC or the electoral commission) says; never invent numbers.
Return ONLY JSON {"headline":"one line","counted":"e.g. 62.4% counted","updated":"as shown","called":true|false,"winner":"name (party) if called","final":true|false,"held":"party that held the seat before, and its margin, e.g. Labor 8.2%",
"tcp":[{"name":"","party":"short","colour":"#hex","pct":0.0,"swing":0.0}],"primary":[{"name":"","party":"short","colour":"#hex","pct":0.0,"swing":0.0}]}
tcp = the two-candidate preferred count (exactly two, if shown). primary = first-preference votes, largest first.`;
async function byLive(env, d, t) {
  let st = {}; try { st = JSON.parse(await env.KV.get("byelections") || "{}"); } catch (e) { }
  if (st.day !== t.ymd) {
    st.day = t.ymd;
    try { const r = await ai(env, `List Australian by-elections (federal House of Representatives, and state or territory lower or upper house) that are scheduled in the next 60 days or were held in the last 10 days. Use the web (ABC Elections, AEC, NSW/VIC/QLD/WA/SA/TAS/ACT/NT electoral commissions, Antony Green). Return ONLY JSON {"items":[{"seat":"","jur":"federal|nsw|vic|qld|wa|sa|tas|act|nt","date":"YYYY-MM-DD","closeUtc":"ISO time polls close (6pm local)","abc":"ABC results page URL if known","ec":"electoral commission results URL if known","why":"why it's being held, short"}]} — real ones only, or an empty list.`, `Today is ${t.ymd}.`, 1200, "cheap", { web: 6, model: "google/gemini-3.5-flash-lite" });
      st.list = (r.items || []).filter(x => x && x.seat && /^\d{4}-\d{2}-\d{2}$/.test(x.date || "")).map(x => ({ key: (x.jur || "") + "-" + String(x.seat).toLowerCase().replace(/[^a-z]+/g, "-") + "-" + x.date, seat: String(x.seat).slice(0, 40), jur: String(x.jur || "").slice(0, 8), date: x.date, closeUtc: Date.parse(x.closeUtc) || Date.parse(x.date + "T08:00:00Z"), abc: /^https:\/\/www\.abc\.net\.au\//.test(x.abc || "") ? x.abc : "", ec: /^https:\/\//.test(x.ec || "") ? x.ec : "", why: String(x.why || "").slice(0, 120) })); } catch (e) { L("by dates", e.message); }
  }
  const now = Date.now(); let out = null;
  for (const e of st.list || []) {
    const s = st[e.key] = st[e.key] || {};
    if (now < e.closeUtc || now > e.closeUtc + 10 * 864e5 || s.final) continue;
    const gap = now - e.closeUtc < 8 * 3600e3 ? 5 * 60e3 : 30 * 60e3;
    if (now - (s.at || 0) >= gap) { s.at = now;
      try { let text = "", used = "";
        for (const u of [e.abc, e.ec].filter(Boolean)) { try { const tx = pageText(await getText(u, { headers: { Accept: "text/html" } })); if (tx.length > 1500) { text = tx.slice(0, 40000); used = u; break; } } catch (err) { } }
        const r = await ai(env, BY_SYS, `${e.seat} by-election (${e.jur}), ${e.date}.${used ? " Source: " + used : " The pages didn't load: use the web (ABC Elections first, then the electoral commission)."}\n\n${text}`, 2000, "cheap", text ? { model: "google/gemini-3.5-flash-lite" } : { web: 6, model: "google/gemini-3.5-flash-lite" });
        s.r = { ...r, url: used || e.abc || e.ec }; s.final = !!r.final; } catch (err) { L("by", e.seat, err.message); } }
    if (s.r) out = { ...s.r, seat: e.seat, jur: e.jur, date: e.date, why: e.why, at: s.at };
  }
  // the next one coming up, for a small notice before the day
  const next = (st.list || []).filter(e => e.closeUtc > now).sort((a, b) => a.closeUtc - b.closeUtc)[0];
  await env.KV.put("byelections", JSON.stringify(st));
  return out || (next ? { upcoming: true, seat: next.seat, jur: next.jur, date: next.date, why: next.why } : null);
}

const JURIS = {
  federal: { lower: "House of Representatives", seatWord: "division", lowerSeats: 150, upper: "Senate", upperSeats: 76, upperElected: 40, upperUnit: "state", upperUnits: 8, note: "Half-Senate: 6 senators from each state and 2 from each territory; senators' terms overlap, so a majority of the whole Senate is 39." },
  nsw: { lower: "Legislative Assembly", seatWord: "electorate", lowerSeats: 93, upper: "Legislative Council", upperSeats: 42, upperElected: 21, upperUnit: "statewide", upperUnits: 1, note: "Half the Council (21) is elected statewide each election; the other 21 continue." },
  vic: { lower: "Legislative Assembly", seatWord: "district", lowerSeats: 88, upper: "Legislative Council", upperSeats: 40, upperElected: 40, upperUnit: "region", upperUnits: 8, note: "5 members from each of 8 regions; the whole Council is elected each time." },
  qld: { lower: "Legislative Assembly", seatWord: "electorate", lowerSeats: 93, upper: null, note: "Unicameral: no upper house." },
  wa: { lower: "Legislative Assembly", seatWord: "district", lowerSeats: 59, upper: "Legislative Council", upperSeats: 37, upperElected: 37, upperUnit: "statewide", upperUnits: 1, note: "Since 2025 the whole Council is elected statewide." },
  sa: { lower: "House of Assembly", seatWord: "district", lowerSeats: 47, upper: "Legislative Council", upperSeats: 22, upperElected: 11, upperUnit: "statewide", upperUnits: 1, note: "Half the Council (11) is elected statewide each election." },
  tas: { lower: "House of Assembly", seatWord: "division", lowerSeats: 35, multi: [5, 7], upper: "Legislative Council", upperSeats: 15, upperAtElection: false, note: "35 members, 7 from each of 5 divisions (Hare-Clark). The Council has its own periodic elections, not at state elections." },
  act: { lower: "Legislative Assembly", seatWord: "electorate", lowerSeats: 25, multi: [5, 5], upper: null, note: "Unicameral: 25 members, 5 from each of 5 electorates (Hare-Clark)." },
  nt: { lower: "Legislative Assembly", seatWord: "division", lowerSeats: 25, upper: null, note: "Unicameral: 25 single-member divisions." },
};
// Once per election, Sonnet reads the ABC's results page and confirms (or corrects) the rules above. Only numbers it can see on the page change.
const JUR_SYS = `You check an Australian election results page against the known rules for that parliament.
You get the rules (JSON) and the page text. Return ONLY JSON with any fields the PAGE clearly shows to be different, from: lowerSeats (number), upperElected (number), upperSeats (number), upperUnits (number), lower (house name), upper (house name or null).
Lower-house seats come from "N seats" / "N electorates" / "majority of M" statements; upper-house figures from statements like "40 members will be elected". Never guess; if nothing differs, return {}.`;
async function jurCheck(env, e, J) {
  const html = await getText(`https://www.abc.net.au/news/elections/${e.state}/${e.year}/results`, { headers: { Accept: "text/html" } });
  const text = pageText(html).slice(0, 6000); if (text.length < 200) return null;
  const out = await ai(env, JUR_SYS, `Rules: ${JSON.stringify(J)}\n\nPage (${ABC_STATES[e.state]} ${e.year}):\n${text}`, 300, "smart");
  const ok = {}; for (const k of ["lowerSeats", "upperElected", "upperSeats", "upperUnits"]) if (Number.isInteger(out[k]) && out[k] > 0 && out[k] < 300) ok[k] = out[k];
  for (const k of ["lower", "upper"]) if (typeof out[k] === "string" && out[k].length < 40) ok[k] = out[k]; else if (out[k] === null && k === "upper") ok.upper = null;
  return ok;
}

// The ABC's upper-house results page (e.g. /guide/lc-results), read exactly as the ABC draws it: won, likely and in-doubt seats per party and per region
const LC_CHAMBER = { federal: "Senate", fed: "Senate" }, LC_LOWER = { federal: "House of Representatives", fed: "House of Representatives", sa: "House of Assembly", tas: "House of Assembly" };
async function abcLC(e) {
  const base = `https://www.abc.net.au/news/elections/${e.state}/${e.year}`;
  const res = await getText(base + "/results", { headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-AU,en;q=0.9" } });
  const link = (/href="(\/news\/elections\/[^"]*\/(?:guide\/)?(?:lc-results|legislative-council[^"]*|senate[^"]*|upper-house[^"]*))"/.exec(res) || [])[1];
  if (!link) return null;
  const page = await getText("https://www.abc.net.au" + link, { headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-AU,en;q=0.9" } });
  let h = "";
  const m = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(page);
  if (m) { const find = o => { if (typeof o === "string") return o.includes("lcr-parties") ? o : null; if (o && typeof o === "object") for (const v of Object.values(o)) { const f = find(v); if (f) return f; } return null; }; try { h = find(JSON.parse(m[1])) || ""; } catch (err) { } }
  if (!h && page.includes("lcr-parties")) h = page;
  if (!h) return null;
  const txt = x => String(x || "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
  const sq = blk => { const out = []; for (const sp of blk.matchAll(/<span class="lcr-seats"(?: style="--pc:([^"]+)")?>([\s\S]*?)<\/span>/g)) for (const i of sp[2].matchAll(/<i(?: class="([^"]*)")?><\/i>/g)) out.push({ c: sp[1] || "", k: i[1] || "won" }); return out; };
  const parties = [], col = {};
  const pl = (/<ul class="lcr-parties">([\s\S]*?)<\/ul>/.exec(h) || [])[1] || "";
  for (const li of pl.split(/<li /).slice(1)) {
    const name = txt((/lcr-pname">([\s\S]*?)<\/span>/.exec(li) || [])[1]), c = (/--pc:([^";]+)/.exec(li) || [])[1] || "";
    if (!name) continue;
    const q = sq(li), firm = q.filter(x => x.k === "won").length, proj = q.filter(x => x.k === "likely").length;
    const badge = parseInt(txt((/lcr-badge">([\s\S]*?)<\/span>/.exec(li) || [])[1]), 10);
    parties.push({ name, col: c, firm, proj, seats: isFinite(badge) ? badge : firm + proj }); if (c) col[c.toUpperCase()] = name;
  }
  if (!parties.length) return null;
  const intro = txt((/<p class="lcr-intro">([\s\S]*?)<\/p>/.exec(h) || [])[1]);
  const st = [...(((/<p class="lcr-status">([\s\S]*?)<\/p>/.exec(h) || [])[1]) || "").matchAll(/<span>([\s\S]*?)<\/span>/g)].map(x => txt(x[1]));
  const regionList = [];
  for (const card of h.split('<div class="lcr-card">').slice(1)) {
    const a = /<h3>(?:<a href="([^"]+)"[^>]*>)?([\s\S]*?)(?:<\/a>)?<\/h3>/.exec(card); if (!a) continue;
    const row = (/<div class="lcr-sqrow">([\s\S]*?)<\/div>/.exec(card) || [])[1] || "";
    const q = sq(row);
    regionList.push({ name: txt(a[2]), url: a[1] || "", counted: parseFloat(txt((/lcr-counted">([\s\S]*?)<\/p>/.exec(card) || [])[1])) || null, declared: /declared/i.test(txt((/lcr-counted">([\s\S]*?)<\/p>/.exec(card) || [])[1])), seats: q.length, alloc: q.filter(x => x.k !== "open").map(x => ({ p: col[x.c.toUpperCase()] || "", col: x.c, firm: x.k === "won" ? 1 : 0 })) });
  }
  const seats = parseInt((/(\d+) (?:members|senators) will be elected/i.exec(intro) || [])[1], 10) || parties.reduce((n, p) => n + p.seats, 0);
  const maj = parseInt((/(\d+) seats are a majority/i.exec(intro) || [])[1], 10);
  return { src: "abc", intro, seats, total: maj ? (maj - 1) * 2 : seats, counted: parseFloat(st.find(x => /counted/i.test(x))) || null, updated: (st.find(x => /^updated/i.test(x)) || "").replace(/^updated\s*/i, ""), parties, regionList, regionWord: e.state === "federal" || e.state === "fed" ? "state" : "region", chamber: LC_CHAMBER[e.state] || "Legislative Council", lower: LC_LOWER[e.state] || "Legislative Assembly", source: "ABC's results", url: "https://www.abc.net.au" + link };
}

async function vecLC(year) {
  const regions = [];
  for (const r of VEC_REGIONS) {
    const url = `https://vec.vic.gov.au/results/${year}-results/region-election-page/region-summary-page/${r}-Region-results`;
    try {
      const t = pageText(await getText(url)), cut = t.indexOf("Indicative quota");
      if (cut < 0) continue;
      const body = t.slice(cut + 16, cut + 6000), rows = [];
      for (const m of body.matchAll(/(?:^|\s)([A-Z]{1,2}|Ungrouped)\s+(.+?)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d.]+)%\s+([\d.]+)(?=\s|$)/g)) rows.push({ name: lcParty(m[2]), pct: +m[6], q: +m[7] });
      const pctCounted = (/\(([\d.]+)% of total enrolled voters\)/.exec(t) || [])[1];
      if (rows.length) regions.push({ name: r.replace(/-/g, " "), url, counted: pctCounted ? +pctCounted : null, declared: !/elected candidates will display when/i.test(t), rows });
    } catch (e) { L("vec lc", r, e.message); }
  }
  if (!regions.length) return null;
  const tot = {};
  for (const reg of regions) {
    const by = {}; reg.rows.forEach(x => { by[x.name] = (by[x.name] || 0) + x.q; });
    const firm = Object.fromEntries(Object.entries(by).map(([k, q]) => [k, Math.floor(q)])); let left = 5 - Object.values(firm).reduce((a, b) => a + b, 0);
    const rem = Object.entries(by).map(([k, q]) => [k, q - Math.floor(q)]).sort((a, b) => b[1] - a[1]);
    for (const [k, q] of Object.entries(by)) { const p = tot[k] = tot[k] || { name: k, firm: 0, proj: 0, q: 0 }; p.firm += firm[k]; p.q += q; }
    const alloc = [];
    Object.entries(firm).sort((a, b) => b[1] - a[1]).forEach(([k, n]) => { for (let i = 0; i < n; i++) alloc.push({ p: k, firm: 1 }); });
    for (let i = 0; i < rem.length && left > 0; i++, left--) { tot[rem[i][0]].proj++; alloc.push({ p: rem[i][0], firm: 0 }); }
    reg.alloc = alloc.slice(0, 5);
  }
  const parties = Object.values(tot).filter(p => p.firm + p.proj > 0 || p.q >= 0.5).sort((a, b) => (b.firm + b.proj) - (a.firm + a.proj) || b.q - a.q).map(p => ({ ...p, q: Math.round(p.q * 100) / 100 }));
  return { seats: 40, total: 40, chamber: "Legislative Council", lower: "Legislative Assembly", regionWord: "region", source: "VEC's region results", regionList: regions.map(r => ({ seats: 5, name: r.name.replace(/ Region$/, ""), counted: r.counted, declared: r.declared, alloc: r.alloc, url: r.url })), regions: regions.length, counted: Math.round(regions.reduce((s, r) => s + (r.counted || 0), 0) / regions.length * 10) / 10, parties, at: Date.now(),
    url: `https://vec.vic.gov.au/results/${year}-results/region-election-page` };
}

async function electionLive(env, d, t) {
  let st = {}; try { st = JSON.parse(await env.KV.get("elections") || "{}"); } catch (e) { }
  // once a day: the fixed-term calendar plus whatever the ABC has pages for (federal, Tasmania, snap elections)
  if (st.day !== t.ymd) {
    st.day = t.ymd;
    try { st.found = await detectElections(env, t, [...ELECTIONS, ...fixedElections(t), ...(st.found || [])]); } catch (e) { L("election detect", e.message); }
  }
  const list = [...ELECTIONS, ...(st.found || []), ...fixedElections(t)].filter((e, i, a) => a.findIndex(x => x.state === e.state && x.year === e.year) === i);
  st.upcoming = list.filter(e => e.date && e.date >= t.ymd).sort((a, b) => a.date.localeCompare(b.date)).map(e => ({ state: e.state, year: e.year, date: e.date, name: e.name || ABC_STATES[e.state] }));
  const nightOf = e => e.date && t.ymd === e.date && t.h >= 18, now = Date.now();
  // the graphic stays up until the count is final (then it goes), with a 60-day backstop in case the ABC never marks it final
  let best = d.election && d.election.at && !d.election.final ? d.election : null;
  for (const e of list) {
    const k = e.state + e.year, s = st[k] = st[k] || {};
    if (e.date && t.ymd < e.date) continue;                         // before election day
    if (e.date && Date.parse(e.date.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3")) < now - 60 * 864e5) { if (best && best.state === e.state && best.year === e.year) best = null; continue; }   // backstop
    if (e.date && t.ymd === e.date && t.h < 18) continue;          // polls close at 6pm
    if (s.final) { if (best && best.state === e.state && best.year === e.year) best = null; continue; }   // count complete: the graphic comes down
    const live = nightOf(e) || (s.counted > 0 && now - (s.updatedAt || 0) < 3 * 864e5);
    const gap = live && (t.h >= 18 || t.h < 2) ? 50e3 : s.counted > 0 ? 9.5 * 60e3 : 6 * 3600e3;
    if (now - (s.at || 0) < gap) { if (d.election && d.election.state === e.state && d.election.year === e.year) best = d.election; continue; }
    s.at = now;
    try {
      const r = await abcElection(e);
      // Victoria's upper house, from the VEC (every 20 minutes while counting)
      // upper house: the ABC's own council/Senate results page (any state), VEC as Victoria's fallback; every 10 minutes while counting
      // the rules for this parliament (houses, seats, how the upper house is elected), checked once by Sonnet against the ABC's own page
      const J = JURIS[e.state] || {};
      if (!s.jur && !s.jurTried) { s.jurTried = now; try { s.jur = await jurCheck(env, e, J); } catch (err) { L("jur", err.message); } }
      r.jur = { ...J, ...(s.jur || {}) };
      if (J.upper && J.upperAtElection !== false && (now - (s.lcAt || 0) > 10 * 60e3 || !s.lc)) { let lc = null; try { lc = await abcLC(e); } catch (err) { L("lc abc", err.message); } if (!lc && e.state === "vic") { try { lc = await vecLC(e.year); } catch (err) { L("lc", err.message); } } if (lc) { s.lc = lc; } s.lcAt = now; }
      if (s.lc) r.lc = s.lc;
      s.counted = parseFloat(r.counted) || 0; s.updatedAt = Date.parse(r.updated) || now; if (r.final && !s.final) { s.final = true; s.finalAt = now; }
      delete s.ai; delete s.aiKey; delete s.aiAt;
      if (nightOf(e) || s.counted > 0) if (!best || (Date.parse(r.updated) || 0) >= (Date.parse(best.updated) || 0) || (best.state === r.state && best.year === r.year)) best = r;
    } catch (err) { L("election", e.state, e.year, err.message); }
  }
  await env.KV.put("elections", JSON.stringify(st));
  return best;
}

// ---------- Australian cricket: live scores from the RapidAPI cricket feed (Australia men and women only) ----------
// The free plan allows 50 calls a day, so the engine spaces its calls out: once a day for the men's fixtures, hourly while
// nothing is on, and every 10+ minutes (spread to fit what's left of the quota) while an Australian match is live.
const CRIC = "cricket-api-data-live-scores-stats-odds-predictions.p.rapidapi.com", AUS_MEN = 73448951;
const ausSide = tm => tm && tm.national !== false && /^Australia(\s+Women)?$/i.test(String(tm.name || "").trim()) ? (/women/i.test(tm.name) || tm.gender === "F" ? "Australia Women" : "Australia") : null;
async function cric(env, st, path) {
  const r = await fetch(`https://${CRIC}/msdata/v1/cricket${path}`, { headers: { "X-RapidAPI-Key": env.RAPIDAPI_KEY, "X-RapidAPI-Host": CRIC, Accept: "application/json" } });
  const rem = r.headers.get("x-ratelimit-requests-remaining"), reset = r.headers.get("x-ratelimit-requests-reset");
  if (rem != null) { st.rem = +rem; st.resetAt = Date.now() + (+reset || 86400) * 1000; }
  st.calls = (st.calls || 0) + 1;
  if (!r.ok) throw new Error("cricket " + r.status + " " + (await r.text()).slice(0, 100));
  return r.json();
}
function cricScore(sc) { const inn = Object.values((sc && sc.innings) || {}); return inn.length ? inn.map(i => `${i.wickets != null && i.wickets < 10 ? i.wickets + "/" : ""}${i.score}`).join(" & ") + (inn[inn.length - 1].overs != null && inn[inn.length - 1].wickets < 10 ? ` (${inn[inn.length - 1].overs} ov)` : "") : (sc && sc.display ? String(sc.display) : ""); } // no innings yet: "yet to bat"
// the teams followed, by the feed's team ids (the women's national side is matched by name on the live board)
const CRIC_TEAMS = [
  { key: "Australia", id: 73448951, match: r => r.team === "Australia" },
  { key: "SixersW", id: 43793382, match: r => r.team === "Sydney Sixers" && /WBBL/i.test(r.comp || "") },
  { key: "Sixers", id: 80946943, match: r => r.team === "Sydney Sixers" && !/WBBL/i.test(r.comp || "") },
  { key: "NSW", id: 27198562, match: r => r.team === "NSW Blues" },
  { key: "Australia Women", id: 0, match: r => r.team === "Australia Women" },
];
function cricRow(e, home) {
  const h = e.homeTeam || {}, a = e.awayTeam || {}, opp = home ? a : h;
  const us = home ? e.homeScore : e.awayScore, them = home ? e.awayScore : e.homeScore, code = (x) => x.nameCode || x.shortName || x.name;
  const fmt = e.matchFormat || (e.tournament && e.tournament.name) || "", st = e.status || {}, type = st.type || e.statusType;
  if (type === "inprogress") {
  const inn = Object.values((us && us.innings) || {});
  const last = inn[inn.length - 1] || {};
  const overs = (last.overs || []).slice(-4).map(o => `${o.over || o.number}: ${o.runs || 0}/${o.wickets || 0}`).join(" · ");
  return { status: "LIVE", line: `${code(home ? h : a)} ${cricScore(us) || "yet to bat"} v ${code(opp)} ${cricScore(them) || "yet to bat"}`, when: "Now", note: [fmt, st.description, overs].filter(Boolean).join(" · "), overs, eventId: e.id || e.eventId, at: Date.now() };
}
  if (type === "finished") { const w = e.winnerCode, won = (w === 1 && home) || (w === 2 && !home); return { status: w === 3 || w === 0 || !w ? "D" : won ? "W" : "L", line: e.resultText || `${code(h)} ${cricScore(e.homeScore)} v ${code(a)} ${cricScore(e.awayScore)}`, when: short(syd(new Date((e.startTimestamp || Date.now() / 1000) * 1000))) + (e.venue && e.venue.name ? " · " + e.venue.name : ""), note: fmt, eventId: e.id, at: Date.now(), until: Date.now() + 7 * 864e5 }; }
  if (e.startTimestamp) return { status: "NEXT", line: `v ${opp.name}${fmt ? " · " + fmt : ""}`, when: `${short(syd(new Date(e.startTimestamp * 1000)))}, ${clock(new Date(e.startTimestamp * 1000))}${e.venue && e.venue.name ? " · " + e.venue.name : ""}`, note: "", eventId: e.id, start: e.startTimestamp * 1000, at: Date.now() };
  return null;
}
const isTeam = (e, T) => T.id ? [e.homeTeam, e.awayTeam].findIndex(x => x && +x.id === T.id) : [e.homeTeam, e.awayTeam].findIndex(x => ausSide(x) === T.key);
async function ausCricket(env, fresh = false) {
  if (!env.RAPIDAPI_KEY) return {};
  let st = {}; try { st = JSON.parse(await env.KV.get("cric") || "{}"); } catch (e) { }
  if (fresh) st.day = "";
  st.rows = st.rows || {}; st.next = st.next || {};
  const now = Date.now(), t = syd(), MIN = 60e3, before = JSON.stringify(st);
  if (st.resetAt && now > st.resetAt) { st.rem = 50; st.resetAt = 0; }
  try {
    // once a day: each team's previous and next match
    if (st.day !== t.ymd && (st.rem ?? 50) > 10) {
      st.day = t.ymd; st.calls = 0;
      for (const T of CRIC_TEAMS.filter(x => x.id)) {
        try {
          const n = await cric(env, st, `/team/${T.id}/near-events`), cur = st.rows[T.key];
          const prevE = n.previousEvent, nextE = n.nextEvent;
          const pr = prevE && cricRow(prevE, isTeam(prevE, T) === 0), nx = nextE && cricRow(nextE, isTeam(nextE, T) === 0);
          if (!(cur && cur.status === "LIVE")) {
            const recent = pr && pr.status !== "NEXT" && now - (prevE.startTimestamp * 1000) < 7 * 864e5;
            st.rows[T.key] = recent && !(nx && nx.start && nx.start - now < 864e5) ? pr : nx || pr || cur;
          }
          st.next[T.key] = nextE && nextE.startTimestamp ? { start: nextE.startTimestamp * 1000, end: (nextE.endTimestamp || 0) * 1000 } : null;
        } catch (e) { L("cricket team", T.key, e.message); }
      }
    }
    const live = Object.values(st.rows).some(r => r && r.status === "LIVE");
    const win = Object.values(st.next).filter(Boolean).find(w => now > w.start - 5 * MIN && now < Math.max(w.end || 0, w.start + 9 * 3600e3));
    const hot = live || !!win, left = (st.rem ?? 50) - 4;
    const endBy = Math.max(win ? (win.end > win.start ? win.end : win.start + 8 * 3600e3) : 0, now + 60 * MIN); // spread the day's calls over the match's scheduled length
    const gap = hot ? Math.max(10 * MIN, left > 0 ? (endBy - now) / left : 1e12) : (t.h >= 9 && t.h <= 22 && left > 8 ? 60 * MIN : 1e12);
    if (now - (st.lastPoll || 0) >= gap - 30e3 && left > 0) {
      st.lastPoll = now;
      const seen = new Set();
      // a match of ours that has started: look it up directly (the feed's "live now" list can leave matches off)
      const due = Object.entries(st.rows).filter(([k, r]) => r && r.eventId && ((r.status === "NEXT" && r.start && now >= r.start - 5 * MIN) || r.status === "LIVE"));
      if (due.length) {
        for (const [key, r] of due) {
          try { const d = await cric(env, st, `/event/${r.eventId}`), e = d.event || d, T = CRIC_TEAMS.find(x => x.key === key); const nr = cricRow(e, isTeam(e, T) === 0); if (nr) { st.rows[key] = nr; if (nr.status === "LIVE") seen.add(key); } } catch (e) { L("cricket event", key, e.message); }
        }
        Object.keys(st.rows).forEach(k => seen.add(k)); // results already handled above
      } else {
        const board = await cric(env, st, "/extend/api/events/live");
        for (const e of board.results || []) for (const T of CRIC_TEAMS) {
          const k = isTeam(e, T); if (k < 0) continue;
          const r = cricRow(e, k === 0); if (r) { st.rows[T.key] = r; seen.add(T.key); }
        }
      }
      // a match that was live and has dropped off the board has finished: fetch its result once
      for (const [key, r] of Object.entries(st.rows)) if (r && r.status === "LIVE" && !seen.has(key) && r.eventId && (st.rem ?? 50) > 3) {
        try { const d = await cric(env, st, `/event/${r.eventId}`), e = d.event || d, T = CRIC_TEAMS.find(x => x.key === key); const fin = cricRow({ ...e, status: e.status || { type: "finished" } }, isTeam(e, T) === 0); if (fin) st.rows[key] = fin; } catch (e) { L("cricket result", e.message); }
      }
    }
  } catch (e) { L("cricket", e.message); }
  for (const [key, r] of Object.entries(st.rows)) if (!r || (r.until && r.until < now) || (r.status === "NEXT" && r.start && r.start + 12 * 3600e3 < now)) delete st.rows[key];
  if (JSON.stringify(st) !== before) await env.KV.put("cric", JSON.stringify(st));
  if (st.calls) L("cricket calls today", st.calls, "quota left", st.rem);
  return st.rows;
}
async function scoresSection(prev, results, env) {
  const out = JSON.parse(JSON.stringify(prev.scores));
  for (const x of EXTRA_ROWS) { const c = out.find(c => c.code === x.code); if (c && !c.rows.some(r => r.team === x.row.team)) c.rows.push({ ...x.row }); }
  for (const c of out) for (let i = 0; i < c.rows.length; i++) {
    const r = c.rows[i];
    try {
      if (r.team === "Sydney Blue Sox") { const bs = await blueSox(); if (bs) c.rows[i] = { ...await mlbRow(r, bs.id, bs.sport), logo: `https://www.mlbstatic.com/team-logos/${bs.id}.svg` }; }
      else if (r.team === "Philadelphia Phillies") c.rows[i] = await mlbRow(r, 143);
      else if (r.team === "Seattle Mariners") c.rows[i] = await mlbRow(r, 136);
      else if (r.team === "Sydney Swans") c.rows[i] = await swansRow(r);
      const hit = (results || []).find(x => x.team === r.team && (x.team !== "Sydney Sixers" || !x.comp || String(x.comp).toUpperCase() === String(r.comp).toUpperCase()));
      if (hit) c.rows[i] = { ...c.rows[i], status: hit.status, line: hit.line, when: short(syd(new Date(hit.when || Date.now()))), note: "", url: hit.url, until: "" };
    } catch (e) { L("score", r.team, e.message); }
  }
  if (env) { const cr = await ausCricket(env); for (const c of out) for (let i = 0; i < c.rows.length; i++) { const T = CRIC_TEAMS.find(x => x.match(c.rows[i])), r = T && cr[T.key]; if (r) { const { eventId, at, start, until, ...show } = r; c.rows[i] = { ...c.rows[i], ...show, url: c.rows[i].url, ...(T.key === "Australia" ? { comp: "Men's internationals" } : {}) } } } }
  // nothing on for your teams (all off-season): show the finals of the major leagues instead
  const active = out.some(c => c.rows.some(r => !r.finals && /^(W|L|D|NEXT|LIVE)$/.test(r.status)));
  const rest = out.filter(c => c.code !== "Finals");
  if (!active) { const f = await finalsRows(syd()); if (f.length) return [{ code: "Finals", icon: "cricket", rows: f }, ...rest]; }
  return rest;
}

// ---------- dated lists: drop what's passed, regroup by week ----------
function itemDate(it, t) {
  const mi = MO.indexOf(String(it.mon || "").slice(0, 3)); const day = parseInt(String(it.day || "").split(/[–-]/).pop(), 10);
  if (mi < 0 || !day) return null; let y = t.y; if (mi < t.m - 1 - 6) y++; return Date.UTC(y, mi, day) / 864e5;
}
function regroup(weeks, t) {
  const items = (weeks || []).flatMap(w => w.items || []).map(it => ({ it, o: itemDate(it, t) })).filter(x => x.o == null || x.o >= t.ord).sort((a, b) => (a.o ?? 1e9) - (b.o ?? 1e9));
  const groups = new Map(), wkStart = o => o - ((new Date(o * 864e5).getUTCDay() + 6) % 7), thisWk = wkStart(t.ord);
  for (const { it, o } of items) {
    const ws = o == null ? thisWk : wkStart(o); const d = new Date(ws * 864e5);
    const lab = ws === thisWk ? "This week" : ws === thisWk + 7 ? "Next week" : ws <= thisWk + 28 ? `Week of ${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MO[d.getUTCMonth()]}` : `Later in ${MOL[new Date((o ?? ws) * 864e5).getUTCMonth()]}`;
    if (!groups.has(lab)) groups.set(lab, []); groups.get(lab).push(it);
  }
  return [...groups].map(([week, items]) => ({ week, items }));
}
async function songkick(prev, t) {
  const evs = [];
  for (let p = 1; p <= 6; p++) {
    try {
      const html = await getText(`https://www.songkick.com/metro-areas/26794-australia-sydney?page=${p}`);
      for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
        let j; try { j = JSON.parse(m[1]); } catch (e) { continue; }
        for (const e of [].concat(j)) {
          if (!e || !/Event/.test(e["@type"] || "") || !e.startDate) continue;
          const dt = new Date(e.startDate.length <= 10 ? e.startDate + "T12:00:00+11:00" : e.startDate), s = syd(dt);
          if (s.ord < t.ord || s.ord > t.ord + 61) continue;
          const perf = [].concat(e.performer || []).map(x => x && x.name).filter(Boolean);
          evs.push({ kind: /festival/i.test(e.name + " " + (e["@type"] || "")) ? "Festival" : "Concert", dow: WD[s.dow], day: String(s.d), mon: MO[s.m - 1], title: perf.length ? perf.slice(0, 3).join(", ") : String(e.name).replace(/ @ .*$/, ""), name: String(e.name || "").slice(0, 160), venue: e.location && e.location.name || "", url: String(e.url || "").split("?")[0], performers: perf });
        }
      }
    } catch (e) { L("songkick", p, e.message); break; }
  }
  return evs;
}

// Sydney venue calendars: free public listings filtered by his artists
const VENUE_FEEDS = [
  ["Enmore Theatre", "https://www.enmoretheatre.com.au/events"],
  ["Metro Theatre", "https://www.metrotheatre.com.au/events"],
  ["Factory Theatre", "https://www.factorytheatre.com.au/whats-on"]
];
async function venueGigs(artists, t) {
  if (!artists.length) return [];
  const re = new RegExp("\\b(" + artists.map(a => a.replace(/[.*+?^\${}()|[\\]\\]/g, "\\$&")).join("|") + ")\\b", "i");
  const out = [];
  for (const [venue, url] of VENUE_FEEDS) {
    try {
      const html = await getText(url, { headers: { Accept: "text/html" } });
      const links = pageLinks(html, url).filter(x => re.test(x.title)).slice(0, 8);
      for (const ev of links) {
        const o = t.ord + 7; // approximate; real date parsed later if available
        out.push({ dow: WD[new Date(o * 864e5).getUTCDay()], day: String(new Date(o * 864e5).getUTCDate()), mon: MO[new Date(o * 864e5).getUTCMonth()], title: ev.title, venue, url: ev.link, kind: "Concert", why: "From " + venue + " calendar", fy: 1 });
      }
    } catch (e) { L("venue", venue, e.message); }
  }
  return out;
}
// setlist.fm: what the artist played on their latest tour (free API, needs a key in SETLIST_KEY)
async function setlistFor(artist, env) {
  const key = env.SETLIST_KEY; if (!key) return null;
  try {
    const search = await getJSON("https://api.setlist.fm/rest/1.0/search/artists?artistName=" + encodeURIComponent(artist) + "&sort=relevance", { headers: { "x-api-key": key, Accept: "application/json" } });
    const mbid = search.artist && search.artist[0] && search.artist[0].mbid; if (!mbid) return null;
    const sets = await getJSON("https://api.setlist.fm/rest/1.0/artist/" + mbid + "/setlists", { headers: { "x-api-key": key, Accept: "application/json" } });
    const latest = sets.setlist && sets.setlist[0]; if (!latest) return null;
    const songs = (latest.sets && latest.sets.set || []).flatMap(s => (s.song || []).map(x => x.name)).slice(0, 12);
    return { venue: latest.venue && latest.venue.name, date: latest.eventDate, songs };
  } catch (e) { return null; }
}

// What's on this weekend: free listings from City of Sydney and Inner West Council, filtered to nearby suburbs
const WEEKEND_SUBURBS = /marrickville|newtown|enmore|dulwich hill|stanmore|petersham|leichhardt|balmain|camperdown|erskineville|st peters|sydenham|tempe/i;
async function weekendEvents(t) {
  const out = [];
  const sources = [
    ["City of Sydney", "https://whatson.cityofsydney.nsw.gov.au/"],
    ["Inner West", "https://www.innerwest.nsw.gov.au/whats-on"]
  ];
  for (const [src, url] of sources) {
    try {
      const html = await getText(url, { headers: { Accept: "text/html" } });
      const links = pageLinks(html, url).filter(x => WEEKEND_SUBURBS.test(x.title + " " + (x.summary || ""))).slice(0, 12);
      for (const ev of links) {
        out.push({ title: ev.title.slice(0, 100), venue: src, url: ev.link, why: "This weekend · " + src, kind: "Event" });
      }
    } catch (e) { L("weekend", src, e.message); }
  }
  return out.slice(0, 16);
}

async function weekendJob(env) {
  const t = syd();
  const items = await weekendEvents(t);
  if (items.length) await env.KV.put("weekend", JSON.stringify({ at: Date.now(), items }));
  L("weekend", items.length, "events");
}
async function showsSection(env, prev, t) {
  const fy = prev.showsForYou || { items: [], later: [] };
  let artists = []; try { artists = JSON.parse(await env.KV.get("artists") || "[]"); } catch (e) { }
  const evs = await songkick(prev, t);
  let weeks = prev.shows;
  const fresh = await comedyGigs(t);
  if (evs.length >= 10) {
    const comedy = [...fresh, ...(prev.shows || []).flatMap(w => w.items || []).filter(i => i.kind === "Comedy")];
    const seen = new Set(), list = [...evs.map(({ performers, ...x }) => x), ...comedy].filter(x => { const k = x.url || x.title + x.day; return !seen.has(k) && seen.add(k); });
    weeks = [{ week: "x", items: list }];
  }
  const shows = regroup(weeks, t);
  const re = artists.length ? new RegExp("\\b(" + artists.map(a => a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")\\b", "i") : null;
  const keep = (fy.items || []).filter(i => { const o = itemDate(i, t); return o == null || o >= t.ord; });
  const have = new Set(keep.map(i => i.url));
  const add = re ? evs.filter(e => !have.has(e.url) && e.performers.some(p => re.test(p))).map(({ performers, ...e }) => ({ ...e, why: `${performers.find(p => re.test(p))}, one of your artists` })) : [];
  // venue calendars: free listings filtered by his artists
  const venueAdds = await venueGigs(artists, t);
  const vHave = new Set([...have, ...add.map(i => i.url)]);
  const addV = venueAdds.filter(v => !vHave.has(v.url));
  // setlist lookups for artists appearing soon
  const setlists = {};
  for (const a of artists.slice(0, 6)) { const s = await setlistFor(a, env); if (s) setlists[a.toLowerCase()] = s; }
  if (Object.keys(setlists).length) await env.KV.put("setlists", JSON.stringify({ at: Date.now(), lists: setlists }));
  // comedy nights: flag any of his comedians by name in the listing
  const cHave = new Set([...have, ...add.map(i => i.url)]);
  const addC = re ? [...fresh, ...(prev.shows || []).flatMap(w => w.items || []).filter(i => i.kind === "Comedy")].filter(i => i.url && !cHave.has(i.url) && re.test(`${i.title} ${i.with || ""} ${i.act || ""}`) && cHave.add(i.url)).map(i => ({ ...i, why: `${(re.exec(`${i.title} ${i.with || ""} ${i.act || ""}`) || [])[1]}, one of your comedians` })) : [];
  // ticket alert: one of his artists or comedians has a new Sydney show listed -> push once
  try { const seenA = new Set(JSON.parse(await env.KV.get("tix:announced") || "[]")); const fresh2 = [...add, ...addC].filter(i => i.url && !seenA.has(i.url)).slice(0, 3);
    for (const i of fresh2) { seenA.add(i.url); await pushAll(env, { title: `Sydney show: ${String(i.why || "").split(",")[0] || i.title}`, body: `${i.title}${i.venue ? " · " + i.venue : ""} · ${[i.dow, i.day, i.mon].filter(Boolean).join(" ")}. Tickets: tap to open.`, url: i.url, tag: "tix-" + i.url.slice(-40) }, { topic: "tickets", ttl: 86400 }).catch(() => { }); }
    if (fresh2.length) await env.KV.put("tix:announced", JSON.stringify([...seenA].slice(-400))); } catch (e) { }
  const items = [...keep, ...add, ...addC, ...addV].map(i => ({ i, o: itemDate(i, t) ?? 1e9 })).sort((a, b) => a.o - b.o).map(x => x.i).slice(0, 20);
  const raw = new Map(evs.map(e => [e.url, e]));
  await tidyShows(env, [...shows.flatMap(w => w.items), ...items], raw);
  const weekend = await weekendEvents(t);
  if (weekend.length) await env.KV.put("weekend", JSON.stringify({ at: Date.now(), items: weekend }));
  return { shows, showsForYou: { ...fy, items } };
}
// The AI checks each listing for the real act and show names instead of copying the source's title.
// Results are kept in KV by link, so only new listings go to the AI on each build.
async function tidyShows(env, list, raw) {
  let cache = {}; try { cache = JSON.parse(await env.KV.get("shownames") || "{}"); } catch (e) { }
  const todo = [...new Map(list.filter(i => i.url && !cache[i.url]).map(i => [i.url, i])).values()];
  for (let k = 0; k < todo.length && k < 240; k += 30) {
    const batch = todo.slice(k, k + 30).map((i, n) => { const r = raw.get(i.url) || {}; return { id: n, kind: i.kind, listed_as: clip(i.raw || i.title, 220), event_name: r.name || "", performers: (r.performers || []).slice(0, 6), venue: i.venue, link: i.url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 120), lineup: i.lineup || "" }; });
    try {
      const j = await ai(env, `You clean up gig and show listings for a Sydney what's-on list. For each listing work out the real names from ALL the clues given (listed_as, event_name, performers, link slug) instead of copying listed_as.
Rules:
- "act": the headlining performer's proper name, correctly spelled and capitalised as the artist styles it (e.g. "Saint Etienne", "DMA'S", "Peach PRC"). One act only: the first-billed performer is the headliner and the rest are support, unless the event name itself bills them together (e.g. "A & B", "A and B"), then use "A + B". Fix SHOUTING or broken capitals ("OSHER GÜNSBERG" -> "Osher Günsberg") but keep deliberate stylings (lowercase or all-caps band names such as "VTSS"). Merge duplicates and aliases ("St. Etienne, Saint Etienne" -> "Saint Etienne"). Drop country tags like "(AUS)", venue names, dates, prices, "ft.", "tickets", "sold out" and marketing text.
- "show": the show, tour, festival or club-night name ONLY if the clues actually give one (e.g. "Defected Sydney 2026", "Lost Paradise 2026", "Story Club"). Otherwise "". Never invent a tour name.
- "support": up to 3 other billed acts (supports or guests), proper names, else [].
- A named night with several performers ("Story Club ft. A + B + more") is an event: "show" is the night's name, "act" is "".
- For festivals and named events/club nights, "show" is the event name and "act" is the top-billed name(s), or "" if none.
- For comedy, "act" is the comedian (or "" for a multi-comic night) and "show" is the show's title if there is one.
- "event": true when it is a festival, club night or multi-act event whose name matters more than any one act, else false.
Use only names present in the clues. Return {"items":[{"id":0,"act":"","show":"","support":[],"event":false}]} with every id.`, JSON.stringify(batch), 2500, "smart");
      for (const x of j.items || []) { const i = todo[k + x.id]; if (!i || (!x.act && !x.show)) continue; cache[i.url] = { act: clip(String(x.act || ""), 80), show: clip(String(x.show || ""), 80), support: (x.support || []).map(s => clip(String(s), 40)).filter(Boolean).slice(0, 3), event: !!x.event }; }
    } catch (e) { L("show names", e.message); break; }
  }
  const live = new Set(list.map(i => i.url)); for (const u of Object.keys(cache)) if (!live.has(u)) delete cache[u];
  await env.KV.put("shownames", JSON.stringify(cache));
  let n = 0;
  for (const i of list) {
    const c = cache[i.url]; if (!c) continue;
    if (!i.raw) i.raw = i.title;
    const ev = c.show && (c.event || !c.act), billed = ev ? [c.act, ...c.support] : c.support;
    i.title = ev ? c.show : c.show ? `${c.act} — ${c.show}` : c.act || i.title;
    i.with = billed.filter(s => s && !i.title.toLowerCase().includes(s.toLowerCase())).join(", ");
    n++;
  }
  L("show names checked", n, "of", list.length, "(new", todo.length + ")");
}

// ---------- fuel, steam, word, fact ----------
async function fuelSection(prev, loc) {
  const dl = 0.03, dn = 0.036;
  const j = await getJSON(`https://petrolspy.com.au/webservice-1/station/box?neLat=${(loc.lat + dl).toFixed(4)}&neLng=${(loc.lon + dn).toFixed(4)}&swLat=${(loc.lat - dl).toFixed(4)}&swLng=${(loc.lon - dn).toFixed(4)}`, { headers: { Accept: "application/json", Referer: "https://petrolspy.com.au/" } });
  const types = prev.fuel.types || ["U91", "E10", "U95", "U98", "PDSL"];
  const st = ((j.message && j.message.list) || []).map(s => {
    const p = {}; const pr = Array.isArray(s.prices) ? s.prices : Object.entries(s.prices || {}).map(([k, v]) => ({ type: v.type || k, ...v }));
    pr.forEach(x => { if (x && typeof x.amount === "number" && x.relevant !== false) { const k = x.type === "PremDSL" ? "PDSL" : x.type; if (types.includes(k)) p[k] = x.amount; } });
    return { name: s.name, address: [s.address, s.suburb].filter(Boolean).join(", "), km: +km(loc.lat, loc.lon, s.location.y, s.location.x).toFixed(1), p };
  }).filter(s => Object.keys(s.p).length).sort((a, b) => a.km - b.km).slice(0, 7);
  if (!st.length) throw new Error("no stations");
  return { ...prev.fuel, stations: st, updated: `Prices as of ${clock(new Date())}` };
}
// Game Deals: Steam's own specials, plus Epic, EA, Ubisoft, GOG, Humble and more from IsThereAnyDeal's official API once an ITAD_KEY secret is set
async function itadDeals(env) {
  if (!env.ITAD_KEY) return [];
  const r = await fetch(`https://api.isthereanydeal.com/deals/v2?key=${encodeURIComponent(env.ITAD_KEY)}&country=AU&limit=60&sort=-cut&mature=false`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error("itad " + r.status);
  const j = await r.json(), money = a => a && a.amount != null ? "$" + (+a.amount).toFixed(2) : "";
  return (j.list || []).filter(x => x && x.deal && x.deal.cut > 0 && x.type !== "dlc").map(x => ({ name: x.title, pct: x.deal.cut, now: money(x.deal.price), was: money(x.deal.regular), shop: x.deal.shop && x.deal.shop.name || "",
    until: x.deal.expiry ? "Ends " + short(syd(new Date(x.deal.expiry))) : "", url: /^https:/.test(x.deal.url || "") ? x.deal.url : `https://isthereanydeal.com/game/${x.slug}/info/` }));
}
async function steamSection(prev, env) {
  const j = await getJSON("https://store.steampowered.com/api/featuredcategories?cc=au&l=english");
  const seen = new Set(), items = [], take = l => (l || []).forEach(i => { if (i && i.discounted && i.discount_percent > 0 && !seen.has(i.id)) { seen.add(i.id); items.push(i); } });
  take(j.specials && j.specials.items); if (items.length < 8) take(j.top_sellers && j.top_sellers.items);
  const money = c => "$" + (c / 100).toFixed(2);
  const deals = items.sort((a, b) => b.discount_percent - a.discount_percent).slice(0, 10).map(i => ({ name: i.name, pct: i.discount_percent, now: money(i.final_price), was: money(i.original_price),
    until: i.discount_expiration ? "Ends " + short(syd(new Date(i.discount_expiration * 1000))) : "", url: `https://store.steampowered.com/${i.type === 1 ? "sub" : "app"}/${i.id}/` }));
  let more = []; try { more = await itadDeals(env || {}); } catch (e) { L("itad", e.message); }
  // mix the stores: best discounts first, at most 3 from any one store, Steam's own list as the base
  const have = new Set(deals.map(x => x.name.toLowerCase())), per = {};
  const mixed = [...deals.map(x => ({ ...x, shop: "Steam" })), ...more.filter(x => !have.has(String(x.name).toLowerCase()))].sort((a, b) => b.pct - a.pct).filter(x => (per[x.shop] = (per[x.shop] || 0) + 1) <= 3).slice(0, 12);
  const out = more.length ? mixed : deals.map(x => ({ ...x, shop: "Steam" }));
  return out.length ? { ...prev.steam, deals: out } : prev.steam;
}
async function wordSection(prev) {
  const xml = await getText("https://www.merriam-webster.com/wotd/feed/rss2");
  const it = rss(xml, "Merriam-Webster")[0]; if (!it) throw new Error("no word");
  const block = (xml.match(/<item[\s>][\s\S]*?<\/item>/) || [""])[0];
  const body = ent((/<description>([\s\S]*?)<\/description>/.exec(block) || [])[1] || "");
  const pos = (/\b(noun|verb|adjective|adverb|preposition|conjunction|interjection|pronoun)\b/i.exec(body) || [])[1] || "";
  const say = (/\\([^\\]{1,40})\\/.exec(body) || [])[1] || "";
  const meaning = clip((/(?:means|is)\s+"?([^".]{8,220})/i.exec(body) || [])[1] || body.split(/(?<=\.)\s/)[1] || body, 200);
  const origin = clip((/Did You Know\?\s*([\s\S]{20,400}?\.)(?:\s|$)/i.exec(body) || [])[1] || "", 260);
  const w = it.title.replace(/^Word of the Day:\s*/i, "").trim();
  if (prev.word && prev.word.word === w) return prev.word;
  return { word: w, say: say ? `\\${say}\\` : "", pos: pos.toLowerCase(), meaning: meaning.replace(/^./, c => c.toUpperCase()).replace(/[^.]$/, "$&."), origin, url: it.link, source: "Merriam-Webster" };
}
// ---------- Poem of the day: public-domain poems (published before 1929) by the poets Rhys likes ----------
// Rotates poet by day; PoetryDB for most, Wikisource collections for Frost and Eliot (pre-1929 books only).
const POETS = [
  { poet: "Walt Whitman", pdb: "Walt Whitman" },
  { poet: "Robert Frost", ws: [["A_Boy%27s_Will", 1913], ["North_of_Boston", 1914], ["Mountain_Interval", 1916]] },
  { poet: "Ralph Waldo Emerson", pdb: "Ralph Waldo Emerson", ws: [["Poems_(Emerson,_1847)", 1847]] },
  { poet: "T. S. Eliot", ws: [["Prufrock_and_Other_Observations", 1917], ["Poems_(Eliot,_1920)", 1920]] },
  { poet: "Alexander Pope", pdb: "Alexander Pope" },
  { poet: "Jack London", fixed: { title: "Credo", year: 1916, url: "https://en.wikisource.org/wiki/Author:Jack_London", lines: ["I would rather be ashes than dust!", "I would rather that my spark should burn out in a brilliant blaze", "than it should be stifled by dry-rot.", "I would rather be a superb meteor, every atom of me in magnificent glow,", "than a sleepy and permanent planet.", "The function of man is to live, not to exist.", "I shall not waste my days in trying to prolong them.", "I shall use my time."] } },
  { poet: "Henry Wadsworth Longfellow", pdb: "Henry Wadsworth Longfellow" },
  { poet: "Henry David Thoreau", pdb: "Henry David Thoreau" },
  { poet: "Edgar Allan Poe", pdb: "Edgar Allan Poe" },
];
const WSAPI = "https://en.wikisource.org/w/api.php?action=parse&prop=text&format=json&formatversion=2&redirects=1&page=", WSUA = { "User-Agent": "DailyDigest/2.0 (personal non-commercial reader; one request a day)", "Api-User-Agent": "DailyDigest/2.0 (personal non-commercial reader)" };
async function wsGet(page) { for (let i = 0; i < 3; i++) { const r = await fetch(WSAPI + page, { headers: WSUA }); const tx = await r.text(); if (r.ok && tx.startsWith("{")) return JSON.parse(tx); await sleep(4000 * (i + 1)); } throw new Error("wikisource busy"); }
function poemLines(html) {
  const blocks = [...html.matchAll(/<div class="poem">([\s\S]*?)<\/div>/g)].map(m => m[1]);
  const out = [];
  for (const b of blocks) {
    for (const para of b.split(/<\/p>/)) {
      const ls = para.split(/<br\s*\/?>/).map(x => x.replace(/<span[^>]*pagenum[^>]*>[\s\S]*?<\/span>/g, "").replace(/<[^>]+>/g, "").replace(/&#160;|&nbsp;/g, " ").replace(/&#32;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&#039;/g, "'").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/\s+$/g, "").replace(/^\n+/, ""));
      for (const l of ls) out.push(l.trim() ? l.replace(/^\s+/, m => m.length > 2 ? "  " : "") : "");
    }
    out.push("");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().split("\n");
}
// Sonnet suggests a poet in the same spirit as the foundation list, chosen only from PoetryDB's public-domain authors
async function aiPoet(env, day) {
  if (!orKey(env)) return null;
  let authors = []; try { authors = ((await getJSON("https://poetrydb.org/author")).authors || []).filter(a => typeof a === "string"); } catch (e) { return null; }
  if (authors.length < 10) return null;
  let recent = []; try { recent = JSON.parse(await env.KV.get("poets:recent") || "[]"); } catch (e) { }
  const j = await ai(env, `You pick today's poet for a "Poem of the Day" tile. The reader's favourite poets are: ${POETS.map(p => p.poet).join(", ")}. Choose ONE poet from the list given whose work a reader of those poets would enjoy (American transcendentalists, Romantics, Victorians, early moderns and similar). Don't pick any of the favourites themselves or any recently used poet. Return {"poet":"<exact name from the list>","why":"<8 words>"}.`,
    `Available poets: ${authors.join("; ")}\nRecently used: ${recent.join("; ") || "none"}`, 200, "smart");
  const name = j && authors.find(a => a === j.poet);
  if (!name) return null;
  await env.KV.put("poets:recent", JSON.stringify([name, ...recent.filter(x => x !== name)].slice(0, 30)));
  return { poet: name, pdb: name, why: String(j.why || "").slice(0, 80) };
}
async function poemSection(prev, t, env) {
  const day = t.ord;
  if (prev.poem && prev.poem.day === day) return prev.poem;
  let P = POETS[day % POETS.length]; const h = n => (day * 2654435761 >>> 0) % n;
  // two days in three, a similar poet chosen by Sonnet; the third day, one of the favourites
  if (env && day % 3 !== 0) { try { const a = await aiPoet(env, day); if (a) P = a; } catch (e) { L("ai poet", e.message); } }
  const ok = lines => lines.length >= 4 && lines.length <= 90;
  if (P.fixed) return { ...P.fixed, poet: P.poet, day };
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      if (P.ws && (!P.pdb || attempt % 2 === 0 || day % 2)) {
        const [coll, year] = P.ws[(h(97) + attempt) % P.ws.length];
        const idx = await wsGet(coll);
        const links = [...new Set([...String(idx.parse && idx.parse.text || "").matchAll(new RegExp(`href="/wiki/(${coll.replace(/[()]/g, "\\$&")}/[^"#]+)"`, "g"))].map(m => m[1]))];
        if (!links.length) continue;
        const page = links[(h(links.length) + attempt * 7) % links.length];
        const pj = await wsGet(page);
        const lines = poemLines(String(pj.parse && pj.parse.text || ""));
        if (!ok(lines)) continue;
        return { title: decodeURIComponent(page.split("/").pop()).replace(/_/g, " "), poet: P.poet, year, lines, url: "https://en.wikisource.org/wiki/" + page, day };
      }
      const titles = await (await fetch(`https://poetrydb.org/author/${encodeURIComponent(P.pdb)}/title`)).json();
      if (!Array.isArray(titles) || !titles.length) continue;
      const pool = titles.filter(x => !/^(Chaucer|Spenser|Waller|Cowley|Rochester|Dorset|Swift|Earl of Dorset)$|imitation/i.test(x.title));
      const title = pool[(h(pool.length) + attempt * 11) % pool.length].title;
      const pj = await (await fetch(`https://poetrydb.org/author,title/${encodeURIComponent(P.pdb)};${encodeURIComponent(title)}:abs`)).json();
      const lines = (Array.isArray(pj) && pj[0] && pj[0].lines || []).map(l => l.replace(/\s+$/, ""));
      while (lines.length && (!lines[0].trim() || (/^[^a-z]{6,}$/.test(lines[0]) && /[A-Z]{4}/.test(lines[0])))) lines.shift();
      if (!ok(lines)) continue;
      return { title, poet: P.poet, lines, url: `https://poetrydb.org/author,title/${encodeURIComponent(P.pdb)};${encodeURIComponent(title)}`, day };
    } catch (e) { L("poem", P.poet, e.message); }
  }
  return prev.poem;
}
async function factSection(prev) {
  const RUDE = /orgasm|\bsex|penis|vagina|genital|testic|breast|nude|naked|porn|masturb|condom|erection|urine|feces|faeces|poop|fart|vomit|suicide|\bdie(s|d)? from|death/i;
  let j = await getJSON("https://uselessfacts.jsph.pl/api/v2/facts/today?language=en", { headers: { Accept: "application/json" } });
  for (let k = 0; k < 5 && j && RUDE.test(j.text || ""); k++) j = await getJSON("https://uselessfacts.jsph.pl/api/v2/facts/random?language=en", { headers: { Accept: "application/json" } });
  if (!j || !j.text || RUDE.test(j.text)) return prev.fact && !RUDE.test(prev.fact.text || "") ? prev.fact : null;
  if (prev.fact && prev.fact.text === j.text) return prev.fact;
  return { text: j.text, source: j.source || "Useless Facts", url: /^https:/.test(j.source_url || "") ? j.source_url : (j.permalink || "https://uselessfacts.jsph.pl/") };
}

// ---------- happy hours (walking times from today's location) ----------
function happySection(prev, loc) {
  const h = prev.happyHours; if (!h || !h.venues) return h;
  return { ...h, area: loc.suburb, venues: h.venues.map(v => ({ ...v, walk: isFinite(v.lat) ? Math.round(km(loc.lat, loc.lon, v.lat, v.lon) * 1000 * 1.25 / 80) : v.walk })) };
}
function bottleoSection(prev, t) {
  const b = JSON.parse(JSON.stringify(prev.bottleo || {}));
  (b.chains || []).forEach(c => {
    c.deals = (c.deals || []).filter(d => { const m = /(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/.exec(d.until || ""); if (!m) return true; return itemDate({ day: m[1], mon: m[2] }, t) >= t.ord; });
  });
  return b;
}


// ---------- page helpers ----------
async function metaDesc(url) {
  try { const t = await getText(url, { headers: { Accept: "text/html" } }); const m = /<meta[^>]+(?:property="og:description"|name="description")[^>]+content="([^"]{20,400})"/i.exec(t) || /<meta[^>]+content="([^"]{20,400})"[^>]+(?:property="og:description"|name="description")/i.exec(t); return m ? clip(m[1], 260) : ""; }
  catch (e) { return ""; }
}
async function arcgis(params) {
  const j = await getJSON(`https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?${params}&outFields=PlaceName,Place_addr,URL,Phone,Type&f=json`);
  return (j.candidates || []).map(c => ({ name: c.attributes.PlaceName || c.address, addr: String(c.attributes.Place_addr || "").split(",")[0], suburb: String(c.attributes.Place_addr || "").split(",")[1] || "", url: c.attributes.URL, phone: c.attributes.Phone, type: c.attributes.Type, lat: c.location.y, lon: c.location.x }));
}
const venueUrl = v => v.url ? (/^https?:/.test(v.url) ? v.url.replace(/^http:/, "https:") : "https://" + v.url) : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v.name + " " + v.addr)}`;

// ---------- Eat & Drink: new picks every Monday (or when missing), near-you list when the suburb changes ----------
const EAT_SOURCES = [["Broadsheet", "https://www.broadsheet.com.au/sydney/food-and-drink", /^\/sydney\/food-and-drink\/article\//], ["Concrete Playground", "https://concreteplayground.com/sydney/food-drink", /^\/sydney\/food-drink\/[a-z0-9-]{8,}$/]];
async function eatSection(env, prev, loc, t, force) {
  const e = JSON.parse(JSON.stringify(prev.eat || { picks: [], near: [] }));
  const due = force || !e.picks || e.picks.length < 3 || !e.rotatedOn || (t.dow === 1 && e.rotatedOn !== t.ymd) || (t.ord - (e.rotatedOrd || 0) >= 8);
  if (due) {
    let cand = [];
    for (const [src, url, re] of EAT_SOURCES) { try { cand = cand.concat(pageLinks(await getText(url), url, re).slice(0, 16).map(x => ({ ...x, src }))); } catch (err) { L("eat source", src, err.message); } }
    cand = cand.filter(x => !/\b(markets?|festival|guide|where to|best .* in sydney|things to do|specials|christmas|win |competition|recipe)\b/i.test(x.title)).slice(0, 22);
    for (const c of cand) c.desc = await metaDesc(c.link);
    const last = (e.picks || []).map(p => p.name).join(", ");
    if (cand.length >= 4) {
      const r = await ai(env, `You choose this week's restaurant and bar picks for a Sydney digest. From the articles below, choose up to 12 that are each about ONE specific new or notable restaurant, bar, cafe or pub IN SYDNEY (openings, first looks, reviews). Skip anything overseas or interstate. Skip lists, markets, events and guides, and anything already in last week's picks (${last || "none"}). For each, give the venue's name and suburb exactly as the headline or summary states them (suburb "" if not stated), type one of bar, restaurant, casual, grill, and a blurb of 12 to 25 words in your own words using only facts in the summary. Also say whether the venue is in Sydney ("sydney": true/false). Reply as JSON {"picks": [{"i": index, "name": "...", "suburb": "...", "type": "...", "sydney": true, "blurb": "..."}]}.`,
        cand.map((c, i) => `${i}. [${c.src}] ${c.title} — ${c.desc}`).join("\n"), 1500, "smart");
      const picks = (r.picks || []).filter(p => cand[p.i] && p.name && p.sydney !== false && !/\b(Bali|Ubud|Melbourne|Brisbane|Perth|Adelaide|Hobart|Tokyo|Bangkok|Singapore|London|Paris|New York)\b/i.test(cand[p.i].title + " " + cand[p.i].desc)).slice(0, 12).map(p => ({ name: String(p.name).slice(0, 60), suburb: String(p.suburb || "").slice(0, 40), type: ["bar", "restaurant", "casual", "grill"].includes(p.type) ? p.type : "restaurant", blurb: clip(p.blurb || cand[p.i].desc, 200), url: cand[p.i].link, source: cand[p.i].src }));
      // top up to 12 with last week's picks that weren't replaced
      let backup = []; try { backup = JSON.parse(await env.KV.get("eat_backup") || "[]"); } catch (err) { }
      const bad = x => !x.suburb || /\b(Bali|Ubud|Melbourne|Brisbane|Perth|Adelaide|Hobart|Tokyo|Bangkok|Singapore|London|Paris|New York)\b/i.test(`${x.name} ${x.suburb} ${x.blurb}`);
      for (const old of [...backup, ...(e.picks || [])].filter(x => !bad(x))) { if (picks.length >= 12) break; if (!picks.some(p => p.name.toLowerCase() === String(old.name).toLowerCase())) picks.push(old); }
      if (picks.length >= 4) { e.picks = picks; e.rotatedOn = t.ymd; e.rotatedOrd = t.ord; e.rotation = "Week of " + short(t); L("eat picks", picks.length); }
    }
  }
  if (force || e.nearArea !== loc.suburb || !e.near || !e.near.length) {
    try {
      const near = [...await arcgis(`category=Restaurant&location=${loc.lon},${loc.lat}&maxLocations=25`), ...await arcgis(`category=Bar%20or%20Pub&location=${loc.lon},${loc.lat}&maxLocations=15`)]
        .map(v => ({ ...v, km: km(loc.lat, loc.lon, v.lat, v.lon) })).filter(v => v.km <= 1.5).sort((a, b) => a.km - b.km);
      const seen = new Set(), list = near.filter(v => !seen.has(v.name) && seen.add(v.name)).slice(0, 7);
      if (list.length >= 3) { e.near = list.map(v => ({ name: v.name, suburb: (v.suburb || loc.suburb).trim(), blurb: `${v.type || "Restaurant"} · ${v.addr} · ${Math.round(v.km * 1000 * 1.25 / 80)} min walk`, url: venueUrl(v) })); e.nearArea = loc.suburb; }
    } catch (err) { L("eat near", err.message); }
  }
  e.pickLabel = "This Week's Picks"; e.nearLabel = "Near You";
  return e;
}

// ---------- Happy hours: re-check bars near you on Mondays or when the suburb changes ----------
async function happyResearch(env, prev, loc, t, force) {
  const h = JSON.parse(JSON.stringify(prev.happyHours || { venues: [] }));
  if (!(force || h.researchedArea !== loc.suburb || (t.dow === 1 && h.researchedOn !== t.ymd))) return h;
  const bars = [...await arcgis(`category=Bar%20or%20Pub&location=${loc.lon},${loc.lat}&maxLocations=40`), ...await arcgis(`category=Brewery&location=${loc.lon},${loc.lat}&maxLocations=15`)]
    .map(v => ({ ...v, km: km(loc.lat, loc.lon, v.lat, v.lon) })).filter(v => v.km <= 1.5 && v.url).sort((a, b) => a.km - b.km).slice(0, 16);
  const snips = [];
  for (const v of bars) {
    try {
      const u = venueUrl(v), tx = pageText(await getText(u, { headers: { Accept: "text/html" } }));
      const k = tx.search(/happy\s*hour|happy hr|\$\d+\s*(pints?|schooners?|wines?|cocktails?|spritz)/i);
      if (k >= 0) snips.push({ v, u, text: tx.slice(Math.max(0, k - 250), k + 450) });
    } catch (e) { }
  }
  L("happy hour pages", bars.length, "with deals text", snips.length);
  if (snips.length) {
    const r = await ai(env, `From each bar's own website text below, extract its regular happy hour ONLY if the text clearly states the days and times. Use 24-hour times like "16:00", "24:00" for midnight, days as Mon Tue Wed Thu Fri Sat Sun, and a short deal in your own words (e.g. "$8 wines and tap beers"). If days or times aren't clearly stated, leave that bar out. Reply as JSON {"bars": [{"i": index, "deals": [{"days": ["Mon"], "start": "16:00", "end": "18:00", "text": "..."}]}]}.`,
      snips.map((s, i) => `${i}. ${s.v.name}: ${s.text}`).join("\n\n"), 1500);
    for (const b of r.bars || []) {
      const sn = snips[b.i]; if (!sn) continue;
      const deals = (b.deals || []).filter(d => Array.isArray(d.days) && d.days.length && /^\d{1,2}:\d{2}$/.test(d.start) && /^\d{1,2}:\d{2}$/.test(d.end) && d.text);
      if (!deals.length) continue;
      const v = { name: sn.v.name, address: sn.v.addr, lat: sn.v.lat, lon: sn.v.lon, url: sn.u, deals };
      const i = h.venues.findIndex(x => x.name.toLowerCase() === v.name.toLowerCase());
      if (i >= 0) h.venues[i] = { ...h.venues[i], ...v, note: undefined }; else h.venues.push(v);
    }
  }
  h.venues = h.venues.filter(v => !isFinite(v.lat) || km(loc.lat, loc.lon, v.lat, v.lon) <= 2);
  h.researchedArea = loc.suburb; h.researchedOn = t.ymd;
  return h;
}

// ---------- Bottle-O: Dan Murphy's publishes prices through an open product search ----------
const DM_JD = ["jack daniels old no 7 tennessee whiskey 700ml", "jack daniels old no 7 tennessee whiskey 1 litre", "jack daniels tennessee honey 700ml", "jack daniels and cola cans 10 pack", "jack daniels double jack cans"];
const DM_BOURBON = ["jim beam white label bourbon 700ml", "makers mark bourbon 700ml", "wild turkey 101 bourbon 700ml", "woodford reserve bourbon 700ml", "buffalo trace bourbon 700ml", "jim beam and cola cans 10 pack"];
const DM_BEER = ["great northern original 30 block", "carlton draught 24 block", "stone and wood pacific ale 24 bottles", "peroni nastro azzurro 24 bottles", "corona extra 24 bottles", "coopers pale ale 24 bottles", "balter xpa 16 cans", "young henrys newtowner 16 cans", "furphy refreshing ale 24 bottles", "asahi super dry 24 bottles"];
async function dmSearch(term) {
  const r = await fetch("https://api.danmurphys.com.au/apis/ui/Search/products", { method: "POST", headers: { ...UA, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ Filters: [], PageNumber: 1, PageSize: 6, SortType: "Relevance", SearchTerm: term, Location: "ListerFacet" }) });
  if (!r.ok) throw new Error("dm " + r.status);
  const j = await r.json(); const out = [];
  for (const g of j.Products || []) for (const p of g.Products || [g]) {
    const pr = p.Prices || {}, single = pr.singleprice || {}, promo = pr.promoprice || pr.memberprice || null;
    const now = promo && promo.Value > 0 ? promo.Value : single.Value, was = single.BeforePromotion || (promo && promo.Value > 0 && single.Value > promo.Value ? single.Value : null);
    const onSpecial = !!(was && now && was > now) || !!single.PromotionType || !!(promo && promo.Value > 0);
    out.push({ name: ent(String(g.Name || p.Name || "").replace(/<br\s*\/?>/gi, " ")), stock: p.Stockcode || g.PackDefaultStockCode, now, was, onSpecial, member: !!(single.IsMemberOffer || (promo && promo.IsMemberOffer)), pack: single.PackType || "" });
  }
  return out;
}
async function bottleoSectionLive(prev, loc, t) {
  const b = bottleoSection(prev, t), money = v => "$" + (Math.round(v * 100) / 100).toFixed(v % 1 ? 2 : 0);
  const deals = [], seen = new Set();
  for (const [cat, terms] of [["jd", DM_JD], ["bourbon", DM_BOURBON], ["beer", DM_BEER]]) for (const term of terms) {
    try {
      for (const p of (await dmSearch(term)).slice(0, 2)) {
        const key = term.split(" ")[0].replace(/s$/, "");
        if (!p.onSpecial || !p.now || seen.has(p.stock) || (cat === "jd" && !/jack daniel/i.test(p.name)) || ((cat === "beer" || cat === "bourbon") && !new RegExp(key, "i").test(p.name))) continue;
        seen.add(p.stock); deals.push({ cat, product: p.name + (p.member ? " (member offer)" : ""), price: money(p.now), ...(p.was && p.was > p.now ? { was: money(p.was) } : {}), until: "This week", url: `https://www.danmurphys.com.au/product/DM_${p.stock}` });
      }
    } catch (e) { L("dm", term, e.message); break; }
  }
  let stores = [];
  try { stores = (await arcgis(`SingleLine=Dan%20Murphy%27s&location=${loc.lon},${loc.lat}&maxLocations=10`)).filter(v => /dan murphy/i.test(v.name)).map(v => ({ name: v.name, address: v.addr, km: +km(loc.lat, loc.lon, v.lat, v.lon).toFixed(1), url: venueUrl(v) })).filter(v => v.km <= 8).sort((a, c) => a.km - c.km).slice(0, 3); } catch (e) { }
  const card = { name: "Dan Murphy's", url: "https://www.danmurphys.com.au/specials", deals, stores, ...(deals.some(d => d.cat === "jd") ? {} : { jdNone: "No Jack Daniel's specials at Dan Murphy's this week." }) };
  if (deals.length || stores.length) b.chains = [card, ...(b.chains || []).filter(c => c.name !== "Dan Murphy's")].sort((x, y) => ((y.deals || []).length > 0) - ((x.deals || []).length > 0) || ((x.stores && x.stores[0] && x.stores[0].km) || 99) - ((y.stores && y.stores[0] && y.stores[0].km) || 99));
  // every chain's nearest stores and the independents, around where he is now (not where the morning edition was built)
  const near = (v, k = 5) => v.lat != null && km(loc.lat, loc.lon, v.lat, v.lon) <= k;
  for (const c of b.chains || []) {
    if (c.name === "Dan Murphy's") continue;
    try { const q = encodeURIComponent(c.name); const st = (await arcgis(`SingleLine=${q}&location=${loc.lon},${loc.lat}&maxLocations=10`)).filter(v => new RegExp(c.name.replace(/[^a-z]/gi, ".?"), "i").test(v.name) && near(v)).map(v => ({ address: v.addr, km: +km(loc.lat, loc.lon, v.lat, v.lon).toFixed(1), url: venueUrl(v) })).sort((x, y) => x.km - y.km).slice(0, 3); c.stores = st; } catch (e) { L("bottle-o stores", c.name, e.message); }
  }
  try {
    const CH = /\b(bws|liquorland|dan murphy|first choice|vintage cellars|bottlemart|thirsty camel|cellarbrations|iga liquor)\b/i, seenA = new Set(), loc2 = [];
    for (const q of ["Liquor Store", "bottle shop", "liquor"]) for (const v of await arcgis(`SingleLine=${encodeURIComponent(q)}&location=${loc.lon},${loc.lat}&maxLocations=15`).catch(() => [])) {
      if (!near(v, 3) || CH.test(v.name) || seenA.has(v.addr) || /hotel|pub|bar\b|tavern|restaurant|corporation|pty|ltd|convenience/i.test(v.name) || !(/liquor|wine|spirit|cellar|bottle|beer|brew/i.test(v.name) || /liquor|wine/i.test(v.type || ""))) continue; seenA.add(v.addr);
      loc2.push({ name: v.name, address: v.addr, km: +km(loc.lat, loc.lon, v.lat, v.lon).toFixed(1), ...(v.phone ? { phone: v.phone } : {}), url: venueUrl(v) });
    }
    b.local = loc2.sort((x, y) => x.km - y.km).slice(0, 4);
  } catch (e) { L("bottle-o local", e.message); }
  b.chains = (b.chains || []).sort((x, y) => ((y.deals || []).length > 0) - ((x.deals || []).length > 0) || (((x.stores[0] || {}).km) || 99) - (((y.stores[0] || {}).km) || 99));
  b.near = loc.suburb || "";
  b.foot = "Chain specials are published online; prices can vary by store.";
  return b;
}

// ---------- dates written on event pages ("Saturday, December 5" / "Sunday 13 December 2026") ----------
function pageDate(tx, t) {
  const m = /\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\s+(?:(\d{1,2})(?:st|nd|rd|th)?\s+([A-Z][a-z]+)|([A-Z][a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?)(?:,?\s+(\d{4}))?/.exec(tx);
  if (!m) return null;
  const day = +(m[2] || m[5]), mon = MONTHS[String(m[3] || m[4]).toLowerCase()]; if (mon == null || !day) return null;
  let y = m[6] ? +m[6] : t.y; if (!m[6] && mon < t.m - 1 - 6) y++;
  return { o: Date.UTC(y, mon, day) / 864e5, day, mon };
}
// ---------- Comedy: the local comedy venues' own listings ----------
const COMEDY = [["The Factory Theatre", "https://www.factorytheatre.com.au/comedy/", /^\/event\//], ["The Comedy Store", "https://www.comedystore.com.au/", /^\/(shows?|events?|comedians?)\/[a-z0-9-]+/]];
async function comedyGigs(t) {
  const out = [];
  for (const [venue, url, re] of COMEDY) {
    let links = []; try { links = pageLinks(await getText(url), url, re).slice(0, 16); } catch (e) { L("comedy", venue, e.message); continue; }
    for (const ev of links) {
      try {
        const tx = pageText(await getText(ev.link)), pd = pageDate(tx, t); if (!pd || pd.o < t.ord || pd.o > t.ord + 61) continue;
        out.push({ kind: "Comedy", dow: WD[new Date(pd.o * 864e5).getUTCDay()], day: String(pd.day), mon: MO[pd.mon], title: ev.title.replace(/\s*[-–|]\s*(The )?Factory Theatre.*$/i, "").replace(/^(MON|TUE|WED|THU|FRI|SAT|SUN)\w*\s+\d{1,2}\s+[A-Z]{3}\w*\s+/i, "").replace(/(?<!\p{L})\p{Lu}{4,}(?!\p{L})/gu, w => w[0] + w.slice(1).toLowerCase()), venue, url: ev.link });
      } catch (e) { }
    }
  }
  L("comedy gigs", out.length);
  return out;
}

// ---------- Upcoming Matches: the big Sydney venues' own event pages ----------
const VENUES = [["SCG", "https://www.sydneycricketground.com.au/events"], ["Allianz Stadium", "https://www.allianzstadium.com.au/events"], ["Accor Stadium", "https://www.accorstadium.com.au/events"], ["CommBank Stadium", "https://www.commbankstadium.com.au/events"]];
const MONTHS = { january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 };
function sportOf(title) {
  if (/BBL|WBBL|\bTest\b|ODI|T20|Sixers|Thunder|Sheffield|cricket|Ashes/i.test(title)) return "cricket";
  if (/\bAFLW?\b|Swans|Giants/i.test(title)) return "afl";
  if (/golf|PGA|Open Championship/i.test(title)) return "golf";
  if (/baseball|MLB/i.test(title)) return "baseball";
  if (/A-League|Sydney FC|Wanderers|Matildas|Socceroos|football|soccer|\bFC\b|NRL|rugby|Waratahs|Wallabies|Roosters|Rabbitohs|Tigers|Eels|Bulldogs|Origin/i.test(title)) return "soccer";
  return null;
}
// Sydney racing carnivals (Australian Turf Club, Randwick and Rosehill): feature race days for the season ahead.
// The ATC site blocks automated reading, so these come from the published racing calendar; add each season as it's announced.
// Autumn 2027 from Racing NSW (Golden Slipper, Sat 20 Mar) and the published 2026-27 Group 1 program. Spring 2027 dates are not out yet.
const CARNIVAL_DAYS = [
  { date: "2027-03-13", carnival: "Autumn Carnival", name: "Coolmore Classic Day", venue: "Rosehill Gardens" },
  { date: "2027-03-20", carnival: "Autumn Carnival", name: "Golden Slipper Day", venue: "Rosehill Gardens" },
  { date: "2027-03-27", carnival: "Autumn Carnival", name: "Tancred Stakes Day", venue: "Rosehill Gardens" },
  { date: "2027-04-03", carnival: "Autumn Carnival", name: "The Championships Day 1 (Doncaster Mile)", venue: "Royal Randwick" },
  { date: "2027-04-10", carnival: "Autumn Carnival", name: "The Championships Day 2 (Queen Elizabeth Stakes)", venue: "Royal Randwick" },
  { date: "2027-04-17", carnival: "Autumn Carnival", name: "Champagne Stakes Day", venue: "Royal Randwick" },
];
function racingDays(t, days) {
  return CARNIVAL_DAYS.map(r => { const [y, m, d] = r.date.split("-").map(Number), o = Date.UTC(y, m - 1, d) / 864e5; return { r, o, m, d }; })
    .filter(x => x.o >= t.ord && x.o <= t.ord + days).sort((a, b) => a.o - b.o)
    .map(({ r, o, m, d }) => ({ dow: WD[new Date(o * 864e5).getUTCDay()], day: String(d), mon: MO[m - 1], sport: "racing", title: `${r.carnival}: ${r.name}`, venue: r.venue, time: "", url: "https://www.australianturfclub.com.au/", _o: o }));
}

async function matchesSection(prev, t) {
  const items = [];
  for (const [venue, url] of VENUES) {
    let links = [];
    try { links = pageLinks(await getText(url), url, /^\/events\/[a-z0-9_]+$/).filter(x => sportOf(x.title)).slice(0, 24); } catch (e) { L("venue", venue, e.message); continue; }
    for (const ev of links) {
      try {
        const tx = pageText(await getText(ev.link));
        const m = /\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\s+(?:(\d{1,2})(?:st|nd|rd|th)?\s+([A-Z][a-z]+)|([A-Z][a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?)(?:,?\s+(\d{4}))?/.exec(tx);
        if (!m) continue;
        const day = +(m[2] || m[5]), mon = MONTHS[String(m[3] || m[4]).toLowerCase()]; if (mon == null || !day) continue;
        let y = m[6] ? +m[6] : t.y; if (!m[6] && mon < t.m - 1 - 6) y++;
        const o = Date.UTC(y, mon, day) / 864e5; if (o < t.ord || o > t.ord + 61) continue;
        const tm = /(?:Start time|Starts|Start)\s*:?\s*(\d{1,2}[:.]\d{2}\s*[AP]M)/i.exec(tx);
        const title = ev.title.replace(/^\d{4}(-\d{2})?\s+/, "").replace(/\s+MW\d+:/, ":").replace(/^(A-League (?:Men|Women))\s*:\s*/, "$1: ");
        items.push({ dow: WD[new Date(o * 864e5).getUTCDay()], day: String(day), mon: MO[mon], sport: sportOf(ev.title), title, venue, time: tm ? tm[1].replace(/\s+/g, "").toLowerCase() : "", url: ev.link, _o: o });
      } catch (e) { }
    }
  }
  try {
    const bs = await blueSox();
    if (bs) {
      const from = new Date().toISOString().slice(0, 10), to = new Date(Date.now() + 61 * 864e5).toISOString().slice(0, 10);
      const j = await getJSON(`https://statsapi.mlb.com/api/v1/schedule?sportId=${bs.sport}&teamId=${bs.id}&startDate=${from}&endDate=${to}`);
      for (const g of (j.dates || []).flatMap(d => d.games || [])) {
        if (g.teams.home.team.id !== bs.id) continue;
        const s2 = syd(new Date(g.gameDate));
        items.push({ dow: WD[s2.dow], day: String(s2.d), mon: MO[s2.m - 1], sport: "baseball", title: `ABL: Sydney Blue Sox v ${g.teams.away.team.name}`, venue: (g.venue && g.venue.name) || "Blacktown International Sportspark", time: clock(new Date(g.gameDate)), url: "https://www.sydneybluesox.com.au/", _o: s2.ord });
      }
    }
  } catch (e) { L("blue sox fixtures", e.message); }
  items.push(...racingDays(t, 61));
  L("matches found", items.length);
  if (items.length < 3) return regroup(prev.matches, t);
  const seen = new Set();
  return regroup([{ week: "x", items: items.sort((a, b) => a._o - b._o).filter(i => !seen.has(i.url) && seen.add(i.url)).map(({ _o, ...i }) => i) }], t);
}

// ---------- Swans multi tips: on Swans game day only, Sonnet builds three multis from Squiggle's model tips plus team news ----------
async function swansMulti(env) {
  if (!orKey(env)) return;
  const t = syd(), UA = { headers: { "User-Agent": "DailyDashboard/2.0 (daily-digest9568@agentmail.to)" } };
  const j = await getJSON(`https://api.squiggle.com.au/?q=games;year=${t.y};team=16`, UA);
  const g = (j.games || []).find(x => x.unixtime && syd(new Date(x.unixtime * 1000)).ord === t.ord && x.complete < 100);
  if (!g) { await env.KV.put("swansmulti", JSON.stringify({ ymd: isoDay(t), none: true })); return; }
  let tips = []; try { tips = ((await getJSON(`https://api.squiggle.com.au/?q=tips;game=${g.id}`, UA)).tips || []).map(x => ({ source: x.source, tip: x.tip, margin: x.margin, hconfidence: x.hconfidence })); } catch (e) { }
  const home = g.hteam === "Sydney", opp = home ? g.ateam : g.hteam;
  const sys = `You are a careful AFL form analyst building multi bets for one Sydney Swans fan, for fun. Use web search for the confirmed team lists, ins and outs, injuries, recent form, head-to-head and venue record, and use the computer-model tips given. Only use facts you found; never invent player stats or odds.
Build three multis on the Swans game: "Safe" (2 legs), "Value" (3 legs) and "Long shot" (4 legs). Legs can be the head-to-head or line result, a total points range, a player to kick goals, or a player disposal line, but only for players confirmed in the team. Make legs consistent with each other.
For each leg give a short "why" (at most 14 words). Return {"summary":"two sentences on how the game shapes up","multis":[{"name":"Safe","legs":[{"leg":"","why":""}],"confidence":1}],"sources":["https://..."]}`;
  const r = await ai(env, sys, `Game: ${g.hteam} v ${g.ateam}, ${g.venue}, ${clock(new Date(g.unixtime * 1000))} today (round ${g.round}).\nModel tips (Squiggle): ${JSON.stringify(tips).slice(0, 3000)}`, 1800, "smart", { web: 5 });
  if (!r || !Array.isArray(r.multis)) return;
  const out = { ymd: isoDay(t), game: { opp, venue: g.venue, at: g.unixtime * 1000, home, round: g.round }, summary: clip(r.summary || "", 320),
    models: tips.length ? { n: tips.length, swans: tips.filter(x => x.tip === "Sydney").length } : null,
    multis: r.multis.slice(0, 3).map(m => ({ name: clip(m.name || "", 20), conf: Math.min(3, Math.max(1, Math.round(+m.confidence || 1))), legs: (m.legs || []).slice(0, 5).map(l => ({ leg: clip(l.leg || "", 90), why: clip(l.why || "", 110) })) })),
    sources: (r.sources || []).filter(u => /^https:\/\//.test(u)).slice(0, 4), made: clock(new Date()) };
  await env.KV.put("swansmulti", JSON.stringify(out));
  L("swans multi", opp, out.multis.map(m => m.legs.length).join("/"));
  // game day: one push with the safe multi
  if (await env.KV.get("swansmulti:pushed") !== out.ymd) {
    const safe = out.multis[0];
    await pushAll(env, { title: `Swans game day: v ${opp}`, body: `${clock(new Date(g.unixtime * 1000))} at ${g.venue}.${safe ? ` ${safe.name} multi: ${safe.legs.map(l => l.leg).join(" + ")}` : ""}`.slice(0, 230), url: PAGE + "/#swansmulti", tag: "swans-" + out.ymd }, { topic: "sport", ttl: 43200 }).catch(() => { });
    await env.KV.put("swansmulti:pushed", out.ymd, { expirationTtl: 172800 });
  }
}

// ---------- "For you": Sonnet searches for Sydney events that fit Rhys's teams and artists (twice a week) ----------
const TASTE_TEAMS = ["Sydney Swans (AFL and AFLW)", "Wests Tigers (NRL)", "NSW Blues (State of Origin, NSW cricket)", "Sydney Sixers (BBL/WBBL)", "Australian cricket team", "Sydney Blue Sox (ABL baseball)", "Philadelphia Phillies", "Seattle Mariners"];
async function forYouJob(env) {
  if (!orKey(env)) return;
  const t = syd(); let artists = []; try { artists = JSON.parse(await env.KV.get("artists") || "[]"); } catch (e) { }
  let prefs = {}; try { prefs = JSON.parse(await env.KV.get("prefs") || "{}"); } catch (e) { }
  const likes = (prefs.taste || []).slice(-20).map(x => String(x).slice(0, 80));
  const sys = `You find live shows in Sydney, Australia for one person's personal dashboard, using web search. Only list events you actually found in search results, with the real event or ticket page URL; never guess dates, venues or links.
Find concerts, gigs and comedy in Sydney between ${isoDay(t)} and 6 weeks later by his artists, plus up to 6 acts with a clearly similar sound or audience.
For each give a one-line "why" that names the link to his tastes (e.g. "Like Massive Attack").
Return {"shows":[{"date":"YYYY-MM-DD","time":"","title":"","venue":"","kind":"Concert|Festival|Comedy","url":"https://...","why":""}]}`;
  const user = `His artists and comedians (watch for Sydney shows by any of them): ${artists.join(", ") || "none listed"}.${likes.length ? "\nOther things he's said he likes: " + likes.join("; ") : ""}`;
  const j = await ai(env, sys, user, 2000, "smart", { web: 4 });
  const from = t.ord, to = t.ord + 42, ok = x => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(x.date || ""); if (!m || !/^https:\/\//.test(x.url || "")) return null; const o = Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5; return o >= from && o <= to ? o : null; };
  const shape = (x, o, extra) => ({ dow: WD[new Date(o * 864e5).getUTCDay()], day: String(new Date(o * 864e5).getUTCDate()), mon: MO[new Date(o * 864e5).getUTCMonth()], title: clip(x.title, 100), venue: clip(x.venue, 60), time: clip(x.time || "", 12), url: String(x.url).slice(0, 400), why: clip(x.why || "", 60), fy: 1, ...extra });
  const matches = [];
  const shows = ((j && j.shows) || []).map(x => [x, ok(x)]).filter(([, o]) => o != null).slice(0, 14).map(([x, o]) => shape(x, o, { kind: /comedy/i.test(x.kind) ? "Comedy" : /festival/i.test(x.kind) ? "Festival" : "Concert" }));
  await env.KV.put("foryou", JSON.stringify({ at: Date.now(), matches, shows }));
  L("for you", matches.length, "matches", shows.length, "shows");
}
async function mergeForYou(env, d, t) {
  let fy = null; try { fy = JSON.parse(await env.KV.get("foryou") || "null"); } catch (e) { }
  if (!fy) return;
  const future = i => { const o = itemDate(i, t); return o == null || o >= t.ord; };
  if (d.matches && fy.matches.length) {
    const have = new Set(d.matches.flatMap(w => w.items || []).map(i => i.url));
    const add = fy.matches.filter(i => !have.has(i.url) && future(i));
    if (add.length) d.matches = regroup([{ week: "x", items: [...d.matches.flatMap(w => w.items || []), ...add] }], t);
  }
  if (fy.shows.length) {
    const s = d.showsForYou || { items: [], later: [] }, have = new Set((s.items || []).map(i => i.url));
    d.showsForYou = { ...s, items: [...(s.items || []), ...fy.shows.filter(i => !have.has(i.url) && future(i))].map(i => ({ i, o: itemDate(i, t) ?? 1e9 })).sort((a, b) => a.o - b.o).map(x => x.i).slice(0, 24) };
  }
}

// ---------- "Recently Added": remember when each match or show first appeared ----------
async function markAdded(env, d, t) {
  let seen = {}; try { seen = JSON.parse(await env.KV.get("firstseen") || "{}"); } catch (e) { }
  const first = !Object.keys(seen).length;
  const all = [...(d.matches || []).flatMap(w => w.items || []), ...(d.shows || []).flatMap(w => w.items || []), ...((d.showsForYou && d.showsForYou.items) || [])];
  for (const it of all) { const k = it.url || (it.title + it.day + it.mon); if (!(k in seen)) seen[k] = first ? t.ord - 30 : t.ord; it.added = seen[k]; }
  for (const k of Object.keys(seen)) if (seen[k] < t.ord - 90) delete seen[k];
  await env.KV.put("firstseen", JSON.stringify(seen));
  d.today = t.ord;
}

// ---------- calendar ----------
async function calendarSection(env) {
  if (!env.CAL_URL) return { days: [], note: "No calendar connected." };
  const r = await fetch(env.CAL_URL.replace(/^webcal:/, "https:"), { headers: UA });
  if (!r.ok) throw new Error("calendar " + r.status);
  const text = await r.text(), now = new Date(), base = buildCalendar(ICAL, text, now);
  // the month view: six weeks ahead, just titles and times
  try { const m = buildCalendar(ICAL, text, now, 400); base.month = Object.fromEntries(m.days.map(d => [d.date, d.events.slice(0, 6).map(e => ({ t: String(e.title).slice(0, 60), ...(e.allDay ? { a: 1 } : { h: e.time }), ...(e.location ? { l: String(e.location).slice(0, 120) } : {}), ...(e.span ? { sp: e.span } : {}), ...(e.col ? { c: e.col } : {}) }))])); } catch (e) { }
  try { base.calx = await calEnrich(env, base); } catch (e) { L("calendar details", e.message); }
  return base;
}
// Public events in the calendar that come without a start time or a venue (sports fixtures from subscribed calendars, concerts):
// look them up once on the web and keep the answer
async function calEnrich(env, base) {
  let cache = {}; try { cache = JSON.parse(await env.KV.get("calx") || "{}"); } catch (e) { }
  const want = [];
  for (const [date, evs] of Object.entries(base.month || {})) for (const e of evs) { const k = date + "|" + e.t; if ((e.a || !e.l) && !(k in cache) && !/birthday|bin|leave|holiday|reminder|^busy$|out of office/i.test(e.t)) want.push({ k, date, title: e.t, place: e.l || "" }); }
  const batch = want.slice(0, 10);
  if (batch.length) {
    const r = await ai(env, `For each calendar entry, if it is a public event (sports fixture, concert, show, festival), find its start time on that date (Sydney time) and its venue with suburb, using the web. Multi-day sports matches (Tests, Shield): that specific day's start time, which can differ by day. Private or personal entries: return nothing for them. Return ONLY JSON {"items":[{"k":"<the key given>","time":"10:30am","end":"6:30pm or empty","venue":"Sydney Cricket Ground, Moore Park","url":"<official event or fixture page or empty>"}]}. Never guess a time you can't confirm; leave it "".`,
      batch.map(b => `key: ${b.k}\ntitle: ${b.title}\ndate: ${b.date}${b.place ? "\nplace given: " + b.place : ""}`).join("\n\n"), 1500, "cheap", { web: 5 });
    const got = new Map((r.items || []).filter(x => x && x.k).map(x => [x.k, x]));
    for (const b of batch) { const x = got.get(b.k); cache[b.k] = x && (x.time || x.venue) ? { ...(x.time ? { time: String(x.time).slice(0, 12) } : {}), ...(x.end ? { end: String(x.end).slice(0, 12) } : {}), ...(x.venue ? { venue: String(x.venue).slice(0, 100) } : {}), ...(/^https:/.test(x.url || "") ? { url: x.url.slice(0, 300) } : {}) } : null; }
    const keys = Object.keys(cache); if (keys.length > 400) keys.sort().slice(0, keys.length - 400).forEach(k => delete cache[k]);
    await env.KV.put("calx", JSON.stringify(cache));
  }
  const out = {}; for (const date of Object.keys(base.month || {})) for (const e of base.month[date]) { const v = cache[date + "|" + e.t]; if (v) out[date + "|" + e.t] = v; }
  return out;
}

// ---------- store ----------
async function loadData(env) { const s = await env.KV.get("data"); if (!s) throw new Error("no data in KV"); return JSON.parse(s); }
// The edition plus the latest minute-by-minute updates (stored separately so neither can overwrite the other)
const LIVE_KEYS = ["alerts", "transport", "scores", "fuel", "news", "topNews", "election", "intlElection", "byElection", "eat", "weather", "bottleo", "happyHours", "location"];
async function loadMerged(env) {
  const d = await loadData(env); let lv = null; try { lv = JSON.parse(await env.KV.get("live") || "null"); } catch (e) { }
  if (lv && lv.at > (d.builtAt || 0) && lv.edition === (d.edition && d.edition.label)) LIVE_KEYS.forEach(k => { if (lv[k] !== undefined) d[k] = lv[k]; });
  return d;
}
async function saveData(env, d) { try { applyDetails(d, JSON.parse(await env.KV.get("details") || "{}")); } catch (e) { } await env.KV.put("data", JSON.stringify(d)); }
let CURSTEP = "";
async function step(name, fn) { const t0 = Date.now(); CURSTEP = name; try { const v = await fn(); L("ok", name, Date.now() - t0 + "ms"); return v; } catch (e) { L("FAIL", name, String(e && e.message || e)); return undefined; } }

// ---------- morning edition ----------
async function morning(env, email = true, opts = {}) {
  const prev = await loadData(env), t = syd(), d = JSON.parse(JSON.stringify(prev));
  const loc = await step("location", () => locate(env, prev.location)) || prev.location;
  d.location = loc;
  d.edition = { title: "Daily Dashboard", label: dayLabel(t), compiled: `Compiled ${clock(new Date())}`, location: loc.suburb };
  const b = await step("bom", () => bom(loc));
  const w = b && weatherFrom(b, loc); if (w) d.weather = w;
  d.calendar = await step("calendar", () => calendarSection(env)) || { days: [], note: "Couldn't read your calendar this morning." };
  const tr = await step("transport", () => transportNow(env, loc));
  if (tr) d.transport = tr.days;
  d.fuel = await step("fuel", () => fuelSection(prev, loc)) || prev.fuel;
  d.steam = await step("steam", () => steamSection(prev, env)) || prev.steam;
  d.word = await step("word", () => wordSection(prev)) || prev.word;
  d.fact = await step("fact", () => factSection(prev)) || prev.fact;
  d.poem = await step("poem", () => poemSection(prev, t, env)) || prev.poem;
  const hh = await step("happy hours (AI research)", () => happyResearch(env, prev, loc, t, opts.full)); d.happyHours = happySection({ happyHours: hh || prev.happyHours }, loc);
  d.bottleo = await step("bottle-o", () => bottleoSectionLive(prev, loc, t)) || bottleoSection(prev, t);
  d.bars = await step("bars", () => barsNear(loc)) || prev.bars;
  d.matches = await step("matches", () => matchesSection(prev, t)) || regroup(prev.matches, t);
  d.racing = racingDays(t, 200).map(({ _o, ...i }) => i);
  d.eat = await step("eat & drink (AI picks)", () => eatSection(env, prev, loc, t, opts.full)) || prev.eat;
  const sh = await step("shows", () => showsSection(env, prev, t)); if (sh) { d.shows = sh.shows; d.showsForYou = sh.showsForYou; }
  await step("for you", () => mergeForYou(env, d, t));
  const news = await step("news (AI ranking)", () => newsSection(env, prev)); if (news) d.news = news;
  d.topNews = await step("top 10", () => topNewsPick(env, d.news, prev.topNews)) || prev.topNews;
  const world = await step("world (AI ranking)", () => worldSection(env, prev)); if (world) d.world = world;
  const sp = await step("sport (AI ranking)", () => sportsNewsSection(env, prev)); if (sp) d.sportsNews = sp.news;
  d.scores = await step("scores", () => scoresSection(prev, sp && sp.results, env)) || prev.scores;
  { const v = await step("election", () => electionLive(env, d, t)); d.election = v === undefined ? prev.election : v; }
  { const v = await step("overseas election", () => intlLive(env, d, t)); d.intlElection = v === undefined ? prev.intlElection : v; }
  { const v = await step("by-election", () => byLive(env, d, t)); d.byElection = v === undefined ? prev.byElection : v; }
  await step("recently added", () => markAdded(env, d, t));
  const brk = await step("breaking", () => breaking(env, [])) || [];
  let trc = tr ? tr.alerts : []; if (tr) { try { trc = await criticalTransport(env, tr); } catch (e) { L("critical ai", e.message); } }
  d.alerts = [...brk, ...(b ? weatherAlerts(b, loc) : []), ...trc];
  d.sources = "Weather: Bureau of Meteorology. Transport: Transport for NSW. News: each outlet's front page (or its feed), ranked by a free AI model. Eat & Drink: Broadsheet and Concrete Playground. Bottle-O: Dan Murphy's. Matches: SCG, Allianz, Accor and CommBank Stadium. Sport: Guardian, ABC, ESPNcricinfo, MLB.com, Squiggle. Shows: Songkick. Fuel: PetrolSpy. Games: Steam. Word: Merriam-Webster. Fact: Useless Facts. Calendar: your Apple Calendar.";
  d.builtAt = Date.now(); await saveData(env, d); await env.KV.put("built", String(Date.now()));
  L("saved edition", d.edition.label, loc.suburb);
  if (email) await step("notify", () => notifyMorning(env, d)); else L("notify skipped (build only)");
  return d;
}

// ---------- hourly refresh (no email) ----------
async function refresh(env, force = false) {
  // storage takes up to a minute to catch up after a new edition is saved: don't overwrite it with a stale copy
  const d = await loadMerged(env), t = syd(), before = JSON.stringify(LIVE_KEYS.map(k => d[k]));
  if (d.edition && d.edition.label !== dayLabel(t)) { L("skip refresh: morning edition not ready"); return d; }
  let loc = d.location || { ...HOME, suburb: "Marrickville", state: "NSW" };
  // follow him: when the page (or his phone) puts him more than 1 km from where these were built, redo Fuel, Bottle-Os and Bars for where he is
  let moved = false;
  try { const pl = JSON.parse(await env.KV.get("pageloc") || "null"); if (pl && Date.now() - pl.t < 3 * 3600e3 && km(loc.lat, loc.lon, pl.lat, pl.lon) > 1) { const nl = await step("location", () => locate(env, d.location)); if (nl && km(loc.lat, loc.lon, nl.lat, nl.lon) > 1) { loc = nl; d.location = nl; moved = true; L("moved to", nl.suburb); } } } catch (e) { L("pageloc", e.message); }
  const b = await step("bom", () => bom(loc));
  { const w = b && weatherFrom(b, loc); if (w) d.weather = w; } // the weather tile and the UV alert read the same forecast
  const tr = await step("transport", () => transportNow(env, loc)); if (tr) d.transport = tr.days;
  const brk = await step("breaking", () => breaking(env, d.alerts)) || (d.alerts || []).filter(a => /^Breaking: /.test(a.title));
  let trc = tr ? tr.alerts : (d.alerts || []).filter(a => a.mode); if (tr) { try { trc = await criticalTransport(env, tr); } catch (e) { L("critical ai", e.message); } }
  d.alerts = [...brk, ...(b ? weatherAlerts(b, loc) : (d.alerts || []).filter(a => !a.mode && !/^Breaking: /.test(a.title))), ...trc];
  { const v = await step("election", () => electionLive(env, d, t)); if (v !== undefined) d.election = v; }
  { const v = await step("overseas election", () => intlLive(env, d, t)); if (v !== undefined) d.intlElection = v; }
  { const v = await step("by-election", () => byLive(env, d, t)); if (v !== undefined) d.byElection = v; }
  if (force || t.min % 5 === 0) d.scores = await step("scores", () => scoresSection(d, [], env)) || d.scores;
  if (force || moved || t.min % 30 === 7) d.fuel = await step("fuel", () => fuelSection(d, loc)) || d.fuel;
  if (moved) {
    d.bottleo = await step("bottle-o", () => bottleoSectionLive(d, loc, t)) || d.bottleo;
    const hh = await step("happy hours (AI research)", () => happyResearch(env, d, loc, t, false)); d.happyHours = happySection({ happyHours: hh || d.happyHours }, loc);
    // Eat & Drink: "Near You" follows you too (the week's picks stay as they are)
    { const e = await step("eat near you", () => eatSection(env, d, loc, t, false)); if (e) d.eat = { ...(d.eat || {}), near: e.near, nearArea: e.nearArea }; }
  }
  if (force || t.min % 30 === 19) { const n = await step("news (AI ranking)", () => newsSection(env, d, true)); if (n) { d.news = n; d.topNews = await step("top 10", () => topNewsPick(env, n, d.topNews)) || d.topNews; } }
  // breaking check every 10 minutes (6am-11pm): re-read the main front pages and re-rank Top Stories by importance and freshness
  else if (t.min % 10 === 9 && t.h >= 6 && t.h < 23) {
    const extra = []; await Promise.all(["ABC", "SMH", "TELE", "N24", "9", "7", "GDN"].map(async k => { const o = (d.news || []).find(x => x.short === k) || NEWS_META[k] || {}; for (const x of (await homepage(k)).slice(0, 8)) extra.push({ title: x.title, url: x.link, src: k, outlet: o.outlet || k, front: true }); }));
    if (extra.length >= 8) d.topNews = await step("top stories (breaking check)", () => topNewsPick(env, d.news, d.topNews, extra)) || d.topNews;
  }
  if (!force && t.min % 15 === 4) await step("page details", () => detailsJob(env, d, 6));
  if (JSON.stringify(LIVE_KEYS.map(k => d[k])) !== before) {
    const lv = { at: Date.now(), edition: d.edition && d.edition.label }; LIVE_KEYS.forEach(k => lv[k] = d[k]);
    await env.KV.put("live", JSON.stringify(lv)); L("updated");
  } else L("no change");
  return d;
}

// ---------- AgentMail (reads forwarded work mail; sends only the LC notices of motion emails Rhys asked for) ----------
async function am(env, path, body) {
  const r = await fetch(`https://api.agentmail.to/v0${path}`, { method: "POST", headers: { Authorization: `Bearer ${env.AGENTMAIL_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const txt = await r.text(); if (!r.ok) throw new Error(`agentmail ${r.status} ${txt.slice(0, 300)}`); return txt ? JSON.parse(txt) : {};
}
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// ---------- email replies (AgentMail webhook) ----------
async function svixOk(env, req, body) {
  const secret = await env.KV.get("webhook_secret"); if (!secret) return false;
  const id = req.headers.get("svix-id"), ts = req.headers.get("svix-timestamp"), sig = req.headers.get("svix-signature") || "";
  if (!id || !ts || Math.abs(Date.now() / 1000 - +ts) > 600) return false;
  const key = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), c => c.charCodeAt(0));
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${id}.${ts}.${body}`)))));
  return sig.split(" ").some(s => s.split(",")[1] === mac);
}
function digestContext(d) {
  const L2 = [];
  L2.push(`Edition: ${d.edition.label}, ${d.edition.compiled}, location ${d.edition.location}.`);
  (d.alerts || []).forEach(a => L2.push(`ALERT: ${a.title}. ${a.text || ""} (${a.url})`));
  L2.push(`Weather: ${d.weather.max}°/${d.weather.min}°. ${d.weather.summary} ${(d.weather.stats || []).map(s => s.k + " " + s.v).join("; ")}. Week: ${(d.weather.week || []).map(w => `${w.d} ${w.max}/${w.min} ${w.rain}%`).join(", ")}. Radar ${d.weather.radar}`);
  (d.transport || []).forEach(day => day.rows.forEach(r => L2.push(`Transport ${day.day}: ${r.line}: ${r.text} (${r.url})`)));
  (d.calendar && d.calendar.days || []).forEach(day => (day.events || []).forEach(e => L2.push(`Calendar ${day.label}: ${e.allDay ? "all day" : e.time} ${e.title}${e.location ? " at " + e.location : ""}`)));
  (d.scores || []).forEach(c => c.rows.forEach(r => L2.push(`Score ${r.team} (${r.comp}): ${r.status} ${r.line} ${r.when || ""} ${r.next ? "Next " + r.next : ""}`)));
  (d.news || []).forEach(o => (o.items || []).slice(0, 3).forEach(i => L2.push(`News ${o.short}: ${i.title} (${i.url})`)));
  (d.world || []).slice(0, 6).forEach(i => L2.push(`World: ${i.title} (${i.url})`));
  const inf = i => i.info ? " — " + Object.values(i.info).join("; ") : "";
  (d.shows || []).slice(0, 3).forEach(w => w.items.slice(0, 14).forEach(i => L2.push(`Show ${w.week}: ${i.dow} ${i.day} ${i.mon} ${i.title}${i.with ? " with " + i.with : ""} at ${i.venue}${inf(i)} (${i.url})`)));
  ((d.eat || {}).picks || []).forEach(i => L2.push(`Eat & drink pick: ${i.name}, ${i.suburb} — ${i.blurb || ""}${inf(i)} (${i.url})`));
  (d.matches || []).slice(0, 2).forEach(w => w.items.slice(0, 6).forEach(i => L2.push(`Match ${w.week}: ${i.dow} ${i.day} ${i.mon} ${i.title} at ${i.venue}${inf(i)}`)));
  (d.fuel && d.fuel.stations || []).slice(0, 4).forEach(s => L2.push(`Fuel ${s.name} ${s.km}km: ${Object.entries(s.p).map(([k, v]) => k + " " + v).join(", ")}`));
  (d.steam && d.steam.deals || []).slice(0, 5).forEach(g => L2.push(`Steam ${g.name} -${g.pct}% ${g.now}`));
  (d.happyHours && d.happyHours.venues || []).filter(v => v.walk <= 10).forEach(v => L2.push(`Happy hour ${v.name} (${v.walk} min walk): ${(v.deals || []).map(x => x.days.join("/") + " " + x.start + "-" + x.end + " " + x.text).join("; ")}${inf(v)}`));
  return L2.join("\n").slice(0, 18000);
}
async function ensureWebhook(env) {
  if (await env.KV.get("webhook_secret")) return "exists";
  const url = `https://digest-engine.${env.WORKERS_SUBDOMAIN || "rhys-patton"}.workers.dev/webhook`;
  const r = await am(env, "/webhooks", { url, event_types: ["message.received"], inbox_ids: [INBOX] });
  let secret = r.secret;
  if (!secret && r.webhook_id) { const g = await fetch(`https://api.agentmail.to/v0/webhooks/${r.webhook_id}`, { headers: { Authorization: `Bearer ${env.AGENTMAIL_KEY}` } }); secret = (await g.json()).secret; }
  if (!secret) throw new Error("webhook created but no secret: " + JSON.stringify(r).slice(0, 200));
  await env.KV.put("webhook_secret", secret); await env.KV.put("webhook_id", r.webhook_id || "");
  return "created";
}

// ---------- entry points ----------
// ---------------------------------------------------------------- Work Digest: NSW Parliament
// Sitting calendar and Hansard come from Parliament's official public API (api.parliament.nsw.gov.au).
// Questions on Notice, Orders for Papers and members are synced from the public site by the owner's "Sync Work Digest" bookmark (work:qon, work:ofp, work:members).
const PAPI = "https://api.parliament.nsw.gov.au/api";
const SITTYPE = { 1: "BE", 2: "BH", 3: "LA", 4: "LC", 5: "PH", 6: "SH", 8: "SBE", 9: "PC" };
const NSW_HOLS = { "01-01": "New Year's Day", "01-26": "Australia Day", "04-25": "Anzac Day", "12-25": "Christmas Day", "12-26": "Boxing Day" };
async function workJob(env) {
  const t = syd(), out = { at: Date.now(), days: {}, hansard: [] };
  const r = await fetch(`${PAPI}/sittingdate?pageSize=1500&orderBy=Date&orderAscending=false`, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error("sittingdate " + r.status);
  const j = await r.json();
  for (const x of j.data || []) {
    const ymd = String(x.Date || "").slice(0, 10), y = +ymd.slice(0, 4);
    if (!(y >= t.y - 1) || x.IsDeleted) continue;
    const k = SITTYPE[x.SittingDateTypeId]; if (!k || k === "PC") continue;
    const day = out.days[ymd] = out.days[ymd] || { t: [] };
    if (!day.t.includes(k)) day.t.push(k);
    if (x.IsReservedDay) day.reserve = 1;
    if (x.Details) day.times = String(x.Details).slice(0, 40);
    if (k === "PH") day.hol = x.HolidayName || NSW_HOLS[ymd.slice(5)] || "Public holiday";
  }
  for (const y of [t.y, t.y + 1, ...(t.m <= 2 ? [t.y - 1] : [])]) {
    try {
      const h = await fetch(`${PAPI}/hansard/search/year/${y}`); if (!h.ok) continue;
      for (const d of await h.json()) out.hansard.push({ d: d.date, ev: (d.Events || []).map(e => ({ h: /Assembly/.test(e.Chamber) ? "LA" : "LC", pdf: e.PdfDocId, toc: e.TocDocId, u: !!e.Uncorrected })) });
    } catch (e) { L("hansard", y, String(e.message)); }
  }
  out.hansard.sort((a, b) => b.d.localeCompare(a.d)); out.hansard = out.hansard.slice(0, 40);
  out.years = [...new Set(Object.keys(out.days).map(k => +k.slice(0, 4)))].sort();
  await env.KV.put("work:cal", JSON.stringify(out));
  L("work cal", Object.keys(out.days).length, "days", "years", out.years.join(","), "hansard", out.hansard.length, "latest", out.hansard[0] && out.hansard[0].d);
}
// ---------- notifications: the morning edition arrives as a push to the digest web app (email only until a device is signed up) ----------
const WXW = { storm: "Storms", showers: "Showers", sun: "Sunny", hot: "Hot", partcloud: "Partly cloudy", cloud: "Cloudy" };
const isoDay = t => `${t.y}-${String(t.m).padStart(2, "0")}-${String(t.d).padStart(2, "0")}`;
// ---- Ticket alerts he's switched on for a show or match: watch the ticket page for changes (on sale, few left, sold out, new date) ----
const TIX_RE = [["soldout", /sold\s*out|no tickets (?:are )?available/i, "Sold out"], ["few", /(?:limited|few|last|final) (?:tickets|seats)|selling fast|almost sold out|low availability/i, "Selling fast"], ["new", /(?:new|extra|second|additional) (?:show|date|session)s? (?:added|announced)/i, "New date added"], ["onsale", /on sale now|buy tickets|get tickets|tickets available|book now/i, "On sale"], ["soon", /on sale (?:from|soon|\w+day)|pre-?sale|register for/i, "On sale soon"]];
async function tixJob(env, L) {
  let prefs = {}; try { prefs = JSON.parse(await env.KV.get("prefs") || "{}"); } catch (e) { }
  const watch = (prefs.tix || []).filter(x => x && /^https:\/\//.test(x.url)).slice(0, 25); if (!watch.length) return L("tix: none");
  const st = JSON.parse(await env.KV.get("tix:state") || "{}");
  for (const w of watch) {
    try {
      const r = await fetch(w.url, { headers: { ...UA, Accept: "text/html" }, redirect: "follow" }); if (!r.ok) { L("tix", r.status, w.url); continue; }
      const text = pageText(await r.text()).slice(0, 40000);
      const hit = TIX_RE.find(([, re]) => re.test(text)), now = hit ? hit[0] : "none", was = st[w.url] && st[w.url].s;
      if (was && now !== "none" && now !== was) await pushAll(env, { title: `Tickets: ${hit[2]}`, body: `${w.title}${w.when ? " · " + w.when : ""}`, url: w.url, tag: "tixw-" + w.url.slice(-40) }, { topic: "tickets", ttl: 86400 }).catch(() => { });
      st[w.url] = { s: now, at: Date.now() };
    } catch (e) { L("tix", e.message); }
  }
  await env.KV.put("tix:state", JSON.stringify(st)); L("tix: checked", watch.length);
}

// ---- Monitoring for the Minister's office: portfolio, Minister and Premier mentions across news, radio and the media summaries; press releases from
// the Opposition, crossbench, parties and portfolio organisations. Logged for the Work page; adverse mentions of the Minister send a push. ----
const MON_PF = { "Gaming and Racing": /\b(gaming|gambling|poker machines?|pokies|casinos?|star entertainment|crown (sydney|resorts)|racing|greyhounds?|harness|thoroughbreds?|wagering|betting|bookmakers?|tab\b|liquor|licen[cs]ing|clubsnsw|clubs nsw|hotels association)\b/i,
  "Aboriginal Affairs and Treaty": /\b(aboriginal|first nations|indigenous|treaty|closing the gap|land rights|land council|stolen generations?|voice to parliament)\b/i,
  "Veterans": /\b(veterans?|anzac|rsl|defence (personnel|families)|remembrance day)\b/i,
  "Medical Research": /\b(medical research|clinical trials?|research institute|cancer research|mrff)\b/i,
  "Central Coast": /\b(central coast|gosford|wyong|the entrance|terrigal|tuggerah|woy woy|erina|toukley|budgewoi)\b/i };
const MON_MIN = /\bdavid harris\b|\bharris\b(?=[^.]{0,80}\b(minister|gaming|racing|treaty|veterans|central coast|wyong)\b)|\b(minister|gaming minister|racing minister)\b[^.]{0,30}\bharris\b/i;
const MON_PREM = /\b(chris minns|minns|the premier|nsw premier)\b/i;
const MON_RADIO = /^(2GB|2UE|2SM|2CH|2KY|ABC (RADIO|SYDNEY|CENTRAL COAST|NEWCASTLE|702)|RADIO|STAR 104|COAST FM|TRIPLE M|HIT 101|NOVA|KIIS|2HD|NEWFM|NBN RADIO|SKY NEWS RADIO|RN\b|AM\b|PM\b)/i;
const RADIO_FEEDS = [["2GB Breakfast (Fordham)", "https://www.omnycontent.com/d/playlist/88b564ea-a9a6-4751-910a-a5d800019396/642954e3-8b20-4240-b2f6-a6d501829706/65b6999e-3a26-402f-900b-a6d6016391f3/podcast.rss"],
  ["2GB Drive (O'Keefe)", "https://omny.fm/shows/the-drive-program/playlists/podcast.rss"], ["2GB Mornings", "https://omny.fm/shows/mornings/playlists/podcast.rss"], ["2GB Weekends", "https://omny.fm/shows/2gb-weekends/playlists/podcast.rss"]];
const RELEASE_SITES = [["NSW Liberals", "Opposition", "https://www.nswliberals.org.au/news"], ["NSW Nationals", "Opposition", "https://www.nswnationals.org.au/news"], ["Kellie Sloane", "Opposition", "https://www.kelliesloane.com.au/news"], ["NSW Greens", "Crossbench", "https://greens.org.au/nsw/news"], ["Alex Greenwich MP", "Crossbench", "https://www.alexgreenwich.com/media"], ["Michael Regan MP", "Crossbench", "https://www.michaelregan.com.au/news"],
  ["ClubsNSW", "Organisation", "https://www.clubsnsw.com.au/news-and-media"], ["AHA NSW", "Organisation", "https://www.ahansw.com.au/media"], ["RSL NSW", "Organisation", "https://www.rslnsw.org.au/news/"],
  ["NSW Aboriginal Land Council", "Organisation", "https://alc.org.au/newsroom/"], ["Racing NSW", "Organisation", "https://www.racingnsw.com.au/media-news-premierships/latest-news/"], ["Harness Racing NSW", "Organisation", "https://www.hrnsw.com.au/news"]];
const MON_GOV = /\b(nsw government|minns government|state government|the government|minister for|shadow minister|opposition|policy|legislation|budget|reform|inquiry|parliament)\b/i;
const NOT_POLITICAL = /\b(court appearance|charged with|pleaded guilty|sentenced|arrested|bail|crash|accident|died|death|murder|assault|robbery|fire|flood|weather|sport|match|game|score)\b/i;
function monTags(text) { const t = []; if (MON_MIN.test(text)) t.push("Minister"); for (const [k, re] of Object.entries(MON_PF)) if (re.test(text)) t.push(k); if (MON_PREM.test(text)) t.push("Premier"); if (MON_GOV.test(text) && !t.length) t.push("Government"); return t; }
function isPolitical(text, tags) { if (NOT_POLITICAL.test(text) && !MON_MIN.test(text) && !MON_PREM.test(text)) return false; return tags.length > 0; }
function siteLinks(html, base, own) {
  const out = [], seen = new Set(), host = new URL(base).host.replace(/^www\./, "");
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,400}?)<\/a>/gi)) {
    let u; try { u = new URL(m[1], base); } catch (e) { continue; }
    const title = ent(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (u.host.replace(/^www\./, "") !== host || title.length < 28 || title.length > 200 || seen.has(u.href) || /privacy|terms|cookie|subscribe|login|donate|join|contact|careers|read more/i.test(title)) continue;
    if (!/news|media|release|statement|article|story|post|\/20\d\d\//i.test(u.pathname) || u.href.replace(/\/$/, "") === base.replace(/\/$/, "")) continue;
    seen.add(u.href); out.push({ title, url: u.href, org: own[0], group: own[1] });
  }
  return out.slice(0, 12);
}
async function monitorJob(env, d) {
  let st = {}; try { st = JSON.parse(await env.KV.get("monitor") || "{}"); } catch (e) { }
  const items = st.items || [], have = new Set(items.map(x => x.id)), now = Date.now(), add = [];
  const key = x => String(x.url || x.title).replace(/[?#].*$/, "").slice(0, 300);
  // news: every outlet's stories and the top stories
  for (const o of d.news || []) for (const i of o.items || []) { const tx = `${i.title} ${i.summary || ""}`, tags = monTags(tx); if (isPolitical(tx, tags)) add.push({ src: "News", outlet: o.outlet, title: i.title, summary: i.summary || "", url: i.url, tags }); }
  // the forwarded media summaries (print, online, TV and radio as Isentia labels them) — check once until received
  try { const m = JSON.parse(await env.KV.get("work:media") || "{}"); const today = new Date().toISOString().slice(0, 10); const gotToday = (m.items || []).some(x => x.date && x.date.slice(0, 10) === today); if (!gotToday && now - (st.mediaCheck || 0) > 3600e3) { st.mediaCheck = now; L("media", "waiting for today's summary"); } for (const it of (m.items || []).filter(x => x.date && Date.now() - Date.parse(x.date) < 3 * 864e5)) for (const sec of it.sections || []) for (const p of sec.points || []) {
    const t = typeof p === "string" ? p : p.t, lab = (/^([A-Z0-9 &.'’\-]+?)\s*[–-]/.exec(t) || [])[1] || "", tags = monTags(t); if (!tags.length) continue;
    add.push({ src: MON_RADIO.test(lab) ? "Radio" : /\bTV\b|SKY NEWS|TODAY|SUNRISE|7NEWS|9NEWS|10 NEWS|NBN/i.test(lab) ? "TV" : "Summaries", outlet: lab || it.title, title: t.replace(/^[A-Z0-9 &.'’\-]+?\s*[–-]\s*/, "").slice(0, 220), url: (p && p.u) || "", tags, via: it.title }); } } catch (e) { L("monitor summaries", e.message); }
  // radio: 2GB's talk shows, segment by segment (titles and descriptions)
  for (const [show, u] of RADIO_FEEDS) { try { const x = await getText(u, { headers: { Accept: "application/rss+xml,text/xml" } });
    for (const m of [...x.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 25)) { const g = r => ent(((r.exec(m[1]) || [])[1] || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(); const title = g(/<title>([\s\S]*?)<\/title>/), desc = g(/<description>([\s\S]*?)<\/description>/).replace(/See omnystudio\.com\/listener.*$/i, ""), link = g(/<link>([\s\S]*?)<\/link>/), when = Date.parse(g(/<pubDate>([\s\S]*?)<\/pubDate>/));
      if (!(now - when < 36 * 3600e3) || /full show/i.test(title)) continue; const tags = monTags(`${title} ${desc}`); if (isPolitical(`${title} ${desc}`, tags)) add.push({ src: "Radio", outlet: show, title, summary: desc.slice(0, 260), url: link, tags, when }); } } catch (e) { L("radio feed", show, e.message); } }
  // press releases from party and organisation sites we can read
  let rel = st.releases || []; const relHave = new Set(rel.map(x => x.url)), relAdd = [];
  // what a site already lists the first time we read it is logged as past (kept for the assistant, never shown); after that new links are logged as new
  const base = new Set(st.relSeen || []), first = new Set(st.relSites || []), OPS = /selections?|stewards|gear alteration|scratchings|nominations|acceptances|race ?day|track (rating|report)|trial results|fields? for|apprentices?\b|strategic plan|annual report|network message|jockey|trainer|horse|barrier|odds|favourite|winner|placed|ridden|driven|form guide|race replay|photo finish/i;
  // racing organisations: only governance and infrastructure; drop race-day form and individual horse/jockey/trainer items
  // all portfolios: only governance and infrastructure, and only if it touches the NSW Government, its policies, or will have an impact on government
  const GOV_KEEP = /minister|premier|government|nsw government|parliament|legislation|budget|policy|regulation|inquiry|reform|decision|agency|department|opposition|shadow|mp\b|mlc|critic|attack|demand|call.?out|integrity|funding|grant/i;
  const GOV_IMPACT = /nsw government|minister|premier|parliament|legislation|budget|policy|inquiry|agency|department|opposition|shadow|mp\b|mlc|critic/i;
  await Promise.all(RELEASE_SITES.map(async own => { try { const h = await getText(own[2], { headers: { Accept: "text/html" } }); const ls = siteLinks(h, own[2], own); const isNew = !first.has(own[0]); first.add(own[0]);
    for (const x of ls) { if (relHave.has(x.url) || OPS.test(x.title)) continue; if (!GOV_KEEP.test(x.title) || !GOV_IMPACT.test(x.title)) continue; const past = isNew || base.has(x.url); base.add(x.url); relHave.add(x.url); relAdd.push({ ...x, at: now, tags: monTags(x.title), ...(past ? { past: 1 } : {}) }); } } catch (e) { L("releases", own[0], e.message); } }));
  st.relSeen = [...base].slice(-1500); st.relSites = [...first];
  // a web search three times a day for releases from those whose sites block readers (Liberals, Greens, One Nation, crossbench and campaign groups)
  const t = syd(); if ([8, 13, 18].includes(t.h) && t.min < 30 && !(st.relSearchAt && now - st.relSearchAt < 3 * 3600e3)) { st.relSearchAt = now;
    try { const r = await ai(env, `Find NSW media releases, public statements, social media posts (Facebook, X/Twitter, Instagram) and commentary published in the last 24 hours from Opposition MPs (NSW Liberals and Nationals, including Kellie Sloane and shadow ministers), NSW Greens, independent and crossbench MPs, and stakeholders about the NSW Government or its policies. Sources: NSW Liberal Party and its MPs and shadow ministers, NSW Nationals, NSW Greens, One Nation NSW, Shooters Fishers and Farmers, independent and crossbench MPs, ClubsNSW, AHA NSW, RSL NSW, NSW Aboriginal Land Council, Racing NSW, Greyhound Racing NSW, Harness Racing NSW, Alliance for Gambling Reform, Wesley Mission, and their social media accounts. Only include releases that are about the NSW Government, a minister, the Premier, or government policy and criticism. Ignore the NSW Government's own releases, everyday racing form, individual horses, jockeys, trainers, race results, other states, federal-only, and overseas. Use the web. Return ONLY JSON {"items":[{"org":"","group":"Opposition|Crossbench|Party|Organisation","title":"","url":"https://...","date":"YYYY-MM-DD"}]} — real releases only, with their own URLs; at most 15.`, `Today is ${t.y}-${String(t.m).padStart(2, "0")}-${String(t.d).padStart(2, "0")} (Sydney).`, 1500, "cheap", { web: 8 });
      for (const x of (r.items || []).filter(x => x && /^https:\/\//.test(x.url || "") && x.title)) if (!relHave.has(x.url)) { relHave.add(x.url); relAdd.push({ org: String(x.org).slice(0, 60), group: String(x.group || "Party").slice(0, 20), title: String(x.title).slice(0, 200), url: x.url, at: now, tags: monTags(x.title), searched: 1 }); } } catch (e) { L("releases search", e.message); } }
  // tone, for anything new that touches the Minister, his portfolios or the Premier (releases too)
  const tk = x => String(x.title).toLowerCase().replace(/[^a-z0-9 ]/g, "").slice(0, 80), haveT = new Set(items.map(tk));
  const fresh = add.filter(x => !have.has(key(x)) && !haveT.has(tk(x)) && haveT.add(tk(x))).map(x => ({ ...x, id: key(x), at: x.when || now }));
  const judge = [...fresh, ...relAdd.filter(x => x.tags.length && !x.past)].slice(0, 30);
  if (judge.length) { try { const r = await ai(env, `You brief the office of David Harris, NSW Minister for Gaming and Racing, Aboriginal Affairs and Treaty, Veterans, Medical Research, and the Central Coast (Labor government, Premier Chris Minns). For each numbered item: "nsw": true ONLY if it is specifically about (1) the NSW Government, its ministers or the Premier, (2) one of Harris's portfolios (Gaming and Racing, Aboriginal Affairs and Treaty, Veterans, Medical Research, Central Coast) and a NSW Government decision, policy, agency, budget, legislation or inquiry in that portfolio, or (3) criticism of the NSW Government, a minister or the Premier. Include commentary, opinion pieces, editorials and analysis about the NSW Government or its policies. False for everything else — other states, federal-only, overseas, local crime, court, accidents, sport, weather, general Indigenous mentions unrelated to NSW Government policy, general veterans mentions unrelated to NSW Government, general medical research unrelated to NSW Government, and anything that does not involve the NSW Government, its ministers or the Premier. "tone": "adverse" ONLY when someone attacks, faults or demands answers from the NSW Government, a minister or the Premier. "positive" for praise or a win. "target": "minister", "premier", "government" or "other". Return ONLY JSON {"r":[{"i":0,"nsw":true,"tone":"","target":"","why":""}]}.`, judge.map((x, i) => `${i}. [${x.src || x.org}] ${x.title}${x.summary ? " — " + x.summary.slice(0, 200) : ""}`).join("\n"), 1800, "cheap");
      for (const v of r.r || []) { const x = judge[v.i]; if (!x) continue; if (v.nsw === false) x.notNsw = true; if (v.tone) { x.tone = v.tone; x.target = v.target; x.why = String(v.why || "").slice(0, 120); } } } catch (e) { L("monitor tone", e.message); } }
  // push: adverse and aimed at the Minister, once each
  // no pushes: adverse mentions are logged quietly (today's show on the Work page; the history is there for the assistant when asked)
  // NSW only: mentions judged to be about another state, federal-only or overseas are dropped
  const STRICT = /\b(nsw government|chris minns|minns|david harris|harris|gaming minister|racing minister|premier|minister for|shadow minister|opposition|nsw parliament|nsw legislation|nsw budget)\b/i;
  st.items = [...fresh.filter(x => !x.notNsw), ...items.filter(x => !x.notNsw)].filter(x => STRICT.test(x.title || "") && now - x.at < 14 * 864e5).slice(0, 400);
  // releases: keep only those about the NSW Government or a NSW Government responsibility
  st.releases = [...relAdd.filter(x => !x.notNsw && x.group !== "Government"), ...rel.filter(x => !x.notNsw && x.group !== "Government")].filter(x => STRICT.test(x.title || "") && now - x.at < 90 * 864e5).slice(0, 1200); st.at = now;
  // notify when a politician or political party posts a release in a portfolio area
  const PARTY = /^(Opposition|Crossbench|Party)$/i, POLITICIAN = /\b(mp|mlc|minister|shadow|party|greens|liberal|labor|nationals|one nation)\b/i;
  for (const x of relAdd.filter(r => !r.past && !r.notNsw && r.tags && r.tags.length && (PARTY.test(r.group) || POLITICIAN.test(r.org || "")))) {
    try { await pushAll(env, { title: `${x.org}: ${x.tags[0] || "portfolio"}`, body: x.title.slice(0, 180), url: x.url, tag: "rel-" + (x.url || x.title).slice(-40) }); } catch (e) { L("release push", e.message); }
  }
  await env.KV.put("work:monitor", JSON.stringify(st)); await env.KV.put("monitor", JSON.stringify(st));
  L("monitor: new mentions", fresh.length, "releases", relAdd.filter(x => !x.past).length, "past", relAdd.filter(x => x.past).length, "judged", judge.length);
}

// ---- Notice and business papers, Today in the House, and Budget Estimates: the Sync Work Digest bookmark brings the documents
// (Parliament's site only opens in a real browser); here they're read for anything touching the Minister or his portfolios ----
// a portfolio tag only stands if it really is one of Minister Harris's portfolios (or names him); anything else is dropped,
// so another minister's business can't be marked as his
const HARRIS_PF = [["Gaming and Racing", /gaming|\bgambl|\bracing|racecourse|wager|pokies|poker machine|\bclubs?\b|\bcasino|greyhound|harness|thoroughbred|betting|bookmaker|\btab\b|\bkeno|\blotter|liquor and gaming|cashless/i], ["Aboriginal Affairs and Treaty", /aboriginal|first nations|treaty|indigenous|closing the gap|land council|native title/i], ["Veterans", /veteran|anzac|ex-service|\brsl\b|defence force|remembrance/i], ["Medical Research", /medical research|clinical trial|health and medical research/i], ["Central Coast", /\b(?:central coast|gosford|wyong|the entrance|terrigal|woy woy|tuggerah|erina|umina|ettalong|kincumber|toukley|budgewoi|lake haven|kariong|ourimbah|wamberal)\b/i]];
const HARRIS_STRONG = [["Gaming and Racing", /gaming|\bgambl|poker machine|pokies|wager|\bracing|racecourse|greyhound|harness racing|\bcasino|\bTAB\b|\bkeno|bookmaker|cashless/i], ["Aboriginal Affairs and Treaty", /aboriginal|first nations|\btreaty\b|closing the gap|land council|native title/i], ["Veterans", /veteran|\banzac\b|\brsl\b|war widow/i], ["Medical Research", /medical research/i], ["Central Coast", /\b(?:central coast|gosford|wyong|the entrance|terrigal|woy woy|tuggerah|erina|umina|ettalong|kincumber|toukley|budgewoi|lake haven|kariong|ourimbah|wamberal|empire bay|long jetty|bateau bay|avoca beach|copacabana nsw|central coast mariners)\b/i]];
const NOT_NSW = /victoria|queensland|tasmania|western australia|south australia|northern territory|\bQLD\b|\bVIC\b|\bTAS\b/i;
// Central Coast means the NSW Central Coast only: a title that names another state is not it
const ccOk = (name, t) => name !== "Central Coast" || !NOT_NSW.test(t);
function strongPf(t) { for (const [name, re] of HARRIS_STRONG) if (re.test(t) && ccOk(name, t)) return name; return ""; }
function harrisPf(pf, title) {
  const p = String(pf || ""), t = String(title || "");
  // portfolio first, never a "Minister" bucket: an item tagged for the Minister (e.g. an SO52 on the Greyhound Capital Grants Program) goes under the portfolio its subject belongs to
  if (!p || /harris|^minister$/i.test(p)) return strongPf(t);
  for (const [name, re] of HARRIS_PF) if (new RegExp(name.split(" ")[0], "i").test(p) && re.test(t) && ccOk(name, t)) return name;
  return strongPf(t);
}
const PAPER_TITLE_SYS = `You check items from a NSW Parliament paper for the office of David Harris, NSW Minister for Gaming and Racing, Aboriginal Affairs and Treaty, Veterans, Medical Research, and the Central Coast.
Each item has been matched to one portfolio by keyword. For each, decide "keep": true only if that portfolio area is the main subject of the item; false when it is only mentioned along the way. When unsure, false.

Portfolio purview (based on NSW Government responsibilities):
- Gaming and Racing: regulation of liquor, gambling, casinos, wagering, lotteries and registered clubs (Liquor & Gaming NSW); gambling harm minimisation (Office of Responsible Gambling); thoroughbred, harness and greyhound racing governance and legislation (Office of Racing); casino regulation (NSW Independent Casino Commission); liquor and gaming authority (ILGA); greyhound welfare and integrity (GWIC). Not general hospitality, tourism or sport.
- Aboriginal Affairs and Treaty: Aboriginal Affairs NSW; Aboriginal Land Rights Act; Treaty process and consultations; Closing the Gap; Aboriginal languages, cultural heritage, land rights, native title; Aboriginal business and economic development; healing and community governance. Not general Indigenous mentions in unrelated policy.
- Veterans: Office for Veterans Affairs; NSW Veterans Strategy; veteran wellbeing, hubs, support services; Anzac and Remembrance commemorations; RSL, Legacy, War Widows engagement. Not general defence or federal DVA matters unless they involve NSW Government action.
- Medical Research: Office for Health and Medical Research; NSW Health Research and Innovation Strategy; clinical trials; research funding and grants; research infrastructure and facilities; medical research partnerships. Not general health services, hospitals or clinical care (those are the Minister for Health).
- Central Coast: the Central Coast region of NSW only (Gosford, Wyong, The Entrance, Terrigal, Woy Woy, Tuggerah, Erina and surrounds). Regional coordination of government services, infrastructure and investment for the Coast. Not the Central West, Riverina, Hunter, Mid North Coast or anywhere else.

Also write "title": a plain-English title of at most 10 words saying what the item is about (e.g. "Order for papers: Greyhound Capital Grants Program"). Keep the given title if it already says this.
And "today": the routine of business for the sitting day from the opening pages, in order (max 15), each {"time":"e.g. 9.30 am or empty","item":"a few words"}; empty if none.
Return ONLY JSON {"items":[{"no":"...","keep":true,"title":"..."}],"today":[...]}`;
function heurTitle(x) {
  const t = String(x.text || "").replace(/^.*? to move—\s*/, "");
  let m = /standing order 52.*?relating to (?:the )?(.{6,90}?)(?:,| and any| announced|\.|$)/i.exec(t); if (m) return "Order for papers: " + m[1];
  m = /bring in a bill for an Act to (.{6,90}?)(?:;|\.|$)/i.exec(t); if (m) return "Bill to " + m[1];
  m = /notes that:?\s*(?:\(a\)\s*)?(.{6,90}?)(?:,|;|\.|$)/i.exec(t); return (m ? m[1] : t.slice(0, 90)).replace(/^./, c => c.toUpperCase());
}
const isFullItem = x => / to move—/.test(x.text || "") && String(x.text).length > 200;
// earlier papers the sync saw on the Parliament site (address, date, number), newest first
async function olderPapers(env, k, doc) {
  const out = [], seen = new Set(), add = (u, d, no) => { no = String(no || ""); if (!u || !d || !no || seen.has(no) || !/^https:\/\/files\.parliament\.nsw\.gov\.au\//.test(u)) return; seen.add(no); out.push({ u, d, no }); };
  for (const x of doc.older || []) add(x.u, x.d, x.no);
  try { const dg = JSON.parse(await env.KV.get("work:paperdiag") || "{}"); for (const x of dg.d || []) if (x.house === k) for (const s of x.sample || []) { const m = /(\d{1,2} [A-Z][a-z]+ \d{4}) Number: (\d+)/.exec(s.t || ""); if (m) add(s.u, isoD(m[1]), m[2]); } } catch (e) { }
  return out.sort((a, b) => b.d.localeCompare(a.d));
}
const isoD = s => { const M = "january february march april may june july august september october november december".split(" "), m = /(\d{1,2}) (\w+) (\d{4})/.exec(s || ""); const i = m ? M.indexOf(m[2].toLowerCase()) + 1 : 0; return i ? `${m[3]}-${String(i).padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""; };
async function paperFull(env, k, P, doc, L) {
  const key = "work:paperfull:" + k; let st = { read: {}, items: {} }; try { st = JSON.parse(await env.KV.get(key) || "") || st; } catch (e) { }
  const keep = (pp, pno, src) => { for (const x of pp.items) if (isFullItem(x) && !st.items[x.no]) st.items[x.no] = { pno, page: x.page, src, t: String(x.text).slice(0, 2500), g: x.given }; };
  keep(P, P.no, doc.url); st.read[P.no] = 1;
  const older = await olderPapers(env, k, doc); let n = 0;
  for (const x of P.items) {
    if (x.kind !== "Notice of motion" || isFullItem(x) || st.items[x.no] || !x.given || n >= 12) continue;
    // the first paper printed after notice was given
    const tgt = older.filter(o => o.d > x.given && o.no !== P.no).sort((a, b) => a.d.localeCompare(b.d))[0];
    if (!tgt || st.read[tgt.no]) continue;
    n++; st.read[tgt.no] = 1;
    try {
      const r = await fetch(tgt.u, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh) daily-digest9568@agentmail.to", Accept: "application/pdf,*/*" } });
      if (!r.ok || !/pdf|octet/i.test(r.headers.get("content-type") || "")) { L("paper older", k, tgt.no, r.status); continue; }
      const u8 = new Uint8Array(await r.arrayBuffer()); let bs = ""; for (let i = 0; i < u8.length; i += 32768) bs += String.fromCharCode.apply(null, u8.subarray(i, i + 32768));
      await env.KV.put(`work:paperpdf:${k}:${tgt.no}`, btoa(bs), { expirationTtl: 45 * 86400 });
      keep(parsePaper(await pdfLines(u8), k), tgt.no, tgt.u); L("paper older", k, tgt.no, "read");
    } catch (e) { L("paper older", k, tgt.no, e.message); }
  }
  const live = new Set(P.items.map(x => x.no)); for (const no of Object.keys(st.items)) if (!live.has(no)) delete st.items[no];
  await env.KV.put(key, JSON.stringify(st));
  return st;
}
async function readPaper(env, doc, k, L) {
  const bin = atob(doc.data), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const pages = await pdfLines(u8), P = parsePaper(pages, k);
  L("paper parse", k, "pages", pages.length, "items", P.items.length, "no", P.no, P.date);
  if (P.items.length < 10 || !P.no) return null;
  // Short-form notices ("5600 GOSFORD WATERFRONT—MS LIESL TESCH (Notice given …)") carry their full text only on the paper printed the
  // sitting day after notice was given. Find that paper, read it once, and keep each motion's full text and where it is.
  try { await env.KV.put(`work:paperpdf:${k}:${P.no}`, doc.data, { expirationTtl: 45 * 86400 }); } catch (e) { }
  const full = await paperFull(env, k, P, doc, L);
  for (const x of P.items) { const f = x.kind === "Notice of motion" && !isFullItem(x) && full.items[x.no]; if (f) { x.text = f.t; x.full = { pno: f.pno, page: f.page, src: f.src }; } }
  const cand = P.items.map(x => { const c = classify(x); return { ...x, pf: c[0], inTitle: c[1] }; }).filter(x => x.pf);
  let out = { items: [], today: [] };
  try {
    const head = pages.slice(0, 2).map(p => p.map(l => l.t).join("\n")).join("\n").slice(0, 5000);
    out = await ai(env, PAPER_TITLE_SYS, `Opening pages:\n${head}\n\nItems:\n` + cand.map(x => `#${x.no} [${x.pf}] ${x.title ? "Title: " + x.title + " — " : ""}${String(x.text).slice(0, 1400)}`).join("\n\n"), 6000, "cheap", { model: "google/gemini-3.5-flash-lite" }) || out;
  } catch (e) { L("paper titles", k, e.message); }
  const A = {}; for (const a of out.items || []) A[String(a.no).replace(/\D+/g, "")] = a;
  const items = cand.filter(x => x.inTitle || !A[x.no] || A[x.no].keep !== false).map(x => ({ no: x.no, kind: x.kind, title: String(x.title || (A[x.no] && A[x.no].title) || heurTitle(x)).slice(0, 200), member: x.member || "", page: x.page, given: x.given, pf: x.pf, text: String(x.text || "").slice(0, 1500), ...(x.full ? { full: x.full } : {}) }))
    .filter((x, i, Z) => Z.findIndex(y => y.no === x.no && y.kind === x.kind) === i);
  return { paperNo: P.no, date: P.date, lastGiven: P.items.map(x => x.given).filter(g => g && (!P.date || g <= P.date)).sort().pop() || "", sitting: true, today: Array.isArray(out.today) ? out.today : [], items };
}
const PAPER_SYS = `You read a NSW Parliament paper (Legislative Assembly Business Paper or Legislative Council Notice Paper) for the office of David Harris, Minister for Gaming and Racing, Aboriginal Affairs and Treaty, Veterans, Medical Research, and the Central Coast.
Return ONLY JSON {"paperNo":"the paper's number, e.g. 87","date":"YYYY-MM-DD (the sitting day the paper is for)","sitting":true|false,"today":[{"time":"e.g. 9.30 am or empty","item":"the order of business, in a few words"}],"items":[{"no":"item or notice number","kind":"Notice of motion|Order of the day|Bill|Committee|Petition|Motion|Other","title":"short title","member":"who moved or gave notice, or empty","page":the PDF page number it is on (1 = first page),"given":"YYYY-MM-DD: the date the notice was given or the item first appeared, as printed with the item (e.g. 'Notice given 12 November 2026', 'Notice given on 3 December'), else empty","pf":"which of the Minister's portfolios it touches, even in part (a motion, bill, petition, committee or order of the day about gambling, poker machines, clubs, racing, wagering, Aboriginal affairs, Treaty, veterans, medical research or the Central Coast), 'Minister' if it names David Harris, else empty"}]}
"items" = EVERY item on the paper, from every page, in paper order (notices of motion, orders of the day, bills as kind "Bill", petitions, committee items), keeping each title short. Leave out questions and anything shown as passed, agreed to, negatived, withdrawn or otherwise disposed of. Tag "pf" on every item that touches one of the Minister's portfolios, even in part; when in doubt, tag it. "today" = the routine of business for that day, in order (max 15).
Portfolio areas: gaming, gambling, clubs, pubs, liquor, casinos, racing, greyhounds, harness, wagering; Aboriginal affairs, Treaty, land rights, Closing the Gap; veterans, Anzac, RSL; medical research; the Central Coast.`;
const pkey = x => x.no ? `n|${String(x.no).replace(/\D+/g, "")}` : `${String(x.kind || "").toLowerCase()}|${String(x.title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
async function papersJob(env, L) {
  let raw = {}; try { raw = JSON.parse(await env.KV.get("work:papersraw") || "{}"); } catch (e) { }
  let st = {}; try { st = JSON.parse(await env.KV.get("work:papers") || "{}"); } catch (e) { }
  let changed = false;
  for (const doc of raw.docs || []) {
    const k = doc.house; const prev = (st.houses || {})[k] || {};
    if (prev.src === doc.url && prev.got === doc.got) continue;
    try {
      // sent as an address only (the PDFs sit on files.parliament.nsw.gov.au): fetch it here
      if (doc.kind === "url") { try { const fr = await fetch(doc.url, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh) daily-digest9568@agentmail.to", Accept: "application/pdf,*/*" } }); const ct = fr.headers.get("content-type") || ""; L("papers fetch", doc.house, fr.status, ct);
          if (!fr.ok || !/pdf|octet/i.test(ct)) continue; const u8 = new Uint8Array(await fr.arrayBuffer()); let bs = ""; for (let i = 0; i < u8.length; i += 32768) bs += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); doc.data = btoa(bs); doc.kind = "pdf"; await env.KV.put("work:paperpdf:" + doc.house, doc.data, { expirationTtl: 21 * 86400 }); await env.KV.put("work:paperpdf:" + doc.house + ":src", doc.url, { expirationTtl: 21 * 86400 }); } catch (e) { L("papers fetch", doc.house, e.message); continue; } }
      // Read the PDF by rule (every numbered item, its page and the date notice was given), match the portfolios by rule, then one small AI pass
      // only to title the matched items and drop passing mentions. The old whole-paper AI read is the fallback if the PDF can't be parsed.
      let r = null, items = null;
      if (doc.kind === "pdf") { try { r = await readPaper(env, doc, k, L); items = r && r.items; } catch (e) { L("paper parse", k, e.message); } }
      if (!items || items.length < 3) {
        r = doc.kind === "pdf" ? await ai(env, PAPER_SYS, `${doc.title} (${doc.house}), ${doc.url}`, 20000, "cheap", { file: { b64: doc.data, name: "paper.pdf" } }) : await ai(env, PAPER_SYS, `${doc.title} (${doc.house}), ${doc.url}\n\n${String(doc.data).slice(0, 180000)}`, 20000, "cheap", { file: null, model: "google/gemini-3.5-flash-lite" });
        items = (r.items || []).filter(x => x && x.title && !/question/i.test(x.kind || "")).slice(0, 1000).map(x => ({ no: String(x.no || "").replace(/\D+/g, "").slice(0, 12), kind: String(x.kind || "Other").slice(0, 40), title: String(x.title).slice(0, 200), member: String(x.member || "").slice(0, 60), page: Math.max(0, Math.min(999, parseInt(x.page) || 0)), given: /^\d{4}-\d{2}-\d{2}$/.test(x.given || "") ? x.given : "", pf: harrisPf(x.pf, x.title) })).filter(x => x.pf).filter((x, i, A) => !x.no || A.findIndex(y => y.no === x.no) === i);
        if (!(r.items || []).length || !String(r.paperNo || "").trim()) { L("paper", k, "empty read, kept previous", JSON.stringify(r).slice(0, 300)); await env.KV.put("work:paperdiag:" + k, JSON.stringify(r).slice(0, 4000)); continue; }
      }
      const no = String(r.paperNo || "").replace(/^no\.?\s*/i, "").slice(0, 10), date = r.date || doc.date || "";
      // "new" = notice given since the previous paper (by the date printed with each item); items keyed by their notice number so a reworded title isn't mistaken for a new item.
      // Without a printed date, fall back to the first paper it was seen on; re-reading the same paper never makes anything new.
      const same = prev.no && prev.no === no, pd = same ? prev.prevDate : prev.date, lastGiven = r.lastGiven || items.map(x => x.given).filter(Boolean).sort().pop() || "";
      // new since the previous paper; when that isn't known, the last sitting week's notices (within 6 days of the latest notice on the paper)
      const cut = pd && pd < date ? pd : (lastGiven ? new Date(Date.parse(lastGiven) - 7 * 864e5).toISOString().slice(0, 10) : "");
      // "new" = first printed on this paper: not on the previous paper when we have it, otherwise notice given on the latest notice day on this paper
      const prevItems = same ? (prev.prevItems || []) : (prev.items || []), had = new Set(prevItems.map(pkey)), now = new Set(items.map(pkey)), seen = {};
      for (const x of items) x.first = (prevItems.length ? !had.has(pkey(x)) : (x.given && x.given === lastGiven)) ? { no: "", date: x.given || date } : null;
      const expired = prevItems.filter(x => !now.has(pkey(x))).slice(0, 60);
      const next = { src: doc.url, got: doc.got, title: doc.title, no, date, sitting: r.sitting !== false, today: (r.today || []).slice(0, 15), items, seen, expired, prevItems: prevItems.map(x => ({ no: x.no, kind: x.kind, title: x.title, pf: x.pf })), prevNo: (prev.no === no ? prev.prevNo : prev.no) || "", prevDate: (prev.no === no ? prev.prevDate : prev.date) || "", at: Date.now() };
      (st.houses = st.houses || {})[k] = next; changed = true; L("paper", k, next.no, next.date, "items", next.items.length, "new", items.filter(x => x.first).length, "expired", expired.length);
    } catch (e) { L("paper", k, e.message); }
  }
  // Budget Estimates: the committee page he tapped the bookmark on, re-read at every sync
  if (raw.est && raw.est.got && raw.est.got !== (st.est && st.est.got)) {
    try {
      const r = await ai(env, `You read a NSW Legislative Council Budget Estimates committee page (text and its document links) for the office of David Harris (Minister for Gaming and Racing, Aboriginal Affairs and Treaty, Veterans, Medical Research, Central Coast). Find his hearing(s) and what has been published for them. Return ONLY JSON {"hearings":[{"date":"YYYY-MM-DD","time":"e.g. 9.15 am - 5.30 pm, only if the page gives it","portfolio":"","committee":"","room":""}],"docs":[{"kind":"Transcript|Supplementary questions|Questions on notice|Answers|Other","title":"","date":"YYYY-MM-DD published or empty","url":""}]} — only items for his portfolios/hearings. A hearing counts only once the page shows its date for his portfolio.`,
        `Page: ${raw.est.url}\n\n${String(raw.est.text).slice(0, 60000)}\n\nLinks:\n${(raw.est.links || []).slice(0, 300).map(x => `${x.t} | ${x.u}`).join("\n")}`, 3000, "smart");
      const prevDocs = new Set(((st.est && st.est.docs) || []).map(x => x.url || x.title));
      const docs = (r.docs || []).filter(x => x && x.title).map(x => ({ ...x, seen: prevDocs.has(x.url || x.title) ? ((st.est.docs || []).find(y => (y.url || y.title) === (x.url || x.title)) || {}).seen : Date.now() }));
      for (const x of docs.filter(x => !prevDocs.has(x.url || x.title) && /supplementary|questions on notice/i.test(x.kind) && st.est)) await pushAll(env, { title: `Budget Estimates: ${x.kind} published`, body: `${x.title}. Answers due in 21 days.`, url: x.url || PAGE + "/work#estimates", tag: "est-" + (x.url || x.title).slice(-40) }, { topic: "estimates", ttl: 86400 }).catch(() => { });
      st.est = { url: raw.est.url, got: raw.est.got, hearings: (r.hearings || []).slice(0, 8), docs: docs.slice(0, 40), at: Date.now() }; changed = true; L("estimates", JSON.stringify(st.est.hearings), docs.length);
    } catch (e) { L("estimates", e.message); }
  }
  // previous 6 papers for each house, so the AI has more data
  for (const doc of raw.docs || []) {
    const k = doc.house, older = (doc.older || []).slice(0, 6);
    if (!older.length) continue;
    const key = "work:papersold:" + k; let old = {}; try { old = JSON.parse(await env.KV.get(key) || "{}"); } catch (e) { }
    const have = new Set(Object.keys(old));
    for (const o of older) {
      if (have.has(o.no) || !o.u) continue;
      try {
        const r = await fetch(o.u, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh) daily-digest9568@agentmail.to", Accept: "application/pdf,*/*" } });
        if (!r.ok || !/pdf|octet/i.test(r.headers.get("content-type") || "")) continue;
        const u8 = new Uint8Array(await r.arrayBuffer()); let bs = ""; for (let i = 0; i < u8.length; i += 32768) bs += String.fromCharCode.apply(null, u8.subarray(i, i + 32768));
        const pages = await pdfLines(u8), P = parsePaper(pages, k);
        if (P.items && P.items.length > 5) {
          old[o.no] = { no: o.no, date: o.d, items: P.items.slice(0, 200).map(x => ({ no: x.no, kind: x.kind, title: String(x.title || "").slice(0, 200), text: String(x.text || "").slice(0, 800), page: x.page })) };
          await env.KV.put(`work:paperpdf:${k}:${o.no}`, btoa(bs), { expirationTtl: 45 * 86400 });
          L("paper old", k, o.no, P.items.length);
        }
      } catch (e) { L("paper old", k, o.no, e.message); }
    }
    await env.KV.put(key, JSON.stringify(old));
  }
  if (changed) await env.KV.put("work:papers", JSON.stringify(st));
}

// ---- Story tracker: stories pinned from the Work page (or the assistant) are followed across the news, mentions, media summaries and releases ----
async function storiesJob(env, L) {
  let S = []; try { S = JSON.parse(await env.KV.get("work:stories") || "[]"); } catch (e) { }
  const live = S.filter(x => x && !x.off); if (!live.length) return;
  let d = {}, mon = {}, med = {}; try { d = JSON.parse(await env.KV.get("live") || "{}"); if (!d.news) d = JSON.parse(await env.KV.get("data") || "{}"); } catch (e) { }
  try { mon = JSON.parse(await env.KV.get("work:monitor") || "{}"); } catch (e) { } try { med = JSON.parse(await env.KV.get("work:media") || "{}"); } catch (e) { }
  const now = Date.now(), C = [], seenU = new Set(), push = x => { const u = x.url || x.title; if (!x.title || seenU.has(u)) return; seenU.add(u); C.push(x); };
  for (const o of d.news || []) for (const x of o.items || []) push({ src: "News", outlet: o.outlet, title: x.title, url: x.url, text: x.summary || "" });
  for (const x of mon.items || []) if (now - x.at < 3 * 864e5) push({ src: x.src || "Mention", outlet: x.outlet || "", title: x.title, url: x.url, text: x.summary || x.why || "", at: x.at });
  for (const x of mon.releases || []) if (!x.past && now - x.at < 3 * 864e5) push({ src: "Release", outlet: x.org, title: x.title, url: x.url, text: "", at: x.at });
  for (const m of (med.items || []).slice(0, 6)) for (const sec of m.sections || []) for (const pt of sec.points || []) push({ src: "Summary", outlet: m.title, title: String(pt.t || "").slice(0, 220), url: pt.u, text: "" });
  let changed = false;
  for (const st of live) {
    // a new story: work out how to recognise it
    if (!st.terms) {
      try { const r = await ai(env, `Someone in a NSW Minister's office wants to follow a news story. From what they pinned, give the terms that identify THIS story (names, places, specific phrases; not generic words like "government" or "NSW"), and one line on what it's about. Return ONLY JSON {"terms":["..."],"about":"..."} with 4-10 terms, lowercase.`, `${st.title}${st.seed && st.seed.title && st.seed.title !== st.title ? "\nPinned item: " + st.seed.title : ""}`, 600, "cheap");
        st.terms = (r.terms || []).map(x => String(x).toLowerCase().slice(0, 60)).filter(Boolean).slice(0, 10); st.about = String(r.about || "").slice(0, 200); changed = true; } catch (e) { L("story terms", e.message); continue; }
      if (st.seed && st.seed.title) { (st.updates = st.updates || []).push({ at: st.created || now, src: st.seed.src || "Pinned", outlet: st.seed.outlet || "", title: st.seed.title, url: st.seed.url || "", note: "Pinned" }); }
    }
    const have = new Set((st.updates || []).map(x => x.url || x.title)), terms = st.terms || [];
    const cand = C.filter(x => !have.has(x.url || x.title)).map(x => { const t = (x.title + " " + x.text).toLowerCase(); return { x, n: terms.filter(w => t.includes(w)).length }; }).filter(o => o.n).sort((a, b) => b.n - a.n).slice(0, 25).map(o => o.x);
    if (!cand.length) continue;
    try {
      const r = await ai(env, `You follow one news story for a NSW Minister's office. Story: "${st.title}"${st.about ? " — " + st.about : ""}. Recent updates: ${(st.updates || []).slice(-4).map(u => u.note || u.title).join(" | ") || "none"}.
For each numbered item, decide if it is genuinely about THIS story (not just a shared word). For those that are, give a note under 15 words saying what's new in it. Return ONLY JSON {"hits":[{"i":0,"note":""}],"state":"one sentence: where the story stands now, or empty if nothing new"}.`, cand.map((x, i) => `${i}. [${x.outlet || x.src}] ${x.title}${x.text ? " — " + x.text.slice(0, 200) : ""}`).join("\n"), 1500, "cheap");
      const hits = (r.hits || []).filter(h => cand[h.i]).map(h => ({ at: cand[h.i].at || now, src: cand[h.i].src, outlet: cand[h.i].outlet || "", title: cand[h.i].title, url: cand[h.i].url || "", note: String(h.note || "").slice(0, 140) }));
      if (hits.length) { st.updates = [...(st.updates || []), ...hits].slice(-80); st.last = now; if (r.state) st.state = String(r.state).slice(0, 260); changed = true; L("story", st.title, "+" + hits.length); }
    } catch (e) { L("story", st.title, e.message); }
  }
  // quiet stories (two weeks without an update) fold away by themselves
  for (const st of live) if (!st.quiet && now - (st.last || st.created || now) > 14 * 864e5) { st.quiet = 1; changed = true; }
  if (changed) { let cur = []; try { cur = JSON.parse(await env.KV.get("work:stories") || "[]"); } catch (e) { }
    const byId = new Map(S.map(x => [x.id, x])); await env.KV.put("work:stories", JSON.stringify(cur.map(x => byId.get(x.id) && !x.off ? { ...byId.get(x.id), off: x.off } : x))); }
}

// Greater Sydney only: NSW, and not a regional town or interstate city
const NOT_SYD = /\b(Newcastle|Wollongong|Central Coast|Gosford|Byron|Lismore|Canberra|ACT|Melbourne|Brisbane|Adelaide|Perth|Hobart|Blue Mountains|Katoomba|Orange|Bathurst|Albury|Wagga|Port Macquarie|Coffs Harbour|Tamworth|Dubbo|Maitland|Kiama|Nowra)\b/i;
const sydOnly = x => (!x.state || /^NSW$/i.test(x.state)) && !NOT_SYD.test(`${x.where || ""} ${x.name || ""}`);
// ---- Records & Festivals: deals, sales and in-store events at Sydney record shops, and music festivals coming up in NSW (once a day) ----
async function recfestJob(env, L) {
  const t = syd(), today = `${t.y}-${String(t.m).padStart(2, "0")}-${String(t.d).padStart(2, "0")}`;
  let artists = []; try { artists = JSON.parse(await env.KV.get("artists") || "[]"); } catch (e) { }
  let prev = {}; try { prev = JSON.parse(await env.KV.get("recfest") || "{}"); } catch (e) { }
  const out = { at: Date.now(), deals: [], fests: prev.fests || [] };
  // Sydney record shops only (Rhys asked for Sydney, not wherever he is)
  const area = ""; out.area = "Sydney";
  try {
    const r = await ai(env, `Find current deals at independent record shops in Greater Sydney only (no shops elsewhere in NSW or interstate, no online-only stores): sales, discount codes, clearance, Record Store Day or record fair dates, in-store performances and signings, and notable new vinyl pressings in stock. Use the web. Only things current or upcoming as of today, with each item's own page.
Return ONLY JSON {"items":[{"shop":"","title":"what the deal or event is, short","detail":"one line: how much off, which dates, conditions","date":"YYYY-MM-DD or empty","ends":"YYYY-MM-DD or empty","kind":"Sale|Event|Fair|Record Store Day|New release","url":"https://..."}]} — at most 12, real items only.`, `Today is ${today} (Sydney).`, 4000, "smart", { web: 8 });
    const items = (r.items || []).filter(x => x && x.title && /^https:\/\//.test(x.url || "") && !(x.ends && x.ends < today)).slice(0, 12);
    if (items.length) out.deals = [...items.map(x => ({ shop: String(x.shop || "").slice(0, 60), title: String(x.title).slice(0, 140), detail: String(x.detail || "").slice(0, 200), date: x.date || "", ends: x.ends || "", kind: String(x.kind || "Sale").slice(0, 20), url: x.url })), ...(prev.area === out.area ? prev.deals || [] : []).filter(d => !(d.ends && d.ends < today) && !items.some(x => x.url === d.url) && Date.now() - (prev.at || 0) < 7 * 864e5)].slice(0, 14);
    L("records", out.deals.length, "raw", (r.items || []).length, JSON.stringify(r).slice(0, 300));
  } catch (e) { L("records", e.message); }
  if (!out.deals.length && prev.area === out.area) out.deals = prev.deals || [];
  try {
    const r = await ai(env, `Find record fairs and record events in Greater Sydney only in the next six months: vinyl and record fairs, record markets and swap meets, Record Store Day and RSD Black Friday events at Sydney shops, record-label pop-ups and crate-digging events. Nothing outside Greater Sydney. Use the web. Dates, venue and town, what's on (number of stallholders, entry fee, highlights), and the event's own page.
Return ONLY JSON {"items":[{"name":"","start":"YYYY-MM-DD","end":"YYYY-MM-DD","where":"venue, town","state":"NSW|VIC|QLD|...","headliners":["short highlights, e.g. 60+ stalls, free entry"],"status":"e.g. free entry, $5 entry","url":"https://..."}]} — at most 12, real events only, soonest first. No music festivals.`, `Today is ${today} (Sydney).`, 4000, "smart", { web: 8 });
    const items = (r.items || []).filter(x => x && x.name && /^\d{4}-\d{2}-\d{2}$/.test(x.start || "") && (x.end || x.start) >= today && sydOnly(x) && !/festival of music|music festival/i.test(x.name)).slice(0, 12);
    if (items.length || !(prev.kind === "fairs")) out.fests = items.map(x => ({ name: String(x.name).slice(0, 80), start: x.start, end: /^\d{4}-\d{2}-\d{2}$/.test(x.end || "") ? x.end : x.start, where: String(x.where || "").slice(0, 100), state: String(x.state || "NSW").slice(0, 4), headliners: (x.headliners || []).map(String).slice(0, 4), matches: [], status: String(x.status || "").slice(0, 40), url: /^https:\/\//.test(x.url || "") ? x.url : "" })).sort((a, b) => a.start.localeCompare(b.start));
    out.kind = "fairs";
    // searches find different events each time: keep earlier finds that are still to come
    if (prev.kind === "fairs") { const key = f => f.name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 30) + f.start; const have = new Set(out.fests.map(key));
      out.fests = [...out.fests, ...(prev.fests || []).filter(f => (f.end || f.start) >= today && !have.has(key(f)) && sydOnly(f))].sort((a, b) => a.start.localeCompare(b.start)).slice(0, 16); }
    L("fairs", out.fests.length, "raw", (r.items || []).length, JSON.stringify(r).slice(0, 300));
  } catch (e) { L("festivals", e.message); }
  await env.KV.put("recfest", JSON.stringify(out));
}

// ---- Polling: every Australian jurisdiction's published polls (2PP, primaries, preferred leader, satisfaction), read daily from Wikipedia's
// opinion-polling pages (which list every published poll with its source); the pendulum comes from the next election's article, monthly ----
const POLLJ = {
  nsw: { full: "New South Wales state", kw: "New South Wales", name: "New South Wales", q: "Opinion polling for the next New South Wales state election", e: "next New South Wales state election" },
  federal: { full: "Australian federal", kw: "federal", name: "Federal", q: "Opinion polling for the next Australian federal election", e: "next Australian federal election" },
  vic: { full: "Victorian state", kw: "Victorian", name: "Victoria", q: "Opinion polling for the next Victorian state election", e: "next Victorian state election" },
  qld: { full: "Queensland state", kw: "Queensland", name: "Queensland", q: "Opinion polling for the next Queensland state election", e: "next Queensland state election" },
  wa: { full: "Western Australian state", kw: "Western Australian", name: "Western Australia", q: "Opinion polling for the next Western Australian state election", e: "next Western Australian state election" },
  sa: { full: "South Australian state", kw: "South Australian", name: "South Australia", q: "Opinion polling for the next South Australian state election", e: "next South Australian state election" },
  tas: { full: "Tasmanian state", kw: "Tasmanian", name: "Tasmania", q: "Opinion polling for the next Tasmanian state election", e: "next Tasmanian state election" },
  act: { full: "Australian Capital Territory general", kw: "Capital Territory", name: "ACT", q: "Opinion polling for the next Australian Capital Territory general election", e: "next Australian Capital Territory general election" },
  nt: { full: "Northern Territory general", kw: "Northern Territory", name: "Northern Territory", q: "Opinion polling for the next Northern Territory general election", e: "next Northern Territory general election" },
};
const WIKI_UA = { "User-Agent": "DailyDashboard/2.0 (personal dashboard; daily-digest9568@agentmail.to)" };
async function wikiFind(q) { const j = await getJSON(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=5&format=json`, { headers: WIKI_UA }); return ((j.query && j.query.search) || []).map(x => x.title); }
// newest matching page: "next" beats any year, then the latest year
function newestTitle(ts, ok) { const yr = x => /\bnext\b/i.test(x) ? 9999 : +((x.match(/\b(19|20)\d\d\b/) || [0])[0]); return ts.filter(ok).sort((a, b) => yr(b) - yr(a))[0]; }
async function wikiText(title) { const j = await getJSON(`https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(title)}&prop=text&format=json&formatversion=2&redirects=1`, { headers: WIKI_UA }); return pageText((j.parse && j.parse.text) || "").replace(/\[\d+\]/g, ""); }
const POLL_SYS = `You read a Wikipedia page on an Australian election (an "Opinion polling" page, or the election's own article with its opinion polling section) and pull out the polls as data. Use ONLY the page.
Return ONLY JSON {"election":"the election and its date if set","electionDate":"YYYY-MM-DD if set","gov":"short code of the governing party","opp":"short code of the main opposition","lastElection":{"date":"YYYY-MM-DD","tpp":{"ALP":0.0,"L/NP":0.0},"prim":{"ALP":0.0}} (the previous election's result row, as the tables show it),"parties":{"ALP":{"name":"Labor","colour":"#hex"}},"polls":[{"pollster":"","date":"YYYY-MM-DD (end of fieldwork)","sample":0,"prim":{"ALP":0.0},"tpp":{"ALP":0.0,"LNP":0.0},"pref":{"Surname":0,"Unsure":0},"sat":{"Surname":{"sat":0,"dis":0}}}],"leaders":[{"pollster":"","date":"YYYY-MM-DD","pref":{"Surname":0,"Unsure":0},"sat":{"Surname":{"sat":0,"dis":0}}}]}
Newest first, up to 30 voting-intention polls (fewer if the page has fewer). Use the same short party codes throughout (ALP, LIB, NAT, LNP, L/NP, GRN, ONP, IND, OTH, TEAL, CLP, JLN, SFF...). "pref" = preferred Premier/PM; "sat" = leader satisfaction, when they sit in the same row as the voting intention. Most pages keep them in SEPARATE tables (preferred PM/Premier, satisfaction/approval): put those rows in "leaders", newest first, up to 10. Leave out anything not on the page.`;
const PEND_SYS = `You read a Wikipedia article for an upcoming Australian election (or its predecessor's results) and pull out the electoral pendulum for the lower house. Use ONLY the page.
Return ONLY JSON {"lastTpp":{"ALP":0.0,"LIB":0.0},"lastDate":"YYYY-MM-DD","total":0,"majority":0,"gov":"code","seats":[{"seat":"","party":"code of the holding party","margin":0.0,"vs":"code of the runner-up, if two-party"}]}
Every seat on the pendulum with its margin (two-party or two-candidate). Same party codes as the polls (ALP, LIB, NAT, LNP, GRN, IND, ...). If there is no pendulum on the page, return {}.`;
// ---- Seat-by-seat projection: the AI weighs each seat on its own (regional/rural One Nation strength, Teal and independent
// strongholds, inner-city Greens, sitting members, by-election history) against the current polling, rather than a blanket swing ----
const PROJ_SYS = `You are an experienced Australian electoral analyst (in the style of Antony Green or Kevin Bonham) projecting a lower-house result seat by seat from current polling.
You get: the house, the seats (name | holder | two-party or two-candidate margin | runner-up), the 30-day polling averages for primary votes and two-party preferred, and each party's change since the last election.
Judge EACH seat on its own merits, not with a uniform swing. Weigh: retiring sitting members (losing a personal vote matters most for independents, Greens and long-serving members in marginal seats); where a party's vote rise or fall concentrates (One Nation's surge is strongest in regional, rural and outer-suburban seats, mining and agricultural areas, and weakest in inner cities; Greens strength is inner-city; Teal and independent seats depend on the sitting member and local campaigns; sophomore and retirement effects; seats won at by-elections), how preferences flow between parties, and where three-cornered contests could put One Nation, Greens or independents into the final two.
Return ONLY JSON {"changes":[{"seat":"","from":"party code now holding it","to":"projected party code","conf":"likely|lean|tossup","why":"short: the main reason, e.g. regional NSW seat, One Nation primary likely 30%+, Nationals preferences"}],"totals":{"ALP":0,"L/NP":0,"GRN":0,"ONP":0,"IND":0},"summary":"two sentences on the overall picture"}
List every seat you project to change hands (including tossups) and nothing else. Be balanced: large primary shifts (a minor party up 15-20 points, a major down 10) do move many seats, and One Nation at 20%+ statewide runs well above that in its best regional seats; but a major party still polling 20%+ keeps its safest seats, sitting-member and local factors matter, and preferences usually favour the major parties against One Nation. Labor–Greens contests need particular care, in both directions: they are inner-city and inner-suburban seats decided by who makes the final two and by Liberal and minor-party preferences (Liberal preferences or a Liberal open ticket can decide a Greens-v-Labor seat); a fall in Labor's primary helps the Greens only where the Greens are already the main challenger or a close third; Greens-held seats can return to Labor when the Greens vote softens, a Greens MP retires or Liberal preferences shift; sitting Greens MPs usually build a personal vote; and a Labor government's unpopularity in inner suburbs on issues such as housing, the environment or Gaza moves votes differently from regional seats. Judge each of these seats individually. Before answering, check your totals are broadly consistent with the vote shares and with how comparable elections have played out, and pull back any projection you can't justify seat by seat. Totals must add up to the number of seats. Use the same party codes as the seats.`;
// ---- Upper houses: projected by formula from the polling average (no AI), recalculated whenever a new poll comes in.
// Seats being contested are allocated by quota (1/(n+1) of the vote) and then largest remainder, an approximation of the
// single transferable vote; "Others" count at a discount, since micro-party votes are scattered and only partly come together on preferences.
// cont = members not up at the next election; up = the class whose seats are contested (as elected), for the change column.
const UH = {
  nsw: { name: "Legislative Council", total: 42, n: 21, cont: { ALP: 8, "L/NP": 7, GRN: 2, ONP: 1, LDP: 1, LCP: 1, SFF: 1 }, up: { ALP: 7, "L/NP": 8, GRN: 2, ONP: 2, SFF: 1, AJP: 1 }, contNote: "elected 2023, next up in 2031", upNote: "the 21 elected in 2019" },
  federal: { name: "Senate", total: 76, n: 6, states: 6, terr: { ALP: 2, "L/NP": 1, IND: 1 }, cont: { ALP: 14, "L/NP": 12, GRN: 6, ONP: 3, JLN: 1 }, up: { ALP: 15, "L/NP": 15, GRN: 6, ONP: 1, IND: 1, OTH: 2 }, contNote: "state senators elected 2025, next up in 2031", upNote: "the 36 state senators elected in 2022 and the 4 territory senators" },
  sa: { name: "Legislative Council", total: 22, n: 11, cont: { ALP: 5, LIB: 2, ONP: 3, GRN: 1 }, up: { ALP: 5, LIB: 4, GRN: 1, OTH: 1 }, contNote: "elected March 2026, next up in 2034", upNote: "the 11 elected in 2022" },
  tas: { name: "Legislative Council", total: 15, periodic: { IND: 8, ALP: 3, LIB: 3, GRN: 1 }, contNote: "15 single-member divisions; two or three are elected each May (last on 2 May 2026)" },
  wa: { name: "Legislative Council", total: 37, n: 37, cont: {}, up: { ALP: 16, LIB: 10, GRN: 4, NAT: 2, ONP: 2, OTH: 3 }, contNote: "", upNote: "all 37, elected statewide in 2025" }
};
function allocSeats(prim, n) {
  const q = 100 / (n + 1), wOth = n >= 20 ? 0.7 : 0.35, seats = {}, rem = [];
  for (const [p, v0] of Object.entries(prim)) { const v = /^(OTH|IND)$/.test(p) ? v0 * wOth : +v0; const f = Math.floor(v / q); if (f) seats[p] = f; rem.push([p, v - f * q]); }
  let left = n - Object.values(seats).reduce((a, b) => a + b, 0); rem.sort((a, b) => b[1] - a[1]);
  for (let i = 0; left > 0 && rem.length; i = (i + 1) % rem.length, left--) seats[rem[i][0]] = (seats[rem[i][0]] || 0) + 1;
  return seats;
}
function upperProj(k, cur) {
  const U = UH[k]; if (!U) return null;
  // Tasmania's Council isn't elected all at once, so a state poll can't project it: show the chamber as it stands
  if (U.periodic) return { name: U.name, total: U.total, majority: Math.floor(U.total / 2) + 1, periodic: true, totals: U.periodic, cont: U.periodic, up: U.periodic, won: {}, contested: 0, contNote: U.contNote, by: "current" };
  const ps = [...(cur.polls || [])].filter(p => p.prim).sort((a, b) => b.date.localeCompare(a.date)); if (!ps.length || Date.now() - Date.parse(ps[0].date) > 365 * 864e5) return null;
  const t0 = Date.parse(ps[0].date), rec = ps.filter(p => t0 - Date.parse(p.date) <= 30 * 864e5), s = {}, n = {};
  for (const p of rec) for (const [c, v] of Object.entries(p.prim)) { s[c] = (s[c] || 0) + (+v || 0); n[c] = (n[c] || 0) + 1; } for (const c in s) s[c] = +(s[c] / n[c]).toFixed(1);
  let won = allocSeats(s, U.n); if (U.states) { const w = {}; for (const [p, v] of Object.entries(won)) w[p] = v * U.states; for (const [p, v] of Object.entries(U.terr || {})) w[p] = (w[p] || 0) + v; won = w; }
  const totals = { ...U.cont }; for (const [p, v] of Object.entries(won)) totals[p] = (totals[p] || 0) + v;
  return { name: U.name, total: U.total, majority: Math.floor(U.total / 2) + 1, contested: U.states ? U.n * U.states + 4 : U.n, won, cont: U.cont, up: U.up, totals, contNote: U.contNote, upNote: U.upNote, prim: s, polls: rec.length, asOf: ps[0].date, by: "formula", senate: !!U.states };
}
// Hare-Clark projection (Tasmania, ACT): seats per electorate by quota, from the polling, by Sonnet; only when a new poll is published
// seats not changing hands, estimated by formula (no AI): when Sonnet can't run (cap reached, or it fails). Statewide polling, with the two
// contenders (holder and runner-up) sharing what the others leave, split so the holder leads by about 1.2 × its margin; Labor at ~60% of
// its statewide vote where it isn't one of the two, the Coalition likewise, sitting independents capped elsewhere
function formulaSeatPrim(cur) {
  const P = cur.pend, pj = cur.proj; if (!P || !P.seats || !pj) return null;
  const ps = [...(cur.polls || [])].filter(p => p.prim).sort((a, b) => b.date.localeCompare(a.date)); if (!ps.length) return null;
  const t0 = Date.parse(ps[0].date), rec = ps.filter(p => t0 - Date.parse(p.date) <= 30 * 864e5), s = {}, n = {};
  for (const p of rec) for (const [c, v] of Object.entries(p.prim)) { s[c] = (s[c] || 0) + (+v || 0); n[c] = (n[c] || 0) + 1; } for (const c in s) s[c] /= n[c];
  const moved = new Set((pj.changes || []).map(c => c.seat.toLowerCase())), stay = P.seats.filter(x => !moved.has(x.seat.toLowerCase()));
  const cols = Object.keys(s).filter(c => !/^(OTH|IND)$/.test(c)).sort((a, b) => s[b] - s[a]).slice(0, 6); if (stay.some(x => x.party === "IND") || s.IND) cols.push("IND"); cols.push("OTH");
  const base = Object.fromEntries(cols.map(c => [c, s[c] || 0])); base.OTH = Math.max(0, 100 - cols.filter(c => c !== "OTH").reduce((a, c) => a + base[c], 0));
  const coa = ["LNP", "L/NP", "LIB", "CLP"].find(c => cols.includes(c)), norm = c => cols.includes(c) ? c : /^(LIB|NAT|LNP|L\/NP|CLP)$/.test(c) && coa ? coa : c;
  const F = { ALP: .6, LNP: .6, LIB: .6, "L/NP": .6, CLP: .6, ONP: .85, GRN: .85, NAT: .7, KAP: 1, OTH: .9 };
  const rows = stay.map(x => { const H = norm(x.party); let R = norm(x.vs || ""); if (!cols.includes(R) || R === H) R = H !== "ALP" ? "ALP" : coa; const m = +x.margin || 0, e = {};
    for (const c of cols) if (c !== H && c !== R) e[c] = c === "IND" ? Math.min(base[c], 4) : base[c] * (F[c] || 1);
    const left = 100 - Object.values(e).reduce((a, v) => a + v, 0), gap = Math.min(left - 6, 1.2 * m + 2); e[H] = (left + gap) / 2; if (R) e[R] = (left - gap) / 2;
    return [x.seat, ...cols.map(c => Math.max(0, Math.round(e[c] || 0)))]; });
  return { cols, rows, by: "model" };
}
async function projectHare(env, L, k, cur) {
  const J = POLLJ[k], P = cur.pend; if (!P || !P.hare || !(cur.polls || []).length) return;
  const ps = [...cur.polls].sort((a, b) => b.date.localeCompare(a.date)), t0 = Date.parse(ps[0].date), rec = ps.filter(p => t0 - Date.parse(p.date) <= 30 * 864e5);
  if (Date.now() - t0 > 365 * 864e5) { delete cur.proj; return; }
  const projKey = JSON.stringify([...new Set(ps.map(p => `${p.pollster}|${p.date}`))].sort()) + "|" + P.divisions.map(d => d.name).join(",");
  if (cur.proj && cur.projKey === projKey) return;
  const av = {}, n = {}; for (const p of rec) for (const [c, v] of Object.entries(p.prim || {})) { av[c] = (av[c] || 0) + (+v || 0); n[c] = (n[c] || 0) + 1; } for (const c in av) av[c] = +(av[c] / n[c]).toFixed(1);
  const last = (cur.lastElection && cur.lastElection.prim) || {};
  const r = await ai(env, `You project a Hare-Clark election (${J.name}: ${P.divisions.length} electorates of ${P.per} members; quota is 1/${P.per + 1} of the vote, about ${(100 / (P.per + 1)).toFixed(1)}%). For each electorate, estimate each party's primary vote from its known local strength (sitting members, strong local independents, regional vs urban, where One Nation and the Greens are strongest) moved by the statewide polling change, then allocate the ${P.per} seats by quotas and likely preference flows. Be balanced and nuanced, not a uniform swing; sitting independents with a personal vote can hold on well below a party's quota. Return ONLY JSON {"divisions":[{"name":"","prim":{"code":0},"seats":{"code":0},"conf":"likely|lean|tossup (for the last seat)","why":"one short line: what changes and why, or why it holds"}],"totals":{"code":0},"summary":"2 sentences"}. Each electorate's seats must add to ${P.per}.`,
    `Polling, average of ${rec.length} poll(s) in the 30 days to ${ps[0].date}: primaries ${JSON.stringify(av)}. Last election primaries: ${JSON.stringify(last)}.\nCurrent members by electorate:\n${P.divisions.map(d => `${d.name}: ${Object.entries(d.held).map(([p, v]) => p + " " + v).join(", ")}`).join("\n")}${P.note ? "\nChanges since the election: " + P.note : ""}`, 6000, "smart", { strict: true, model: OR_SMART, only: true });
  const names = new Map(P.divisions.map(d => [d.name.toLowerCase(), d]));
  const divs = (r.divisions || []).filter(d => d && names.has(String(d.name || "").toLowerCase()) && d.seats).map(d => { const sts = Object.fromEntries(Object.entries(d.seats).filter(([, v]) => +v > 0).map(([p, v]) => [String(p).slice(0, 8), Math.round(+v)])); return { name: names.get(String(d.name).toLowerCase()).name, seats: sts, prim: Object.fromEntries(Object.entries(d.prim || {}).map(([p, v]) => [String(p).slice(0, 8), Math.round(+v || 0)])), conf: /likely|lean|tossup/.test(d.conf) ? d.conf : "lean", why: String(d.why || "").slice(0, 200) }; }).filter(d => Object.values(d.seats).reduce((a, v) => a + v, 0) === P.per);
  if (divs.length !== P.divisions.length) { L("projection", k, "hare answer incomplete, keeping the last one", divs.length); return; }
  const totals = {}; for (const d of divs) for (const [p, v] of Object.entries(d.seats)) totals[p] = (totals[p] || 0) + v;
  cur.proj = { at: Date.now(), model: OR_SMART, hare: true, divisions: divs, totals, changes: [], summary: String(r.summary || "").slice(0, 400), polls: rec.length, asOf: ps[0].date };
  cur.projKey = projKey; L("projection", k, "hare", JSON.stringify(totals));
}
async function projectSeats(env, L, k, cur) {
  const J = POLLJ[k], P = cur.pend; if (!P || !(P.seats || []).length || !(cur.polls || []).length) return;
  const ps = [...cur.polls].sort((a, b) => b.date.localeCompare(a.date)), t0 = Date.parse(ps[0].date), rec = ps.filter(p => t0 - Date.parse(p.date) <= 30 * 864e5);
  // Keep the last analysis indefinitely until a new poll arrives; do not drop it for age alone.
  const av = key => { const o = {}, n = {}; for (const p of rec) for (const [k2, v] of Object.entries(p[key] || {})) { o[k2] = (o[k2] || 0) + (+v || 0); n[k2] = (n[k2] || 0) + 1; } for (const k2 in o) o[k2] = +(o[k2] / n[k2]).toFixed(1); return o; };
  const prim = av("prim"), tpp = av("tpp"), last = (cur.lastElection && cur.lastElection.prim) || {};
  // recalibrate only when a new poll is published (the set of polls changes); no timed re-runs.
  // Key on the sorted set of every poll (pollster|date) so order and the 30-day window never force a re-run.
  const projKey = JSON.stringify([...new Set(ps.map(p => `${p.pollster}|${p.date}`))].sort());
  if (cur.proj && cur.projKey === projKey) return;
  const delta = Object.fromEntries(Object.keys(prim).map(p => [p, last[p] != null ? +(prim[p] - last[p]).toFixed(1) : null]));
  const r = await ai(env, PROJ_SYS, `House: ${J.name === "Federal" ? "Australian House of Representatives" : J.name + " lower house"} (${P.total || P.seats.length} seats, ${P.majority} for a majority). Election: ${cur.election || ""}.
Polling, average of ${rec.length} poll(s) in the 30 days to ${ps[0].date}: primaries ${JSON.stringify(prim)}; two-party ${JSON.stringify(tpp)}.
Change in primary since the ${(cur.lastElection && cur.lastElection.date) || "last"} election: ${JSON.stringify(delta)}.
Seats (seat | holder | margin | runner-up):
${P.seats.map(s => { const rt = (P.retiring || []).find(x => x.seat.toLowerCase() === s.seat.toLowerCase()); return `${s.seat} | ${s.party} | ${s.margin} | ${s.vs || ""}${s.note ? " | " + s.note : ""}${rt ? ` | sitting member ${rt.member || ""} retiring` : ""}`; }).join("\n")}`, 12000, "smart", { strict: true, model: OR_SMART, only: true });
  const names = new Set(P.seats.map(s => s.seat.toLowerCase()));
  const changes = (r.changes || []).filter(c => c && c.seat && names.has(String(c.seat).toLowerCase()) && c.to && c.to !== c.from).slice(0, 120).map(c => ({ seat: String(c.seat).slice(0, 40), from: String(c.from || "").slice(0, 8), to: String(c.to).slice(0, 8), conf: /likely|lean|tossup/.test(c.conf) ? c.conf : "lean", why: String(c.why || "").slice(0, 140) }));
  if (!r.totals || !Object.keys(r.totals).length) { L("projection", k, "empty answer, keeping the last one"); return; }
  cur.proj = { at: Date.now(), model: OR_SMART, changes, totals: r.totals || {}, summary: String(r.summary || "").slice(0, 400), polls: rec.length, asOf: ps[0].date };
  cur.projKey = projKey;
  L("projection", k, changes.length, "changes", JSON.stringify(cur.proj.totals));
  // the seats that don't change hands: Sonnet's estimate of each one's primaries at the current polling (shown in a dropdown)
  try { const moved = new Set(changes.map(c => c.seat.toLowerCase())), stay = P.seats.filter(x => !moved.has(x.seat.toLowerCase()));
    const cols = Object.keys(prim).filter(c => !/^(OTH|OTHERS?)$/i.test(c)).sort((a, b) => prim[b] - prim[a]).slice(0, 6).concat("OTH");
    const q = await ai(env, `You estimate primary votes in individual Australian lower-house seats from statewide/national polling. For each seat, start from its known local strength (the holder, margin, runner-up, sitting member, local independents, regional vs city, previous One Nation and Greens votes) and move it by the polling change, not a uniform swing. Return ONLY JSON {"rows":[["Seat",${cols.map(() => "0").join(",")}]]} with columns ${cols.join(", ")} (whole numbers summing to about 100; OTH = everyone else; an independent holder or strong local independent goes in IND if that column exists, else OTH). Every seat listed, same order.`, `Polling average: ${JSON.stringify(prim)}; change since the last election: ${JSON.stringify(delta)}.\nSeats (seat | holder | margin | runner-up):\n${stay.map(s => `${s.seat} | ${s.party} | ${s.margin} | ${s.vs || ""}${s.note ? " | " + s.note : ""}`).join("\n")}`, 9000, "smart", { strict: true, model: OR_SMART, only: true });
    const rows = (q.rows || []).filter(r => Array.isArray(r) && r.length === cols.length + 1 && stay.some(x => x.seat.toLowerCase() === String(r[0]).toLowerCase())).map(r => [String(r[0]).slice(0, 40), ...r.slice(1).map(v => Math.max(0, Math.round(+v || 0)))]);
    if (rows.length) { cur.proj.seatPrim = { cols, rows, asOf: cur.proj.asOf }; L("projection", k, "seat primaries", rows.length, "of", stay.length); }
  } catch (e) { L("projection", k, "seat primaries", e.message); }
}
async function pollsJob(env, L, only) {
  let P = {}; try { P = JSON.parse(await env.KV.get("work:polls") || "{}"); } catch (e) { }
  const now = Date.now();
  for (const k of only ? [only] : Object.keys(POLLJ)) {
    const J = POLLJ[k], cur = P[k] = P[k] || {};
    try {
      // the page for the NEXT election: try Wikipedia's own names first (this year onwards, then "next"), then search
      let t = null, text = "";
      const Y = syd().y, F = J.full, cands = [`Opinion polling for the next ${F} election`, ...[1, 2, 3, 4, 5].map(k => `Opinion polling for the ${Y + k} ${F} election`), `Next ${F} election`, ...[1, 2, 3, 4, 5].map(k => `${Y + k} ${F} election`), `Opinion polling for the ${Y} ${F} election`];
      for (const nm of cands) { try { const tx = await wikiText(nm); if (tx.length > 3000 && (/^opinion polling/i.test(nm) || /opinion poll/i.test(tx))) { t = nm; text = tx; break; } } catch (e) { } }
      if (!t) { t = newestTitle(await wikiFind(`Opinion polling ${J.kw} election`), x => /^opinion polling/i.test(x) && x.toLowerCase().includes(J.kw.toLowerCase())); if (t) text = await wikiText(t); }
      // nothing current on Wikipedia (the territories poll rarely): search the news for the most recent published polls
      const stale = !t || !(cur.polls || []).length || Date.now() - Date.parse((cur.polls || []).map(x => x.date).sort().pop() || "2000-01-01") > 365 * 864e5;
      // or no two-party figure in any poll for six months (pollsters in Tasmania, the ACT and the NT often publish primaries only): look for published 2PP figures weekly
      const noTpp = !(cur.polls || []).some(x => x.tpp && Object.keys(x.tpp).length && Date.now() - Date.parse(x.date) < 180 * 864e5);
      if ((stale && now - (cur.webAt || 0) > 3 * 864e5) || (!stale && noTpp && now - (cur.webAt || 0) > 7 * 864e5)) {
        cur.webAt = now;
        try { const r = await ai(env, POLL_SYS.replace('You read a Wikipedia page on an Australian election (an "Opinion polling" page, or the election\'s own article with its opinion polling section) and pull out the polls as data. Use ONLY the page.', `Find the most recent published opinion polls (voting intention, two-party preferred, preferred ${J.name === "Federal" ? "PM" : "leader"}) for ${J.name === "Federal" ? "Australian federal politics" : J.name + " state/territory politics"} — the latest few, however old. Use the web (news reports, pollsters' own releases: Redbridge, uComms, YouGov, Resolve, Newspoll, DemosAU, Freshwater, Essential, Roy Morgan, MediaReach). Only polls you find reported.`), `Today is ${new Date().toISOString().slice(0, 10)}.`, 3000, "smart", { web: 8 });
          const sum = o => Object.values(o || {}).reduce((a, v) => a + (+v || 0), 0);
          const wp = (r.polls || []).filter(x => x && x.pollster && /^\d{4}-\d{2}-\d{2}$/.test(x.date || "")).map(x => ({ ...x, tpp: x.tpp && Math.abs(sum(x.tpp) - 100) <= 2 ? x.tpp : undefined, prim: x.prim && sum(x.prim) >= 90 && sum(x.prim) <= 103 ? x.prim : undefined, web: 1 })).filter(x => x.tpp || x.prim);
          const newest = (cur.polls || []).map(x => x.date).sort().pop() || "";
          if (!stale && noTpp) { const have = new Set((cur.polls || []).map(x => x.pollster + x.date)), add = wp.filter(x => x.tpp && !have.has(x.pollster + x.date));
            for (const a of add) { const same = (cur.polls || []).find(x => x.date === a.date && !x.tpp); if (same) same.tpp = a.tpp; else cur.polls.push(a); }
            cur.polls.sort((a, b) => b.date.localeCompare(a.date)); L("polls web 2pp", k, add.length); }
          else if (wp.length && wp.map(x => x.date).sort().pop() > newest) { Object.assign(cur, { page: t || "", url: cur.url || "", election: String(r.election || cur.election || "").slice(0, 120), gov: r.gov || cur.gov || "", opp: r.opp || cur.opp || "", parties: r.parties || cur.parties || {}, polls: [...wp, ...(cur.polls || [])].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30), leaders: (r.leaders || []).slice(0, 6), at: now, len: 0 }); L("polls web", k, wp.length); continue; }
        } catch (e) { L("polls web", k, e.message); }
      }
      if (!t) { L("polls", k, "no page"); continue; }
      if (cur.page !== t) { cur.pendAt = 0; delete cur.pend; }
      if (cur.page === t && cur.len === text.length && now - (cur.at || 0) < 7 * 864e5) { L("polls", k, "unchanged"); } else {
      const r = await ai(env, POLL_SYS, `${t}\n\n${text.slice(0, 90000)}`, 9000, "cheap", { model: "google/gemini-3.5-flash-lite" });
      const sum = o => Object.values(o || {}).reduce((a, v) => a + (+v || 0), 0);
      const polls = (r.polls || []).filter(x => x && x.pollster && /^\d{4}-\d{2}-\d{2}$/.test(x.date || "") && x.date <= new Date().toISOString().slice(0, 10))
        .map(x => ({ ...x, tpp: x.tpp && Math.abs(sum(x.tpp) - 100) <= 2 ? x.tpp : undefined, prim: x.prim && sum(x.prim) >= 90 && sum(x.prim) <= 103 ? x.prim : undefined }))
        .filter(x => (x.tpp || x.prim) && !/election|result|abc news|electoral commission|\b(aec|vec|nswec|ecq)\b/i.test(x.pollster)).slice(0, 30);
      if (polls.length || !cur.polls) {
        const prev = new Set((cur.polls || []).map(x => x.pollster + x.date));
        const fresh = polls.filter(x => !prev.has(x.pollster + x.date));
        Object.assign(cur, { page: t, len: text.length, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(t.replace(/ /g, "_"))}`, election: String(r.election || "").slice(0, 120), electionDate: /^\d{4}-\d{2}-\d{2}$/.test(r.electionDate || "") ? r.electionDate : "", gov: r.gov || cur.gov || "", opp: r.opp || cur.opp || "", parties: r.parties || cur.parties || {}, lastElection: r.lastElection && r.lastElection.tpp ? r.lastElection : cur.lastElection || null, leaders: (r.leaders || []).filter(x => x && /^\d{4}-\d{2}-\d{2}$/.test(x.date || "") && (x.pref || x.sat)).slice(0, 10), polls, at: now });
        for (const p of fresh.slice(0, 3)) await pushAll(env, { title: `New poll: ${J.name}`, body: `${p.pollster} (${p.date})${p.tpp ? " · 2PP: " + Object.entries(p.tpp).map(([k,v]) => k + " " + v).join(", ") : ""}`, url: PAGE + "/work#polling", tag: "poll-" + k + "-" + p.date }, { topic: "polls", ttl: 86400 }).catch(() => {});
      }
      L("polls", k, t, polls.length);
      }
      // leader tables (preferred PM/Premier, satisfaction) usually sit in their own tables further down the page: read them on their own if none came through
      if (!(cur.leaders || []).length && text) {
        const at = Math.max(0, text.search(/preferred (prime minister|premier|chief minister)|leadership polling|satisfaction|approval/i));
        try { const lr = await ai(env, `You read the leader polling tables (preferred Prime Minister/Premier/Chief Minister, and leader satisfaction or approval) from a Wikipedia opinion polling page. Use ONLY the page. Return ONLY JSON {"leaders":[{"pollster":"","date":"YYYY-MM-DD (end of fieldwork)","pref":{"Surname":0,"Unsure":0},"sat":{"Surname":{"sat":0,"dis":0}}}]} newest first, up to 10. Leave out anything not on the page.`, text.slice(at, at + 40000), 3000, "cheap", { model: "google/gemini-3.5-flash-lite" });
          cur.leaders = (lr.leaders || []).filter(x => x && /^\d{4}-\d{2}-\d{2}$/.test(x.date || "") && (x.pref || x.sat)).slice(0, 10); L("leaders", k, cur.leaders.length); } catch (e) { L("leaders", k, e.message); }
      }
      // still no preferred leader figures: the latest published ones from the news (at most weekly)
      const hasPref = [...(cur.leaders || []), ...(cur.polls || [])].some(x => x.pref && Object.keys(x.pref).length && Date.now() - Date.parse(x.date) < 365 * 864e5);
      if (!hasPref && now - (cur.prefWebAt || 0) > 7 * 864e5) {
        cur.prefWebAt = now;
        try { const lr = await ai(env, `Find the most recent published "preferred ${J.name === "Federal" ? "Prime Minister" : J.name === "ACT" || J.name === "Northern Territory" ? "Chief Minister" : "Premier"}" poll results for ${J.name === "Federal" ? "Australia" : J.name} (the current leaders: the Premier/Chief Minister/PM against the Opposition Leader), however old, plus leader satisfaction if published. Use the web (pollsters' releases and news reports). Return ONLY JSON {"leaders":[{"pollster":"","date":"YYYY-MM-DD","pref":{"Surname":0,"Unsure":0},"sat":{"Surname":{"sat":0,"dis":0}}}]} newest first, up to 5, real results only.`, `Today is ${new Date().toISOString().slice(0, 10)}.`, 1500, "cheap", { web: 6, model: "google/gemini-3.5-flash-lite" });
          const got = (lr.leaders || []).filter(x => x && /^\d{4}-\d{2}-\d{2}$/.test(x.date || "") && x.pref && Object.keys(x.pref).length).slice(0, 5);
          if (got.length) cur.leaders = [...got, ...(cur.leaders || [])].slice(0, 12); L("leaders web", k, got.length); } catch (e) { L("leaders web", k, e.message); }
      }
    } catch (e) { L("polls", k, e.message); }
    // Hare-Clark houses (Tasmania, ACT): no single-member pendulum; current members by electorate instead, monthly
    const HC = { tas: { n: 5, per: 7, total: 35 }, act: { n: 5, per: 5, total: 25 } }[k];
    if (HC && now - (cur.pendAt || 0) > 30 * 864e5) {
      cur.pendAt = now;
      try { const ly = ((cur.lastElection && cur.lastElection.date) || "").slice(0, 4) || String(syd().y - 1), nm = `${ly} ${J.full} election`;
        let tx = ""; try { tx = (await wikiText(nm)).slice(0, 70000); } catch (e) { }
        let nx = ""; try { if (cur.page) nx = (await wikiText(cur.page)).slice(0, 40000); } catch (e) { }
        const r = await ai(env, `From these Wikipedia articles, give the CURRENT membership of the ${J.name} lower house by electorate (${HC.n} electorates of ${HC.per} members each, ${HC.total} in all): the election result, then any changes since (recounts, members leaving their party or going independent). Return ONLY JSON {"divisions":[{"name":"","held":{"party code (LIB, ALP, GRN, ONP, JLN, IND, ...)":members}}],"gov":"code","lastDate":"YYYY-MM-DD","changes":"one short line or empty"}. Each electorate's members must add up to ${HC.per}. Use only the articles.`, `${nm}\n\n${tx}\n\n---\n\n${cur.page || ""}\n\n${nx}`, 3000, "cheap", { model: "google/gemini-3.5-flash-lite" });
        const divs = (r.divisions || []).filter(d => d && d.name && d.held).map(d => ({ name: String(d.name).slice(0, 40), held: Object.fromEntries(Object.entries(d.held).filter(([, v]) => +v > 0).map(([p, v]) => [String(p).slice(0, 8), +v])) })).filter(d => Object.values(d.held).reduce((a, v) => a + v, 0) === HC.per);
        if (divs.length === HC.n) { cur.pend = { hare: true, per: HC.per, total: HC.total, majority: Math.floor(HC.total / 2) + 1, gov: r.gov || cur.gov, lastDate: r.lastDate || "", divisions: divs, note: String(r.changes || "").slice(0, 160), src: nm }; delete cur.projKey; L("hare", k, divs.map(d => d.name + " " + JSON.stringify(d.held)).join("; ")); }
        else L("hare", k, "couldn't read the electorates", divs.length);
      } catch (e) { L("hare", k, e.message); }
    }
    // the pendulum, monthly
    if (!HC && now - (cur.pendAt || 0) > 30 * 864e5) {
      cur.pendAt = now;
      try {
        const polled = +((cur.page || "").match(/\b(20\d\d)\b/) || [0, syd().y + 1])[1];
        let t = null, ptext = "";
        for (let y = polled - 1; y >= polled - 6 && !t; y--) { const nm = `Post-election pendulum for the ${y} ${J.full} election`; try { const tx = await wikiText(nm); if (tx.length > 2000) { t = nm; ptext = tx; } } catch (e) { } }
        if (!t) { t = newestTitle(await wikiFind(`Post-election pendulum ${J.kw} election`), x => /^post-election pendulum/i.test(x) && x.toLowerCase().includes(J.kw.toLowerCase()) && +((x.match(/\b(20\d\d)\b/) || [0, 0])[1]) < polled); if (t) ptext = await wikiText(t); }
        // no post-election pendulum page: the next election's own article usually carries the pendulum
        if (!t && cur.page && !/^opinion polling/i.test(cur.page)) { const tx = await wikiText(cur.page); if (/pendulum|margin/i.test(tx)) { t = cur.page; ptext = tx; } }
        if (!t) L("pendulum", k, "no pendulum page found");
        if (t) { const r = await ai(env, PEND_SYS, `${t}\n\n${ptext.slice(0, 120000)}`, 9000, "cheap", { model: "google/gemini-3.5-flash-lite" });
          const seats = (r.seats || []).filter(x => x && x.seat && isFinite(+x.margin)).map(x => ({ seat: String(x.seat).slice(0, 40), party: String(x.party || "").slice(0, 8), margin: +(+x.margin).toFixed(1), vs: String(x.vs || "").slice(0, 8) }));
          // seats that have changed hands since that election (by-elections, defections, MPs going independent): applied on top
          let onpRisk = [], retiring = [];
          let nxt = ""; try { if (cur.page && cur.page !== t) nxt = (await wikiText(cur.page)).slice(0, 60000); } catch (e) { }
          if (seats.length > 10) { try { const c = await ai(env, `List every change to who holds seats in the ${J.name === "Federal" ? "federal House of Representatives" : J.name + " lower house"} since the ${r.lastDate || "last"} election, up to today: by-elections (with the new holder and the by-election two-candidate margin), MPs who changed party or went independent, and seats now vacant. Use the web (Wikipedia's members list and by-election articles, ABC, the electoral commission). Also, given One Nation's current polling (it has risen sharply), list up to 12 seats in this house most at risk of falling to One Nation, with the current holder and a one-sentence reason (e.g. high One Nation vote last time, regional seat, MP retiring). Return ONLY JSON {"changes":[{"seat":"","party":"code now holding it: ALP, LIB, NAT, LNP, GRN, IND, ONP, ...","margin":0.0,"vs":"code of the runner-up, if a by-election","why":"short, e.g. 2024 by-election; MP left the Liberals"}],"onpRisk":[{"seat":"","holder":"code","why":"short"}],"retiring":[{"seat":"","member":"","party":"code"}]} — "retiring" = sitting members who have announced they won't recontest at the next election (or have lost preselection). Empty lists if none.`, `Today is ${syd().ymd || new Date().toISOString().slice(0, 10)}. Go through EVERY by-election held since that election, one by one: a seat won by an independent or another party at a by-election must be listed.${nxt ? `\n\nThe next election's Wikipedia article (its by-election, retirement and changes-of-membership tables are reliable):\n${nxt}` : ""}`, 4000, "smart", { web: 6 });
            for (const ch of (c.changes || [])) { const st = seats.find(x => x.seat.toLowerCase() === String(ch.seat || "").toLowerCase()); if (!st || !ch.party) continue; st.party = String(ch.party).slice(0, 8); if (isFinite(+ch.margin) && +ch.margin > 0) { st.margin = +(+ch.margin).toFixed(1); st.vs = String(ch.vs || st.vs || "").slice(0, 8); } st.note = String(ch.why || "").slice(0, 80); }
            retiring = (c.retiring || []).filter(x => x && x.seat).slice(0, 40).map(x => ({ seat: String(x.seat).slice(0, 40), member: String(x.member || "").slice(0, 60), party: String(x.party || "").slice(0, 8) }));
            onpRisk = (c.onpRisk || []).filter(x => x && x.seat).slice(0, 12).map(x => ({ seat: String(x.seat).slice(0, 40), holder: String(x.holder || "").slice(0, 8), why: String(x.why || "").slice(0, 240) }));
            L("pendulum changes", k, (c.changes || []).map(x => x.seat + "→" + x.party).join(", ")); } catch (e) { L("pendulum changes", k, e.message); } }
          if (seats.length > 10) { cur.pend = { lastTpp: r.lastTpp || {}, lastDate: r.lastDate || "", total: r.total || seats.length, majority: r.majority || Math.floor((r.total || seats.length) / 2) + 1, gov: r.gov || cur.gov, seats, onpRisk, retiring, src: t }; } L("pendulum", k, t, seats.length); }
      } catch (e) { L("pendulum", k, e.message); }
    }
    // corrections Rhys has confirmed (by-elections etc.), applied every time so the monthly check can't undo them
    try { const ov = (JSON.parse(await env.KV.get("polls:overrides") || "{}")[k]) || {};
      for (const [seat, o] of Object.entries(ov)) { const st = cur.pend && cur.pend.seats.find(x => x.seat.toLowerCase() === seat.toLowerCase()); if (st && Object.keys(o).some(f => f !== "note" && st[f] !== o[f])) { Object.assign(st, o); if (cur.proj) delete cur.projKey; } } } catch (e) { L("overrides", k, e.message); }
    // the seat-by-seat projection, whenever the polling average has moved (or every three weeks)
    // an election has just been held (the newest "poll" is a results count, with no real poll since): show the result, not a projection
    { const RES = /election|result|abc news|electoral commission|\b(aec|vec|nswec|ecq|waec|ecsa|tec|elections act|ntec)\b/i, ps = (cur.polls || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
      const res = ps.find(p => RES.test(p.pollster || "")), real = ps.find(p => !RES.test(p.pollster || ""));
      if (res && Date.now() - Date.parse(res.date) < 200 * 864e5 && (!real || real.date <= res.date)) { const h0 = cur.held && cur.held.date === res.date ? cur.held : {}; cur.held = { ...h0, date: res.date, prim: res.prim || null, tpp: res.tpp || null, src: res.pollster };
        if (Date.now() - (h0.seatsAt || 0) > 20 * 3600e3) { try { const nm = `${res.date.slice(0, 4)} ${J.full} election`, tx = await wikiText(nm);
          const r = await ai(env, `From this Wikipedia election article, return ONLY JSON {"seats":{"party code (ALP, LIB, NAT, L/NP, GRN, ONP, IND, ...)":seats won or leading},"total":seats in the house,"undecided":seats still in doubt,"gov":"party code forming government, or empty if unclear","premier":"who becomes premier/PM, or empty","status":"one short line, e.g. 'Coalition wins; counting continues in 6 seats'"}. Use only what the article says.`, `${nm}\n\n${tx.slice(0, 80000)}`, 1500, "cheap", { model: "google/gemini-3.5-flash-lite" });
          if (r.seats && Object.keys(r.seats).length) { cur.held = { ...cur.held, seats: r.seats, total: r.total || null, undecided: r.undecided || 0, gov: r.gov || "", premier: String(r.premier || "").slice(0, 60), status: String(r.status || "").slice(0, 160), seatsAt: Date.now(), page: nm }; L("held", k, JSON.stringify(r.seats)); } } catch (e) { L("held", k, e.message); } }
        delete cur.proj; delete cur.projKey; L("projection", k, "election just held", res.date, "— no projection"); }
      else { delete cur.held; try { if (cur.pend && cur.pend.hare) await projectHare(env, L, k, cur); else await projectSeats(env, L, k, cur); } catch (e) { L("projection", k, e.message); }
        // Sonnet couldn't do the seats not changing hands (cap reached or it failed): fill them by formula rather than leave them stale
        { const up = upperProj(k, cur); if (up) cur.upper = up; else delete cur.upper; }
        if (cur.proj && !cur.proj.hare && (!cur.proj.seatPrim || (cur.proj.seatPrim.asOf && cur.proj.seatPrim.asOf !== cur.proj.asOf))) { const f = formulaSeatPrim(cur); if (f) { cur.proj.seatPrim = { ...f, asOf: cur.proj.asOf }; L("projection", k, "seat primaries by formula", f.rows.length); } } } }
    await env.KV.put("work:polls", JSON.stringify(P));   // save as we go, so a long run that's cut short keeps what it finished
  }
  await env.KV.put("work:polls", JSON.stringify(P));
}

// ---- Lotteries: NSW (The Lott) draws with division 1 of $1 million or more, checked morning and night ----
// OpenRouter credit balance, daily: push when it won't cover what's left of this month's cap, or drops under $5 (at most once a day)
// weekly snapshot of the data that can't be rebuilt (pins, logged releases, polls and overrides, the work data, settings), kept 9 weeks.
// Logs, images, caches and anything secret (webhook secret, push subscriptions, location) are left out.
const BK_SKIP = /^(log|img|backup|news|newsdesc|worlddesc|sportdesc|details|morning|calx|live|built|probe|intltest|data|webhook_secret|webhook_id|push|pageloc|workstage_open|aialert)(:|$)/;
async function backupJob(env, L) {
  const keys = []; let cursor; do { const r = await env.KV.list({ cursor, limit: 1000 }); keys.push(...r.keys.map(k => k.name)); cursor = r.list_complete ? null : r.cursor; } while (cursor);
  const take = keys.filter(k => !BK_SKIP.test(k)), snap = { at: Date.now(), keys: {} };
  for (const k of take) { const v = await env.KV.get(k); if (v != null) snap.keys[k] = v; }
  const body = JSON.stringify(snap); if (body.length > 20e6) { L("backup", "too big", body.length); return; }
  await env.KV.put("backup:" + syd().ymd, body, { expirationTtl: 63 * 86400 }); await env.KV.put("backup:latest", syd().ymd);
  L("backup", take.length, "keys", Math.round(body.length / 1024) + "KB");
}
async function balanceJob(env, L) {
  const key = orKey(env); if (!key) return;
  const r = await fetch("https://openrouter.ai/api/v1/credits", { headers: { Authorization: `Bearer ${key}` } });
  if (!r.ok) { L("balance", "credits", r.status, (await r.text()).slice(0, 160)); return; }
  const d = (await r.json()).data || {}, bal = +((+d.total_credits || 0) - (+d.total_usage || 0)).toFixed(2), left = +Math.max(0, aiBudget() - await aiSpent(env)).toFixed(2);
  const est = await aiRestEstimate(env), want = Math.min(left, est.need);
  await env.KV.put("aibalance", JSON.stringify({ bal, left, est, cap: aiBudget(), at: Date.now() }));
  L("balance", bal, "left in cap", left, "rest of month", est.need);
  if (bal < 5 || bal < want) { const k = "aibalance:pushed:" + syd().ymd; if (await env.KV.get(k)) return; await env.KV.put(k, "1", { expirationTtl: 2 * 86400 });
    try { await pushAll(env, { title: "Top up OpenRouter", body: `Balance US$${bal.toFixed(2)}. The rest of the month should need about US$${est.need.toFixed(2)} (${est.left} days at about $${est.per.toFixed(2)} a day; the cap allows $${left.toFixed(2)} more). Add about US$${Math.max(5, Math.ceil(want - bal + 3))} in OpenRouter → Credits.`, url: "https://openrouter.ai/settings/credits" }); } catch (e) { L("balance push", e.message); } }
}
async function lottoJob(env, L) {
  const t = syd(), today = `${t.y}-${String(t.m).padStart(2, "0")}-${String(t.d).padStart(2, "0")}`;
  const r = await ai(env, `List the NEXT draw of each lottery sold in NSW through The Lott (Powerball, Oz Lotto, Saturday Lotto, Monday & Wednesday Lotto, Set for Life, Lotto Strike, and any special draw such as a Megadraw or Superdraw) with its CURRENT advertised division 1 prize for that next draw. Use the web (thelott.com draw pages and this week's news); cite in "url" the page that shows that amount. Only draws whose division 1 is $1,000,000 or more. Return ONLY JSON {"draws":[{"game":"","jackpot":0,"note":"e.g. jackpots from last week, Superdraw, $20,000 a month for 20 years","draw":"YYYY-MM-DD","time":"e.g. 8:30pm","closes":"when sales close, e.g. 7pm","url":"https://...","evidence":"the exact words from that page or article giving the amount","asOf":"YYYY-MM-DD the page/article date"}],"lastResults":[{"game":"","draw":"YYYY-MM-DD","won":true|false,"note":"e.g. 2 winners shared $30m; jackpots to $40m"}]}`, `Today is ${today} (Sydney).`, 2500, "cheap", { web: 8, model: OR_CHEAP });
  // the draw days are fixed (Sydney time, draws around 8:30pm): work the date out rather than trust the search
  const DAYS = [[/oz lotto/i, [2]], [/powerball/i, [4]], [/saturday lotto/i, [6]], [/monday|wednesday|mon & wed|mon and wed/i, [1, 3]], [/set for life/i, [0, 1, 2, 3, 4, 5, 6]], [/strike/i, [0, 1, 2, 3, 4, 5, 6]]];
  const nextDraw = g => { const m = DAYS.find(([re]) => re.test(g)); if (!m) return null; for (let k = 0; k < 8; k++) { const dt = new Date(Date.UTC(t.y, t.m - 1, t.d + k)); if (m[1].includes(dt.getUTCDay()) && !(k === 0 && (t.h > 20 || (t.h === 20 && t.min >= 30)))) return dt.toISOString().slice(0, 10); } return null; };
  for (const x of r.draws || []) { const nd = x && x.game && nextDraw(x.game); if (nd) x.draw = nd; }
  r.draws = (r.draws || []).filter(x => { if (!x) return false; const m = +x.jackpot / 1e6, ev = String(x.evidence || "").replace(/,/g, ""); const said = [String(m), m.toFixed(1), String(Math.round(m))].some(v => new RegExp(`\\$?\\s?${v.replace(".", "\\.")}\\s?(m\\b|million)`, "i").test(ev)) || ev.includes(String(x.jackpot)); const fresh = !x.asOf || Date.parse(today) - Date.parse(x.asOf) <= 6 * 864e5; if (!said || !fresh) L("lotto unsupported", x.game, x.jackpot, x.asOf, ev.slice(0, 80)); return said && fresh; });
  const draws = (r.draws || []).filter(x => x && x.game && +x.jackpot >= 1e6 && /^\d{4}-\d{2}-\d{2}$/.test(x.draw || "") && x.draw >= today).map(x => ({ game: String(x.game).slice(0, 40), jackpot: Math.round(+x.jackpot), note: String(x.note || "").slice(0, 120), draw: x.draw, time: String(x.time || "").slice(0, 12), closes: String(x.closes || "").slice(0, 30), url: /^https:\/\//.test(x.url || "") ? x.url : "https://www.thelott.com/" })).sort((a, b) => a.draw.localeCompare(b.draw));
  // keep one per game, and only amounts the cited page actually shows (the search can mix up weeks)
  const seenG = new Set(), checked = [];
  for (const x of draws) {
    const g = x.game.toLowerCase().replace(/[^a-z]/g, ""); if (seenG.has(g)) continue;
    let ok = null; try { const tx = pageText(await getText(x.url, { headers: { Accept: "text/html" } })).replace(/,/g, ""); const m = x.jackpot / 1e6, ms = [String(m), m.toFixed(1), String(Math.round(m))];
      if (tx.length > 500) ok = ms.some(v => new RegExp(`\\$\\s?${v.replace(".", "\\.")}\\s?(m\\b|million)`, "i").test(tx)) || tx.includes(String(x.jackpot)); } catch (e) { }
    if (ok === false) { L("lotto drop", x.game, x.jackpot); continue; }
    seenG.add(g); checked.push({ ...x, checked: ok === true });
  }
  draws.length = 0; draws.push(...checked);
  const out = { at: Date.now(), draws, last: (r.lastResults || []).slice(0, 6).map(x => ({ game: String(x.game || "").slice(0, 40), draw: x.draw || "", won: !!x.won, note: String(x.note || "").slice(0, 140) })) };
  if (draws.length || !(await env.KV.get("lotto"))) await env.KV.put("lotto", JSON.stringify(out));
  L("lotto raw", JSON.stringify(r).slice(0, 600));
  L("lotto", draws.map(x => `${x.game} $${(x.jackpot / 1e6).toFixed(1)}m ${x.draw}`).join(" | "));
}

// ---- LC notices of motion: PDFs handed over by the watching Sync Work Digest tab, emailed from Dashboardbot9000 in the usual format
// (one email when the notices are all given before Question Time; a second "(update)" carrying both when the rest come after it) ----
const NOMS_TO = "rhys.patton@minister.nsw.gov.au", NOMS_INBOX = "daily-digest9568@agentmail.to", RR_URL = "https://www.parliament.nsw.gov.au/parliamentary-business/legislative-council/running-record";
async function nomsJob(env, L) {
  let q = []; try { q = JSON.parse(await env.KV.get("noms:queue") || "[]"); } catch (e) { }
  if (!q.length || !env.AGENTMAIL_KEY) return;
  let sent = {}; try { sent = JSON.parse(await env.KV.get("noms:sent") || "{}"); } catch (e) { }
  const t = syd(), MONTHS = "January February March April May June July August September October November December".split(" ");
  const dayOf = x => { const m = /(\d{1,2})\s+([A-Z][a-z]+)\s+(\d{4})/.exec(x.name + " " + x.text); return m && MONTHS.includes(m[2]) ? `${+m[1]} ${m[2]} ${m[3]}` : `${t.d} ${MONTHS[t.m - 1]} ${t.y}`; };
  const groups = {}; for (const x of q) (groups[dayOf(x)] = groups[dayOf(x)] || []).push(x);
  const hm = ms => new Date(ms).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", timeZone: "Australia/Sydney" }).replace(" ", " ");
  for (const [day, fresh] of Object.entries(groups)) {
    const earlier = Object.values(sent).filter(x => x.day === day);
    const rows = [...earlier.filter(e => !fresh.some(f => f.url === e.url)).map(e => ({ ...e, st: "sent earlier" })), ...fresh.map(f => ({ ...f, st: earlier.some(e => e.url === f.url) ? "updated" : "new" }))];
    const atts = [];
    for (const r of rows) { const data = r.data || await env.KV.get("noms:doc:" + r.key); if (data) atts.push({ filename: r.name || "Notices of motion.pdf", content: data, content_type: "application/pdf" }); }
    const upd = earlier.length > 0, cell = "padding:6px 10px;border-bottom:1px solid #ddd;font-family:Arial,sans-serif;font-size:13px;";
    const lead = upd ? `A further notices of motion document has been published for ${day}. Everything published for this sitting day is below.` : "Notices of motion given in the Legislative Council have been published.";
    const html = `<div style="font-family:Arial,sans-serif;font-size:13px;"><p>${esc(lead)}</p><table style="border-collapse:collapse;">${rows.map(r => `<tr><td style="${cell}"><a href="${esc(r.url)}">${esc(r.name)}</a></td><td style="${cell}color:#555;">${hm(r.at)}</td><td style="${cell}${r.st === "sent earlier" ? "color:#777;" : "font-weight:bold;"}">${r.st}</td></tr>`).join("")}</table><p style="font-size:12px;color:#666;">Checked at ${hm(Date.now())}. <a href="${RR_URL}">Running Record</a></p></div>`;
    const text = `${lead}\n\n${rows.map(r => `${r.name}  ${hm(r.at)}  ${r.st}\n${r.url}`).join("\n\n")}\n\nChecked at ${hm(Date.now())}. Running Record: ${RR_URL}`;
    try {
      await am(env, `/inboxes/${encodeURIComponent(NOMS_INBOX)}/messages/send`, { to: [NOMS_TO], subject: `LC Notices of Motion – ${day}${upd ? " (update)" : ""}`, text, html, attachments: atts });
      for (const f of fresh) { sent[f.key] = { key: f.key, url: f.url, name: f.name, day, at: f.at }; await env.KV.put("noms:doc:" + f.key, f.data, { expirationTtl: 3 * 86400 }); }
      L("noms sent", day, rows.map(r => r.name + " " + r.st).join(" | "));
    } catch (e) { L("noms send", e.message); return; }
  }
  for (const k of Object.keys(sent)) if (Date.now() - (sent[k].at || 0) > 30 * 864e5) delete sent[k];
  await env.KV.put("noms:sent", JSON.stringify(sent));
  await env.KV.put("noms:queue", "[]");
}

async function notifyMorning(env, d, test = false) {
  let subs = []; try { subs = JSON.parse(await env.KV.get("push:subs") || "[]"); } catch (e) { }
  if (!subs.length || !env.VAPID_KEY) { if (test) { L("no devices signed up yet"); return; } L("no devices signed up for notifications yet: nothing sent (email is switched off)"); return; }
  const w = d.weather || {}, rain = (w.stats || []).find(x => x.k === "Rain"), parts = [];
  parts.push(`${WXW[w.icon] || "Weather"}, ${w.max}° / ${w.min}°${rain && parseInt(rain.v, 10) >= 30 ? `, rain ${rain.v}` : ""}`);
  const al = (d.alerts || []).filter(a => a.level !== "info");
  if (al.length) parts.push(`⚠️ ${al[0].title}${al.length > 1 ? ` (+${al.length - 1} more)` : ""}`);
  const today = ((d.calendar && d.calendar.days) || []).find(x => /^Today/.test(x.label || ""));
  if (today && today.events && today.events.length) { const e = today.events[0]; parts.push(`📅 ${e.allDay ? "" : (e.time || "") + " "}${e.title}${today.events.length > 1 ? ` (+${today.events.length - 1})` : ""}`); }
  try {
    const q = JSON.parse(await env.KV.get("work:qon") || "{}"), t = syd(), td = isoDay(t);
    const open = (q.rows || []).filter(r => r[7] === "D" && r[8]), over = open.filter(r => r[8] < td).length, wk = open.filter(r => r[8] >= td && (Date.parse(r[8]) - Date.parse(td)) / 864e5 <= 7).length;
    if (t.dow >= 1 && t.dow <= 5 && (over || wk)) parts.push(`QONs: ${[wk ? `${wk} due this week` : "", over ? `${over} overdue` : ""].filter(Boolean).join(", ")}`);
  } catch (e) { }
  const r = await pushAll(env, { title: `Daily Dashboard · ${d.edition.label.replace(/ \d{4}$/, "")}`, body: parts.join("\n"), url: PAGE + "/", tag: "digest" }, { topic: "digest", ttl: 12 * 3600 }, L);
  L("morning push", r.sent + "/" + r.devices);
  if (!r.sent && !test) { L("push failed on every device (email is switched off)"); }
}
// sitting days, 5pm: if the questions haven't been synced since midday, a nudge to tap the Sync bookmark
async function qonNudge(env) {
  const t = syd(); let cal = {}, q = {};
  try { cal = JSON.parse(await env.KV.get("work:cal") || "{}"); } catch (e) { }
  const day = (cal.days || {})[isoDay(t)];
  if (!day || !(day.t || []).some(x => /^(LA|LC|BH)$/.test(x))) { L("not a sitting day"); return; }
  try { q = JSON.parse(await env.KV.get("work:qon") || "{}"); } catch (e) { }
  if (q.at) { const s = syd(new Date(q.at)); if (s.ymd === t.ymd && s.h >= 12) { L("questions already synced this afternoon"); return; } }
  const r = await pushAll(env, { title: "Questions on Notice", body: "Parliament sat today. Open the tracker and tap your Sync Work Digest bookmark to check for new questions.", url: "https://www.parliament.nsw.gov.au/parliamentary-business/questions-and-answers-tracking", tag: "qonnudge" }, { topic: "qonnudge" }, L);
  L("sync nudge", r.sent + "/" + r.devices);
}
// job health: count consecutive failed runs per job (an ERROR, or a step that FAILs every time); push once when a job has failed
// 3 runs in a row (15 for the every-minute tick, where one-off blips are normal), and again when it recovers. Only written when something changes.
const HEALTH_N = { tick: 15 };
async function health(env, what, log) {
  if (/test$|^force/.test(what)) return;
  const fails = log.filter(x => / ERROR | FAIL /.test(x)).map(x => (x.match(/ (?:FAIL|ERROR) (\S+)/) || [0, "run"])[1]).slice(0, 5);
  let H = {}; try { H = JSON.parse(await env.KV.get("health") || "{}"); } catch (e) { }
  const h = H[what] || { n: 0 }, was = JSON.stringify(h);
  if (fails.length) { h.n = (h.n || 0) + 1; h.what = fails.join(", "); h.since = h.since || Date.now(); } else { if (h.alerted) { try { await pushAll(env, { title: "Dashboard: back to normal", body: `${what} is running again.`, url: "https://digest-d4j5yoxs.pages.dev/" }); } catch (e) { } } h.n = 0; delete h.what; delete h.since; delete h.alerted; h.ok = Date.now(); }
  if (h.n >= (HEALTH_N[what] || 3) && !h.alerted) { h.alerted = 1; try { await pushAll(env, { title: "Dashboard: something's not updating", body: `${what} has failed ${h.n} runs in a row (${h.what}). Ask Claude to look at it.`, url: "https://digest-d4j5yoxs.pages.dev/" }); } catch (e) { } }
  const now = JSON.stringify(h); if (now !== was && !(what === "tick" && !fails.length && !JSON.parse(was).n)) { H[what] = h; await env.KV.put("health", JSON.stringify(H)); }
}
async function run(env, what) {
  CURJOB = what; CURSTEP = ""; log.length = 0; const t0 = Date.now(); L("start", what, dayLabel(syd()), clock(new Date()));
  try {
    if (what === "morning") await morning(env);
    else if (what === "build") await morning(env, false);
    else if (what === "fullbuild") await morning(env, false, { full: true });
    else if (what === "refresh") await refresh(env, true);
    else if (what === "tick") await refresh(env, false);
    else if (what === "setup") L("webhook", await ensureWebhook(env));
    else if (what === "work") await workJob(env);
    else if (what === "push") L("queued notifications", await drainQueue(env, L));
    else if (what === "qonnudge") await qonNudge(env);
    else if (what === "newstest") { const d = await loadData(env); const n = await newsSection(env, d, true); L("outlets", n.map(o => o.short + ":" + (o.items || []).length + (o.status ? "(" + o.status + ")" : "")).join(" ")); const z = n.find(o => o.short === "N24"); L("news24", JSON.stringify(z && z.items.slice(0, 3)).slice(0, 900)); }
    // Word, Fact and Poem of the Day turn over at midnight rather than with the morning edition
    else if (what === "midnight") { const d = await loadData(env), t = syd(); const w = await step("word", () => wordSection(d)); if (w) d.word = w; const f = await step("fact", () => factSection(d)); if (f) d.fact = f; const p = await step("poem", () => poemSection(d, t, env)); if (p) d.poem = p; await saveData(env, d); L("midnight", d.word && d.word.word, "|", d.poem && d.poem.title, "|", clip(d.fact && d.fact.text || "", 60)); }
    else if (what === "mail") await mailJob(env, (sy, us, mx, tier) => ai(env, sy, us, mx, tier || "smart"), L);
    else if (what === "weekend") await weekendJob(env);
    else if (what === "foryou") { await forYouJob(env); const d = await loadData(env); await mergeForYou(env, d, syd()); await saveData(env, d); }
    else if (what === "swansmulti") await swansMulti(env);
    else if (what === "tix") await tixJob(env, L);
    else if (what === "papers") await papersJob(env, L);
    else if (what === "stories") await storiesJob(env, L);
    else if (what === "recfest") await recfestJob(env, L);
    else if (what === "polls") await pollsJob(env, L);
    else if (what === "lotto") await lottoJob(env, L);
    else if (what === "balance") await balanceJob(env, L);
    else if (what === "backup") await backupJob(env, L);
    else if (what === "noms") await nomsJob(env, L);
    else if (what.startsWith("polls:")) await pollsJob(env, L, what.slice(6));
    else if (what === "monitor") { await monitorJob(env, await loadMerged(env)); }
    else if (what === "calx") { const d = await loadData(env); const c = await calendarSection(env); if (c && c.days) { d.calendar = c; await saveData(env, d); L("calx", JSON.stringify(c.calx || {}).slice(0, 600)); } }
    else if (what === "nearbuild") { const d = await loadData(env), t = syd(), loc = d.location; const lv = JSON.parse(await env.KV.get("live") || "{}"); const lc = lv.location || loc; lv.bottleo = await bottleoSectionLive(d, lc, t); await env.KV.put("live", JSON.stringify(lv)); L("bottle-o", lc.suburb, JSON.stringify(lv.bottleo.local), JSON.stringify(lv.bottleo.chains.map(c => [c.name, c.stores.map(x => x.address + " " + x.km)]))); }
    else if (what === "aitest") { for (const tier of ["cheap", "smart"]) { try { const j = await ai(env, 'Return {"ok":true,"says":"<five words about Sydney>"}.', "ping", 60, tier); L(tier, JSON.stringify(j)); } catch (e) { L(tier, "failed", e.message); } } L("spent this month US$", (await aiSpent(env)).toFixed(4)); }
    // Racing Tips (Lifestyle): tipped each morning, settled through the afternoon, recorded at night
    else if (what === "tips") { let prev = null; try { prev = JSON.parse(await env.KV.get("tips") || "null"); } catch (e) { }
      const t = await buildTips((sy, us, mx, opts) => ai(env, sy, us, mx, "cheap", opts || {}), L, prev); await env.KV.put("tips", JSON.stringify(t)); L("tips", (t.meetings || []).map(m => m.name + " " + m.races.length).join(", ") || t.note); }
    else if (what === "tipsettle" || what === "tipfinal") { let tips = null; try { tips = JSON.parse(await env.KV.get("tips") || "null"); } catch (e) { }
      if (tips) { const r = await settleTips(tips, L);
        if (what === "tipfinal") { let hist = []; try { hist = JSON.parse(await env.KV.get("tiphist") || "[]"); } catch (e) { } const rec = recordDay(hist, tips); await env.KV.put("tiphist", JSON.stringify(rec.hist)); tips.record = rec.summary; }
        if (r.changed || what === "tipfinal") await env.KV.put("tips", JSON.stringify(tips)); } }
    else if (what === "top10") { const d = await loadMerged(env); d.topNews = await topNewsPick(env, d.news, d.topNews); const lv = { at: Date.now(), edition: d.edition && d.edition.label }; LIVE_KEYS.forEach(k => lv[k] = d[k]); await env.KV.put("live", JSON.stringify(lv)); }
    else if (what === "racing") { const d = await loadData(env); d.racing = racingDays(syd(), 200).map(({ _o, ...i }) => i); await saveData(env, d); L("racing days", d.racing.length); }
    else if (what === "bars") { const d = await loadData(env), b = await barsNear(d.location); if (b) { d.bars = b; await saveData(env, d); } }
    else if (what === "details") await detailsJob(env, await loadMerged(env), 6);
    else if (what === "electiondetect") { const t = syd(); const f = await detectElections(env, t, [...ELECTIONS, ...fixedElections(t)]); L("elections", JSON.stringify(f)); L("fixed", JSON.stringify(fixedElections(t).map(e => e.state + e.year + ":" + e.date)));
      let st = {}; try { st = JSON.parse(await env.KV.get("elections") || "{}"); } catch (e) { } st.found = f; st.day = t.ymd; await env.KV.put("elections", JSON.stringify(st)); }
  } catch (e) { L("ERROR", String(e && e.stack || e)); }
  L("done", Math.round((Date.now() - t0) / 1000) + "s");
  try { await health(env, what, log); } catch (e) { }
  await env.KV.put("log:" + (what === "build" ? "morning" : what), log.join("\n"));
  if (what !== "tick" || log.some(x => / FAIL | ERROR /.test(x))) await env.KV.put("log:last", log.join("\n"));
}
export default {
  async scheduled(event, env, ctx) {
    const t = syd(), force = await env.KV.get("force");
    // notifications queued by the site (new questions on notice, tests) go out within the minute
    if ((await env.KV.list({ prefix: "push:q:", limit: 1 })).keys.length) await run(env, "push");
    if (force) { await env.KV.delete("force"); for (const w of force.split(",")) await run(env, w.trim()); return; }
    if (/^10 1[89] /.test(event.cron)) { if (t.h === 5) { const done = await env.KV.get("morning:" + t.ymd); if (!done) { await env.KV.put("morning:" + t.ymd, "1", { expirationTtl: 3 * 86400 }); await run(env, "morning"); } } return; }
    // Work Digest: Parliament's sitting calendar and Hansard list, every 3 hours from the official API
    if (t.min === 17 && t.h % 3 === 0) await run(env, "work");
    if (t.h === 17 && t.min === 5) await run(env, "qonnudge");
    if (t.h === 0 && t.min === 1) await run(env, "midnight");
    if ((t.h === 9 && t.min === 5) || (t.h === 13 && t.min === 5)) await run(env, "swansmulti");   // morning, then again once team changes are in
    if ((t.dow === 1 || t.dow === 4) && t.h === 4 && t.min === 20) await run(env, "foryou");
    if (t.min === 41 && t.h % 3 === 0) await run(env, "tix");
    if ((t.min === 24 || t.min === 54) && t.h >= 5 && t.h < 23) await run(env, "monitor");
    if (t.h === 6 && t.min === 47 && [1, 3, 5].includes(t.dow)) await run(env, "recfest");   // Mon, Wed, Fri (web searches cost more)
    if (t.h === 6 && t.min === 33) await run(env, "polls");
    if (t.h === 7 && t.min === 21 && [1, 3, 5].includes(t.dow)) await run(env, "lotto");   // Mon, Wed, Fri
    if (t.min === 7) await run(env, "balance");   // hourly: balance, spend and the rest-of-month estimate (a low-balance push at most once a day)
    if (t.dow === 0 && t.h === 3 && t.min === 17) await run(env, "backup");   // Sunday 3.17am
    { const nq = await env.KV.get("noms:queue"); if (nq && nq.length > 2) await run(env, "noms"); }
    // tracked stories: after each news and mentions pass, and straight away when one is pinned
    if (((t.min === 27 || t.min === 57) && t.h >= 5 && t.h < 23) || await env.KV.get("stories:new")) { await env.KV.delete("stories:new"); await run(env, "stories"); }
    if (t.min % 10 === 7) { const pr = await env.KV.get("work:papersraw:at"); if (pr && pr !== await env.KV.get("work:papers:done")) { await run(env, "papers"); await env.KV.put("work:papers:done", pr); } }   // mentions, radio and releases every half hour   // ticket pages he's watching, every 3 hours
    // forwarded work email (media summaries, issues brief): checked every 10 minutes
    if (t.min % 10 === 3) await run(env, "mail");
    if (t.h === 7 && t.min === 35) await run(env, "tips");
    if (t.h >= 12 && t.h <= 22 && t.min % 20 === 7 && !(t.h === 22 && t.min > 30)) await run(env, "tipsettle");
    if (t.h === 22 && t.min === 40) await run(env, "tipfinal");
    // every minute from 6am to midnight: alerts, warnings and transport (scores every 5 min, fuel every 30)
    if (t.h >= 6) await run(env, "tick");
    if (t.h >= 6 && t.h <= 22 && t.min === 15 && t.h % 3 === 0) await run(env, "weekend");
  },
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    // Apple Reminders, pushed by an iPhone/Mac Shortcut: one reminder per line, "title|due (ISO 8601)|list|priority"
    if (u.pathname === "/reminders" && req.method === "POST") {
      const tok = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
      if (!env.REMINDERS_TOKEN || tok !== env.REMINDERS_TOKEN) return new Response("unauthorised", { status: 401 });
      const raw = (await req.text()).slice(0, 60000); let body = raw;
      try { const j = JSON.parse(raw); body = j.items ?? j.reminders ?? j.text ?? ""; } catch (e) { }
      const lines = Array.isArray(body) ? body.map(x => typeof x === "string" ? x : [x.title, x.due, x.list, x.priority].join("|")) : String(body).split(/\r?\n/);
      const items = lines.map(l => String(l).split("|").map(x => x.trim())).filter(x => x[0]).slice(0, 80).map(([title, due, list, pri]) => {
        const t = Date.parse(due || ""); return { title: title.slice(0, 160), ...(isFinite(t) ? { due: new Date(t).toISOString(), allDay: !/[T ]\d{1,2}:\d{2}/.test(due) || /T00:00(:00)?/.test(due) } : {}), ...(list ? { list: list.slice(0, 40) } : {}), ...(/^(high|1|!!!)$/i.test(pri || "") ? { flag: "high" } : {}) };
      });
      await env.KV.put("reminders", JSON.stringify({ updated: Date.now(), items }));
      return new Response(JSON.stringify({ ok: true, count: items.length }), { headers: { "Content-Type": "application/json" } });
    }
    if (u.pathname === "/paperdiag" && req.method === "GET") {
      let dg = {}; try { dg = JSON.parse(await env.KV.get("work:paperdiag") || "{}"); } catch (e) { }
      return new Response(JSON.stringify(dg), { headers: { "content-type": "application/json" } });
    }
    if (u.pathname === "/rawpapers" && req.method === "GET") {
      let raw = {}; try { raw = JSON.parse(await env.KV.get("work:papersraw") || "{}"); } catch (e) { }
      const docs = (raw.docs || []).map(d => ({ house: d.house, older: (d.older || []).length, url: (d.url || "").slice(0, 60) }));
      return new Response(JSON.stringify(docs), { headers: { "content-type": "application/json" } });
    }
    if (u.pathname === "/oldpapers" && req.method === "GET") {
      let old = {}; try { old = JSON.parse(await env.KV.get("work:papersold:LC") || "{}"); } catch (e) { }
      return new Response(JSON.stringify(Object.keys(old)), { headers: { "content-type": "application/json" } });
    }
    if (u.pathname === "/papers" && req.method === "GET") {
      let st = {}; try { st = JSON.parse(await env.KV.get("work:papers") || "{}"); } catch (e) { }
      const items = ((st.houses || {}).LC || {}).items || [];
      return new Response(JSON.stringify(items.slice(0, 20).map(x => ({ no: x.no, title: x.title, text: (x.text || "").slice(0, 100) }))), { headers: { "content-type": "application/json" } });
    }
    if (u.pathname === "/debug" && req.method === "GET") {
      let st = {}; try { st = JSON.parse(await env.KV.get("monitor") || "{}"); } catch (e) { }
      return new Response(JSON.stringify((st.items || []).slice(0, 30).map(x => x.title)), { headers: { "content-type": "application/json" } });
    }
    if (u.pathname === "/clean" && req.method === "GET") {
      let st = {}; try { st = JSON.parse(await env.KV.get("monitor") || "{}"); } catch (e) { }
      const STRICT = /\b(nsw government|chris minns|minns|david harris|harris|gaming minister|racing minister|premier|minister for|shadow minister|opposition|nsw parliament|nsw legislation|nsw budget)\b/i;
      const before = (st.items || []).length + (st.releases || []).length;
      st.items = (st.items || []).filter(x => STRICT.test(x.title || ""));
      st.releases = (st.releases || []).filter(x => STRICT.test(x.title || ""));
      await env.KV.put("work:monitor", JSON.stringify(st)); await env.KV.put("monitor", JSON.stringify(st));
      return new Response(JSON.stringify({ before, items: st.items.length, releases: st.releases.length }), { headers: { "content-type": "application/json" } });
    }
    if (u.pathname === "/webhook" && req.method === "POST") {
      const body = await req.text();
      if (!(await svixOk(env, req, body))) return new Response("bad signature", { status: 401 });
      let ev; try { ev = JSON.parse(body); } catch (e) { return new Response("bad json", { status: 400 }); }
      // forwarded work email: file it the moment it lands (the 10-minute check is the backstop)
      if (ev.event_type === "message.received" && ev.message && /rhys\.patton@(minister\.nsw\.gov\.au|icloud\.com)/i.test(String(ev.message.from || ""))) ctx.waitUntil(run(env, "mail"));
      if (false && ev.event_type === "message.received" && ev.message) ctx.waitUntil((async () => { log.length = 0; try { } catch (e) { L("reply error", String(e.message)); } await env.KV.put("log:reply", log.join("\n")); })());
      return new Response("ok");
    }
    return new Response("Not found", { status: 404 });
  }
};
