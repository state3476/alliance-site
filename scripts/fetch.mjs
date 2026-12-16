// Whiteout Stats API から同盟の名簿を取り、public/data/ に保存する。
// config.json の tag（同盟タグ）が空のあいだは何もしない（ガワだけの状態）。
// 1回の実行で使う API の回数は2回（名簿＋王国の地底探検ランキング）。
// ほかに、霜竜の覇者のエリア（config.json の area）の各王国の同盟ランキングを1日1回取る（約66回）。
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

// ---------- 霜竜エリアの強い同盟（1日1回） ----------
// エリア内の各王国の「同盟戦力ランキング」上位を集めて、戦力の順に並べる。
// 前の日の値を base に持っておき、サイトで前日比を出す。
async function fetchArea(log) {
  const A = config.area;
  if (!A) return;
  let prev = null;
  try { prev = JSON.parse(await fs.readFile(path.join(DATA, "area.json"), "utf8")); } catch {}
  const minH = A.min_hours ?? 20;
  if (prev?.updated_at && Date.now() - Date.parse(prev.updated_at) < minH * 3600e3) {
    log.push(`霜竜エリア: 前回の取得から${minH}時間たっていないので取得しない`);
    return;
  }
  const jstDay = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
  // 地底探検（個人の強さの目安）も同じ返事に入っているので、回数を増やさずに取る
  const states = [], alliances = [], players = [];
  const perState = A.per_state ?? 15, labLimit = A.lab_limit ?? 50;
  for (let kid = A.from; kid <= A.to; kid++) {
    let s = null;
    try { s = await api(`/states/${kid}?include=boards&limit=${Math.max(perState, labLimit)}`); }
    catch (e) { if (/回数枠/.test(e.message)) throw e; log.push(`#${kid}: ${e.message}`); continue; }
    if (!s) continue;
    const st = s.state ?? s;
    const bl = listBoards(s.boards ?? st.boards);
    const ap = bl.find((b) => b.key === "alliance_power");
    const rows = firstArray(ap, ["rows", "entries", "items", "ranks"]).slice(0, perState);
    const lab = bl.find((b) => b.key === "labyrinth");
    firstArray(lab, ["rows", "entries", "items", "ranks"]).slice(0, labLimit).forEach((r, i) => players.push({
      kid, srank: r.rank ?? i + 1, uid: r.uid ?? null, nick: r.nick_name ?? "", abbr: r.alliance_abbr ?? "", score: Number(r.score) || 0,
    }));
    states.push({ kid, power: st.power ?? null, players: st.player_count ?? null, cached_at: s.cached_at ?? null, fresh: s.fresh ?? null });
    rows.forEach((r, i) => alliances.push({
      kid, srank: r.rank ?? i + 1, abbr: r.abbr ?? "", name: r.name ?? "",
      power: Number(r.score ?? r.power) || 0, members: r.member_count ?? r.count ?? null, leader: r.leader_name ?? "",
    }));
  }
  alliances.sort((a, b) => b.power - a.power);
  // 地底探検：エリア全体の順位を付け、同盟ごとに「いちばん強い人」と「エリア上位N人に入っている人数」をまとめる
  players.sort((a, b) => b.score - a.score);
  players.forEach((p, i) => { p.arank = i + 1; });
  const topN = A.lab_top_n ?? 100;
  const byA = new Map();
  for (const p of players) {
    if (!p.abbr) continue;
    const k = `${p.kid}|${p.abbr}`;
    const e = byA.get(k) || { best: p, n: 0, top: [] };
    if (p.arank <= topN) { e.n++; if (e.top.length < 3) e.top.push(p.arank); }
    byA.set(k, e);
  }
  for (const a of alliances) {
    const e = byA.get(`${a.kid}|${a.abbr}`);
    a.lab_best = e ? { nick: e.best.nick, score: e.best.score, arank: e.best.arank } : null;
    a.lab_n = e ? e.n : 0;
    a.lab_top = e ? e.top : [];
  }
  const today = jstDay(Date.now());
  let base = prev?.base ?? null, baseDay = prev?.base_day ?? null;
  if (prev?.day && prev.day !== today) {
    base = Object.fromEntries((prev.alliances || []).map((a) => [`${a.kid}|${a.abbr}`, a.power]));
    baseDay = prev.day;
  }
  await writeJSON("area.json", {
    updated_at: now, day: today, from: A.from, to: A.to, border_rank: A.border_rank ?? 95,
    states, alliances: alliances.slice(0, A.keep ?? 150), base, base_day: baseDay,
    lab_limit: labLimit, lab_top_n: topN, players: players.slice(0, A.players_keep ?? 200),
  });
  log.push(`霜竜エリア: ${states.length}王国・${alliances.length}同盟・地底探検 ${players.length}人`);
}

const log = [];
try {
  const usage = await api("/usage", { counted: false });
  budget = Math.max(0, (usage?.daily?.remaining ?? 5000) - (config.daily_safety_margin ?? 50));

  try { await fetchArea(log); }
  catch (e) { console.error(e); log.push(`霜竜エリアのエラー: ${e.message}`); }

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
