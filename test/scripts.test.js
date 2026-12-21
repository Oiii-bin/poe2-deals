const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const scraper = require("../scrape_official.js");
const builder = require("../build_fallback.js");
const app = require("../server.js");

test("PoE2 單一壞 variants 不會拖垮其它商品", () => {
  const items = scraper.fromPoe2Api({ data: [
    null,
    { id: 1, name: "Good New Item", baseCost: 10, cost: 10, tags: ["NewItems"], variants: { id: 99 } },
    { id: 2, name: "Bad Sale", baseCost: 10, cost: 5, variants: "broken" },
  ] });
  assert.deepEqual(items.map((x) => x.name), ["Good New Item", "Bad Sale"]);
});

test("精確詞庫優先於既有機翻快取", () => {
  const out = app.normalizeSync({ items: [{ english: { name: "Witchhunter Crossbow Skin", description: "" }, price: { original: 10, discount: 5 } }] });
  assert.equal(out.items[0].zhName, "獵巫者十字弩皮膚");
});

test("normalizeSync 跳過缺商品名的壞項而不整批失敗", () => {
  const out = app.normalizeSync({ items: [null, {}, { english: { name: "Valid" }, price: { original: 10, discount: 5 } }] });
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0].name, "Valid");
});

test("快照守衛拒絕過少或暴跌資料", () => {
  assert.throws(() => builder.guardSnapshot(Array(19).fill({}), 0), /下限/);
  assert.throws(() => builder.guardSnapshot(Array(49).fill({}), 100), /暴跌/);
  assert.doesNotThrow(() => builder.guardSnapshot(Array(60).fill({}), 100));
});

test("buildSnapshot 遇到社群 HTTP 500 仍可保留官方資料並原子寫檔", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-snapshot-"));
  const out = path.join(dir, "fallback.json");
  const oldRun = scraper.run;
  const oldFetch = global.fetch;
  const many = Array.from({ length: 25 }, (_, i) => ({ english: { name: "Item " + i }, price: { original: 10, discount: 5 }, kind: "discount" }));
  try {
    scraper.run = async () => ({ out: { date: "2026-12-21 00:00:00", items: many }, twMap: null });
    global.fetch = async () => ({ ok: false, status: 500 });
    const result = await builder.buildSnapshot(out);
    assert.equal(result.items.length, 25);
    assert.equal(JSON.parse(fs.readFileSync(out, "utf8")).items.length, 25);
    assert.equal(fs.existsSync(out + ".tmp"), false);
  } finally {
    scraper.run = oldRun;
    global.fetch = oldFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildSnapshot 暴跌時保留舊快照不被覆蓋", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-snapshot-guard-"));
  const out = path.join(dir, "fallback.json");
  const oldRun = scraper.run;
  const oldFetch = global.fetch;
  const previous = { date: "old", items: Array.from({ length: 100 }, (_, i) => ({ english: { name: "Old " + i }, price: { original: 10, discount: 5 }, kind: "discount" })) };
  const few = previous.items.slice(0, 10);
  try {
    fs.writeFileSync(out, JSON.stringify(previous));
    scraper.run = async () => ({ out: { date: "new", items: few }, twMap: null });
    global.fetch = async () => ({ ok: false, status: 500 });
    await assert.rejects(builder.buildSnapshot(out), /下限/);
    assert.deepEqual(JSON.parse(fs.readFileSync(out, "utf8")), previous);
  } finally {
    scraper.run = oldRun;
    global.fetch = oldFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("主源全掛時備援資料仍快取，後續回應保留 fromFallback 與來源", async () => {
  const oldRun = scraper.run;
  const oldFetch = global.fetch;
  try {
    scraper.run = async () => { throw new Error("mock official offline"); };
    global.fetch = async () => { throw new Error("mock network offline"); };
    const first = await app.fetchSource();
    assert.equal(first.fromFallback, true);
    assert.equal(first.stale, true);
    assert.ok(first.items.length > 0);
    const second = await app.fetchSource();
    assert.equal(second.fromFallback, true);
    assert.equal(second.sourceUrl, "fallback.json（倉庫內快照）");
    // 讓背景翻譯在 mock 仍在時結束，避免測試事後誤打真實翻譯服務。
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    scraper.run = oldRun;
    global.fetch = oldFetch;
  }
});

test("快取過期的並發請求只觸發一次上游抓取", async () => {
  delete require.cache[require.resolve("../server.js")];
  const freshApp = require("../server.js");
  const oldRun = scraper.run;
  const oldFetch = global.fetch;
  let calls = 0;
  try {
    scraper.run = async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { out: { date: "now", items: [{ english: { name: "One" }, price: { original: 10, discount: 5 } }] }, twMap: null };
    };
    global.fetch = async () => ({ ok: true, json: async () => ({ items: [] }) });
    const results = await Promise.all([freshApp.fetchSource(), freshApp.fetchSource(), freshApp.fetchSource()]);
    assert.equal(calls, 1);
    assert.equal(results[0], results[1]);
    assert.equal(results[1], results[2]);
  } finally {
    scraper.run = oldRun;
    global.fetch = oldFetch;
  }
});
