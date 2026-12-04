// "Sync Work Digest" bookmark. Tap it on any parliament.nsw.gov.au page: it reads the public
// Questions on Notice (the minister's five portfolios), Orders for Papers and member contact pages
// in your own browser, then hands them to the Work Digest tab, which saves them.
(async () => {
  const H = "__HOST__", B = "https://www.parliament.nsw.gov.au", ALL = __ALL__;
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;z-index:2147483647;left:50%;top:16px;transform:translateX(-50%);background:#16181b;color:#fff;font:600 14px/1.45 -apple-system,system-ui,sans-serif;padding:12px 16px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.35);max-width:88vw";
  const say = t => { box.textContent = "Work Digest · " + t; if (!box.isConnected) document.body.appendChild(box); };
  if (location.origin !== B) { say("open a NSW Parliament page (parliament.nsw.gov.au) and tap the bookmark there."); setTimeout(() => box.remove(), 7000); return; }
  let ready = null, mins = [], estUrl = "", watchNoms = false;
  const wait = new Promise(r => { ready = r; });
  const done = new Promise(r => addEventListener("message", e => {
    if (e.origin !== H || !e.data) return;
    if (e.data.t === "dd-ready") { mins = (e.data.mins || []).filter(x => typeof x === "string" && x.length < 60).slice(0, 4); estUrl = typeof e.data.est === "string" && e.data.est.startsWith(B + "/") ? e.data.est : ""; watchNoms = !!e.data.noms; ready(e.data.need || ["qon", "ofp"]); }
    if (e.data.t === "dd-done") r(e.data);
  }));
  // opened by the dashboard's Sync button: talk straight back to that tab; otherwise open one (this needs a tap, which the bookmark or the helper's button provides)
  const w = window.opener && !window.opener.closed ? window.opener : open(H + (ALL ? "/work#syncall" : "/work#sync"), "ddwork");
  say("reading the Parliament site…");
  const PF = { "Aboriginal Affairs and Treaty": "AAT", "Gaming and Racing": "GR", "Veterans": "VET", "Medical Research": "MR", "Central Coast": "CC" };
  const MON = "January February March April May June July August September October November December".split(" ");
  const iso = s => { const m = String(s || "").match(/(\d{1,2}) ([A-Z][a-z]+) (\d{4})/); const k = m ? MON.indexOf(m[2]) + 1 : 0; return k ? `${m[3]}-${String(k).padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""; };
  const txt = el => (el && el.textContent || "").replace(/\s+/g, " ").trim();
  const page = async u => new DOMParser().parseFromString(await (await fetch(u, { credentials: "include" })).text(), "text/html");
  const real = a => { try { return decodeURIComponent((a.getAttribute("href").match(/[?&]url=([^&]+)/) || [])[1] || a.getAttribute("href")); } catch (e) { return ""; } };
  const fields = a => { const f = {}; a.querySelectorAll("dt").forEach(dt => { f[txt(dt).replace(/:$/, "")] = txt(dt.nextElementSibling); }); return f; };
  const enc = encodeURIComponent, SK = "&f.Parliament+session%7CparliamentSessionFilterKey=";
  try {
    const QB = "/parliamentary-business/questions-and-answers-tracking";
    const first = await page(QB);
    const ses = [...first.querySelectorAll('input[name="f.Parliament session|parliamentSessionFilterKey"]')].map(i => i.value).find(v => /Current/i.test(v)) || (first.documentElement.innerHTML.match(/\d+\/\d+ \(\d{4}-Current\)/) || [""])[0];
    const need = await Promise.race([wait, new Promise(r => setTimeout(() => r(null), 60000))]);
    if (!need) { say("couldn't reach the Work Digest tab. Open it, sign in if asked, then tap the bookmark again."); return; }
    const out = {};
    if (need.includes("qon")) {
      const rows = [], seen = new Set();
      for (const [name, code] of Object.entries(PF)) {
        for (let st = 1; st < 3000; st += 200) {
          say(`questions on notice: ${name}…`);
          const d = await page(`${QB}?query=&num_ranks=200&start_rank=${st}&sort=dmetaqaNumber${ses ? SK + enc(ses) : ""}&f.Portfolio%7CaddressedToPortfolio=${enc(name)}`);
          const cards = [...d.querySelectorAll("a.pims-generic-card")];
          for (const a of cards) {
            const f = fields(a), n = parseInt(txt(a.querySelector(".pims-generic-card__type")), 10), id = parseInt((real(a).match(/[?&]id=(\d+)/) || [])[1], 10);
            const by = (f["Asked by"] || "").match(/^(.*?) on (.*)$/) || [], ans = f["Answer"] || "", due = /^Due on/i.test(ans);
            if (!n || !id || seen.has(id) || !iso(by[2])) continue;
            seen.add(id);
            rows.push([n, id, txt(a.querySelector(".pims-generic-card__title")).slice(0, 200), code, /--lc/.test(a.className) ? "LC" : "LA", (by[1] || "").slice(0, 60), iso(by[2]), due ? "D" : "R", iso(ans), ""]);
          }
          if (cards.length < 200) break;
        }
      }
      out.qon = { session: (ses.match(/^\d+\/\d+/) || [ses])[0].slice(0, 12), rows };
    }
    if (need.includes("ofp")) {
      const rows = [], seen = new Set();
      for (let st = 1; st < 3000; st += 500) {
        say("orders for papers…");
        const d = await page(`/parliamentary-business/legislative-council/orders-for-papers?query=&num_ranks=500&start_rank=${st}${ses ? SK + enc(ses) : ""}`);
        const cards = [...d.querySelectorAll("a.pims-generic-card")];
        for (const a of cards) {
          const f = fields(a), id = parseInt((real(a).match(/[?&]id=(\d+)/) || [])[1], 10), od = (f["Ordered"] || "").match(/^(.*?) on (.*)$/) || [];
          if (!id || seen.has(id) || !iso(od[2])) continue;
          seen.add(id);
          rows.push([id, (f["Subject"] || txt(a.querySelector(".pims-generic-card__title")).replace(/^Order for papers\W*/i, "")).slice(0, 200), (od[1] || "").slice(0, 60), iso(od[2]), iso(f["Return due"]), /Documents received/i.test(txt(a.querySelector(".pims-generic-card__pills"))) ? 1 : 0]);
        }
        if (cards.length < 500) break;
      }
      out.ofp = { session: (ses.match(/^\d+\/\d+/) || [ses])[0].slice(0, 12), rows };
    }
    if (need.includes("bills")) {
      // Bills: the current session's list, plus past bills found by searching for the five portfolios' subjects
      const KW = ["gaming", "racing", "greyhound", "harness", "thoroughbred", "liquor", "casino", "betting", "wagering", "totalizator", "Aboriginal", "Treaty", "Land Rights", "veterans", "Anzac", "medical research", "Central Coast"];
      const card = a => { const f = fields(a), sk = Object.keys(f).find(k => /member|sponsor|introduced|carriage|minister/i.test(k)); return [txt(a.querySelector(".pims-generic-card__title")).slice(0, 200), txt(a.querySelector(".pims-generic-card__type")).slice(0, 40), (f["Origin"] || f["House of origin"] || "").slice(0, 40), (f["Status"] || "").slice(0, 120), real(a), (sk ? f[sk] : "").slice(0, 80)]; };
      const grab = async u => [...(await page(u)).querySelectorAll("a.pims-generic-card")].map(card).filter(x => x[0] && /^https:\/\/www\.parliament\.nsw\.gov\.au\//.test(new URL(x[4] || "/", B).href)).map(x => (x[4] = new URL(x[4] || "/", B).href, x));
      const base = async old => { const r = await fetch(old, { credentials: "include" }); return r.url.split("?")[0]; };
      const rows = [], seen = new Set();
      try { say("bills in the houses…"); const b = await base("/bills/pages/current-bills.aspx"); for (const x of await grab(`${b}?query=&num_ranks=500`)) if (!seen.has(x[4])) { seen.add(x[4]); rows.push([x[0], x[1], x[2], x[3], x[4], 1, x[5]]); } } catch (e) { }
      try { const b = await base("/bills/pages/all-bills.aspx"); for (const q of [...KW, ...(mins || [])]) { say(`past bills: ${q}…`); for (const x of await grab(`${b}?query=${enc(q)}&num_ranks=100${ses ? SK + enc(ses) : ""}`)) if (!seen.has(x[4])) { seen.add(x[4]); rows.push([x[0], x[1], x[2], x[3], x[4], 0, x[5]]); } } } catch (e) { }
      if (rows.length) out.bills = { rows: rows.slice(0, 1500) };
    }
    if (need.includes("members")) {
      say("member contacts…");
      const raw = await (await fetch("/members-and-electorates/members-and-ministers/all-members?num_ranks=300", { credentials: "include" })).text();
      const ids = [...new Set((decodeURIComponent(raw.replace(/&amp;/g, "&")).match(/memberId=(\d+)/g) || []).map(x => +x.slice(9)))];
      const strip = s => String(s || "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
      const rows = [];
      for (let i = 0; i < ids.length; i += 8) {
        say(`member contacts ${Math.min(i + 8, ids.length)} of ${ids.length}…`);
        await Promise.all(ids.slice(i, i + 8).map(async id => {
          try {
            const t = await (await fetch(`/members-and-electorates/members-and-ministers/members-details?memberId=${id}`, { credentials: "include" })).text();
            const m = t.match(/console\.log\("(\{[\s\S]*?\})"\)/); if (!m) return;
            const j = JSON.parse(JSON.parse('"' + m[1] + '"'));
            if (!j.isCurrent) return;
            const pos = (j.currentPositions || []).filter(p => /Ministr|Positions|Secretar|Presiding|Leader/i.test(p.positionTypeName || "") && !/Committee/i.test(p.positionTypeName || "")).map(p => strip(p.positionName));
            const offs = [...new Set(pos.concat((j.currentOffices || []).map(strip)).filter(Boolean))].sort((a, b) => /Minister for/.test(b) - /Minister for/.test(a));
            rows.push({ id: j.memberId, n: j.memberName, tn: j.titleName, e: j.electorate || "", h: /Council/.test(j.houseName) ? "LC" : "LA", p: j.party || "",
              min: offs.slice(0, 8), pf: offs.map(o => (o.match(/^Minister for (?:the )?(.+)$/) || [])[1]).filter(Boolean).slice(0, 10),
              ps: !!j.isParliamentarySecretary, sm: !!j.isShadowMinister, ln: j.lastName || "",
              c: (j.contactDetails || []).slice(0, 4).map(c => ({ t: strip(c.addressType), nm: strip(c.addressName), a: strip(c.address), ph: strip(c.phone), em: strip(c.email), web: (String(c.email || "").match(/href="(https:[^"]+)"/) || [])[1] || "" })) });
          } catch (e) { }
        }));
      }
      out.members = { rows };
    }
    // the latest Legislative Assembly Business Paper and Legislative Council Notice Paper (PDF or page), for the papers tiles
    if (need.includes("papers")) {
      const b64 = buf => { let s = "", u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };
      out.papers = []; out.paperDiag = [];
      for (const [house, path, label] of [["LA", "/parliamentary-business/legislative-assembly/business-paper", "Business Paper"], ["LC", "/parliamentary-business/legislative-council/notice-paper", "Notice Paper"]]) {
        try {
          say(`${house} ${label.toLowerCase()}…`);
          const d = await page(B + path);
          const links = [...d.querySelectorAll("a[href]")].map(a => ({ a, u: real(a), t: txt(a) })).filter(x => x.u && /\.pdf|tabled|paper|document|\.aspx\?/i.test(x.u) && !/javascript:/i.test(x.u));
          // each entry's link just reads "Business Paper" / "Notice Paper"; its date and number sit beside it in the same card or row
          // only the papers themselves (link text "Business Paper" / "Notice Paper"), never "See About House papers" and the like;
          // each one's date and number come from its own entry: the nearest enclosing block that holds just that one paper link
          const isPaper = x => new RegExp("^\\s*" + label + "\\b", "i").test(x.t) && !/about/i.test(x.t);
          const own = a => { let e = a, best = ""; for (let i = 0; i < 6 && e && e.parentElement; i++) { e = e.parentElement; if ([...e.querySelectorAll("a[href]")].filter(y => isPaper({ t: txt(y) })).length > 1) break; const t = txt(e); if (iso(t)) { best = t; break; } } return best; };
          const cand = links.filter(isPaper).length ? links.filter(isPaper) : links.filter(x => !/about/i.test(x.t));
          const dated = cand.map(x => { const ctx = own(x.a); const noM = (x.t + " " + ctx).match(/Number\s*:?\s*(\d+)/i); return { ...x, d: iso(x.t) || iso(ctx) || iso(x.u.replace(/[-_]/g, " ")), no: +(noM ? noM[1] : 0) }; }).filter(x => x.d).sort((p, q) => q.d.localeCompare(p.d) || q.no - p.no);
          const pick = dated[0] || cand.find(x => /\.pdf/i.test(x.u));
          out.paperDiag.push({ house, page: B + path, links: links.length, cand: cand.length, dated: dated.length, pick: pick ? { t: pick.t, u: pick.u, d: pick.d, no: pick.no } : null, sample: links.slice(0, 12).map(x => ({ t: x.t.slice(0, 60), u: x.u.slice(0, 160) })), v: "1.5" });
          if (!pick) continue;
          const u = new URL(pick.u, B).href;
          // the PDFs live on files.parliament.nsw.gov.au, which this page isn't allowed to download from: send the address, the dashboard's engine fetches it
          if (!u.startsWith(B + "/")) { out.papers.push({ house, title: pick.t.slice(0, 120) || label, date: pick.d || "", url: u, kind: "url", data: "", older: dated.filter(x => x !== pick && x.no).slice(0, 60).map(x => ({ u: new URL(x.u, B).href, d: x.d, no: x.no })) }); continue; }
          const r = await fetch(u, { credentials: "include" }), ct = r.headers.get("content-type") || "";
          if (/pdf/i.test(ct) || /\.pdf($|\?)/i.test(u)) { const buf = await r.arrayBuffer(); if (buf.byteLength > 7e6) continue; out.papers.push({ house, title: pick.t || label, date: pick.d || "", url: u, kind: "pdf", data: b64(buf) }); }
          else { const h = new DOMParser().parseFromString(await r.text(), "text/html"); h.querySelectorAll("script,style,nav,header,footer").forEach(x => x.remove()); out.papers.push({ house, title: pick.t || label, date: pick.d || "", url: u, kind: "html", data: txt(h.body).slice(0, 300000) }); }
        } catch (e) { out.paperDiag.push({ house, error: String(e && e.message || e).slice(0, 200), v: "1.4" }); }
      }
    }
    // Budget Estimates: the committee page you're on (tap the bookmark there once), or the one remembered from last time
    try {
      const here = /budget estimates/i.test(document.body.innerText || "") && /committee|inquir|estimates/i.test(location.href);
      const ed = here ? document : await page(estUrl || B + "/parliamentary-business/committees/budget-estimates");
      if (ed) { say("budget estimates…"); out.est = { url: here ? location.href : (estUrl || B + "/parliamentary-business/committees/budget-estimates"), text: txt(ed.body).slice(0, 60000), links: [...ed.querySelectorAll("a[href]")].map(a => ({ t: txt(a).slice(0, 160), u: new URL(real(a) || a.getAttribute("href"), B).href })).filter(x => x.t && /\.pdf|transcript|question|answer|supplementary|hearing|document/i.test(x.t + x.u)).slice(0, 300) }; }
    } catch (e) { }
    say("saving…");
    w.postMessage({ t: "dd-data", ...out }, H);
    const res = await Promise.race([done, new Promise(r => setTimeout(() => r(null), 30000))]);
    const s = res && res.saved || {};
    say(res ? `synced · ${["qon", "ofp", "members", "bills", "papers", "est"].filter(k => s[k] != null).map(k => `${typeof s[k] === "number" ? s[k] : s[k]} ${{ qon: "questions", ofp: "orders", members: "members", bills: "bills", papers: "papers", est: "estimates" }[k]}`).join(" · ")}` : "sent, but the Work Digest tab didn't confirm. Check it there.");
    // opened by the dashboard's Sync button: once the data is saved, close this tab and land back on the dashboard
    if (res && w === window.opener) { setTimeout(() => { try { w.focus(); } catch (e) { } window.close(); }, 1500); }
    setTimeout(() => box.remove(), 9000);
    // LC sitting day: keep this tab watching the Running Record (every 5 minutes, until 7pm) for the notices of motion PDF,
    // and hand each new one to the Dashboard, which emails it. Leave this tab and the Dashboard tab open.
    if (watchNoms && !window.__ddNoms) {
      window.__ddNoms = true;
      const b64 = buf => { let s = "", u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };
      const seen = new Set(); let found = 0;
      const tick = async () => {
        if (new Date().getHours() >= 19) { clearInterval(iv); say("stopped watching notices of motion (7pm)"); setTimeout(() => box.remove(), 9000); return; }
        try {
          const d = await page(B + "/parliamentary-business/legislative-council/running-record");
          const links = [...d.querySelectorAll("a[href]")].map(a => { let u = ""; try { u = new URL(real(a) || a.getAttribute("href"), B).href; } catch (e) { } return { u, t: txt(a) }; })
            .filter(x => /\.pdf(\?|$)/i.test(x.u) && (/\/NoMs?\b[^/]*\.pdf/i.test(decodeURIComponent(x.u)) || /notices? (of motions?|given)/i.test(x.t)));
          for (const l of links) {
            const r = await fetch(l.u, { credentials: "include" }); if (!r.ok) continue; const buf = await r.arrayBuffer(), key = l.u + "|" + buf.byteLength;
            if (seen.has(key) || buf.byteLength > 7e6) continue; seen.add(key); found++;
            if (w && !w.closed) w.postMessage({ t: "dd-noms", docs: [{ url: l.u, name: decodeURIComponent(l.u.split("/").pop().split("?")[0]), text: l.t.slice(0, 120), size: buf.byteLength, data: b64(buf) }] }, H);
          }
          say(`watching notices of motion · ${found ? found + " sent to the Dashboard" : "none yet"} · ${new Date().toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}`);
        } catch (e) { say("watching notices of motion · couldn't read the Running Record just now"); }
      };
      tick(); const iv = setInterval(tick, 5 * 60e3);
    }
  } catch (e) { say("something went wrong: " + (e && e.message || e)); }
})();
