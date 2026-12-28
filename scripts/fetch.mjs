// Whiteout Stats API から同盟の名簿を取り、public/data/ に保存する。
// config.json の tag（同盟タグ）が空のあいだは何もしない（ガワだけの状態）。
// 1回の実行で使う API の回数は2回（名簿＋王国の地底探検ランキング）＋1日1回のメンバーの詳細。
// ほかに、名簿の全員のくわしい情報を1日1回取る（1人2回ぶん。100人なら約200回）。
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

const listBoards = (boards) => Array.isArray(boards) ? boards : Object.entries(boards || {}).map(([key, v]) => ({ key, ...(Array.isArray(v) ? { rows: v } : v) }));

// ---------- メンバーの個別ページ（1日1回、2026-12-24） ----------
// 名簿の全員の英雄・兵士・領主装備・戦力の内訳を public/data/players/<uid>.json に保存する。
// API は1人1回の数え方（50人ずつ、/players と /players/stats で2回ずつ）。
const AVATAR_KEYS = ["avatar_image", "avatar", "avatar_url", "avatar_img", "head_img", "headimg", "profile_image", "icon_url"];
function findAvatar(o) {
  if (!o || typeof o !== "object") return null;
  for (const k of AVATAR_KEYS) if (typeof o[k] === "string" && /^https?:\/\//.test(o[k])) return o[k];
  for (const [k, v] of Object.entries(o)) if (/avatar|head_?img/i.test(k) && typeof v === "string" && /^https?:\/\//.test(v)) return v;
  for (const v of Object.values(o)) if (v && typeof v === "object" && !Array.isArray(v)) { const a = findAvatar(v); if (a) return a; }
  return null;
}
const HERO_GEAR = ["slot", "name", "enhancement_level", "refine_level", "quality_label", "red"];
function slimPlayer(o) {
  const sec = (k) => o?.[k] ?? o?.player?.[k] ?? null;
  const pl = o?.player ?? {};
  const heroes = firstArray(sec("heroes"), ["heroes", "team", "items"]).map((h) => ({
    ...pick(h, ["name", "level", "star", "stars", "star_label", "quality", "power", "position", "exclusive_gear_level"]),
    skills: (h.skill_levels || []).map((x) => x.level),
    ex: h.exclusive_gear ? pick(h.exclusive_gear, ["name", "level"]) : null,
    gear: (h.gear || []).map((g) => pick(g, HERO_GEAR)),
  }));
  const cg = sec("chief_gear");
  const ranks = sec("ranks");
  const troops = firstArray(sec("troops") ?? sec("troop_levels"), ["troops", "items"]).map((t) => pick(t, ["type", "tier", "fire_crystal_level"]));
  return {
    base: { ...pick(pl, ["uid", "chief_id", "nick_name", "kid", "power", "furnace_level", "kills", "office", "x", "y"]), avatar: pl.avatar_url ?? findAvatar(pl),
      alliance: pl.alliance ? pick(pl.alliance, ["abbr", "name", "rank", "rank_label"]) : null },
    ranks: ranks ? { ...pick(ranks, ["power_rank", "kills_rank", "furnace_rank", "migrant_rank", "labyrinth", "labyrinth_rank"]),
      boards: (ranks.leaderboards || []).map((b) => pick(b, ["name", "value", "state_rank"])) } : null,
    heroes, troops,
    chief_gear: cg ? (cg.hidden ? { hidden: true } : { items: (cg.items || []).map((x) => ({ ...pick(x, ["slot", "name", "quality", "tier", "star", "strength_level"]), gems: (x.gems || []).length })) }) : null,
    cached_at: o?.cached_at ?? null,
  };
}
const PLAYERS = path.join(DATA, "players");
const jstDay = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
async function fetchPlayers(members, log) {
  const today = jstDay(Date.now());
  let idx = null;
  try { idx = JSON.parse(await fs.readFile(path.join(PLAYERS, "index.json"), "utf8")); } catch {}
  // 2026-12-28: 1日1回 → 前回から6時間たっていれば取る。max_age も 3600 に（1日前のデータを返されて反映が遅れていたため）
  if (idx?.updated_at && Date.now() - Date.parse(idx.updated_at) < 6 * 3600e3) { log.push("メンバーの詳細: 前回から6時間たっていないので飛ばす"); return; }
  const list = members.filter((m) => m.uid != null);
  if (budget < list.length * 2 + 50) { log.push(`メンバーの詳細: 回数が足りないので飛ばす（残り ${budget}）`); return; }
  const rows = [];
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50), ids = part.map((m) => m.uid).join(",");
    const r = await api(`/players?ids=${ids}&id_type=uid&include=base,heroes,ranks,chief_gear,troops&max_age=3600`);
    budget -= part.length - 1; lastCallAt = Date.now() + (part.length - 1) * 1000; // 1人1回なので、人数ぶん待つ
    const s = await api(`/players/stats?ids=${ids}&id_type=uid&max_age=3600`);
    budget -= part.length - 1; lastCallAt = Date.now() + (part.length - 1) * 1000;
    const got = firstArray(r, ["players", "items"]), st = new Map(firstArray(s, ["players", "items"]).map((x) => [String(x.uid), x.stats ?? null]));
    for (const o of got) {
      const uid = String(o.uid ?? o.player?.uid ?? "");
      if (!uid) continue;
      const m = part.find((x) => String(x.uid) === uid) || {};
      const file = path.join("players", `${uid}.json`);
      let old = null;
      try { old = JSON.parse(await fs.readFile(path.join(DATA, file), "utf8")); } catch {}
      const sp = slimPlayer(o), stats = st.get(uid) ?? old?.stats ?? null;
      const hist = (old?.hist || []).filter((h) => h[0] !== today);
      hist.push([today, sp.base.power ?? m.power ?? null, sp.ranks?.labyrinth ?? null, sp.base.furnace_level ?? m.furnace_level ?? null]);
      await writeJSON(file, { updated_at: now, ...sp, stats, hist: hist.slice(-90) });
      rows.push([Number(uid), sp.base.nick_name ?? m.nick_name ?? ""]);
    }
  }
  await writeJSON(path.join("players", "index.json"), { updated_at: now, date: today, count: rows.length, players: rows });
  log.push(`メンバーの詳細: ${rows.length}人`);
}

