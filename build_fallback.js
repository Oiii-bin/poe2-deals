#!/usr/bin/env node
// build_fallback.js — 官方 GGG 商城（臺服繁中）＋ 社群補件（enName 補繁中）＋ 聯集。
// 與 server.js fetchSource() 同管線；寫檔前做完整性與暴跌防護，避免少數上游異常覆蓋有效快照。
const scraper = require("./scrape_official.js");
const fs = require("fs");

const COMMUNITY = process.env.COMMUNITY_URL || "https://poe.usaginest.com/poe2_special.json";
const COMMUNITY_TIMEOUT_MS = Number(process.env.COMMUNITY_TIMEOUT_MS || 30000);
const MIN_ITEMS = 20;

function validItem(x) {
  return x && typeof x === "object" && typeof x.english?.name === "string" && x.english.name.trim() &&
    typeof x.price?.original === "number" && Number.isFinite(x.price.original) &&
    typeof x.price?.discount === "number" && Number.isFinite(x.price.discount) &&
    (x.kind !== "discount" || x.price.discount < x.price.original);
}

function readPreviousCount(file) {
  try {
    const prev = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(prev.items) ? prev.items.length : 0;
  } catch (_) { return 0; }
}

function guardSnapshot(items, previousCount) {
  if (items.length < MIN_ITEMS) {
    throw new Error(`快照只有 ${items.length} 件（下限 ${MIN_ITEMS}），拒絕寫入`);
  }
  if (previousCount && items.length < Math.max(MIN_ITEMS, Math.ceil(previousCount * 0.5))) {
    throw new Error(`快照由 ${previousCount} 件暴跌至 ${items.length} 件，拒絕覆蓋舊快照`);
  }
}

async function buildSnapshot(outFile) {
  let official = null, twMap = null;
  try {
    const res = await scraper.run({});
    official = res.out;
    twMap = res.twMap;
  } catch (e) {
    console.log("⚠️ 官方爬蟲失敗：" + String((e && e.message) || e) + " → 後續改走社群源備援");
  }

  let socialItems = [];
  try {
    const r = await fetch(COMMUNITY, { signal: AbortSignal.timeout(COMMUNITY_TIMEOUT_MS) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const u = await r.json();
    socialItems = Array.isArray(u.items) ? u.items : [];
  } catch (e) {
    console.log("社群源略過：" + String((e && e.message) || e));
  }

  const enriched = twMap ? scraper.enrichWithTw(socialItems, twMap) : socialItems;
  const base = ((official && official.items) || []).filter(validItem);
  const seen = new Set(base.map((x) => x.english.name));
  const extra = enriched.filter((x) => validItem(x) && !seen.has(x.english.name));
  const items = base.concat(extra);
  guardSnapshot(items, readPreviousCount(outFile));

  const out = { date: (official && official.date) || new Date().toISOString().replace("T", " ").slice(0, 19), items };
  const tmp = outFile + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
  fs.renameSync(tmp, outFile); // 原子替換：寫到一半失敗也不會留下半份 JSON

  const zh = items.filter((x) => x.twName && /[一-鿿]/.test(x.twName)).length;
  console.log(`聯集後 items=${items.length}（官方 ${base.length} + 社群補 ${extra.length}）| 帶繁中 ${zh}/${items.length}`);
  return out;
}

if (require.main === module) {
  buildSnapshot(process.argv[2] || "fallback.json")
    .catch((e) => { console.error("❌ " + e.message); process.exit(1); });
}

module.exports = { buildSnapshot, validItem, guardSnapshot };
