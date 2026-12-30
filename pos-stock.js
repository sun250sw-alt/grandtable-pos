// pos-stock.js — "Stock & Waste": record wastage through the day, and do the end-of-day stock count.
// ONE screen shared by the till (waiter app) and the Kitchen Prep Display. Both read and write the same Wastage / StockTake
// tables, so whatever one device records shows on the other within seconds.
(function () {
  var REASONS = ["Spoiled / expired", "Dropped / spilled", "Cooked wrongly", "Burnt", "Staff meal", "Returned by customer", "Other"];
  function esc(t) { return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function num(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function pad(n) { return String(n).padStart(2, "0"); }
  function ymd(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function hm(iso) { var d = new Date(iso); return isNaN(d) ? "" : pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function q3(n) { return Math.round(n * 1000) / 1000; }

  function mount(el, opts) {
    opts = opts || {};
    var g = window.POS_GAPI;
    var S = { tab: opts.only || "waste", inv: [], waste: [], takes: [], counts: {}, search: "", msg: "", ok: true, busy: false, adjust: true, other: false, sig: "" };
    var cur = function () { var s = (g.getSettings && g.getSettings()) || {}; return s.currency ? s.currency + " " : ""; };
    var who = function () { return (opts.who && opts.who()) || "Staff"; };
    var money = function (n) { return cur() + Math.round(n || 0).toLocaleString(); };

    function load() {
      if (!g || !g.getSheetId || !g.getSheetId()) return Promise.resolve();
      var get = function (t) { return g.getRows(t).then(function (r) { return (r || []).filter(Boolean); }).catch(function () { return []; }); };
      return Promise.all([get("Inventory"), get("Wastage"), get("StockTake")]).then(function (r) {
        var sig = r[0].length + "|" + r[1].length + "|" + r[2].length + "|" + r[0].map(function (x) { return x.Quantity; }).join(",");
        var changed = sig !== S.sig; S.inv = r[0]; S.waste = r[1]; S.takes = r[2]; S.sig = sig;
        var a = document.activeElement;
        if (changed && !(a && el.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName))) render();   // never wipe what someone is typing
      });
    }

    function log(action, detail) { try { if (window.POS_FIN) POS_FIN.audit(who(), action, detail); } catch (e) {} }
    function flash(ok, text) { S.ok = ok; S.msg = text; render(); }
    function invByName(n) { n = String(n || "").trim().toLowerCase(); return S.inv.filter(function (i) { return String(i.Name).toLowerCase() === n; })[0]; }

    function recordWaste() {
      var q = num(el.querySelector("#ps-qty").value), reason = el.querySelector("#ps-reason").value, note = el.querySelector("#ps-note").value.trim();
      var now = new Date(), item, name, unit = "", cost = 0, itemId = "";
      if (S.other) {
        name = el.querySelector("#ps-oname").value.trim(); cost = num(el.querySelector("#ps-ocost").value);
        if (!name) return flash(false, "Type what was wasted.");
      } else {
        item = invByName(el.querySelector("#ps-item").value);
        if (!item) return flash(false, "Pick the item from the list (or tick 'not in my stock list').");
        name = item.Name; unit = item.Unit || ""; itemId = item.ItemID; cost = q * num(item.Cost);
      }
      if (!(q > 0)) return flash(false, "Type how much was wasted.");
      if (reason === "Other" && !note) return flash(false, "Write a short note for 'Other'.");
      S.busy = true;
      g.appendRow("Wastage", [g.uid("WS"), ymd(now), now.toISOString(), itemId, name, unit, q, reason, S.other ? q * 0 + cost : Math.round(cost * 100) / 100, who(), note])
        .then(function () {
          if (!item) return;
          return g.getRows("Inventory").then(function (rows) {            // read fresh so two devices never overwrite each other with stale numbers
            var cur0 = rows.filter(function (r) { return r && r.ItemID === item.ItemID; })[0] || item;
            return g.updateRow("Inventory", 0, item.ItemID, { Quantity: Math.max(0, q3(num(cur0.Quantity) - q)), LastUpdated: now.toISOString() });
          }).then(function () { if (g.syncAvailability) g.syncAvailability(); });
        })
        .then(function () { log("Wastage", q + " " + unit + " " + name + " — " + reason + " (" + money(cost) + ")"); S.busy = false; S.msg = ""; return load(); })
        .then(function () { flash(true, "✅ Recorded: " + q + " " + unit + " " + name + " (" + money(cost) + ")."); })
        .catch(function (e) { S.busy = false; flash(false, "Could not save: " + e.message); });
    }

    function submitCount() {
      var rows = S.inv.filter(function (i) { return S.counts[i.ItemID] !== undefined && S.counts[i.ItemID] !== ""; });
      if (!rows.length) return flash(false, "Type the counted amount for at least one item.");
      if (!confirm("Save this count for " + rows.length + " item(s)?" + (S.adjust ? "\nStock levels will be set to what you counted." : ""))) return;
      S.busy = true; render();
      var now = new Date(), day = ymd(now), batch = "TK-" + day + "-" + pad(now.getHours()) + pad(now.getMinutes()), loss = 0, p = Promise.resolve();
      var fresh = {};
      p = g.getRows("Inventory").then(function (r) { r.forEach(function (x) { if (x) fresh[x.ItemID] = x; }); });
      rows.forEach(function (i) {
        p = p.then(function () {
          var sys = num((fresh[i.ItemID] || i).Quantity), cnt = num(S.counts[i.ItemID]), diff = q3(cnt - sys), cost = Math.round(diff * num(i.Cost) * 100) / 100;
          if (cost < 0) loss += -cost;
          return g.appendRow("StockTake", [g.uid("ST"), batch, day, now.toISOString(), i.ItemID, i.Name, i.Unit || "", sys, cnt, diff, cost, who(), ""])
            .then(function () { if (S.adjust && diff !== 0) return g.updateRow("Inventory", 0, i.ItemID, { Quantity: cnt, LastUpdated: now.toISOString() }); });
        });
      });
      p.then(function () { if (g.syncAvailability) g.syncAvailability(); log("Stock count", rows.length + " items counted, shortfall " + money(loss) + (S.adjust ? ", stock set to counted amounts" : "")); S.counts = {}; S.busy = false; return load(); })
        .then(function () { flash(true, "✅ Count saved (" + rows.length + " items). Shortfall: " + money(loss) + "."); })
        .catch(function (e) { S.busy = false; flash(false, "Could not save the count: " + e.message); });
    }

    function render() {
      var today = ymd(new Date());
      var tw = S.waste.filter(function (w) { return w.Date === today; }).sort(function (a, b) { return String(b.Time).localeCompare(String(a.Time)); });
      var twCost = tw.reduce(function (a, w) { return a + num(w.Cost); }, 0);
      var tk = S.takes.filter(function (t) { return t.Date === today; });
      var batches = {}; tk.forEach(function (t) { (batches[t.Batch] = batches[t.Batch] || []).push(t); });
      var bk = Object.keys(batches).sort();
      var h = '<div style="font-family:system-ui,sans-serif;color:#111;max-width:760px;margin:0 auto">';
      if (!opts.only) h += '<div style="display:flex;gap:8px;margin-bottom:12px">' +
        ["waste|🗑️ Waste log", "count|📋 End-of-day count"].map(function (x) { var p = x.split("|"); return '<button data-act="tab" data-v="' + p[0] + '" style="flex:1;border:none;border-radius:10px;padding:10px;font-weight:800;font-size:14px;cursor:pointer;background:' + (S.tab === p[0] ? "#667eea" : "#eef0f6") + ';color:' + (S.tab === p[0] ? "#fff" : "#444") + '">' + p[1] + '</button>'; }).join("") + '</div>';
      if (S.msg) h += '<div style="padding:8px 12px;border-radius:8px;margin-bottom:10px;font-weight:700;font-size:13px;background:' + (S.ok ? "#dcfce7" : "#fee2e2") + ';color:' + (S.ok ? "#166534" : "#991b1b") + '">' + esc(S.msg) + '</div>';
      var inp = 'width:100%;padding:9px;border:1.5px solid #e5e7eb;border-radius:8px;margin-bottom:8px;font-size:14px;box-sizing:border-box';
      if (S.tab === "waste") {
        h += '<div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:12px;padding:12px;margin-bottom:12px">';
        h += '<div style="font-weight:800;margin-bottom:8px">Record wasted food</div>';
        if (!S.other) h += '<input id="ps-item" list="ps-items" placeholder="Start typing the item…" style="' + inp + '"><datalist id="ps-items">' + S.inv.map(function (i) { return '<option value="' + esc(i.Name) + '">' + esc(i.Unit || "") + '</option>'; }).join("") + '</datalist>';
        else h += '<input id="ps-oname" placeholder="What was wasted? (e.g. cooked burger)" style="' + inp + '"><input id="ps-ocost" type="number" min="0" placeholder="What it cost you (total)" style="' + inp + '">';
        h += '<label style="font-size:12px;display:block;margin-bottom:8px"><input type="checkbox" data-act="other" ' + (S.other ? "checked" : "") + '> Not in my stock list</label>';
        h += '<div style="display:flex;gap:8px"><input id="ps-qty" type="number" min="0" step="any" placeholder="How much" style="' + inp + ';flex:1"><select id="ps-reason" style="' + inp + ';flex:2">' + REASONS.map(function (r) { return "<option>" + r + "</option>"; }).join("") + '</select></div>';
        h += '<input id="ps-note" placeholder="Note (optional)" style="' + inp + '">';
        h += '<button data-act="waste" ' + (S.busy ? "disabled" : "") + ' style="width:100%;border:none;border-radius:10px;padding:11px;font-weight:800;font-size:14px;background:#ea580c;color:#fff;cursor:pointer">Record waste</button></div>';
        h += '<div style="display:flex;justify-content:space-between;font-weight:800;margin:6px 2px"><span>Today</span><span>' + tw.length + ' entries · ' + money(twCost) + '</span></div>';
        h += tw.length ? tw.map(function (w) { return '<div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:6px 0;border-bottom:1px solid #f3f4f6"><span>' + hm(w.Time) + ' · <b>' + esc(w.ItemName) + '</b> ' + esc(w.Qty) + ' ' + esc(w.Unit) + ' · ' + esc(w.Reason) + (w.Notes ? ' — ' + esc(w.Notes) : '') + ' <span style="color:#9ca3af">(' + esc(w.RecordedBy) + ')</span></span><b>' + money(num(w.Cost)) + '</b></div>'; }).join("") : '<div style="color:#9ca3af;font-size:13px;padding:8px 0">Nothing wasted so far today.</div>';
      } else {
        if (bk.length) {
          var last = batches[bk[bk.length - 1]], lossT = last.reduce(function (a, t) { return a + (num(t.Cost) < 0 ? -num(t.Cost) : 0); }, 0);
          h += '<div style="background:#dcfce7;border-radius:10px;padding:10px;margin-bottom:10px;font-size:13px">✅ Counted today at <b>' + hm(last[0].Time) + '</b> by <b>' + esc(last[0].CountedBy) + '</b> — ' + last.length + ' items, shortfall <b>' + money(lossT) + '</b>.' + (bk.length > 1 ? ' (' + bk.length + ' counts today)' : '') + '</div>';
        } else h += '<div style="background:#fef3c7;border-radius:10px;padding:10px;margin-bottom:10px;font-size:13px">⚠️ The end-of-day count has not been done yet today.</div>';
        var list = S.inv.filter(function (i) { return !S.search || String(i.Name).toLowerCase().indexOf(S.search.toLowerCase()) >= 0; }).sort(function (a, b) { return String(a.Name).localeCompare(String(b.Name)); });
        var counted = Object.keys(S.counts).filter(function (k) { return S.counts[k] !== ""; }).length;
        h += '<input id="ps-search" placeholder="Search items…" value="' + esc(S.search) + '" style="' + inp + '">';
        h += '<div style="max-height:46vh;overflow-y:auto;border:1px solid #eee;border-radius:10px">' + list.map(function (i) {
          var v = S.counts[i.ItemID], diff = v !== undefined && v !== "" ? q3(num(v) - num(i.Quantity)) : null;
          return '<div style="display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid #f3f4f6"><div style="flex:1;font-size:14px"><b>' + esc(i.Name) + '</b><div style="font-size:11px;color:#9ca3af">System: ' + esc(q3(num(i.Quantity))) + ' ' + esc(i.Unit || "") + '</div></div>' +
            '<span data-diff="' + esc(i.ItemID) + '" style="font-size:12px;font-weight:800;color:' + (diff === null ? "#9ca3af" : diff < 0 ? "#dc2626" : diff > 0 ? "#2563eb" : "#16a34a") + '">' + (diff === null ? "" : diff === 0 ? "✓" : (diff > 0 ? "+" : "") + diff) + '</span>' +
            '<input data-cnt="' + esc(i.ItemID) + '" type="number" min="0" step="any" value="' + esc(v === undefined ? "" : v) + '" placeholder="count" style="width:86px;padding:7px;border:1.5px solid #e5e7eb;border-radius:8px;text-align:right"></div>';
        }).join("") + '</div>';
        h += '<label style="display:flex;gap:8px;font-size:13px;margin:10px 0"><input type="checkbox" data-act="adjust" ' + (S.adjust ? "checked" : "") + '> Set stock to the counted amounts <span style="color:#9ca3af">(untick to only record the difference)</span></label>';
        h += '<button data-act="count" ' + (S.busy ? "disabled" : "") + ' style="width:100%;border:none;border-radius:10px;padding:12px;font-weight:800;font-size:14px;background:#16a34a;color:#fff;cursor:pointer">Save count <span id="ps-progress">(' + counted + ' of ' + S.inv.length + ' counted)</span></button>';
        if (bk.length) h += '<div style="font-weight:800;margin:14px 2px 4px">Today\'s differences</div>' + batches[bk[bk.length - 1]].filter(function (t) { return num(t.Diff) !== 0; }).map(function (t) { return '<div style="display:flex;justify-content:space-between;font-size:13px;padding:4px 0;border-bottom:1px solid #f3f4f6"><span>' + esc(t.ItemName) + ' <span style="color:#9ca3af">system ' + esc(t.SystemQty) + ' → counted ' + esc(t.CountedQty) + ' ' + esc(t.Unit) + '</span></span><b style="color:' + (num(t.Diff) < 0 ? "#dc2626" : "#2563eb") + '">' + (num(t.Diff) > 0 ? "+" : "") + esc(t.Diff) + ' (' + money(num(t.Cost)) + ')</b></div>'; }).join("") || '';
      }
      h += '</div>';
      el.innerHTML = h;
    }

    el.addEventListener("click", function (e) {
      var a = e.target.closest && e.target.closest("[data-act]"); if (!a) return; var act = a.getAttribute("data-act");
      if (act === "tab") { S.tab = a.getAttribute("data-v"); S.msg = ""; render(); }
      else if (act === "waste") recordWaste();
      else if (act === "count") submitCount();
    });
    el.addEventListener("change", function (e) {
      var a = e.target.getAttribute && e.target.getAttribute("data-act");
      if (a === "other") { S.other = e.target.checked; render(); }
      if (a === "adjust") S.adjust = e.target.checked;
    });
    el.addEventListener("input", function (e) {
      var t = e.target;
      if (t.id === "ps-search") { S.search = t.value; var pos = t.selectionStart; render(); var n = el.querySelector("#ps-search"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } return; }
      var id = t.getAttribute && t.getAttribute("data-cnt"); if (!id) return;
      S.counts[id] = t.value;
      var item = S.inv.filter(function (i) { return i.ItemID === id; })[0], sp = el.querySelector('[data-diff="' + id + '"]');
      if (item && sp) { if (t.value === "") { sp.textContent = ""; } else { var d = q3(num(t.value) - num(item.Quantity)); sp.textContent = d === 0 ? "✓" : (d > 0 ? "+" : "") + d; sp.style.color = d < 0 ? "#dc2626" : d > 0 ? "#2563eb" : "#16a34a"; } }
      var pr = el.querySelector("#ps-progress"); if (pr) pr.textContent = "(" + Object.keys(S.counts).filter(function (k) { return S.counts[k] !== ""; }).length + " of " + S.inv.length + " counted)";
    });

    render(); load();
    var iv = setInterval(function () { if (!document.body.contains(el)) { clearInterval(iv); return; } load(); }, 8000);
    if (window.POS_ONLIVE) { POS_ONLIVE(load, "wastage."); POS_ONLIVE(load, "stocktake."); }   // LAN: instant push to the other device
    return { reload: load };
  }
  window.POS_STOCK = { mount: mount };
})();