const log = [];
try {
  const usage = await api("/usage", { counted: false });
  budget = Math.max(0, (usage?.daily?.remaining ?? 5000) - (config.daily_safety_margin ?? 50));

  if (!TAG) {
    log.push("同盟タグが未設定なので、名簿は取得しない");
  } else {
  const r = await api(`/alliances/${KID}/${encodeURIComponent(TAG)}?include=info,roster`);
  if (!r) throw new Error(`同盟 [${TAG}]（王国 ${KID}）が見つかりません。タグの大文字・小文字も確認してください。`);
  const info = r.alliance ?? r.info ?? r;
  const members = firstArray(r.members ?? r.roster ?? r, ["members", "roster"])
    .map((m) => pick(m, ["uid", "nick_name", "alliance_rank", "alliance_rank_label", "power", "furnace_level", "kills"]));
  await writeJSON("roster.json", { updated_at: now, alliance: pick(info, ["abbr", "name", "power", "power_rank", "count", "leader_name"]), members });
  log.push(`名簿: ${members.length}人`);
  try { await fetchPlayers(members, log); }
  catch (e) { console.error(e); log.push(`メンバーの詳細のエラー: ${e.message}`); if (/回数枠/.test(e.message)) throw e; }

  // 地底探検の順位を名簿に付けるため、王国のランキングも取る
  const s = await api(`/states/${KID}?include=boards&limit=100`);
  const boards = s?.boards ?? s?.state?.boards;
  const list = Array.isArray(boards) ? boards : Object.entries(boards || {}).map(([key, v]) => ({ key, ...(Array.isArray(v) ? { rows: v } : v) }));
  const lab = list.find((b) => b.key === "labyrinth");
  const rows = firstArray(lab, ["rows", "entries", "items", "ranks"]).map((x, i) => ({ uid: x.uid, rank: x.rank ?? i + 1, score: x.score }));
  await writeJSON("labyrinth.json", { updated_at: now, rows });
  log.push(`地底探検: ${rows.length}人`);
  }
} catch (e) {
  console.error(e);
  process.exitCode = 1;
  log.push(`エラー: ${e.message}`);
}
await writeJSON("meta.json", { updated_at: now, kid: KID, tag: TAG, log });
console.log(log.join("\n"));
