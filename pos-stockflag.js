// pos-stockflag.js — small banner: "🛒 Bought with petty cash: 5 kg onions (LKR 800), not yet in inventory".
// Shown on the kitchen screens (read-only) and the manager portal (with a "Mark as added" button) until the manager says it is in stock.
(function () {
  var bar = null, canMark = false, busy = false;
  function money(n) { var s = (window.POS_GAPI && POS_GAPI.getSettings && (POS_GAPI.getSettings() || {}).currency) || ""; return (s ? s + " " : "") + Math.round(parseFloat(n) || 0).toLocaleString(); }
  function esc(t) { return String(t == null ? "" : t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function draw(rows) {
    if (!rows.length) { if (bar) bar.style.display = "none"; return; }
    if (!bar) {
      bar = document.createElement("div");
      bar.style.cssText = "position:fixed;left:50%;bottom:12px;transform:translateX(-50%);max-width:min(94vw,720px);z-index:9998;background:#fff7ed;border:2px solid #fb923c;color:#7c2d12;border-radius:12px;padding:8px 14px;font:600 13px/1.4 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25)";
      document.body.appendChild(bar);
      bar.addEventListener("click", function (e) {
        var id = e.target && e.target.getAttribute && e.target.getAttribute("data-added");
        if (!id || busy) return; busy = true;
        POS_GAPI.updateRow("PettyCash", 0, id, { StockFlag: "added" }).then(function () { busy = false; refresh(); }).catch(function (er) { busy = false; alert(er.message); });
      });
    }
    bar.style.display = "block";
    bar.innerHTML = rows.slice(0, 4).map(function (r) {
      return "<div style='display:flex;gap:10px;align-items:center;justify-content:space-between'><span>🛒 Bought with petty cash: " + esc(r.Reason || r.Category) + " (" + money(r.Amount) + "), not yet in inventory</span>" +
        (canMark ? "<button data-added='" + esc(r.EntryID) + "' style='border:none;background:#16a34a;color:#fff;border-radius:8px;padding:4px 10px;font-weight:700;cursor:pointer'>✓ Added</button>" : "") + "</div>";
    }).join("") + (rows.length > 4 ? "<div style='font-size:11px'>+ " + (rows.length - 4) + " more</div>" : "");
  }
  function refresh() {
    if (!window.POS_GAPI || !POS_GAPI.getSheetId || !POS_GAPI.getSheetId()) return;
    POS_GAPI.getRows("PettyCash").then(function (rows) { draw((rows || []).filter(function (r) { return r && r.StockFlag === "pending"; })); }).catch(function () {});
  }
  window.POS_STOCKFLAG = function (opts) { canMark = !!(opts && opts.canMark); refresh(); setInterval(refresh, 20000); if (window.POS_ONLIVE) { try { POS_ONLIVE(refresh, "pettycash."); } catch (e) {} } };
})();
