// Whiteout Stats API から同盟の名簿を取り、public/data/ に保存する。
// config.json の tag（同盟タグ）が空のあいだは何もしない（ガワだけの状態）。
// 1回の実行で使う API の回数は2回（名簿＋王国の地底探検ランキング）。
// 必要な環境変数: WOS_API_KEY（GitHub の Secrets に保存）

import fs from "node:fs/promises";
import path from "node:path";

const API_BASE = process.env.WOS_API_BASE || "https://api.whiteoutstats.com/v1";
const API_KEY = process.env.WOS_API_KEY;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DATA = path.join(ROOT, "public", "data");
const MIN_INTERVAL_MS = Number(process.env.WOS_MIN_INTERVAL_MS ?? 1050);

const config = JSON.parse(await fs.readFile(path.join(ROOT, "config.json"), "utf8"));
const KID = Number(config.kid);
const TAG = String(config.tag || "").trim();
const now = new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function writeJSON(rel, data) {
  const file = path.join(DATA, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data));
}

if (!TAG) {
  console.log("config.json の tag が空なので、取得をしません（同盟が決まったら tag を設定してください）。");
  await writeJSON("meta.json", { updated_at: null, kid: KID, tag: "", log: ["同盟タグが未設定"] });
  process.exit(0);
}
if (!API_KEY) {
  console.error("WOS_API_KEY が設定されていません。GitHub の Settings > Secrets and variables > Actions に登録してください。");
  process.exit(1);
}

let budget = 0, lastCallAt = 0;
async function api(pathAndQuery, { counted = true } = {}) {
  if (counted && budget <= 0) throw new Error("本日の回数枠の上限に達しました");
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = lastCallAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
    const res = await fetch(API_BASE + pathAndQuery, {
      headers: { Authorization: `Bearer ${API_KEY}`, Accept: "application/json" },
      signal: AbortSignal.timeout(150000),
    });
    if (counted) budget--;
    if (res.status === 429) {
      const reset = Number(res.headers.get("X-RateLimit-Reset-Minute"));
      await sleep(reset ? Math.max(1000, reset * 1000 - Date.now() + 500) : 61000);
      continue;
    }
    if (res.status === 404) return null;
    if (!res.ok) {
      if (res.status >= 500 && attempt < 4) { await sleep(5000); continue; }
      throw new Error(`HTTP ${res.status} ${pathAndQuery}`);
    }
    return res.json();
  }
  throw new Error(`再試行の上限に達しました: ${pathAndQuery}`);
}
function firstArray(obj, keys) {
  if (Array.isArray(obj)) return obj;
  if (!obj || typeof obj !== "object") return [];
  for (const k of keys) if (Array.isArray(obj[k])) return obj[k];
  for (const v of Object.values(obj)) if (Array.isArray(v) && v.length && typeof v[0] === "object") return v;
  return [];
}
const pick = (o, fields) => Object.fromEntries(fields.filter((f) => o?.[f] !== undefined).map((f) => [f, o[f]]));

const log = [];
try {
  const usage = await api("/usage", { counted: false });
  budget = Math.max(0, (usage?.daily?.remaining ?? 5000) - (config.daily_safety_margin ?? 50));

  const r = await api(`/alliances/${KID}/${encodeURIComponent(TAG)}?include=info,roster`);
  if (!r) throw new Error(`同盟 [${TAG}]（王国 ${KID}）が見つかりません。タグの大文字・小文字も確認してください。`);
  const info = r.alliance ?? r.info ?? r;
  const members = firstArray(r.members ?? r.roster ?? r, ["members", "roster"])
    .map((m) => pick(m, ["uid", "nick_name", "alliance_rank", "alliance_rank_label", "power", "furnace_level", "kills"]));
  await writeJSON("roster.json", { updated_at: now, alliance: pick(info, ["abbr", "name", "power", "power_rank", "count", "leader_name"]), members });
  log.push(`名簿: ${members.length}人`);

  // 地底探検の順位を名簿に付けるため、王国のランキングも取る
  const s = await api(`/states/${KID}?include=boards&limit=100`);
  const boards = s?.boards ?? s?.state?.boards;
  const list = Array.isArray(boards) ? boards : Object.entries(boards || {}).map(([key, v]) => ({ key, ...(Array.isArray(v) ? { rows: v } : v) }));
  const lab = list.find((b) => b.key === "labyrinth");
  const rows = firstArray(lab, ["rows", "entries", "items", "ranks"]).map((x, i) => ({ uid: x.uid, rank: x.rank ?? i + 1, score: x.score }));
  await writeJSON("labyrinth.json", { updated_at: now, rows });
  log.push(`地底探検: ${rows.length}人`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
  log.push(`エラー: ${e.message}`);
}
await writeJSON("meta.json", { updated_at: now, kid: KID, tag: TAG, log });
console.log(log.join("\n"));
