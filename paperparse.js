// Reads a NSW Parliament paper (LA Business Paper / LC Notice Paper) without AI: text by line from the PDF, items split by their numbers,
// and each item checked against the Minister's portfolios by rule. Runs in the Worker (unpdf bundles pdf.js for it).
import { getDocumentProxy } from "unpdf";

export async function pdfLines(u8) {
  const pdf = await getDocumentProxy(u8), pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent(), rows = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let r = rows.find(r => Math.abs(r.y - y) < 2.5); if (!r) rows.push(r = { y, its: [] });
      r.its.push({ x, s: it.str, w: it.width || 0 });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) { r.its.sort((a, b) => a.x - b.x); if (r.its[0].s.trim() === "*" && r.its[1]) { r.its[1].s = "*" + r.its[1].s.trim(); r.its.shift(); } }
    pages.push(rows.map(r => { r.its.sort((a, b) => a.x - b.x); return { x: r.its[0].x, its: r.its, t: r.its.reduce((s, it, i, A) => s + (i && it.x - (A[i - 1].x + A[i - 1].w) > 1.5 && !/\s$/.test(s) ? " " : "") + it.s, "").replace(/\s+/g, " ").trim() }; }));
  }
  return pages;
}

const MON = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
const iso = s => { const m = /(\d{1,2}) (\w+) (\d{4})/.exec(s || ""); return m && MON[m[2].toLowerCase()] ? `${m[3]}-${String(MON[m[2].toLowerCase()]).padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""; };
const SEC = /ORDERS OF THE DAY|NOTICES OF MOTIONS?|GENERAL BUSINESS|GOVERNMENT BUSINESS|PRIVATE MEMBERS|PETITIONS|COMMITTEE|SECOND READING|CONTINGENT|DISCHARGED|FORMAL BUSINESS|BUSINESS OF THE HOUSE|MATTERS OF PUBLIC IMPORTANCE/;
const SKIP = /FORMAL BUSINESS|CONTINGENT|DISCHARGED/;
const HEAD = /^(?:BUSINESS PAPER|PROOF|\d{1,5}|(?:Monday|Tuesday|Wednesday|Thursday|Friday) \d{1,2} \w+ \d{4})$|^Legislative (?:Council|Assembly) Notice Paper No\./;
const tcase = s => s.toLowerCase().replace(/(^|[\s(“"'‘-])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\b(Of|The|And|In|On|For|To|At|A|An|By|With|From)\b/g, w => w.toLowerCase()).replace(/^./, c => c.toUpperCase()).replace(/\bNsw\b/g, "NSW");

export function parsePaper(pages, house) {
  const all = pages.flat().map(l => l.t).slice(0, 40).join("\n");
  const no = (/No\.\s*(\d+)/.exec(all) || [])[1] || "", date = iso((/(?:MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY) (\d{1,2} [A-Z]+ \d{4})/i.exec(all) || [])[1]);
  const items = []; let sec = "", cur = null;
  pages.forEach((rows, pi) => {
    const left = Math.min(...rows.filter(r => /^\*?\d{1,5}\.?$/.test(r.its[0].s.trim()) && r.its.length > 1).map(r => r.x), 1e9);
    rows.forEach((r, ri) => {
      if ((ri < 3 || ri > rows.length - 3) && HEAD.test(r.t) && r.t.length < 90) return; // running heads and page numbers
      const first = r.its[0].s.trim();
      if (/^[A-Z][A-Z' ,()—–-]{6,}$/.test(r.t.replace(/\([^)]*\)/g, "")) && SEC.test(r.t) && !/—(MR|MS|MRS|DR)\b/.test(r.t) && (r.x > left + 30 || /—$/.test(r.t) || !cur || /^[A-Z ]+—$/.test(r.t))) { sec = r.t; cur = null; return; }
      if (/^\*?\d{1,5}\.?$/.test(first) && r.its.length > 1 && Math.abs(r.x - left) < 14) {
        if (SKIP.test(sec)) { cur = null; return; }
        cur = { no: first.replace(/[.*]/g, ""), sec, page: pi + 1, lines: [r.t.slice(first.length).trim()] }; items.push(cur); return;
      }
      // an item ends at its "(Notice given …)" / "(Moved …)" line: anything after belongs to no item until the next number
      if (cur && !cur.done) { cur.lines.push(r.t); if (/^\((?:Notice given|Moved|Set down|Introduced)|(?:lapses|expires)[^)]*\)\.?$/.test(r.t)) cur.done = true; }
    });
  });
  return { no, date, items: items.map(it => shape(it, house)).filter(Boolean) };
}

function shape(it, house) {
  const L = it.lines, body = L.join(" ").replace(/\s+/g, " ").trim(), s = it.sec;
  if (!body || (/^(19|20)\d\d$/.test(it.no) && !/ to move—/.test(body))) return null;
  let kind = /ORDERS OF THE DAY/.test(s) || /^[^—]{3,200}: resumption of the/.test(body) ? "Order of the day" : /for Bills/i.test(s) || /SECOND READING/.test(s) ? "Bill" : /PETITION/.test(s) ? "Petition" : /COMMITTEE/.test(s) ? "Committee" : "Notice of motion";
  let title = "", member = "";
  const up = /^([A-Z0-9][A-Z0-9 ,'’‘&().:\/–-]+?)—((?:MR|MS|MRS|DR|THE HON\.?)\s[A-Z' .-]+)$/.exec((L[0] + (L[1] && /^[A-Z' .-]+$/.test(L[1]) ? " " + L[1] : "")).trim());
  const mv = /^((?:Mr|Ms|Mrs|Dr|Miss|The Hon\.?)\s[\w' .-]+?|(?:MR|MS|MRS|DR)\s[A-Z' .-]+?) to move—/.exec(body);
  if (up) { title = tcase(up[1]); member = tcase(up[2]); }
  else if (/^[A-Z0-9][A-Z0-9 ,'’&().\/–-]{8,}$/.test(L[0])) { let t = L[0], i = 1; while (L[i] && /^[A-Z0-9 ,'’&().\/–-]+$/.test(L[i]) && !/ to move—/.test(L[i])) t += " " + L[i++]; title = tcase(t); const m2 = /^((?:MR|MS|MRS|DR)\s[A-Z' .-]+?) to move—/.exec(L[i] || ""); if (m2) member = tcase(m2[1]); }
  if (!member && mv) member = /^[A-Z ]+$/.test(mv[1].replace(/[.'-]/g, "")) ? tcase(mv[1]) : mv[1];
  if (!title) {
    const bill = /\(([^()]*\bBill\b[^()]*(?:\([^()]*\)[^()]*)?)\)/.exec(body);
    if (kind === "Order of the day" || /^[A-Z][^;]{5,160};/.test(body) && !mv) title = body.split(/;|: resumption of the/)[0];
    else if (bill && /bill be introduced/i.test(body)) { title = bill[1]; kind = "Bill"; }
    else title = "";
  }
  const given = iso((/\((?:Notice given|Moved|Introduced) (\d{1,2} \w+ \d{4})/.exec(body) || [])[1]);
  const text = body.replace(/\((?:Notice given|Moved)[^)]*\)/g, "").replace(/\s*\d{3,5}\s+(BUSINESS PAPER|Legislative Council Notice Paper)[^]*?\d{4}\s*/g, " ");
  return { no: it.no, kind, title: title.replace(/\s+/g, " ").trim().slice(0, 200), member, page: it.page, given, text: text.slice(0, 4000) };
}

// The Minister's own titles appear in every order addressed to him; they don't make an item about that portfolio
const MINTITLE = /Minister for (?:Aboriginal Affairs and Treaty|Gaming and Racing|Veterans|Medical Research|the Central Coast)|Minister Harris|David Harris|Member for Wyong/g;
export const PF_RULES = [
  ["Gaming and Racing", /\b(gaming|gambling|gamble|poker machines?|pokies|ClubsNSW|Clubs NSW|registered clubs?|ClubGRANTS|casinos?|racing|racecourses?|race ?tracks?|greyhounds?|harness|thoroughbreds?|wagering|keno|bookmakers?|lotter(?:y|ies)|jockeys?|trainers? and jockeys|Racing NSW|Office of Racing)\b|\bTAB\b/gi],
  ["Aboriginal Affairs and Treaty", /\b(Aboriginal|First Nations|Treaty|Closing the Gap|Land Councils?|native title|Indigenous|Aboriginality)\b/gi],
  ["Veterans", /\b(veterans?|Anzac|RSL|returned services|war widows?|ex-service(?:men|women)?|Remembrance Day)\b/gi],
  ["Medical Research", /\b(medical research|clinical trials?|health and medical research)\b/gi],
  // NSW Central Coast only: proper names, matched with their capitals so "the entrance" in a sentence doesn't count
  ["Central Coast", /\b(Central Coast|Gosford|Wyong|The Entrance|Terrigal|Woy Woy|Tuggerah|Erina|Umina|Ettalong|Kincumber|Toukley|Budgewoi|Lake Haven|Kariong|Ourimbah|Wamberal|Long Jetty|Bateau Bay|Avoca Beach|Copacabana|Empire Bay|Narara|Niagara Park|Lisarow|Point Clare|Gorokan|Norah Head|Doyalson|Killarney Vale|Berkeley Vale|Chittaway|Davistown|Kanwal|San Remo|Mannering Park|Lake Munmorah|Somersby|Peats Ridge|Mangrove Mountain)\b/g]];
const NOT_NSW = /\b(Victoria|Queensland|Tasmania|Western Australia|South Australia|Northern Territory)\b/;

export function classify(it) {
  const T = String(it.title || ""), B = String(it.text || "").replace(MINTITLE, " ");
  let best = "", score = 0, bt = false;
  for (const [name, re0] of PF_RULES) {
    const re = new RegExp(re0.source, re0.flags), th = (T.replace(MINTITLE, " ").match(re) || []).length, bh = (B.match(new RegExp(re0.source, re0.flags)) || []).length;
    if (name === "Gaming and Racing" && !th && bh && !(B.match(/\b(gaming|gambling|poker|pokies|racing|greyhound|thoroughbred|harness|wagering|casino|keno|bookmaker|lotter|ClubGRANTS|Clubs ?NSW|registered clubs?|\bTAB\b)/gi) || []).length) continue; // e.g. "jockey" alone
    if (name === "Central Coast" && NOT_NSW.test(T + " " + B) && !/\bNew South Wales|NSW\b/.test(T + " " + B)) continue;
    // in the title, or the subject of the item (said twice, or once in a short item): not a passing mention in a long list
    const core = B.replace(/^.*? to move—\s*/, ""), f5 = (core.slice(0, 500).match(new RegExp(re0.source, re0.flags)) || []).length;
    const ok = th > 0 || (core.length < 900 && bh >= 1) || (bh >= 3 && (bh / Math.max(core.length, 1) * 1000 >= 1.5 || f5 >= 2));
    const sc = th * 10 + bh;
    if (ok && sc > score) { best = name; score = sc; bt = th > 0; }
  }
  return [best, bt];
}
