// pos-finance.js — shared money maths for petty cash/float, loans, equipment depreciation and earn-back.
// Used by the till (waiter-app) and the manager portal. Pure functions: no network, no storage.
window.POS_FIN = (() => {
  const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
  const r2 = (n) => Math.round(n * 100) / 100;
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const parse = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || "")); return m ? new Date(+m[1], +m[2] - 1, +m[3], 12) : null; };
  const today = () => ymd(new Date());
  const addMonths = (dateStr, n, day) => {
    const d = parse(dateStr) || new Date(); const y = d.getFullYear(), m = d.getMonth() + n;
    const want = day || d.getDate(); const last = new Date(y, m + 1, 0).getDate();
    return ymd(new Date(y, m, Math.min(want, last), 12));
  };
  const monthsBetween = (a, b) => { const x = parse(a), y = parse(b); return x && y ? (y - x) / 86400000 / 30.4375 : 0; };
  const monthKey = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1);

  // ── Petty cash & float ─────────────────────────────────────
  // Float before a day = typed opening float + everything put in − everything paid out on earlier days.
  const sgn = (e) => (String(e.Type) === "in" ? 1 : -1) * num(e.Amount);
  function floatOn(entries, opening, date) {
    const before = entries.filter((e) => String(e.Date) < date).reduce((a, e) => a + sgn(e), 0);
    const day = entries.filter((e) => String(e.Date) === date).sort((a, b) => String(a.Time).localeCompare(String(b.Time)));
    const added = day.filter((e) => e.Type === "in"), paid = day.filter((e) => e.Type !== "in");
    const open = num(opening) + before;
    const addedT = added.reduce((a, e) => a + num(e.Amount), 0), paidT = paid.reduce((a, e) => a + num(e.Amount), 0);
    return { open, added, paid, addedTotal: addedT, paidTotal: paidT, close: open + addedT - paidT };
  }
  // Same, but for a report period that starts at an exact moment (a Z-Read covers "since the last Z", not a calendar day).
  function floatSince(entries, opening, startIso) {
    const t = (e) => String(e.Time || e.Date || "");
    const before = entries.filter((e) => t(e) < startIso).reduce((a, e) => a + sgn(e), 0);
    const per = entries.filter((e) => t(e) >= startIso).sort((a, b) => t(a).localeCompare(t(b)));
    const added = per.filter((e) => e.Type === "in"), paid = per.filter((e) => e.Type !== "in");
    const open = num(opening) + before, addedTotal = added.reduce((a, e) => a + num(e.Amount), 0), paidTotal = paid.reduce((a, e) => a + num(e.Amount), 0);
    return { open, added, paid, addedTotal, paidTotal, close: open + addedTotal - paidTotal };
  }
  /** Manager edits made AFTER the last Z-Read to entries that were already in it → shown as "Corrections" on the next Z. */
  function corrections(entries, lastZIso) {
    if (!lastZIso) return [];
    return entries.filter((e) => String(e.Edited) === "1" && String(e.EditedAt) > lastZIso && String(e.Time) < lastZIso)
      .map((e) => ({ id: e.EntryID, what: e.Reason || e.Category, type: e.Type, was: num(e.OriginalAmount), now: num(e.Amount), by: e.EditedBy }));
  }
  const floatNow = (entries, opening) => num(opening) + entries.reduce((a, e) => a + sgn(e), 0);

  // ── Loans ──────────────────────────────────────────────────
  // flat: interest = amount × rate × years, spread evenly. reducing: normal EMI on the falling balance.
  function loanPlan(loan) {
    const P = num(loan.Amount), n = Math.max(1, Math.round(num(loan.Months))), rate = num(loan.Rate);
    const flat = String(loan.InterestType) !== "reducing";
    const rows = [];
    if (flat) {
      const intTotal = P * rate / 100 * n / 12, inst = (P + intTotal) / n;
      for (let i = 1; i <= n; i++) rows.push({ No: i, Amount: inst, Principal: P / n, Interest: intTotal / n });
    } else {
      const r = rate / 1200; const inst = r === 0 ? P / n : P * r * Math.pow(1 + r, n) / (Math.pow(1 + r, n) - 1);
      let bal = P;
      for (let i = 1; i <= n; i++) { const it = bal * r, pr = i === n ? bal : inst - it; rows.push({ No: i, Amount: pr + it, Principal: pr, Interest: it }); bal -= pr; }
    }
    return { instalment: rows[0].Amount, rows, totalInterest: rows.reduce((a, x) => a + x.Interest, 0) };
  }
  function loanScheduleRows(loan, uid) {
    const plan = loanPlan(loan), day = Math.min(28, Math.max(1, Math.round(num(loan.PayDay)) || 1));
    const start = loan.StartDate || today();
    return plan.rows.map((x, i) => ({
      PaymentID: uid("LP"), LoanID: loan.LoanID, No: x.No, DueDate: addMonths(start, i + 1, day),
      Amount: r2(x.Amount), Principal: r2(x.Principal), Interest: r2(x.Interest), Status: "due", PaidDate: "", Notes: "",
    }));
  }
  function loanStatus(loan, payments, date) {
    date = date || today();
    const mine = payments.filter((p) => p.LoanID === loan.LoanID).sort((a, b) => num(a.No) - num(b.No));
    const paid = mine.filter((p) => p.Status === "paid"), left = mine.filter((p) => p.Status !== "paid");
    const next = left[0] || null;
    const paidPrin = paid.reduce((a, p) => a + num(p.Principal), 0), paidInt = paid.reduce((a, p) => a + num(p.Interest), 0);
    const total = mine.reduce((a, p) => a + num(p.Amount), 0);
    const nextDays = next ? Math.round((parse(next.DueDate) - parse(date)) / 86400000) : null;
    return { count: mine.length, paidCount: paid.length, paidPrin, paidInt, balance: Math.max(0, num(loan.Amount) - paidPrin), total,
      repaidPct: num(loan.Amount) ? Math.min(100, paidPrin / num(loan.Amount) * 100) : 0, next, nextDays,
      overdue: next && nextDays < 0, dueSoon: next && nextDays >= 0 && nextDays <= 7, endDate: mine.length ? mine[mine.length - 1].DueDate : "",
      closed: mine.length > 0 && !left.length, interestTotal: mine.reduce((a, p) => a + num(p.Interest), 0) };
  }

  // ── Menu / sales helpers ───────────────────────────────────
  const itemsOf = (o) => { let a = []; try { a = typeof o.Items === "string" ? JSON.parse(o.Items) : o.Items; } catch (e) {} return Array.isArray(a) ? a : []; };
  const DEAD = ["cancelled", "canceled", "void", "voided", "rejected"];
  const live = (o) => !DEAD.includes(String(o.Status || "").toLowerCase());
  function shareSet(asset, menu) {          // the menu item names an asset's cost is shared across
    const mode = asset.ShareMode || "all", names = new Set();
    let items = [], cats = [];
    try { items = JSON.parse(asset.ShareItems || "[]"); } catch (e) {}
    try { cats = JSON.parse(asset.ShareCategories || "[]"); } catch (e) {}
    menu.forEach((m) => {
      const nm = String(m.Name || "").toLowerCase();
      if (mode === "all" || (mode === "items" && items.map((x) => String(x).toLowerCase()).includes(nm)) || (mode === "categories" && cats.includes(m.Category))) names.add(nm);
    });
    return mode === "none" ? new Set() : names;
  }
  /** How much of the equipment cost each dish carries, as a multiple of the average: price ÷ average sold price (1 = average).
   *  basis "equal" → every dish 1. Sales-weighted over the last 90 days, so the total recovered still equals what is needed. */
  function shareFactors(names, menu, orders, basis) {
    const f = {}; if (basis === "equal") { names.forEach((n) => (f[n] = 1)); return f; }
    const price = {}; menu.forEach((m) => { price[String(m.Name || "").toLowerCase()] = num(m.Price); });
    const from = Date.now() - 90 * 864e5; let su = 0, sq = 0;
    (orders || []).forEach((o) => { if (!live(o)) return; const t = new Date(o.OrderTime).getTime(); if (!(t >= from)) return;
      itemsOf(o).forEach((it) => { const nm = String(it.name || it.Name || "").toLowerCase(); if (!it || it.isDeal || !names.has(nm)) return; const q = parseInt(it.qty || it.quantity, 10) || 1; su += q * (price[nm] || 0); sq += q; }); });
    let avg = sq > 0 ? su / sq : 0;
    if (!(avg > 0)) { const ps = [...names].map((n) => price[n] || 0).filter((x) => x > 0); avg = ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 0; }
    names.forEach((n) => { f[n] = avg > 0 && price[n] > 0 ? price[n] / avg : 1; });
    return f;
  }
  function unitsSold(orders, names, fromMs, toMs, factors) {
    let n = 0;
    orders.forEach((o) => {
      if (!live(o)) return; const t = new Date(o.OrderTime).getTime();
      if (!isFinite(t) || t < fromMs || t >= toMs) return;
      itemsOf(o).forEach((it) => { if (it && !it.isDeal && names.has(String(it.name || it.Name || "").toLowerCase())) n += (parseInt(it.qty || it.quantity, 10) || 1) * (factors ? (factors[String(it.name || it.Name || "").toLowerCase()] || 1) : 1); });
    });
    return n;
  }
  /** Average items per month over the last ~3 months (fewer if the shop is newer). null = not enough history. */
  function avgMonthly(orders, names) {
    const now = Date.now(); let first = now;
    orders.forEach((o) => { const t = new Date(o.OrderTime).getTime(); if (isFinite(t) && t < first) first = t; });
    const months = Math.min(3, (now - first) / 86400000 / 30.4375);
    if (months < 0.5) return null;
    return unitsSold(orders, names, now - months * 30.4375 * 86400000, now + 1) / months;
  }

  // ── Equipment: depreciation + earn-back ────────────────────
  function assetCalc(asset, loan, ctx) {
    ctx = ctx || {}; const date = ctx.today || today();
    const cost = num(asset.Cost), resale = num(asset.ResaleValue), life = Math.max(1, num(asset.LifeMonths) || 1);
    const sold = asset.Status === "sold" || asset.Status === "retired";
    const endDate = sold && asset.SoldDate ? asset.SoldDate : date;
    const elapsed = Math.max(0, monthsBetween(asset.PurchaseDate, endDate));
    const depMonthly = (cost - resale) / life;
    const depToDate = Math.min(cost - resale, depMonthly * elapsed);
    const interest = loan ? num(loan.__interest) : 0;                   // total interest of the linked loan (caller fills)
    const totalToRecover = cost + interest;
    const target = asset.EarnbackMode === "manual" && num(asset.EarnbackMonths) > 0 ? num(asset.EarnbackMonths) : life;
    const needed = totalToRecover / target;
    const names = ctx.names || new Set();
    const plan = num(asset.MonthlyEstimate) > 0 ? num(asset.MonthlyEstimate) : (ctx.avg || 0);
    const perUnit = plan > 0 ? needed / plan : 0;
    const from = (parse(asset.PurchaseDate) || new Date()).getTime();
    const units = ctx.orders ? unitsSold(ctx.orders, names, from, Date.now() + 1) : 0;
    const wunits = ctx.orders && ctx.factors ? unitsSold(ctx.orders, names, from, Date.now() + 1, ctx.factors) : units;   // price-weighted
    const earned = Math.min(totalToRecover, wunits * perUnit);
    const toDate = Math.min(totalToRecover, needed * Math.min(elapsed, target));
    const actualMonthly = elapsed > 0.1 ? wunits * perUnit / elapsed : 0;
    const remaining = Math.max(0, totalToRecover - earned);
    const monthsLeft = remaining <= 0 ? 0 : actualMonthly > 0 ? remaining / actualMonthly : null;
    let status = "ontrack";
    if (sold) status = "ended"; else if (earned >= totalToRecover - 0.5) status = "paidoff";
    else if (elapsed >= 0.5 && earned < toDate * 0.9) status = "behind";
    const unitsPerMonth = elapsed > 0.1 ? units / elapsed : 0;
    const fix = status === "behind" && unitsPerMonth > 0 ? Math.max(0, (needed - actualMonthly) / unitsPerMonth) : 0;   // extra per item to catch up
    return { cost, resale, life, depMonthly, depToDate, bookValue: cost - depToDate, elapsed, interest, totalToRecover, target, needed, plan, perUnit,
      units, earned, toDate, actualMonthly, remaining, monthsLeft, status, progress: totalToRecover ? earned / totalToRecover * 100 : 0, fix,
      breakEvenDate: monthsLeft == null ? "" : addMonths(date, Math.ceil(monthsLeft)), endOfLife: addMonths(asset.PurchaseDate, Math.round(life)) };
  }
  /** Everything money-related that behaves like a running cost, in the same shape as the Expenses rows,
   *  so the Dashboard profit and the Running Costs page can treat them all the same way. */
  /** Running costs that are NOT equipment, as an average per month: recurring Expenses (rent, wages, power…), wages entered as
   *  one-offs, and petty-cash pay-outs except stock buying (that is already in the dish's ingredient cost). */
  function overheadMonthly(manual, petty, date) {
    date = date || today(); const from3 = addMonths(date, -3); let tot = 0, pet = 0;
    (manual || []).forEach((e) => {
      const a = num(e.Amount), f = String(e.Frequency || "monthly").toLowerCase(), st = String(e.StartDate || "").slice(0, 10), en = String(e.EndDate || "").slice(0, 10);
      if (f === "once") { if (String(e.Category) === "Wages" && st >= from3 && st <= date) tot += a / 3; return; }
      if ((st && st > date) || (en && en < date)) return;
      tot += f === "daily" ? a * 30 : f === "weekly" ? a * 52 / 12 : a;
    });
    (petty || []).forEach((e) => { const d = String(e.Date || "").slice(0, 10); if (e.Type === "in" || !(num(e.Amount) > 0) || d < from3 || d > date || /^stock/i.test(String(e.Category || ""))) return; pet += num(e.Amount); });
    return { recurring: tot, petty: pet / 3, total: tot + pet / 3 };
  }
  function asExpenseRows(petty, payments, assets, date) {
    date = date || today(); const out = [];
    (petty || []).forEach((e) => { if (e.Type !== "in" && num(e.Amount) > 0) out.push({ ExpenseID: e.EntryID, Name: e.Reason || e.Category, Category: "Petty cash — " + (e.Category || "other"), Amount: num(e.Amount), Frequency: "once", StartDate: e.Date, _kind: "till" }); });
    (payments || []).forEach((p) => { if (num(p.Interest) > 0 && String(p.DueDate) <= date) out.push({ ExpenseID: p.PaymentID, Name: "Loan interest", Category: "Loan interest", Amount: num(p.Interest), Frequency: "once", StartDate: p.DueDate, _kind: "loan", _loan: p.LoanID }); });
    (assets || []).forEach((a) => {
      const life = Math.max(1, num(a.LifeMonths) || 1), dep = (num(a.Cost) - num(a.ResaleValue)) / life; if (!(dep > 0)) return;
      const lifeEnd = addMonths(a.PurchaseDate, Math.round(life)), end = (a.Status === "sold" || a.Status === "retired") && a.SoldDate ? (a.SoldDate < lifeEnd ? a.SoldDate : lifeEnd) : lifeEnd;
      out.push({ ExpenseID: a.AssetID, Name: "Depreciation — " + a.Name, Category: "Depreciation", Amount: r2(dep), Frequency: "monthly", StartDate: a.PurchaseDate, EndDate: end, _kind: "dep" });
    });
    return out;
  }
  // ── Till PINs (staff PINs are stored as salted hashes, never as the number itself) ──
  // plain-JS SHA-256 so it also works on the laptop's http address, where the browser's crypto.subtle is switched off
  function sha256(str) {
    const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    const bytes = unescape(encodeURIComponent(str)).split("").map((c) => c.charCodeAt(0));
    const l = bytes.length * 8; bytes.push(0x80); while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (l >>> (i * 8)) & 255);
    const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19], rr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let o = 0; o < bytes.length; o += 64) {
      const w = []; for (let i = 0; i < 16; i++) w[i] = (bytes[o + 4 * i] << 24) | (bytes[o + 4 * i + 1] << 16) | (bytes[o + 4 * i + 2] << 8) | bytes[o + 4 * i + 3];
      for (let i = 16; i < 64; i++) { const s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10); w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0; }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rr(e, 6) ^ rr(e, 11) ^ rr(e, 25), ch = (e & f) ^ (~e & g), t1 = (h + S1 + ch + K[i] + w[i]) | 0, S0 = rr(a, 2) ^ rr(a, 13) ^ rr(a, 22), mj = (a & b) ^ (a & c) ^ (b & c), t2 = (S0 + mj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0; H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return H.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
  }
  const newSalt = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const hashPin = (pin, salt) => sha256("grandtable:" + salt + ":" + String(pin).trim());
  /** The active TillAccess row whose PIN matches (PINs are kept unique per person), or null. */
  const findAccess = (rows, pin) => (rows || []).find((r) => r && String(r.Active) !== "no" && r.PinHash && r.Salt && hashPin(pin, r.Salt) === r.PinHash) || null;

  /** One line in the audit log (who did what). Never blocks or breaks the action it describes. */
  function audit(who, action, detail) {
    try { const g = window.POS_GAPI; if (g && g.appendRow) g.appendRow("AuditLog", [g.uid("AL"), new Date().toISOString(), who || "", action || "", String(detail || "").slice(0, 400)]).catch(() => {}); } catch (e) {}
  }
  const roundTo = (n, step) => Math.round(n / step) * step;

  return { num, r2, ymd, parse, today, addMonths, monthsBetween, monthKey, floatOn, floatSince, corrections, floatNow, loanPlan, loanScheduleRows, loanStatus,
    itemsOf, live, shareSet, shareFactors, overheadMonthly, unitsSold, avgMonthly, assetCalc, asExpenseRows, audit, sha256, newSalt, hashPin, findAccess, roundTo };
})();
