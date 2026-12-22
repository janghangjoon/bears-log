/* ==========================================================================
   베어스 로그 (BEARS LOG) — 2026 1차 프로토타입 앱 로직 (바닐라 JS)
   - 방문자 Gemini 호출 0회. 로컬 검색(자모 퍼지 + 동의어 사전)이 기본.
   - 배포 시 Cloudflare Pages Functions(/api/search, /api/bears-chat 등)로 자동 보강.
   ========================================================================== */
(function () {
  "use strict";

  var DATA = window.BEARS_DATA;
  if (!DATA) { console.error("BEARS_DATA missing"); return; }

  var GAMES = DATA.games.slice();
  var BY_ID = {};
  GAMES.forEach(function (g) { BY_ID[g.id] = g; });
  var ALL_TAGS = [];
  DATA.tagGroups.forEach(function (grp) { grp.tags.forEach(function (t) { ALL_TAGS.push(t); }); });
  var TAG_LABEL = function (t) { return DATA.tagLabels[t] || t; };
  var PLAYER_NAMES = (function () {
    var set = {};
    GAMES.forEach(function (g) {
      if (!g.box) return;
      g.box.batters.forEach(function (b) { set[b.name] = true; });
      g.box.pitchers.forEach(function (p) { set[p.name] = true; });
    });
    return Object.keys(set);
  })();

  // ---------- 작은 유틸 ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function isoOfKey(k) { var p = k.split("/"); return "2026-" + pad2(+p[0]) + "-" + pad2(+p[1]); }
  function norm(s) { return String(s || "").toLowerCase().replace(/\s+/g, ""); }
  function resClass(r) { return r === "승" ? "win" : r === "패" ? "loss" : r === "무" ? "draw" : "cancel"; }

  var LS = {
    get: function (k, d) {
      try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
    },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };
  var LS_KEYS = {
    reactions: "bearslog.v1.reactions", votes: "bearslog.v1.votes", reports: "bearslog.v1.reports",
    stadium: "bearslog.v1.stadium", voterId: "bearslog.v1.voterId"
  };
  var SHARE_BASE = "https://bears-log.pages.dev/";
  // 서버 Functions(/api/*) 연동은 기본 꺼짐(false) — 순수 정적 배포(bears-log-static)에서도
  // 패스코드·챗봇·리액션·투표가 404 없이 로컬 데모로 확실히 동작하도록 한다.
  // Cloudflare Pages Functions(KV·Workers AI)를 실제로 붙일 때만 data.js/app.js 보다 먼저
  // <script>window.BEARS_API_ENABLED = true;</script> 를 선언한다.
  var API_ENABLED = (window.BEARS_API_ENABLED === true);

  // ---------- 오늘 날짜(KST) 기준 기본 연도·달 ----------
  // 예전에는 state.month 가 9로 박혀 있어 늘 9월이 먼저 열렸다. 오늘(Asia/Seoul)이 속한 달을 기본으로 연다.
  function todayKst() {
    try {
      var parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
      var o = {}; parts.forEach(function (p) { o[p.type] = p.value; });
      var y = +o.year, m = +o.month, d = +o.day;
      if (y && m && d) return { year: y, month: m, day: d };
    } catch (e) { /* Intl 미지원 시 아래 보정 계산 */ }
    var k = new Date(Date.now() + 9 * 3600 * 1000);
    return { year: k.getUTCFullYear(), month: k.getUTCMonth() + 1, day: k.getUTCDate() };
  }
  function defaultMonthForYear(y) {
    var t = todayKst();
    if (+y === t.year) return t.month;   // 올해 시즌 → 오늘의 실제 달 (2026-12 → 12월)
    if (+y > t.year) return 3;            // 미래 일정(2027) → 3월 개막
    return 9;                             // 지난 완료 시즌 → 9월
  }

  // ---------- 상태 ----------
  var state = {
    month: defaultMonthForYear(todayKst().year),
    year: todayKst().year,
    calFilter: "all",
    gamesExpanded: false,
    playerName: null,
    playerPos: "all",
    playerDetailOpen: false,
    playerCalMonth: defaultMonthForYear(todayKst().year),
    playerCalSel: null,
    selectedTags: [],
    tagMode: "AND",
    query: "",
    newsCat: "all",
    eventCat: "all",
    activeTab: "calendar",
    openGameId: null,
    modalDayIso: null,
    modalTab: "story",
    boxMode: "bat",
    logoClicks: 0,
    logoTimer: null,
    chatOpen: false,
    voteBusy: false,
    oppFilter: null,
    // v4.1 맞대결 2×3 매트릭스 상태
    mxOppPitTeam: "all",
    mxOppBatTeam: "all",
    mxOppPitAll: false,
    mxOppBatAll: false,
    mxPlayer: "박찬호",
    mxBatter: "양의지",
    mxPitcher: "곽빈"
  };

  // ---------- v3 데이터(뉴스 연도별 누적 · BEARS TV 콘텐츠 · 국제전) ----------
  var NEWS = (DATA.news || []).slice();
  var NEWS_CATS = DATA.newsCategories || [];
  var CONTENT_ITEMS = (DATA.content2026 && DATA.content2026.items) || [];
  var INTL_DOC = DATA.international2026 || { games: [], competitions: [] };
  var INTL_GAMES = INTL_DOC.games || [];
  // ---------- v4 데이터(구단·KBO 이벤트 · 연도별 시즌 인덱스) ----------
  var EVENTS_DOC = DATA.events2026 || { categories: [], events: [] };
  var EVENTS = (EVENTS_DOC.events || []).slice();
  var EVENT_CATS = EVENTS_DOC.categories || [];
  var SEASONS_DOC = DATA.seasons || { defaultYear: 2026, seasons: [] };
  var SEASONS = (SEASONS_DOC.seasons || []).slice();
  // 올해가 seasons.json 에 없거나 아직 available 이 아니면 기본 연도(보통 2026)로 떨어뜨린다.
  (function () {
    var ty = todayKst().year, ok = false;
    for (var i = 0; i < SEASONS.length; i++) if (+SEASONS[i].year === ty && SEASONS[i].available) { ok = true; break; }
    if (!ok) {
      var fy = +(SEASONS_DOC.defaultYear || 2026);
      state.year = fy; state.month = defaultMonthForYear(fy); state.playerCalMonth = state.month;
    }
  })();
  // ---------- v4.2: 초기 로드 시점의 2026 인라인 스냅샷 (과거 시즌 → 2026 복귀 시 복원용) ----------
  var INITIAL_2026_DOC = {
    games: DATA.games,
    calendar: DATA.calendar,
    season: DATA.season,
    news: (DATA.news || []).slice(),
    content: { items: ((DATA.content2026 && DATA.content2026.items) || []).slice() },
    international: DATA.international2026 || { games: [], competitions: [] },
    events: {
      events: ((DATA.events2026 && DATA.events2026.events) || []).slice(),
      categories: ((DATA.events2026 && DATA.events2026.categories) || []).slice()
    }
  };
  // ---------- v4.1 데이터(1군 엔트리 등록·말소 · BvP · 퓨처스) ----------
  var ENTRIES_DOC = DATA.entries2026 || { events: [], byDate: {}, byPlayer: {}, counts: {} };
  var ENTRY_BY_ISO = (ENTRIES_DOC && ENTRIES_DOC.byDate) || {};
  var BVP_DOC = DATA.bvp2026 || null;
  var FUTURES_DOC = DATA.futures2026 || null;
  function indexEntries() { ENTRY_BY_ISO = (ENTRIES_DOC && ENTRIES_DOC.byDate) || {}; }
  function entryEventsOf(iso) { return ENTRY_BY_ISO[iso] || []; }
  var NEWS_BY_ISO = {}, CONTENT_BY_ISO = {}, INTL_BY_ISO = {}, EVENT_BY_ISO = {};
  function indexV3() {
    NEWS_BY_ISO = {}; CONTENT_BY_ISO = {}; INTL_BY_ISO = {}; EVENT_BY_ISO = {};
    NEWS.forEach(function (n) { (NEWS_BY_ISO[n.date] = NEWS_BY_ISO[n.date] || []).push(n); });
    CONTENT_ITEMS.forEach(function (c) { (CONTENT_BY_ISO[c.iso] = CONTENT_BY_ISO[c.iso] || []).push(c); });
    INTL_GAMES.forEach(function (g) { (INTL_BY_ISO[g.iso] = INTL_BY_ISO[g.iso] || []).push(g); });
    EVENTS.forEach(function (ev) { (EVENT_BY_ISO[ev.iso] = EVENT_BY_ISO[ev.iso] || []).push(ev); });
  }
  indexV3();
  function loadEvents2026() {
    if (typeof fetch !== "function") return;
    fetch("data/events-2026.json", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
      if (!doc || !doc.events) return;
      EVENTS_DOC = doc; EVENTS = doc.events.slice(); if (doc.categories && doc.categories.length) EVENT_CATS = doc.categories;
      indexV3(); renderCalendar(); renderEvents();
    }).catch(function () { /* 오프라인: DATA.events2026 폴백 유지 */ });
  }
  function loadSeasonsIndex() {
    if (typeof fetch !== "function") return;
    fetch("data/seasons.json", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
      if (!doc || !doc.seasons) return;
      SEASONS_DOC = doc; SEASONS = doc.seasons.slice(); renderSeasonControls();
    }).catch(function () { /* 오프라인: DATA.seasons 폴백 유지 */ });
  }
  function loadNews2026() {
    if (typeof fetch !== "function") return;
    fetch("data/news-2026.json", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
      if (!doc || !doc.news) return;
      NEWS = doc.news.slice(); if (doc.categories && doc.categories.length) NEWS_CATS = doc.categories;
      indexV3(); renderNews(); renderCalendar();
    }).catch(function () { /* 오프라인: DATA.news 폴백 유지 */ });
  }
  // v4.1: 최신 JSON 파일을 라이브에서 다시 읽어 항상 최신 상태 유지 (실패 시 data.js 내장 폴백)
  function loadV41Data() {
    if (typeof fetch !== "function") return;
    fetch("data/entries-2026.json", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
      if (!doc || !doc.byDate) return;
      ENTRIES_DOC = doc; indexEntries(); renderCalendar();
      if (typeof renderPlayerSection === "function" && state.playerName) renderPlayerSection(state.playerName);
    }).catch(function () { });
    fetch("data/bvp-2026.json", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
      if (!doc || !doc.playerVsPitcher) return;
      BVP_DOC = doc; renderAnalysis();
      if (typeof renderPlayerSection === "function" && state.playerName) renderPlayerSection(state.playerName);
    }).catch(function () { });
    fetch("data/futures-2026.json", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
      if (!doc || !doc.hitters) return;
      FUTURES_DOC = doc;
      if (typeof renderPlayerSection === "function" && state.playerName) renderPlayerSection(state.playerName);
    }).catch(function () { });
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $("#toast"); if (!t) return;
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2400);
  }

  // ======================================================================
  // 한글 자모 퍼지 검색
  // ======================================================================
  var CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
  var JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
  var JONG = ["", "ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄹ", "ㄺ", "ㄻ", "ㄼ", "ㄽ", "ㄾ", "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];

  function toJamo(str) {
    var out = "";
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code >= 0xAC00 && code <= 0xD7A3) {
        var si = code - 0xAC00;
        out += CHO.charAt(Math.floor(si / 588));
        out += JUNG.charAt(Math.floor((si % 588) / 28));
        out += JONG[si % 28];
      } else {
        out += str.charAt(i);
      }
    }
    return out;
  }
  function lev(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length; if (!b.length) return a.length;
    if (Math.abs(a.length - b.length) > 2) return 99;
    var prev = new Array(b.length + 1), cur = new Array(b.length + 1), i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (j = 1; j <= b.length; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[b.length];
  }
  function fuzzyEq(token, word) {
    var t = norm(token), w = norm(word);
    if (!t || !w) return false;
    if (w.indexOf(t) !== -1) return true;
    if (t.length < 2) return false;
    // 한글 자모 기준
    var tj = toJamo(t), wj = toJamo(w);
    var threshold = tj.length >= 8 ? 2 : (tj.length >= 3 ? 1 : 0);
    if (!threshold) return false;
    if (Math.abs(wj.length - tj.length) > threshold) return false;
    return lev(tj, wj) <= threshold;
  }

  // 상황 동의어 · 오타 사전 (요청 예시 반영)
  var SYN = {
    "3연투": { terms: ["3일연속등판", "연투(2일연속)"], label: "3일연속등판·연투" },
    "연투": { terms: ["연투(2일연속)", "3일연속등판"], label: "연투" },
    "괵빈": { terms: ["곽빈"], label: "곽빈(선수)" },
    "곽빈": { terms: ["곽빈"], label: "곽빈(선수)" },
    "끝내기": { terms: ["끝내기승", "끝내기패"], label: "끝내기" },
    "끝내긔": { terms: ["끝내기승", "끝내기패"], label: "끝내기(오타 보정)" },
    "역젼만루홀런": { terms: ["역전만루홈런"], label: "역전만루홈런(오타 보정)" },
    "역전만루홀런": { terms: ["역전만루홈런"], label: "역전만루홈런" },
    "불펜털림": { terms: ["대실점(5실점+)", "역전패"], label: "불펜 난조(대실점·역전패)" },
    "불펜": { terms: ["불펜무실점", "대실점(5실점+)"], label: "불펜" },
    "잠실직캠": { terms: ["잠실직캠"], label: "직캠 영상" },
    "직캠": { terms: ["잠실직캠"], label: "직캠 영상" },
    "벤클": { terms: ["벤치클리어링/퇴장"], label: "벤치클리어링/퇴장" },
    "벤치클리어링": { terms: ["벤치클리어링/퇴장"], label: "벤치클리어링/퇴장" },
    "퇴장": { terms: ["벤치클리어링/퇴장"], label: "퇴장" },
    "병살": { terms: ["병살타"], label: "병살타" },
    "도루": { terms: ["도루/주루"], label: "도루/주루" },
    "주루": { terms: ["도루/주루"], label: "도루/주루" },
    "실책": { terms: ["실책연발"], label: "실책" },
    "호수비": { terms: ["호수비"], label: "호수비" },
    "완봉": { terms: ["완투/완봉"], label: "완투/완봉" },
    "완투": { terms: ["완투/완봉"], label: "완투/완봉" },
    "데뷔": { terms: ["프로1군첫등판"], label: "프로 1군 첫 등판" },
    "첫등판": { terms: ["프로1군첫등판"], label: "프로 1군 첫 등판" },
    "무승부": { terms: ["무"], label: "무승부" },
    "취소": { terms: ["우천취소"], label: "우천취소" },
    "우천": { terms: ["우천중단", "우천취소"], label: "우천" },
    "역전": { terms: ["역전승", "역전패", "역전만루홈런", "대역전극"], label: "역전" },
    "홈런": { terms: ["만루홈런", "역전만루홈런", "멀티홈런", "백투백홈런", "결승홈런"], label: "홈런" },
    "만루": { terms: ["만루홈런", "역전만루홈런"], label: "만루홈런" },
    "연승": { terms: ["연승중"], label: "연승" },
    "연패": { terms: ["연패탈출"], label: "연패 탈출" },
    "스윕": { terms: ["시리즈스윕"], label: "시리즈 스윕" },
    "영봉": { terms: ["영봉패"], label: "영봉패" },
    "대승": { terms: ["대승(5점차+)"], label: "대승" },
    "대패": { terms: ["대패(5점차+)"], label: "대패" },
    "타선폭발": { terms: ["타선폭발(10안타+)"], label: "타선폭발" },
    "잠실더비": { terms: ["잠실더비(LG)"], label: "잠실더비" },
    "엘지": { terms: ["상대:LG", "잠실더비(LG)"], label: "LG" },
    "lg": { terms: ["상대:LG", "잠실더비(LG)"], label: "LG" },
    "nc": { terms: ["상대:NC"], label: "NC" },
    "ssg": { terms: ["상대:SSG"], label: "SSG" },
    "kia": { terms: ["상대:KIA"], label: "KIA" },
    "kt": { terms: ["상대:KT"], label: "KT" },
    "삼성": { terms: ["상대:삼성"], label: "삼성" },
    "롯데": { terms: ["상대:롯데"], label: "롯데" },
    "한화": { terms: ["상대:한화"], label: "한화" },
    "키움": { terms: ["상대:키움"], label: "키움" },
    "두산": { terms: [], label: "두산" },
    "홈": { terms: ["홈(잠실)"], label: "홈(잠실)" },
    "원정": { terms: ["원정"], label: "원정" },
    "사직": { terms: ["상대:롯데"], label: "사직(롯데전)" },
    "고척": { terms: ["상대:키움"], label: "고척(키움전)" },
    "대구": { terms: ["상대:삼성"], label: "대구(삼성전)" },
    "창원": { terms: ["상대:NC"], label: "창원(NC전)" },
    "광주": { terms: ["상대:KIA"], label: "광주(KIA전)" },
    "문학": { terms: ["상대:SSG"], label: "문학(SSG전)" },
    "인천": { terms: ["상대:SSG"], label: "인천(SSG전)" }
  };

  function parseDateToken(tok) {
    var t = norm(tok).replace(/년/g, "/").replace(/월/g, "/").replace(/일/g, "");
    var m = t.match(/^(\d{1,2})[\/.\-](\d{1,2})$/);
    if (m) return (+m[1]) + "/" + (+m[2]);
    m = t.match(/^(\d{1,2})(\d{2})$/);
    if (m) return (+m[1]) + "/" + (+m[2]);
    return null;
  }

  // 검색용 색인 만들기
  GAMES.forEach(function (g) {
    var parts = [g.key, g.mmdd, g.iso, g.key.replace("/", "월 ") + "일", g.oppFull, g.opp, g.venue, g.headline, g.deck];
    parts = parts.concat(g.summary, g.highlights, g.tags, g.tags.map(TAG_LABEL));
    Object.keys(g.tagNotes || {}).forEach(function (k) { parts.push(k, g.tagNotes[k]); });
    if (g.box) {
      g.box.batters.forEach(function (b) { parts.push(b.name); });
      g.box.pitchers.forEach(function (p) { parts.push(p.name); });
    }
    (g.videos.fancam || []).forEach(function (v) { parts.push(v.title, v.role, v.channel); });
    if (g.videos.highlight) parts.push(g.videos.highlight.title, g.videos.highlight.channel);
    (g.videos.extra || []).forEach(function (v) { parts.push(v.title); });
    (g.sources || []).forEach(function (s) { parts.push(s.label); });
    if (g.seriesSummary) parts.push(g.seriesSummary);
    parts.push(g.recordAfter || "");
    g._hay = parts.join(" \u0001 ");
    g._hayNorm = norm(g._hay);
    var wordSet = {};
    parts.join(" ").split(/[^0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ]+/).forEach(function (w) { if (w) wordSet[w] = true; });
    g.tags.forEach(function (t) { wordSet[TAG_LABEL(t)] = true; });
    g._words = Object.keys(wordSet);
    g._wordNorm = g._words.map(norm);
  });

  function expandToken(tok) {
    var nt = norm(tok);
    var out = { raw: tok, terms: [tok], label: null, dateKey: parseDateToken(tok) };
    if (SYN[nt]) { out.terms = SYN[nt].terms.length ? SYN[nt].terms.slice() : [tok]; out.label = SYN[nt].label; if (SYN[nt].terms.length === 0) out.terms = ["두산"]; }
    return out;
  }

  function searchGames(query) {
    var q = String(query || "").trim();
    if (!q) return { q: "", results: [], fixes: [] };
    var tokens = q.split(/\s+/).filter(Boolean).map(expandToken);
    var fixes = [];
    tokens.forEach(function (t) {
      if (t.label) fixes.push(t.raw + " → " + t.label);
      if (t.dateKey) fixes.push(t.raw + " → " + t.dateKey + " 경기");
    });
    var results = [];
    GAMES.forEach(function (g) {
      var score = 0, why = [], okAll = true;
      tokens.forEach(function (tk) {
        var matched = false, reason = "";
        if (tk.dateKey && g.key === tk.dateKey) { matched = true; reason = g.key + " 날짜"; score += 6; }
        if (!matched) {
          for (var i = 0; i < tk.terms.length && !matched; i++) {
            var term = tk.terms[i], nt = norm(term);
            if (!nt) continue;
            if (g._hayNorm.indexOf(nt) !== -1) {
              matched = true;
              if (g.tags.indexOf(term) !== -1) { reason = "태그 " + TAG_LABEL(term); score += 4; }
              else { reason = term; score += 2; }
              break;
            }
            // 퍼지: 태그/선수/단어 비교
            for (var t = 0; t < g.tags.length; t++) {
              if (fuzzyEq(term, DATA.tagLabels[g.tags[t]] || g.tags[t]) || fuzzyEq(term, g.tags[t])) { matched = true; reason = "태그 " + TAG_LABEL(g.tags[t]); score += 4; break; }
            }
            if (matched) break;
            if (g.box) {
              var names = g.box.batters.map(function (b) { return b.name; }).concat(g.box.pitchers.map(function (p) { return p.name; }));
              for (var n = 0; n < names.length; n++) {
                if (fuzzyEq(term, names[n])) { matched = true; reason = "선수 " + names[n]; score += 3; break; }
              }
              if (matched) break;
            }
            if (nt.length >= 2) {
              for (var w = 0; w < g._words.length; w++) {
                if (Math.abs(g._wordNorm[w].length - nt.length) > 4) continue;
                if (fuzzyEq(term, g._words[w])) { matched = true; reason = g._words[w]; score += 1; break; }
              }
            }
          }
        }
        if (matched) { if (reason && why.indexOf(reason) === -1) why.push(reason); }
        else okAll = false;
      });
      if (okAll && tokens.length) results.push({ game: g, score: score, why: why });
    });
    results.sort(function (a, b) { return b.score - a.score || (a.game.iso < b.game.iso ? -1 : 1); });
    return { q: q, results: results, fixes: fixes };
  }

  // ======================================================================
  // HERO 통계
  // ======================================================================
  function heroLeaderTeam(s) {
    if (!s) return "";
    var v = s.leader || s.firstPlace || s.leaderTeam || s.firstTeam || s.topTeam || "";
    if (v && typeof v === "object") v = v.team || v.name || v.label || "";
    if (typeof v === "number") v = "";
    if (v) return String(v);
    // 2026 인라인 데이터에는 1위 팀명 필드가 없어 2026 시즌만 기존 표기(KT)를 유지한다.
    if (+s.year === 2026) return "KT";
    return "";
  }
  function renderHero() {
    var s = DATA.season, box = $("#heroStats");
    var leader = heroLeaderTeam(s);
    var gbNote = leader ? ("1위 " + esc(leader) + "와 " + esc(s.gb) + "경기 차") : ("1위와 " + esc(s.gb) + "경기 차");
    var withVideo = GAMES.filter(function (g) { return g.videos.highlight; }).length;
    var fancamCount = GAMES.reduce(function (a, g) { return a + (g.videos.fancam ? g.videos.fancam.length : 0) + (g.videos.extra ? g.videos.extra.length : 0); }, 0);
    box.innerHTML =
      '<div class="hero-stat"><div class="k">정규시즌 순위</div><div class="v">' + esc(s.rank) + '</div><div class="s">' + esc(s.record) + '</div></div>' +
      '<div class="hero-stat"><div class="k">승률</div><div class="v">' + esc(s.pct) + '</div><div class="s">' + gbNote + '</div></div>' +
      '<div class="hero-stat"><div class="k">홈 · 잠실</div><div class="v">' + esc(s.home) + '</div><div class="s">2026 정규시즌</div></div>' +
      '<div class="hero-stat"><div class="k">원정</div><div class="v">' + esc(s.away) + '</div><div class="s">2026 정규시즌</div></div>' +
      '<div class="hero-stat wide"><div class="k">포스트시즌</div><div class="v">' + esc(s.postseason) + '</div></div>' +
      '<div class="hero-stat wide"><div class="k">아카이브 수록 (v4)</div><div class="v">경기 ' + GAMES.length + '개(우천취소 1 포함) · 공식 하이라이트 ' + withVideo + '편 · 직캠·클립 ' + fancamCount + '편 · BEARS TV 콘텐츠 ' + CONTENT_ITEMS.length + '편 · 소식·인터뷰 ' + NEWS.length + '건 · 국제전 ' + INTL_GAMES.length + '경기 · 구단·KBO 이벤트 ' + EVENTS.length + '건</div></div>';
  }

  // ======================================================================
  // 캘린더
  // ======================================================================
  function calEntryByIso() {
    var map = {};
    DATA.calendar.forEach(function (c) { map[c.iso] = c; });
    return map;
  }
  var CAL_MAP = calEntryByIso();
  var MONTHS_2026 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  var DOW_KO = ["일", "월", "화", "수", "목", "금", "토"];
  function isoDow(iso) { var p = iso.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]).getDay(); }
  function isoDateLabel(iso) { var p = iso.split("-"); return p[0] + "년 " + (+p[1]) + "월 " + (+p[2]) + "일 (" + DOW_KO[isoDow(iso)] + ")"; }
  var CAL_FILTERS = [
    { id: "all", label: "전체" }, { id: "game", label: "⚾ 경기" }, { id: "news", label: "📰 소식" },
    { id: "content", label: "🎬 콘텐츠" }, { id: "intl", label: "🌏 국제전" }, { id: "event", label: "🏛️ 이벤트" },
    { id: "entry", label: "📋 엔트리" }
  ];
  function entryBadgeText(ents) {
    var ein = ents.filter(function (x) { return x.type === "in"; }), eout = ents.filter(function (x) { return x.type === "out"; });
    return (ein.length ? "등록 " + ein.length + "명" : "") + (ein.length && eout.length ? " · " : "") + (eout.length ? "말소 " + eout.length + "명" : "");
  }
  function entryCellHtml(ents) {
    if (!ents.length) return "";
    var ein = ents.filter(function (x) { return x.type === "in"; }), eout = ents.filter(function (x) { return x.type === "out"; });
    var parts = [];
    ein.slice(0, 1).forEach(function (x) { parts.push('<span class="ce ce-in">↑ ' + esc(x.player) + '</span>'); });
    if (ein.length > 1) parts.push('<span class="ce ce-more">+' + (ein.length - 1) + '</span>');
    eout.slice(0, 1).forEach(function (x) { parts.push('<span class="ce ce-out">↓ ' + esc(x.player) + '</span>'); });
    if (eout.length > 1) parts.push('<span class="ce ce-more">+' + (eout.length - 1) + '</span>');
    return '<div class="cal-ents">' + parts.join("") + '</div>';
  }
  function entryDayHTML(iso) {
    var ents = entryEventsOf(iso);
    if (!ents.length) return "";
    var ein = ents.filter(function (x) { return x.type === "in"; }), eout = ents.filter(function (x) { return x.type === "out"; });
    var chips = ein.map(function (x) { return '<span class="entry-chip in">⬆️ 등록: <b>' + esc(x.player) + '</b></span>'; }).join("") +
      eout.map(function (x) { return '<span class="entry-chip out">⬇️ 말소: <b>' + esc(x.player) + '</b></span>'; }).join("");
    return '<section class="day-sec entry-day-sec"><h4 class="block-title">📋 1군 엔트리 등록·말소 (' + ents.length + ')</h4><div class="entry-day-list">' + chips + '</div>' +
      '<p class="split-note">KBO 공식 홈페이지 ‘선수 등록 현황 > 구단별 등록 현황 > 두산’의 ‘당일 1군 등록·말소’ 기준입니다(2026-03-28~10-12 매일 조회, 등록·말소가 있던 79일). 개막일(3월 28일) 초기 엔트리 구성은 KBO가 당일 등록 이벤트로 표시하지 않아 포함되지 않습니다.</p></section>';
  }
  function renderCalFilter() {
    var box = $("#calFilter"); if (!box) return;
    box.innerHTML = CAL_FILTERS.map(function (f) {
      var active = state.calFilter === f.id;
      return '<button type="button" class="chip' + (active ? " is-active" : "") + '" data-cf="' + f.id + '" aria-pressed="' + (active ? "true" : "false") + '">' + esc(f.label) + '</button>';
    }).join("");
  }
  var SCHED27 = DATA.schedule2027 || null;
  var MAP27 = {};
  if (SCHED27 && SCHED27.games) SCHED27.games.forEach(function (g) { MAP27[g.iso] = g; });
  var MONTHS_2027 = [3, 4, 5, 6, 7, 8];

  function renderMonthPills(months) {
    $("#monthPills").innerHTML = months.map(function (m) { return '<button type="button" data-month="' + m + '">' + m + '월</button>'; }).join("");
  }

  function renderCalendar2027() {
    var m = state.month;
    if (MONTHS_2027.indexOf(m) === -1) { m = 3; state.month = 3; }
    if ($("#calFilter")) $("#calFilter").hidden = true;
    var h27 = $("#calIntlHint"); if (h27) { h27.hidden = true; h27.innerHTML = ""; }
    $("#calTitle").textContent = "2027년 " + m + "월";
    $("#calPrev").disabled = m <= 3; $("#calNext").disabled = m >= 8;
    renderMonthPills(MONTHS_2027);
    $$("#monthPills button").forEach(function (b) { b.classList.toggle("is-active", +b.dataset.month === m); });
    var note = $("#calNote2027");
    note.hidden = false;
    var src = SCHED27.source || {};
    note.innerHTML = '<b>📣 2027 KBO 정규시즌 공식 일정 (KBO 2026-12-18 발표)</b> — 개막 3월 20일(토) 수원 두산-KT. 팀당 144경기·총 720경기 중 <b>8월 29일까지 135경기</b>가 우선 편성됐습니다(두산 홈 69·원정 66). 잔여 9경기(홈 4·원정 5)는 우천 취소분과 함께 추후 편성 예정이라 <b>9월 이후 일정은 공식 일정 발표 후 자동 업데이트</b>됩니다.' +
      '<div class="cn-row"><span class="cn-chip home">홈(잠실)</span><span class="cn-chip away">원정</span><span>2027년 두산 홈 경기는 잠실야구장 재건축으로 인접한 잠실 주경기장(서울올림픽주경기장)에서 열립니다. KBO 일정표 구장명은 ‘잠실’로 표기됩니다.</span></div>' +
      '<div class="cn-row"><a href="' + esc(src.noticeUrl || "https://www.koreabaseball.com/MediaNews/Notice/View.aspx?bdSe=12278") + '" target="_blank" rel="noopener noreferrer">KBO 공식 발표 보기 →</a><a href="' + esc(src.scheduleUrl || "https://www.koreabaseball.com/Schedule/Schedule.aspx?seasonId=2027") + '" target="_blank" rel="noopener noreferrer">KBO 일정/결과 →</a><span>날짜·시간·구장은 KBO 공식 일정 기준(추후 변경될 수 있음)</span></div>';

    var first = new Date(2027, m - 1, 1);
    var daysInMonth = new Date(2027, m, 0).getDate();
    var offset = first.getDay();
    var html = "";
    for (var i = 0; i < offset; i++) html += '<div class="cal-cell empty" aria-hidden="true"></div>';
    var c = { home: 0, away: 0 };
    for (var d = 1; d <= daysInMonth; d++) {
      var iso = "2027-" + pad2(m) + "-" + pad2(d);
      var g = MAP27[iso];
      if (!g) { html += '<div class="cal-cell"><div class="cal-day">' + d + '</div></div>'; continue; }
      var isHome = g.ha === "홈";
      if (isHome) c.home++; else c.away++;
      html += '<div class="cal-cell has-game y27 ' + (isHome ? "home" : "away") + '" data-y27="' + iso + '" role="button" tabindex="0" aria-label="' + esc("2027년 " + m + "월 " + d + "일 " + g.time + " " + g.opp + "전 " + (isHome ? "홈" : "원정") + " 상세") + '">' +
        '<div class="y27-top"><span class="cal-day">' + d + '</span><span class="ha-badge ' + (isHome ? "home" : "away") + '">' + (isHome ? "홈(잠실)" : "원정") + '</span></div>' +
        '<div class="y27-opp">' + (isHome ? "vs " : "@ ") + esc(g.opp) + '</div>' +
        '<div class="y27-time">' + esc(g.time) + '</div>' +
        '<div class="y27-venue">' + esc(g.venue) + '</div>' +
        '</div>';
    }
    var total = offset + daysInMonth;
    var trail = (7 - (total % 7)) % 7;
    for (var t = 0; t < trail; t++) html += '<div class="cal-cell empty" aria-hidden="true"></div>';
    $("#calGrid").innerHTML = html;
    $("#calSummary").textContent = "2027년 " + m + "월 예정 · " + (c.home + c.away) + "경기 (홈 " + c.home + " · 원정 " + c.away + ") · 2027 정규시즌 전체 144경기 중 공식 발표 " + SCHED27.scheduled + "경기 · 잔여 " + SCHED27.remaining + "경기 미편성";
  }

  function seasonEntry(y) { for (var i = 0; i < SEASONS.length; i++) if (+SEASONS[i].year === +y) return SEASONS[i]; return null; }
  function renderSeasonControls() {
    var yt = $("#yearToggle");
    if (yt) yt.innerHTML = SEASONS.map(function (s) {
      var on = (+s.year === +state.year);
      return '<button type="button" role="tab" data-year="' + esc(s.year) + '" aria-selected="' + (on ? "true" : "false") + '" class="' + (on ? "is-active" : "") + (s.available ? "" : " is-planned") + '"' + (s.available ? "" : " disabled") + ' title="' + esc(s.note || "") + '">' + esc(s.available ? s.label : (s.year + " 준비 중")) + '</button>';
    }).join("");
    var sel = $("#seasonSelect");
    if (sel) sel.innerHTML = SEASONS.map(function (s) {
      return '<option value="' + esc(s.year) + '"' + (+s.year === +state.year ? " selected" : "") + (s.available ? "" : " disabled") + '>' + esc(s.label + (s.available ? "" : " (준비 중)")) + '</option>';
    }).join("");
  }
  function setSeasonYear(y) {
    var entry = seasonEntry(y);
    if (!entry) return;
    if (!entry.available) { toast((entry.label || (y + " 시즌")) + "은(는) 아직 준비 중이에요. 다음 업데이트(2025년 추가)에서 열려요."); renderSeasonControls(); return; }
    if (y === 2027 && SCHED27) { state.year = 2027; state.month = defaultMonthForYear(2027); renderSeasonControls(); renderCalLegend(); renderCalendar(); return; }
    if (y === 2026) {
      if (INITIAL_2026_DOC) {
        applySeasonDoc(2026, INITIAL_2026_DOC);
        state.month = defaultMonthForYear(2026);
        renderCalendar();
        return;
      }
      state.year = 2026; state.month = defaultMonthForYear(2026); renderSeasonControls(); renderCalLegend(); renderCalendar(); return;
    }
    loadSeason(y, entry);
  }
  // v4: 연도별 로더 구조 — seasons.json의 loader(예: data/season-2025.json)를 읽어 시즌을 교체한다.
  function loadSeason(y, entry) {
    var url = entry.loader || ("data/season-" + y + ".json");
    if (typeof fetch !== "function") { toast(y + " 시즌 데이터를 불러올 수 없어요"); renderSeasonControls(); return; }
    toast(y + " 시즌 데이터를 불러오는 중…");
    fetch(url, { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
      if (!doc || (!doc.games && !doc.calendar)) { toast(y + " 시즌 데이터를 아직 불러올 수 없어요"); renderSeasonControls(); return; }
      applySeasonDoc(y, doc);
    }).catch(function () { toast(y + " 시즌 데이터를 불러오지 못했어요"); renderSeasonControls(); });
  }
  function rebuildSeasonIndex() {
    GAMES = (DATA.games || []).slice();
    BY_ID = {}; GAMES.forEach(function (g) { BY_ID[g.id] = g; });
    var set = {};
    GAMES.forEach(function (g) { if (!g.box) return; g.box.batters.forEach(function (b) { set[b.name] = true; }); g.box.pitchers.forEach(function (p) { set[p.name] = true; }); });
    PLAYER_NAMES = Object.keys(set);
    CAL_MAP = calEntryByIso();
    indexV3();
  }
  function applySeasonDoc(y, doc) {
    if (doc.games) DATA.games = doc.games;
    if (doc.calendar) DATA.calendar = doc.calendar;
    if (doc.season) DATA.season = doc.season;
    if (doc.news) NEWS = doc.news.slice();
    if (doc.content && doc.content.items) CONTENT_ITEMS = doc.content.items;
    if (doc.international && doc.international.games) { INTL_DOC = doc.international; INTL_GAMES = INTL_DOC.games || []; }
    var evs = doc.events ? (Array.isArray(doc.events) ? doc.events : (doc.events.events || null)) : null;
    if (evs) { EVENTS = evs.slice(); if (doc.events.categories) EVENT_CATS = doc.events.categories; }
    rebuildSeasonIndex();
    state.year = y; state.month = defaultMonthForYear(y);
    state.oppFilter = null; state.selectedTags = []; state.query = "";
    renderSeasonControls(); renderHero(); renderCalLegend(); renderCalendar(); renderTagGroups(); renderGames(); renderNews(); renderEvents(); renderAnalysis(); renderOtd(); renderInductionBadge();
    if (PLAYERS.length) renderPlayerSection(state.playerName || PLAYERS[0].name);
    toast(y + " 시즌을 불러왔어요");
  }

  // ---------- v5.2: 캘린더 국제전 결과 인라인 표시 · 0경기 안내 칩 ----------
  function intlCompTag(g) {
    var c = String((g && g.comp) || "").toLowerCase();
    if (c === "wbc") return "WBC";
    if (c === "ag") return "AG";
    var n = String((g && (g.compName || g.comp)) || "").replace(/^\d{4}\s*/, "");
    return n.slice(0, 4).toUpperCase() || "INTL";
  }
  function intlOppShort(g) {
    var o = String((g && g.opp) || "");
    if (o === "도미니카공화국") return "도미니카";
    return o;
  }
  function intlResClass(r) { return r === "승" ? "win" : (r === "패" ? "loss" : "draw"); }
  function intlCellHtml(its) {
    if (!its || !its.length) return "";
    return its.map(function (g) {
      var rc = intlResClass(g.result);
      var tip = (g.round ? g.round + " · " : "") + "대한민국 vs " + g.opp + " " + g.score + " (" + g.result + ")";
      return '<div class="intl-cell is-' + rc + '" title="' + esc(tip) + '">' +
        '<div class="ic-top"><span class="ic-comp">' + esc(intlCompTag(g)) + '</span><span class="ic-opp">vs ' + esc(intlOppShort(g)) + '</span></div>' +
        '<div class="ic-bottom"><span class="ic-score">' + esc(g.score) + '</span><span class="ic-res ' + rc + '">' + esc(g.result) + '</span></div>' +
        '</div>';
    }).join("");
  }
  function intlMonthsOfYear(y) {
    var cnt = {};
    INTL_GAMES.forEach(function (g) {
      var p = String(g.iso || "").split("-");
      if (p.length < 3) return;
      if (y && +p[0] !== +y) return;
      var mm = +p[1]; if (mm) cnt[mm] = (cnt[mm] || 0) + 1;
    });
    return Object.keys(cnt).map(Number).sort(function (a, b) { return a - b; }).map(function (mm) { return { month: mm, count: cnt[mm] }; });
  }
  function ensureCalIntlHint() {
    var hint = $("#calIntlHint");
    if (hint) return hint;
    var grid = $("#calGrid"); if (!grid || !grid.parentNode) return null;
    hint = document.createElement("div");
    hint.id = "calIntlHint";
    hint.className = "cal-intl-hint";
    hint.hidden = true;
    hint.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-intl-month]"); if (!b) return;
      var mm = +b.getAttribute("data-intl-month"); if (!mm) return;
      state.month = mm; // state.calFilter("intl") 유지한 채 해당 달로 이동
      renderCalendar();
    });
    grid.parentNode.appendChild(hint);
    return hint;
  }

  function renderCalendar() {
    if (state.year === 2027 && SCHED27) { renderCalendar2027(); return; }
    var Y = state.year || 2026;
    var m = state.month;
    $("#calNote2027").hidden = true;
    if ($("#calFilter")) $("#calFilter").hidden = false;
    $("#calTitle").textContent = Y + "년 " + m + "월";
    renderMonthPills(MONTHS_2026);
    $$("#monthPills button").forEach(function (b) { b.classList.toggle("is-active", +b.dataset.month === m); });
    $("#calPrev").disabled = m <= 1; $("#calNext").disabled = m >= 12;
    renderCalFilter();

    var first = new Date(Y, m - 1, 1);
    var daysInMonth = new Date(Y, m, 0).getDate();
    var offset = first.getDay();
    var html = "";
    for (var i = 0; i < offset; i++) html += '<div class="cal-cell empty" aria-hidden="true"></div>';
    var counts = { w: 0, d: 0, l: 0, c: 0, detail: 0, news: 0, content: 0, intl: 0, event: 0, entry: 0 };
    var cf = state.calFilter;
    for (var d = 1; d <= daysInMonth; d++) {
      var iso = Y + "-" + pad2(m) + "-" + pad2(d);
      var c = CAL_MAP[iso];
      var ns = NEWS_BY_ISO[iso] || [], cts = CONTENT_BY_ISO[iso] || [], its = INTL_BY_ISO[iso] || [], evs = EVENT_BY_ISO[iso] || [];
      var ents = entryEventsOf(iso);
      var hasGame = !!c, hasEv = (ns.length + cts.length + its.length + evs.length + ents.length) > 0;
      if (hasGame) {
        if (c.result === "승") counts.w++; else if (c.result === "패") counts.l++; else if (c.result === "무") counts.d++; else counts.c++;
        if (c.gameId) counts.detail++;
      }
      counts.news += ns.length; counts.content += cts.length; counts.intl += its.length; counts.event += evs.length; counts.entry += ents.length;
      if (!hasGame && !hasEv) {
        html += '<div class="cal-cell cal-plain' + (cf !== "all" ? " is-dim" : "") + '" data-iso="' + iso + '" role="button" tabindex="0" aria-label="' + esc(isoDateLabel(iso) + " 상세 열기 (수록된 소식·콘텐츠 없음)") + '"><div class="cal-day"><span>' + d + '</span></div></div>';
        continue;
      }
      var match = cf === "all" || (cf === "game" && hasGame) || (cf === "news" && ns.length) || (cf === "content" && cts.length) || (cf === "intl" && its.length) || (cf === "event" && evs.length) || (cf === "entry" && ents.length);
      var rc = hasGame ? resClass(c.result) : "" ;
      var isDetail = hasGame && !!c.gameId;
      var classes = hasGame ? ("cal-cell has-game r-" + rc + (isDetail ? " has-detail" : " cal-noDetail")) : "cal-cell has-event";
      if (hasEv) classes += " has-ev";
      if (ents.length) classes += " has-ents";
      var intlRc = its.length ? intlResClass(its[0].result) : "";
      if (its.length) classes += " has-intl intl-" + intlRc + (hasGame ? " intl-stack" : " intl-only");
      if (!match) classes += " is-dim";
      var scoreText = hasGame ? (c.result === "취소" ? "우천취소" : (c.ds + " : " + c.oppScore)) : "";
      var haTxt = c && c.ha === "홈" ? "vs" : "@";
      var evHtml = "";
      if (ents.length) evHtml += '<span class="ev-badge ev-entry" title="1군 엔트리 등록·말소 ' + ents.length + '건 (' + esc(entryBadgeText(ents)) + ')">📋' + (ents.length > 1 ? ents.length : '') + '</span>';
      if (evs.length) evHtml += '<span class="ev-badge ev-event" title="구단·KBO 이벤트 ' + evs.length + '건">🏛️' + (evs.length > 1 ? evs.length : '') + '</span>';
      if (ns.length) evHtml += '<span class="ev-badge ev-news" title="소식·인터뷰 ' + ns.length + '건">📰' + (ns.length > 1 ? ns.length : '') + '</span>';
      if (cts.length) evHtml += '<span class="ev-badge ev-content" title="BEARS TV 콘텐츠 ' + cts.length + '편">🎬' + (cts.length > 1 ? cts.length : '') + '</span>';
      var aria = isoDateLabel(iso) + (hasGame ? (" " + c.opp + "전 " + c.result) : "") + (ents.length ? " · 1군 엔트리 " + entryBadgeText(ents) : "") + (ns.length ? " · 소식 " + ns.length + "건" : "") + (cts.length ? " · 콘텐츠 " + cts.length + "편" : "") + (its.length ? " · 국제전 " + its.map(function (g) { return intlCompTag(g) + " vs " + g.opp + " " + g.score + " " + g.result; }).join(", ") : "") + (evs.length ? " · 구단·KBO 이벤트 " + evs.length + "건" : "") + " 상세 열기";
      html += '<div class="' + classes + '" data-iso="' + iso + '" role="button" tabindex="0" aria-label="' + esc(aria) + '">' +
        '<div class="cal-day"><span>' + d + '</span>' + (isDetail ? '<span class="star" title="상세 수록">★</span>' : '') + '</div>' +
        (hasGame ? ('<div class="cal-opp">' + haTxt + ' ' + esc(c.opp) + '</div><div class="cal-score">' + esc(scoreText) + '</div>' +
          (isDetail && c.result !== "취소" ? '<div class="cal-tag">' + (BY_ID[c.gameId] ? esc(BY_ID[c.gameId].deck) : '') + '</div>' : '') +
          '<span class="verdict">' + esc(c.result) + '</span>') : '') +
        intlCellHtml(its) +
        entryCellHtml(ents) +
        '<div class="cal-ev">' + evHtml + '</div>' +
        '</div>';
    }
    var total = offset + daysInMonth;
    var trail = (7 - (total % 7)) % 7;
    for (var t = 0; t < trail; t++) html += '<div class="cal-cell empty" aria-hidden="true"></div>';
    $("#calGrid").innerHTML = html;
    $("#calSummary").textContent = Y + "년 " + m + "월 · " + (counts.w + counts.d + counts.l) + "경기 " + counts.w + "승 " + counts.d + "무 " + counts.l + "패" + (counts.c ? " · 우천취소 " + counts.c : "") + " · 상세 수록 " + counts.detail + "경기(★)" +
      " · 📰 소식 " + counts.news + " · 🎬 콘텐츠 " + counts.content + " · 🌏 국제전 " + counts.intl + " · 🏛️ 이벤트 " + counts.event + " · 📋 엔트리 " + counts.entry + "건";

    // v5.2: 국제전 필터인데 이 달 0경기 → 수록 달 칩 안내(자동 이동 없음)
    var hint = ensureCalIntlHint();
    if (hint) {
      var intlMonths = intlMonthsOfYear(Y);
      if (cf === "intl" && counts.intl === 0 && intlMonths.length) {
        hint.innerHTML = '<span class="cih-label">🌏 이 달엔 국제전이 없어요 · ' + Y + ' 수록 달:</span>' +
          intlMonths.map(function (x) {
            return '<button type="button" class="cih-chip" data-intl-month="' + x.month + '">' + x.month + '월 (' + x.count + ')</button>';
          }).join("");
        hint.hidden = false;
      } else {
        hint.hidden = true;
        hint.innerHTML = "";
      }
    }
  }

  function renderCalLegend() {
    var lg = $(".cal-legend");
    if (!lg) return;
    if (state.year === 2027) {
      lg.innerHTML = '<span><span class="ha-badge home">홈(잠실)</span> 네이비</span><span><span class="ha-badge away">원정</span> 아웃라인</span><span>날짜를 누르면 시간·구장 안내</span>';
    } else {
      lg.innerHTML = '<span><i class="dot win"></i>승</span><span><i class="dot loss"></i>패</span><span><i class="dot draw"></i>무</span><span><i class="dot cancel"></i>우천취소</span><span><i class="dot detail"></i>상세 수록</span><span class="ev-badge ev-entry">📋</span> 1군 엔트리 등록·말소<span class="ev-badge ev-news">📰</span> 소식·인터뷰<span class="ev-badge ev-content">🎬</span> BEARS TV 콘텐츠<span class="ev-badge ev-intl">🌏</span> 국제전<span class="ev-badge ev-event">🏛️</span> 구단·KBO 이벤트';
    }
  }

  function bindCalendar() {
    renderSeasonControls();
    var yt = $("#yearToggle");
    if (yt) yt.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-year]"); if (!b || b.disabled) return;
      setSeasonYear(+b.dataset.year);
    });
    var ssel = $("#seasonSelect");
    if (ssel) ssel.addEventListener("change", function () { setSeasonYear(+this.value); });
    renderCalLegend();
    $("#monthPills").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-month]"); if (!b) return;
      state.month = +b.dataset.month; renderCalendar();
    });
    $("#calPrev").addEventListener("click", function () {
      var lo = state.year === 2027 ? 3 : 1;
      if (state.month > lo) { state.month--; renderCalendar(); }
    });
    $("#calNext").addEventListener("click", function () {
      var hi = state.year === 2027 ? 8 : 12;
      if (state.month < hi) { state.month++; renderCalendar(); }
    });
    var cfBox = $("#calFilter");
    if (cfBox) cfBox.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-cf]"); if (!b) return;
      state.calFilter = b.dataset.cf; renderCalendar();
    });
    $("#calGrid").addEventListener("click", function (e) {
      var cell = e.target.closest(".cal-cell[data-iso]");
      if (cell) { openCalendarDay(cell.dataset.iso); return; }
      var cell27 = e.target.closest(".cal-cell[data-y27]");
      if (cell27) {
        var g = MAP27[cell27.dataset.y27]; if (!g) return;
        toast("2027." + pad2(g.mm) + "." + pad2(g.dd) + "(" + g.dow + ") " + g.time + " · " + (g.ha === "홈" ? "두산 vs " + g.opp + " · 잠실(주경기장)" : g.opp + " vs 두산 · " + g.venue) + " · " + (g.ha === "홈" ? "홈" : "원정"));
      }
    });
    $("#calGrid").addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var cell = e.target.closest(".cal-cell[data-iso], .cal-cell[data-y27]"); if (!cell) return;
      e.preventDefault(); cell.click();
    });
  }

  // ======================================================================
  // 태그 필터 & 경기 카드
  // ======================================================================
  function tagCounts() {
    var cnt = {};
    ALL_TAGS.forEach(function (t) { cnt[t] = 0; });
    GAMES.forEach(function (g) { g.tags.forEach(function (t) { if (cnt[t] != null) cnt[t]++; }); });
    return cnt;
  }

  function renderTagGroups() {
    var cnt = tagCounts();
    var hints = ["결과와 경기 흐름", "홈런·득점 장면", "선발·불펜·투수 기록", "수비·주루·특이 상황", "일정·시리즈·상대팀", "박스스코어 자동 판별 팬 감성 태그 7종"];
    var gh = DATA.tagGroupHints || {};
    $("#tagGroups").innerHTML = DATA.tagGroups.map(function (grp, gi) {
      var chips = grp.tags.map(function (t) {
        var active = state.selectedTags.indexOf(t) !== -1;
        var isTeam = t.indexOf("상대:") === 0;
        var isFan = grp.id === "g6";
        return '<button type="button" class="chip' + (isTeam ? ' team-chip' : '') + (isFan ? ' fan-chip' : '') + (active ? ' is-active' : '') + (cnt[t] === 0 ? ' is-zero' : '') + '" data-tag="' + esc(t) + '" aria-pressed="' + (active ? "true" : "false") + '">' +
          (isTeam ? '' : '') + esc(TAG_LABEL(t)) + '<span class="cnt">' + cnt[t] + '</span></button>';
      }).join("");
      return '<div class="tag-group' + (grp.id === "g6" ? ' tag-group-fan' : '') + '"><div class="tag-group-head"><span class="tag-group-num">' + (gi + 1) + '</span><h3>' + esc(grp.name) + '</h3><span class="group-hint">' + esc(gh[grp.id] || hints[gi] || "") + '</span></div><div class="chips">' + chips + '</div></div>';
    }).join("");
  }

  function filteredGames() {
    var base = GAMES.slice();
    if (state.oppFilter) base = base.filter(function (g) { return g.opp === state.oppFilter; });
    if (!state.selectedTags.length) return base;
    return base.filter(function (g) {
      if (state.tagMode === "AND") return state.selectedTags.every(function (t) { return g.tags.indexOf(t) !== -1; });
      return state.selectedTags.some(function (t) { return g.tags.indexOf(t) !== -1; });
    });
  }

  function gameCardHTML(g) {
    var rc = resClass(g.result);
    var scoreTxt = g.result === "취소" ? "우천취소" : (g.dsScore + " : " + g.oppScore);
    var haTxt = g.ha === "홈" ? "vs" : "@";
    var tags = g.tags.slice(0, 4).map(function (t) { return '<span class="gc-tag">' + esc(TAG_LABEL(t)) + '</span>'; }).join("");
    var more = g.tags.length > 4 ? '<span class="gc-tag more">+' + (g.tags.length - 4) + '</span>' : "";
    var vids = "";
    if (g.videos.highlight) vids += '<span title="공식 하이라이트">▶ ' + esc(g.videos.highlight.channel) + '</span>';
    if (g.videos.fancam && g.videos.fancam.length) vids += '<span title="잠실직캠">🎥 직캠</span>';
    if (g.videos.extra && g.videos.extra.length) vids += '<span title="보너스 클립">✨</span>';
    return '<button type="button" class="game-card r-' + rc + '" data-id="' + esc(g.id) + '" aria-label="' + esc(g.mmdd + " " + g.opp + "전 " + g.result + " 상세 보기") + '">' +
      '<div class="gc-head"><span class="gc-date"><b>' + esc(g.mmdd) + '</b>(' + esc(g.day) + ') ' + (g.ha === "홈" ? "홈" : "원정") + '</span><span class="res-badge ' + rc + '">' + esc(g.result) + '</span></div>' +
      '<div class="gc-score-row"><span class="gc-score">' + esc(scoreTxt) + '</span><span class="gc-opp">' + esc(haTxt) + ' ' + esc(g.oppFull) + '</span></div>' +
      '<div class="gc-meta"><span class="venue">' + esc(g.venue) + '</span><span>·</span><span>경기 후 ' + esc(g.recordAfter) + '</span>' + (g.seriesFinal ? '<span>· ' + esc(g.seriesSummary) + '</span>' : '') + '</div>' +
      '<div class="gc-headline">' + esc(g.headline) + '</div>' +
      '<div class="gc-tags">' + tags + more + '</div>' +
      '<div class="gc-foot"><span>' + esc(g.deck) + '</span><span class="vids">' + vids + '</span></div>' +
      '</button>';
  }

  function renderGames() {
    var list = filteredGames();
    var counts = {};
    GAMES.forEach(function (g) { g.tags.forEach(function (t) { counts[t] = (counts[t] || 0) + 1; }); });
    // selected count / result count in toolbar
    $("#selectedCount").textContent = "선택 " + state.selectedTags.length + "개";
    $("#filterResultCount").textContent = list.length + " / " + GAMES.length + "경기";
    $("#gamesCountBadge").textContent = (list.length === GAMES.length ? GAMES.length + "경기" : list.length + "경기 / " + GAMES.length);
    $("#modeToggle").textContent = state.tagMode === "AND" ? "조건: 모두 포함 (AND)" : "조건: 하나라도 포함 (OR)";
    $("#modeToggle").setAttribute("aria-pressed", state.tagMode === "AND" ? "true" : "false");
    $("#gameGrid").innerHTML = list.map(gameCardHTML).join("");
    $("#gamesEmpty").hidden = list.length !== 0;
    applyGamesCollapse(list.length);
    // tag chip counts + states 갱신
    $$("#tagGroups .chip").forEach(function (chip) {
      var t = chip.dataset.tag;
      chip.classList.toggle("is-active", state.selectedTags.indexOf(t) !== -1);
      chip.setAttribute("aria-pressed", state.selectedTags.indexOf(t) !== -1 ? "true" : "false");
      var c = chip.querySelector(".cnt"); if (c) c.textContent = counts[t] || 0;
      chip.classList.toggle("is-zero", (counts[t] || 0) === 0 && state.selectedTags.indexOf(t) === -1);
    });
  }

  // v3: 수록 경기 기본 접기 — 검색어 입력이나 태그 필터를 적용했을 때만 자동으로 펼친다.
  function applyGamesCollapse(listLen) {
    var box = $("#gamesCollapse"), btn = $("#gamesToggle");
    if (!box || !btn) return;
    var auto = !!(state.query && state.query.trim()) || state.selectedTags.length > 0 || !!state.oppFilter;
    var expanded = auto || state.gamesExpanded;
    box.hidden = !expanded;
    btn.setAttribute("aria-expanded", expanded ? "true" : "false");
    var n = (listLen == null) ? filteredGames().length : listLen;
    btn.textContent = expanded ? ("수록 경기 접기 ▴" + (auto ? " (검색·필터 자동 펼침)" : "")) : ("수록 경기 " + n + "건 펼치기 ▾");
  }

  function bindFilters() {
    $("#tagGroups").addEventListener("click", function (e) {
      var chip = e.target.closest(".chip[data-tag]"); if (!chip) return;
      var t = chip.dataset.tag, i = state.selectedTags.indexOf(t);
      if (i === -1) state.selectedTags.push(t); else state.selectedTags.splice(i, 1);
      // 선택 유지 순서를 그룹 순서로 정렬
      state.selectedTags.sort(function (a, b) { return ALL_TAGS.indexOf(a) - ALL_TAGS.indexOf(b); });
      renderGames();
    });
    $("#modeToggle").addEventListener("click", function () {
      state.tagMode = state.tagMode === "AND" ? "OR" : "AND"; renderGames();
    });
    $("#filterReset").addEventListener("click", function () {
      state.selectedTags = []; state.oppFilter = null; renderGames(); renderAnalysis(); toast("태그 필터를 초기화했어요");
    });
    var tgBtn = $("#tagGuideBtn");
    if (tgBtn) tgBtn.addEventListener("click", openTagGuide);
    $("#gameGrid").addEventListener("click", function (e) {
      var card = e.target.closest(".game-card[data-id]"); if (!card) return;
      openGame(card.dataset.id);
    });
    var gt = $("#gamesToggle");
    if (gt) gt.addEventListener("click", function () {
      state.gamesExpanded = !state.gamesExpanded;
      applyGamesCollapse();
    });
  }

  // ======================================================================
  // 스마트 검색 UI
  // ======================================================================
  var EXAMPLE_QUERIES = ["끝내기", "역전승", "잠실직캠", "무실점호투", "괵빈", "3연투", "끝내긔", "역젼만루홀런", "불펜털림"];

  function renderExampleChips() {
    $("#exampleChips").innerHTML = EXAMPLE_QUERIES.map(function (q) {
      return '<button type="button" class="chip" data-q="' + esc(q) + '">' + esc(q) + '</button>';
    }).join("");
  }

  var PLAYERS = (DATA.players && DATA.players.players) || [];
  var PLAYER_BY_NAME = {};
  PLAYERS.forEach(function (p) { PLAYER_BY_NAME[p.name] = p; });

  function matchPlayers(q) {
    var t = String(q || "").trim(); if (!t) return [];
    var tokens = t.split(/\s+/).filter(Boolean);
    var out = [];
    PLAYERS.forEach(function (p) {
      var hit = norm(t) === norm(p.name) || norm(t) === norm(p.name) + "선수";
      if (!hit) {
        for (var i = 0; i < tokens.length && !hit; i++) {
          var tk = tokens[i];
          if (fuzzyEq(tk, p.name)) { hit = true; break; }
          var syn = SYN[norm(tk)];
          if (syn && syn.terms && syn.terms.indexOf(p.name) !== -1) hit = true;
        }
      }
      if (hit) out.push(p);
    });
    return out;
  }

  function playerMiniCard(p) {
    var kpis = (p.kpi || []).map(function (k) {
      var v = k.v === "—" ? "—" : k.v;
      return '<div class="pmc-kpi"><div class="kk">' + esc(k.k) + '</div><div class="vv">' + esc(v) + '</div></div>';
    }).join("");
    var sub = p.group + " · " + (p.pos || "") + (p.backNo ? " · No." + p.backNo : "") + (p.batsThrows ? " · " + p.batsThrows : "") + " · 2026 정규시즌";
    return '<div class="player-result"><button type="button" class="player-mini-card" data-player="' + esc(p.name) + '" aria-label="' + esc(p.name + " 2026 시즌 기록 보기") + '">' +
      '<div><span class="pmc-badge">📊 선수 기록 카드</span><div class="pmc-name">' + esc(p.name) + '</div><div class="pmc-sub">' + esc(sub) + '</div></div>' +
      '<div class="pmc-kpis">' + kpis + '</div>' +
      '<span class="pmc-go">선수별 기록 보기 →</span></button></div>';
  }

  function quickSourceNote(p) {
    return p && p.dataSource === "KBO 공식 기록실" ? "KBO 공식 기록실 + 144경기 박스스코어 대조" : "144경기 박스스코어 집계";
  }
  function officialStatQuick(q, nq) {
    var pl = detectPlayerName(nq); if (!pl) return null;
    var p = PLAYER_BY_NAME[pl]; if (!p || !p.stats) return null;
    var isPit = p.group === "투수";
    var defs = isPit ? [
      ["평균자책", "ERA", "평균자책점"], ["방어율", "ERA", "평균자책점"], ["era", "ERA", "평균자책점"], ["whip", "WHIP", "WHIP"],
      ["퀄리티스타트", "QS", "퀄리티스타트"], ["세이브", "SV", "세이브"], ["홀드", "HLD", "홀드"], ["피안타율", "AVG", "피안타율"]
    ] : [
      ["ops", "OPS", "OPS"], ["출루율", "OBP", "출루율"], ["장타율", "SLG", "장타율"], ["타율", "AVG", "타율"]
    ];
    for (var i = 0; i < defs.length; i++) {
      if (nq.indexOf(defs[i][0]) !== -1 && p.stats[defs[i][1]] != null) {
        return { text: pl + " 2026 정규시즌 " + defs[i][2] + " " + p.stats[defs[i][1]] + (defs[i][1] === "AVG" ? " · " + (p.stats.G || "—") + "경기" : "") + " — " + quickSourceNote(p) + " 기준이야.", player: pl, src: quickSourceNote(p) };
      }
    }
    if ((nq.indexOf("승패") !== -1 || nq.indexOf("승-패") !== -1) && p.stats.W != null) {
      return { text: pl + " 2026 정규시즌 성적은 " + p.stats.W + "승 " + p.stats.L + "패 · 평균자책점 " + p.stats.ERA + " · " + p.stats.IP + "이닝 — " + quickSourceNote(p) + " 기준이야.", player: pl, src: quickSourceNote(p) };
    }
    return null;
  }
  function oneLineAnswer(q) {
    var nq = norm(q); if (!nq) return null;
    var dateKey = null, m = q.match(/(\d{1,2})\s*[월\/.\-]\s*(\d{1,2})\s*일?/);
    if (m) { var dm = +m[1], dd = +m[2]; if (dm >= 1 && dm <= 12 && dd >= 1 && dd <= 31) dateKey = dm + "/" + dd; }
    var num = numericChatReply(q, nq, dateKey);
    if (num && num.text) {
      var line = String(num.text).split("\n")[0].replace(/\s+/g, " ").trim();
      var pl = detectPlayerName(nq);
      return { text: line, player: pl, src: "144경기 박스스코어 계산 · KBO 공식 기록 대조" };
    }
    return officialStatQuick(q, nq);
  }
  function quickAnswerCard(qa, q) {
    return '<div class="quick-answer-card" id="quickAnswer">' +
      '<div class="qa-head"><span class="qa-kicker">⚡ 한 줄 즉답</span><span class="qa-q">' + esc(q) + '</span></div>' +
      '<div class="qa-text">' + esc(qa.text) + '</div>' +
      '<div class="qa-foot"><span class="qa-src">' + esc(qa.src || "") + '</span>' +
      (qa.player ? '<button type="button" class="qa-go" data-player="' + esc(qa.player) + '">' + esc(qa.player) + ' 선수 기록 보기 →</button>' : '') + '</div></div>';
  }

  function runSearch(q, fromSubmit) {
    state.query = q;
    applyGamesCollapse();
    var input = $("#searchInput"); if (input.value !== q) input.value = q;
    $("#searchClear").hidden = !q;
    var res = searchGames(q);
    var pls = matchPlayers(q);
    var quick = oneLineAnswer(q);
    var st = $("#searchStatus"), box = $("#searchResults");
    if (!q.trim()) { st.textContent = ""; box.innerHTML = ""; return; }
    if (!res.results.length && !pls.length && !quick) {
      st.innerHTML = '<strong>"' + esc(q) + '"</strong>에 맞는 수록 경기·선수 기록이 없어요. 예시 칩이나 다른 표현으로 다시 찾아보세요.';
      box.innerHTML = ""; return;
    }
    var fixes = res.fixes.length ? " · 보정: " + res.fixes.map(function (f) { return '<span class="fix-note">' + esc(f) + '</span>'; }).join(" ") : "";
    var parts = [];
    if (quick) parts.push("한 줄 즉답");
    if (pls.length) parts.push("선수 기록 카드 <strong>" + pls.length + "명</strong>");
    parts.push("경기 <strong>" + res.results.length + "</strong>");
    st.innerHTML = '<strong>"' + esc(q) + '"</strong> 검색 결과 · ' + parts.join(" · ") + ' · ' +
      (API_ENABLED ? '로컬 스마트 검색(자모 퍼지+동의어)' : '로컬 스마트 검색(자모 퍼지+동의어 · 오프라인 모드)') + fixes;
    box.innerHTML = (quick ? quickAnswerCard(quick, q) : "") + pls.map(playerMiniCard).join("") + res.results.map(function (r) {
      var g = r.game, rc = resClass(g.result);
      var scoreTxt = g.result === "취소" ? "우천취소" : (g.dsScore + " : " + g.oppScore);
      var why = r.why.map(function (w) { return '<span>' + esc(w) + '</span>'; }).join("");
      return '<button type="button" class="search-result-card r-' + rc + '" data-id="' + esc(g.id) + '">' +
        '<div class="sr-top"><span>' + esc(g.mmdd) + ' (' + esc(g.day) + ') ' + (g.ha === "홈" ? "홈" : "원정") + '</span><span class="res-badge ' + rc + '">' + esc(g.result) + '</span><span>' + esc(scoreTxt) + ' ' + esc(g.opp) + '</span></div>' +
        '<div class="sr-title">' + esc(g.headline) + '</div>' +
        '<div class="sr-sub">' + esc(g.deck) + '</div>' +
        '<div class="sr-why">' + why + '</div></button>';
    }).join("");
  }

  function bindSearch() {
    renderExampleChips();
    $("#searchForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var q = $("#searchInput").value.trim();
      var secret = norm(q);
      if (secret === "곰친구" || secret === "곰돌이친구" || secret === "곰돌이") { // 숨김 트리거(안내 없음)
        $("#searchInput").value = ""; $("#searchClear").hidden = true; openPassModal(); return;
      }
      runSearch(q, true);
    });
    $("#searchInput").addEventListener("input", function () { runSearch(this.value, false); });
    $("#searchClear").addEventListener("click", function () { $("#searchInput").value = ""; runSearch("", false); $("#searchInput").focus(); });
    $("#exampleChips").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-q]"); if (!b) return;
      runSearch(b.dataset.q, true);
      $("#searchStatus").scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    $("#searchResults").addEventListener("click", function (e) {
      var pc = e.target.closest("[data-player]");
      if (pc) { focusPlayer(pc.dataset.player); return; }
      var c = e.target.closest(".search-result-card[data-id]"); if (!c) return;
      openGame(c.dataset.id);
    });
  }

  // ======================================================================
  // 선수별 기록 (KBO 공식 기록 기반 · 2026)
  // ======================================================================
  var PITCHER_NAMES = ["곽빈", "최민석", "잭로그", "벤자민", "이영하", "김택연", "타카다", "박치국", "김정우", "이병헌"];

  function ipToNum(s) {
    s = String(s || "").trim(); if (!s) return 0;
    if (s === "1/3") return 1 / 3; if (s === "2/3") return 2 / 3;
    var m = s.match(/^(\d+)\s*(1\/3|2\/3)?$/);
    if (!m) return 0;
    var v = +m[1]; if (m[2] === "1/3") v += 1 / 3; else if (m[2] === "2/3") v += 2 / 3;
    return v;
  }
  function numToIp(v) {
    if (!v) return "0";
    var w = Math.floor(v + 1e-6), fr = v - w;
    if (fr > 0.6) return (w + 1) + ""; else if (fr > 0.3) return w + " 2/3"; else if (fr > 0.05) return w + " 1/3"; else return "" + w;
  }
  function cellEm(val, highlight) {
    var v = (val == null ? "" : String(val));
    if (v === "" || v === "0" || v === "0.00") return highlight ? '<td class="em-zero">' + esc(v || "0") + '</td>' : '<td>' + esc(v) + '</td>';
    return highlight ? '<td class="em-' + highlight + '">' + esc(v) + '</td>' : '<td>' + esc(v) + '</td>';
  }

  var POS_GROUPS = ["투수", "포수", "내야수", "외야수"];
  function posGroupOf(p) {
    if (p.posGroup) return p.posGroup;
    if (p.group === "투수") return "투수";
    if (p.pos === "포수") return "포수";
    if (p.pos === "내야수") return "내야수";
    if (p.pos === "외야수") return "외야수";
    return p.group === "타자" ? "내야수" : "투수";
  }
  function playersByPos() {
    if (state.playerPos === "all") return PLAYERS.slice();
    return PLAYERS.filter(function (p) { return posGroupOf(p) === state.playerPos; });
  }
  function renderPlayerPosChips() {
    var box = $("#playerPosChips"); if (!box) return;
    var all = ["all"].concat(POS_GROUPS);
    box.innerHTML = all.map(function (g) {
      var n = g === "all" ? PLAYERS.length : PLAYERS.filter(function (p) { return posGroupOf(p) === g; }).length;
      var active = state.playerPos === g;
      return '<button type="button" class="chip' + (active ? " is-active" : "") + '" data-pos="' + g + '" aria-pressed="' + (active ? "true" : "false") + '">' + (g === "all" ? "전체" : esc(g)) + '<span class="cnt">' + n + '</span></button>';
    }).join("");
  }

  function renderPlayerSelect() {
    var sel = $("#playerSelect"); if (!sel) return;
    var out = "";
    var base = playersByPos();
    POS_GROUPS.forEach(function (grp) {
      var list = base.filter(function (p) { return posGroupOf(p) === grp; });
      if (!list.length) return;
      out += '<optgroup label="' + grp + ' (' + list.length + '명)">' + list.map(function (p) {
        return '<option value="' + esc(p.name) + '">' + esc(p.name) + ' (' + esc(grp) + (p.backNo && p.backNo !== "—" ? " · No." + esc(p.backNo) : "") + ')</option>';
      }).join("") + '</optgroup>';
    });
    sel.innerHTML = out;
    if (!state.playerName || !base.some(function (p) { return p.name === state.playerName; })) {
      state.playerName = base.length ? base[0].name : (PLAYERS[0] && PLAYERS[0].name);
    }
    sel.value = state.playerName;
  }

  // ── v3: 선수 개인 캘린더 · 전 경기 출장 일지 ────────────────────
  function playerAppearances(name) {
    var isPit = PLAYER_BY_NAME[name] && PLAYER_BY_NAME[name].group === "투수";
    var map = {};
    GAMES.forEach(function (g) {
      if (!g.box || g.cancelled) return;
      if (isPit) {
        g.box.pitchers.forEach(function (p) { if (p.name === name) map[g.iso] = { game: g, pit: p }; });
      } else {
        g.box.batters.forEach(function (b) { if (b.name === name) map[g.iso] = { game: g, bat: b }; });
      }
    });
    return map;
  }
  function appearanceSummary(ap) {
    if (!ap) return "";
    var g = ap.game;
    if (ap.pit) {
      var p = ap.pit;
      return p.role + " · " + p.ip + "이닝 " + p.h + "피안타 " + p.r + "실점(" + p.er + "자책) " + p.bb + "사사구 " + p.so + "K" + (p.np && p.np !== "—" ? " · " + p.np + "구" : "") + (p.dec && p.dec !== "—" ? " · " + p.dec : "");
    }
    var b = ap.bat;
    var orderTxt = (!b.order || b.order === "—") ? ("" + b.pos + " · 대타/교체") : (b.order + "번 타자 · " + b.pos);
    return orderTxt + " · " + b.ab + "타수 " + b.h + "안타 " + b.hr + "홈런 " + b.rbi + "타점 " + b.r + "득점 " + b.bb + "볼넷 " + b.so + "삼진";
  }
  function renderPlayerCalendar(p) {
    var grid = $("#playerCalGrid"); if (!grid) return;
    var m = state.playerCalMonth;
    var apps = playerAppearances(p.name);
    var isPit = p.group === "투수";
    var $title = $("#pcTitle"); if ($title) $title.textContent = "2026년 " + m + "월";
    var $cnt = $("#pcCount");
    var monthApps = Object.keys(apps).filter(function (iso) { return +iso.slice(5, 7) === m; });
    if ($cnt) $cnt.textContent = p.name + " · " + m + "월 출전 " + monthApps.length + "일 (2026 시즌 총 " + Object.keys(apps).length + "경기)";
    var first = new Date(2026, m - 1, 1), days = new Date(2026, m, 0).getDate(), offset = first.getDay();
    var html = "";
    for (var i = 0; i < offset; i++) html += '<div class="pcal-cell empty" aria-hidden="true"></div>';
    for (var d = 1; d <= days; d++) {
      var iso = "2026-" + pad2(m) + "-" + pad2(d);
      var ap = apps[iso];
      var cls = "pcal-cell" + (ap ? (isPit ? " has-app is-pit" : " has-app is-bat") : "") + (state.playerCalSel === iso ? " is-sel" : "");
      html += '<div class="' + cls + '" data-piso="' + iso + '"' + (ap ? ' role="button" tabindex="0" aria-label="' + esc(mmddOfIso(iso) + " " + ap.game.opp + "전 출전 상세") + '"' : '') + '>' +
        '<span class="pcal-d">' + d + '</span>' + (ap ? '<span class="pcal-dot"></span>' : '') + '</div>';
    }
    var total = offset + days, trail = (7 - (total % 7)) % 7;
    for (var t = 0; t < trail; t++) html += '<div class="pcal-cell empty" aria-hidden="true"></div>';
    grid.innerHTML = html;
    renderPlayerCalDay(p, apps);
  }
  function mmddOfIso(iso) { return iso.slice(5, 7) + "." + iso.slice(8, 10); }
  function renderPlayerCalDay(p, apps) {
    var box = $("#playerCalDay"); if (!box) return;
    apps = apps || playerAppearances(p.name);
    var iso = state.playerCalSel;
    if (!iso) {
      box.innerHTML = '<p class="pcal-hint">위 달력에서 ' + esc(p.name) + ' 선수가 출전한 날짜(색 점)를 누르면 그날 활약 요약과 경기 열기 버튼이 나타나요.</p>';
      return;
    }
    var ap = apps[iso];
    if (!ap) { box.innerHTML = '<p class="pcal-hint">' + esc(isoDateLabel(iso)) + ' · ' + esc(p.name) + ' 출전 기록 없음</p>'; return; }
    var g = ap.game, rc = resClass(g.result);
    var score = g.cancelled ? "우천취소" : (g.dsScore + ":" + g.oppScore + " " + g.result);
    box.innerHTML = '<div class="pcal-day-card">' +
      '<div class="pcd-top"><b>' + esc(mmddOfIso(iso)) + ' (' + esc(g.day) + ')</b> <span>' + (g.ha === "홈" ? "홈 vs " : "원정 @ ") + esc(g.oppFull) + '</span> <span class="pcd-score r-' + rc + '">' + esc(score) + '</span> <span class="pcd-venue">' + esc(g.venue) + '</span></div>' +
      '<div class="pcd-line">' + esc(appearanceSummary(ap)) + '</div>' +
      '<div class="pcd-sub">' + esc(g.headline) + '</div>' +
      '<button type="button" class="btn btn-primary pcd-open" data-open-game="' + esc(g.id) + '">그날 경기 모달 열기 →</button>' +
      '</div>';
  }
  function playerGamesLogHTML(p) {
    var apps = playerAppearances(p.name);
    var isos = Object.keys(apps).sort();
    if (!isos.length) return '<p class="split-note">2026 1군 정규시즌 출장 기록이 없습니다(공식 홈페이지 등록 선수 · 2군/퓨처스 기록은 미수록).</p>';
    if (p.group === "투수") {
      var rows = isos.map(function (iso) {
        var ap = apps[iso], g = ap.game, q = ap.pit, rc = resClass(g.result);
        return '<tr class="log-row" data-open-game="' + esc(g.id) + '" tabindex="0"><td>' + esc(mmddOfIso(iso)) + ' (' + esc(g.day) + ')</td><td>' + (g.ha === "홈" ? "홈 " : "@ ") + esc(g.opp) + '</td><td>' + esc(g.venue.replace("잠실야구장", "잠실")) + '</td><td><span class="res-badge ' + rc + '">' + esc(g.result) + '</span> ' + esc(g.cancelled ? "" : g.dsScore + ":" + g.oppScore) + '</td>' +
          '<td>' + esc(q.role) + '</td><td>' + esc(q.dec && q.dec !== "—" ? q.dec : "—") + '</td><td>' + esc(q.ip) + '</td><td>' + esc(q.h) + '</td><td>' + esc(q.r) + '</td><td>' + esc(q.so) + '</td><td>' + esc(q.np) + '</td></tr>';
      }).join("");
      return '<table class="stat-table games-log"><thead><tr><th>일자</th><th>상대</th><th>구장</th><th>결과</th><th>역할</th><th>결과</th><th>이닝</th><th>피안타</th><th>실점</th><th>삼진</th><th>투구수</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }
    var rowsB = isos.map(function (iso) {
      var ap = apps[iso], g = ap.game, b = ap.bat, rc = resClass(g.result);
      var isSub = !b.order || b.order === "—";
      return '<tr class="log-row' + (isSub ? " is-sub" : "") + '" data-open-game="' + esc(g.id) + '" tabindex="0"><td>' + esc(mmddOfIso(iso)) + ' (' + esc(g.day) + ')</td><td>' + (g.ha === "홈" ? "홈 " : "@ ") + esc(g.opp) + '</td><td>' + esc(g.venue.replace("잠실야구장", "잠실")) + '</td><td><span class="res-badge ' + rc + '">' + esc(g.result) + '</span> ' + esc(g.cancelled ? "" : g.dsScore + ":" + g.oppScore) + '</td>' +
        '<td>' + esc(isSub ? "—" : b.order) + '</td><td>' + esc(b.pos || "—") + (isSub ? " · 대타/교체" : "") + '</td><td>' + esc(b.ab) + '</td><td>' + esc(b.h) + '</td><td>' + esc(b.hr) + '</td><td>' + esc(b.rbi) + '</td><td>' + esc(b.r) + '</td><td>' + esc(b.bb) + '</td><td>' + esc(b.so) + '</td></tr>';
    }).join("");
    return '<table class="stat-table games-log"><thead><tr><th>일자</th><th>상대</th><th>구장</th><th>결과</th><th>타순</th><th>포지션</th><th>타수</th><th>안타</th><th>홈런</th><th>타점</th><th>득점</th><th>볼넷</th><th>삼진</th></tr></thead><tbody>' + rowsB + '</tbody></table>';
  }

  function recent5HTML(p) {
    var rows = (p.recent5 || []).slice().reverse(); // 최신순
    var tt = p.recent5Totals || {};
    if (!rows.length) return '<p class="split-note">최근 경기 기록이 없습니다.</p>';
    if (p.group === "투수") {
      var ipSum = 0, hSum = 0;
      var body = rows.map(function (r) {
        ipSum += ipToNum(r.ip); hSum += (+r.h || 0);
        return '<tr><td class="sticky-l1">' + esc(r.date) + '</td><td class="sticky-l2">' + (r.ha === "홈" ? "" : "@ ") + esc(r.opp) + '</td>' +
          '<td>' + esc(r.np == null ? "—" : r.np) + '</td><td>' + esc(r.era) + '</td>' +
          '<td class="' + (r.w ? "em-win" : "em-zero") + '">' + (r.w ? 1 : 0) + '</td>' +
          '<td class="' + (r.sv ? "em-win" : "em-zero") + '">' + (r.sv ? 1 : 0) + '</td>' +
          '<td class="' + (r.hld ? "em-win" : "em-zero") + '">' + (r.hld ? 1 : 0) + '</td>' +
          '<td class="' + (r.l ? "em-win" : "em-zero") + '">' + (r.l ? 1 : 0) + '</td>' +
          '<td>' + esc(r.so) + '</td><td>' + esc(r.ip) + '</td><td>' + esc(r.h) + '</td></tr>';
      }).join("");
      var total = '<tr class="total-row"><td class="sticky-l1">합계</td><td class="sticky-l2">' + rows.length + '경기</td>' +
        '<td>' + esc(tt.np == null ? "—" : tt.np) + '</td><td>' + esc(tt.era || "—") + '</td>' +
        '<td>' + (tt.w || 0) + '</td><td>' + (tt.sv || 0) + '</td><td>' + (tt.hld || 0) + '</td><td>' + (tt.l || 0) + '</td>' +
        '<td>' + (tt.so || 0) + '</td><td>' + esc(numToIp(ipSum)) + '</td><td>' + hSum + '</td></tr>';
      return '<table class="stat-table"><thead><tr><th class="sticky-l1">일자</th><th class="sticky-l2">상대팀</th><th>투구수</th><th>ERA</th><th>승</th><th>세이브</th><th>홀드</th><th>패</th><th>삼진</th><th>이닝</th><th>피안타</th></tr></thead><tbody>' + body + total + '</tbody></table>' +
        '<p class="split-note">일자·상대·ERA·이닝·삼진·승패는 KBO 공식 최근 10경기 표, 투구수·승/세이브/홀드/패는 해당 경기 박스스코어(kbo-dashboard, KBO 기록 기반)에서 확인했습니다. ERA는 해당 경기 기록입니다.</p>';
    }
    var bodyB = rows.map(function (r) {
      return '<tr><td class="sticky-l1">' + esc(r.date) + '</td><td class="sticky-l2">' + (r.ha === "홈" ? "" : "@ ") + esc(r.opp) + '</td>' +
        '<td>' + esc(r.ab) + '</td><td>' + esc(r.h) + '</td>' +
        '<td class="' + (+r.hr > 0 ? "em-hit" : "em-zero") + '">' + esc(r.hr) + '</td>' +
        '<td>' + esc(r.rbi) + '</td><td>' + esc(r.r) + '</td><td>' + esc(r.bb) + '</td><td>' + esc(r.so) + '</td></tr>';
    }).join("");
    var totalB = '<tr class="total-row"><td class="sticky-l1">합계</td><td class="sticky-l2">' + rows.length + '경기</td>' +
      '<td>' + (tt.ab || 0) + '</td><td>' + (tt.h || 0) + '</td><td>' + (tt.hr || 0) + '</td><td>' + (tt.rbi || 0) + '</td><td>' + (tt.r || 0) + '</td><td>' + (tt.bb || 0) + '</td><td>' + (tt.so || 0) + '</td></tr>';
    return '<table class="stat-table"><thead><tr><th class="sticky-l1">일자</th><th class="sticky-l2">상대팀</th><th>타수</th><th>안타</th><th>홈런</th><th>타점</th><th>득점</th><th>볼넷</th><th>삼진</th></tr></thead><tbody>' + bodyB + totalB + '</tbody></table>' +
      '<p class="split-note">KBO 공식 기록실의 최근 10경기 표에서 마지막 5경기를 그대로 옮겼습니다. 상대팀 앞 "@"는 원정 경기입니다.</p>';
  }

  function splitsHTML(p) {
    var sp = p.splits || {};
    var monthly = sp.monthly || [], half = sp.half || [], ha = sp.homeAway || [];
    var isPit = p.group === "투수";
    var html = "";
    if (isPit) {
      html += '<table class="stat-table"><thead><tr><th class="sticky-l1">기간</th><th>경기</th><th>ERA</th><th>승</th><th>패</th><th>세이브</th><th>홀드</th><th>이닝</th><th>피안타</th><th>삼진</th><th>볼넷</th></tr></thead><tbody>';
      var pr = function (r) {
        return '<tr><td class="sticky-l1">' + esc(r["구분"]) + '</td><td>' + esc(r.G) + '</td><td>' + esc(r.ERA) + '</td><td>' + esc(r.W) + '</td><td>' + esc(r.L) + '</td><td>' + esc(r.SV) + '</td><td>' + esc(r.HLD) + '</td><td>' + esc(r.IP) + '</td><td>' + esc(r.H) + '</td><td>' + esc(r.SO) + '</td><td>' + esc(r.BB) + '</td></tr>';
      };
      html += '<tr class="group-row"><td colspan="11">월별</td></tr>' + monthly.map(pr).join("");
      if (half.length) html += '<tr class="group-row"><td colspan="11">전반기 · 후반기</td></tr>' + half.map(pr).join("");
      if (ha.length) html += '<tr class="group-row"><td colspan="11">홈 · 원정</td></tr>' + ha.map(pr).join("");
      html += '</tbody></table>';
    } else {
      html += '<table class="stat-table"><thead><tr><th class="sticky-l1">기간</th><th>경기</th><th>타율</th><th>타석</th><th>타수</th><th>안타</th><th>2루타</th><th>홈런</th><th>타점</th><th>득점</th><th>볼넷</th><th>삼진</th><th>도루</th></tr></thead><tbody>';
      var br = function (r) {
        return '<tr><td class="sticky-l1">' + esc(r["구분"]) + '</td><td>' + esc(r.G) + '</td><td>' + esc(r.AVG) + '</td><td>' + esc(r.PA) + '</td><td>' + esc(r.AB) + '</td><td>' + esc(r.H) + '</td><td>' + esc(r["2B"]) + '</td><td>' + esc(r.HR) + '</td><td>' + esc(r.RBI) + '</td><td>' + esc(r.R) + '</td><td>' + esc(r.BB) + '</td><td>' + esc(r.SO) + '</td><td>' + esc(r.SB) + '</td></tr>';
      };
      html += '<tr class="group-row"><td colspan="13">월별</td></tr>' + monthly.map(br).join("");
      if (half.length) html += '<tr class="group-row"><td colspan="13">전반기 · 후반기</td></tr>' + half.map(br).join("");
      if (ha.length) html += '<tr class="group-row"><td colspan="13">홈 · 원정</td></tr>' + ha.map(br).join("");
      html += '</tbody></table>';
    }
    html += '<p class="split-note">KBO 공식 기록실 경기별기록(상대·구장·월·요일·전후반기) 중 월별·전반기/후반기·홈/원정 표를 그대로 옮겼습니다. ‘9월이상’은 KBO 표기(9~10월 합산)입니다.</p>';
    return html;
  }

  function careerHTML(p) {
    var c = p.career; if (!c || !c.rows || !c.rows.length) return "";
    var rows = c.rows;
    var tong = rows.filter(function (r) { return r["연도"] === "통산"; })[0];
    var yrs = rows.filter(function (r) { return r["연도"] !== "통산" && /^\d{4}$/.test(r["연도"] || ""); });
    if (p.group === "투수") {
      var h = '<table class="stat-table"><thead><tr><th class="sticky-l1">연도</th><th>ERA</th><th>경기</th><th>승</th><th>패</th><th>세이브</th><th>홀드</th><th>이닝</th><th>탈삼진</th></tr></thead><tbody>';
      var r1 = function (r, cls) { return '<tr' + (cls || '') + '><td class="sticky-l1">' + esc(r["연도"]) + '</td><td>' + esc(r.ERA) + '</td><td>' + esc(r.G) + '</td><td>' + esc(r.W) + '</td><td>' + esc(r.L) + '</td><td>' + esc(r.SV) + '</td><td>' + esc(r.HLD) + '</td><td>' + esc(r.IP) + '</td><td>' + esc(r.SO) + '</td></tr>'; };
      h += yrs.map(function (r) { return r1(r); }).join("") + (tong ? r1(tong, ' class="total-row"') : "") + '</tbody></table>';
      return h;
    }
    var headers = ["연도", "타율", "경기", "타석", "타수", "안타", "홈런", "타점", "득점", "볼넷", "삼진"];
    var hb = '<table class="stat-table"><thead><tr><th class="sticky-l1">연도</th><th>타율</th><th>경기</th><th>타석</th><th>타수</th><th>안타</th><th>홈런</th><th>타점</th><th>득점</th><th>볼넷</th><th>삼진</th></tr></thead><tbody>';
    var r2 = function (r, cls) { return '<tr' + (cls || '') + '><td class="sticky-l1">' + esc(r["연도"]) + '</td><td>' + esc(r.AVG) + '</td><td>' + esc(r.G) + '</td><td>' + esc(r.PA) + '</td><td>' + esc(r.AB) + '</td><td>' + esc(r.H) + '</td><td>' + esc(r.HR) + '</td><td>' + esc(r.RBI) + '</td><td>' + esc(r.R) + '</td><td>' + esc(r.BB) + '</td><td>' + esc(r.SO) + '</td></tr>'; };
    hb += yrs.map(function (r) { return r2(r); }).join("") + (tong ? r2(tong, ' class="total-row"') : "") + '</tbody></table>';
    return hb;
  }

  function boxRecent5HTML(p) {
    var rows = (p.recent5 || []).slice();
    if (!rows.length) return '<p class="split-note">최근 5경기 기록이 없습니다.</p>';
    if (p.group === "투수") {
      var body = rows.map(function (r) {
        return '<tr><td class="sticky-l1">' + esc(r.date) + '</td><td class="sticky-l2">' + (r.ha === "홈" ? "" : "@ ") + esc(r.opp) + '</td><td>' + esc(r.ip) + '</td><td>' + esc(r.h) + '</td><td>' + esc(r.r) + '</td><td>' + esc(r.er) + '</td><td>' + esc(r.bb) + '</td><td>' + esc(r.so) + '</td><td>' + esc(r.np == null ? "—" : r.np) + '</td><td>' + esc(r.dec) + '</td></tr>';
      }).join("");
      var tt = p.recent5Totals || {};
      return '<table class="stat-table"><thead><tr><th class="sticky-l1">일자</th><th class="sticky-l2">상대</th><th>이닝</th><th>피안타</th><th>실점</th><th>자책</th><th>볼넷</th><th>삼진</th><th>투구수</th><th>결과</th></tr></thead><tbody>' + body +
        '<tr class="total-row"><td class="sticky-l1">합계</td><td class="sticky-l2">' + (tt.g || rows.length) + '경기</td><td>' + esc(tt.ip || "0") + '</td><td>' + (tt.h || 0) + '</td><td>—</td><td>' + (tt.er || 0) + '</td><td>—</td><td>' + (tt.so || 0) + '</td><td>—</td><td>—</td></tr></tbody></table>' +
        '<p class="split-note">144경기 박스스코어에서 마지막 5경기 출전을 가져왔습니다. 상대 앞 "@"는 원정 경기입니다.</p>';
    }
    var bodyB = rows.map(function (r) {
      return '<tr><td class="sticky-l1">' + esc(r.date) + '</td><td class="sticky-l2">' + (r.ha === "홈" ? "" : "@ ") + esc(r.opp) + '</td><td>' + esc(r.order) + '</td><td>' + esc(r.pos) + '</td><td>' + esc(r.ab) + '</td><td>' + esc(r.h) + '</td><td class="' + (+r.hr > 0 ? "em-hit" : "em-zero") + '">' + esc(r.hr) + '</td><td>' + esc(r.rbi) + '</td><td>' + esc(r.r) + '</td><td>' + esc(r.bb) + '</td><td>' + esc(r.so) + '</td></tr>';
    }).join("");
    var tt2 = p.recent5Totals || {};
    return '<table class="stat-table"><thead><tr><th class="sticky-l1">일자</th><th class="sticky-l2">상대</th><th>타순</th><th>포지션</th><th>타수</th><th>안타</th><th>홈런</th><th>타점</th><th>득점</th><th>볼넷</th><th>삼진</th></tr></thead><tbody>' + bodyB +
      '<tr class="total-row"><td class="sticky-l1">합계</td><td class="sticky-l2">' + (tt2.g || rows.length) + '경기</td><td>—</td><td>—</td><td>' + (tt2.ab || 0) + '</td><td>' + (tt2.h || 0) + '</td><td>' + (tt2.hr || 0) + '</td><td>' + (tt2.rbi || 0) + '</td><td>' + (tt2.r || 0) + '</td><td>' + (tt2.bb || 0) + '</td><td>' + (tt2.so || 0) + '</td></tr></tbody></table>' +
      '<p class="split-note">144경기 박스스코어에서 마지막 5경기 출전을 가져왔습니다. 상대 앞 "@"는 원정 경기입니다.</p>';
  }
  function boxSplitsHTML(p) {
    var sp = p.splits || {}, monthly = sp.monthly || [], ha = sp.homeAway || [];
    if (!monthly.length) return '<p class="split-note">기간별 기록이 없습니다.</p>';
    var html;
    if (p.group === "투수") {
      html = '<table class="stat-table"><thead><tr><th class="sticky-l1">기간</th><th>경기</th><th>ERA</th><th>승</th><th>패</th><th>세이브</th><th>홀드</th><th>이닝</th><th>피안타</th><th>삼진</th><th>볼넷</th></tr></thead><tbody>';
      var pr = function (r) { return '<tr><td class="sticky-l1">' + esc(r["구분"]) + '</td><td>' + esc(r.G) + '</td><td>' + esc(r.ERA) + '</td><td>' + esc(r.W) + '</td><td>' + esc(r.L) + '</td><td>' + esc(r.SV) + '</td><td>' + esc(r.HLD) + '</td><td>' + esc(r.IP) + '</td><td>' + esc(r.H) + '</td><td>' + esc(r.SO) + '</td><td>' + esc(r.BB) + '</td></tr>'; };
      html += '<tr class="group-row"><td colspan="11">월별</td></tr>' + monthly.map(pr).join("") + '<tr class="group-row"><td colspan="11">홈 · 원정</td></tr>' + ha.map(pr).join("") + '</tbody></table>';
    } else {
      html = '<table class="stat-table"><thead><tr><th class="sticky-l1">기간</th><th>경기</th><th>타율</th><th>타수</th><th>안타</th><th>홈런</th><th>타점</th><th>득점</th><th>볼넷</th><th>삼진</th></tr></thead><tbody>';
      var br = function (r) { return '<tr><td class="sticky-l1">' + esc(r["구분"]) + '</td><td>' + esc(r.G) + '</td><td>' + esc(r.AVG) + '</td><td>' + esc(r.AB) + '</td><td>' + esc(r.H) + '</td><td>' + esc(r.HR) + '</td><td>' + esc(r.RBI) + '</td><td>' + esc(r.R) + '</td><td>' + esc(r.BB) + '</td><td>' + esc(r.SO) + '</td></tr>'; };
      html += '<tr class="group-row"><td colspan="10">월별</td></tr>' + monthly.map(br).join("") + '<tr class="group-row"><td colspan="10">홈 · 원정</td></tr>' + ha.map(br).join("") + '</tbody></table>';
    }
    html += '<p class="split-note">144경기 박스스코어를 월별·홈/원정으로 직접 합산했습니다.</p>';
    return html;
  }

  function renderPlayerSection(name) {
    if (!PLAYERS.length) return;
    if (!PLAYER_BY_NAME[name]) name = PLAYERS[0].name;
    state.playerName = name;
    var p = PLAYER_BY_NAME[name];
    var sel = $("#playerSelect"); if (sel) sel.value = name;
    var prof = p.profile || {};
    var pg = posGroupOf(p);
    if (state._playerCalFor !== name) {
      state._playerCalFor = name; state.playerCalSel = null; state.playerDetailOpen = false;
      var apps0 = playerAppearances(name); var lastIso = Object.keys(apps0).sort().pop();
      state.playerCalMonth = lastIso ? +lastIso.slice(5, 7) : 9;
    }
    var srcBadge = p.dataSource === "KBO 공식 기록실" ? '<span class="pm-src official">KBO 공식 기록</span>' : (p.inBox === false ? '<span class="pm-src boxsrc">2026 1군 출장 없음 · 공식 명단</span>' : '<span class="pm-src boxsrc">144경기 박스스코어 집계</span>');
    $("#playerMeta").innerHTML = '<span class="pm-name">' + esc(p.name) + '</span>' +
      '<span class="pm-no">No.' + esc(p.backNo) + '</span>' +
      '<span class="pm-pos">' + esc(pg + (p.pos && p.pos !== pg ? " · " + p.pos : "")) + '</span>' +
      '<span>' + esc(p.team || "두산 베어스") + '</span>' +
      (p.batsThrows ? '<span>· ' + esc(p.batsThrows) + '</span>' : '') +
      (prof["생년월일"] ? '<span>· ' + esc(prof["생년월일"]) + '</span>' : '') +
      (prof["신장/체중"] ? '<span>· ' + esc(prof["신장/체중"]) + '</span>' : '') + srcBadge;
    $("#playerSeasonLabel").textContent = "2026시즌 기록";
    $("#playerKpi").innerHTML = (p.kpi || []).map(function (k) {
      return '<div class="kpi-item"><div class="kpi-k">' + esc(k.k) + '</div><div class="kpi-v">' + esc(k.v) + '</div>' + (k.note ? '<div class="kpi-note">' + esc(k.note) + '</div>' : '') + '</div>';
    }).join("");
    var dt = $("#playerDetail"); if (dt) dt.hidden = !state.playerDetailOpen;
    var tb = $("#playerDetailToggle");
    if (tb) { tb.textContent = state.playerDetailOpen ? "자세히 보기 닫기 ▴" : "자세히 보기 ▾"; tb.setAttribute("aria-expanded", state.playerDetailOpen ? "true" : "false"); }
    var isCore = p.dataSource === "KBO 공식 기록실";
    $("#recent5Wrap").innerHTML = isCore ? recent5HTML(p) : boxRecent5HTML(p);
    $("#splitsWrap").innerHTML = isCore ? splitsHTML(p) : boxSplitsHTML(p);
    var vso = playerVsOppHTML(p.name);
    var vsoEl = $("#playerVsOpp"); if (vsoEl) vsoEl.innerHTML = vso.html;
    var vsoLb = $("#playerVsOppLabel"); if (vsoLb) vsoLb.textContent = vso.label;
    renderPlayerExtras(p);
    $("#playerMore").innerHTML = (p.more || []).filter(function (m) { return m.v != null && m.v !== ""; }).map(function (m) {
      return '<div class="more-item"><span class="m-k">' + esc(m.k) + '</span><span class="m-v">' + esc(m.v) + '</span></div>';
    }).join("");
    $("#careerWrap").innerHTML = isCore ? careerHTML(p) : '<p class="split-note">2026 1군 기록이 없는 선수라 통산 기록이 없습니다(KBO 공식 기록실 선수 페이지 2026 성적 ‘기록이 없습니다’). 선수 등록 이력은 위 📋 2026 1군 등록/말소 이력을 참고하세요.</p>';
    var warNote = p.war && p.war.value != null
      ? 'WAR ' + p.war.value.toFixed(2) + ' — ' + p.war.source
      : 'WAR — (공식 집계 미확인)';
    $("#playerFootnote").innerHTML = isCore
      ? '<b>출처</b> · KBO 공식 기록실 선수 페이지(' + esc(p.source.label) + ') 기본·경기별·통산 기록, 최근 5경기 투구수·승/세이브/홀드는 kbo-dashboard 박스스코어(KBO 기록 기반) 대조 · 사구(HBP)는 KBO 경기별기록 월별 HBP 합계, 선발(GS)은 144경기 박스스코어 ‘선발’ 표기 집계 · 수비·퓨처스·엔트리는 KBO 공식 수비 기록·퓨처스리그·선수 등록 현황 · 수집일 2026-12-20 · ' + esc(warNote) + '.'
      : '<b>출처</b> · ' + esc(p.source.label) + (p.source.url ? ' (<a href="' + esc(p.source.url) + '" target="_blank" rel="noopener noreferrer">공식 홈페이지 →</a>)' : '') + ' · 2026-12-20 기준. 이 선수는 KBO 공식 기록실 2026 1군 성적이 ‘기록이 없습니다’로 확인되어 공식 명단 정보와 퓨처스 기록만 표시합니다.';
    $("#playersBadge").textContent = "전체 선수단 " + PLAYERS.length + "명 · 출전 " + PLAYERS.filter(function (x) { return x.inBox !== false; }).length + "명";
    var $logCnt = $("#playerLogCount"); if ($logCnt) $logCnt.textContent = p.name + " · 2026 정규시즌 출장 " + Object.keys(playerAppearances(p.name)).length + "경기";
    $("#playerGamesLog").innerHTML = playerGamesLogHTML(p);
    renderPlayerCalendar(p);
  }

  // v4: 선수별 × 상대팀별 전적 (144경기 박스스코어 자동 합산 · 추가 수집 0)
  var VSO_OPPS = ["LG", "한화", "SSG", "삼성", "NC", "KT", "롯데", "KIA", "키움"];
  function playerVsOppHTML(name) {
    var bat = {}, pit = {};
    GAMES.forEach(function (g) {
      if (!g.box || g.cancelled) return;
      g.box.batters.forEach(function (b) {
        if (b.name !== name) return;
        var o = bat[g.opp] || (bat[g.opp] = { g: 0, ab: 0, h: 0, hr: 0, rbi: 0, r: 0, bb: 0, so: 0 });
        o.g++; o.ab += toInt(b.ab); o.h += toInt(b.h); o.hr += toInt(b.hr); o.rbi += toInt(b.rbi); o.r += toInt(b.r); o.bb += toInt(b.bb); o.so += toInt(b.so);
      });
      g.box.pitchers.forEach(function (p) {
        if (p.name !== name) return;
        var o = pit[g.opp] || (pit[g.opp] = { g: 0, outs: 0, h: 0, r: 0, er: 0, bb: 0, so: 0, w: 0, l: 0, sv: 0 });
        o.g++; o.outs += ipToOutsJS(p.ip); o.h += toInt(p.h); o.r += toInt(p.r); o.er += toInt(p.er); o.bb += toInt(p.bb); o.so += toInt(p.so);
        if (p.dec === "승") o.w++; else if (p.dec === "패") o.l++; else if (p.dec === "세") o.sv++;
      });
    });
    var hasBat = Object.keys(bat).length > 0, hasPit = Object.keys(pit).length > 0;
    if (!hasBat && !hasPit) return { html: '<p class="split-note">이 선수는 2026 정규시즌 1군 박스스코어 출장 기록이 없어 상대팀별 전적을 집계할 수 없어요.</p>', label: "출장 기록 없음" };
    var parts = [], labels = [];
    function avgStr(h, ab) { return ab ? (h / ab).toFixed(3).replace(/^0/, "") : "-"; }
    if (hasBat) {
      var tbw = 0, tbd = 0, tbab = 0, tbh = 0, tbhr = 0, tbrbi = 0, tbr = 0, tbbb = 0, tbso = 0, tbg = 0;
      var rows = VSO_OPPS.filter(function (o) { return bat[o]; }).map(function (opp) {
        var o = bat[opp]; tbg += o.g; tbab += o.ab; tbh += o.h; tbhr += o.hr; tbrbi += o.rbi; tbr += o.r; tbbb += o.bb; tbso += o.so;
        return '<tr><td class="vso-opp">vs ' + esc(opp) + '</td><td>' + o.g + '</td><td>' + o.ab + '</td><td>' + o.h + '</td><td>' + o.hr + '</td><td>' + o.rbi + '</td><td>' + o.r + '</td><td>' + o.bb + '</td><td>' + o.so + '</td><td>' + avgStr(o.h, o.ab) + '</td></tr>';
      }).join("");
      parts.push('<table class="stat-table player-vs-opp"><thead><tr><th class="sticky-l1">상대</th><th>경기</th><th>타수</th><th>안타</th><th>홈런</th><th>타점</th><th>득점</th><th>볼넷</th><th>삼진</th><th>타율</th></tr></thead><tbody>' + rows +
        '<tr class="total-row"><td class="sticky-l1">합계</td><td>' + tbg + '</td><td>' + tbab + '</td><td>' + tbh + '</td><td>' + tbhr + '</td><td>' + tbrbi + '</td><td>' + tbr + '</td><td>' + tbbb + '</td><td>' + tbso + '</td><td>' + avgStr(tbh, tbab) + '</td></tr></tbody></table>');
      labels.push("타자");
    }
    if (hasPit) {
      var pg = 0, pouts = 0, ph = 0, pr = 0, per = 0, pbb = 0, pso = 0, pw = 0, pl = 0, psv = 0;
      var prows = VSO_OPPS.filter(function (o) { return pit[o]; }).map(function (opp) {
        var o = pit[opp]; pg += o.g; pouts += o.outs; ph += o.h; pr += o.r; per += o.er; pbb += o.bb; pso += o.so; pw += o.w; pl += o.l; psv += o.sv;
        var era = o.outs ? (o.er * 27 / o.outs).toFixed(2) : "-";
        var whip = o.outs ? ((o.h + o.bb) * 3 / o.outs).toFixed(2) : "-";
        return '<tr><td class="vso-opp">vs ' + esc(opp) + '</td><td>' + o.g + '</td><td>' + outsToIpJS(o.outs).replace("이닝", "") + '</td><td>' + o.h + '</td><td>' + o.r + '</td><td>' + o.er + '</td><td>' + o.bb + '</td><td>' + o.so + '</td><td>' + era + '</td><td>' + whip + '</td><td>' + o.w + '-' + o.l + '-' + o.sv + '</td></tr>';
      }).join("");
      var tEra = pouts ? (per * 27 / pouts).toFixed(2) : "-";
      var tWhip = pouts ? ((ph + pbb) * 3 / pouts).toFixed(2) : "-";
      parts.push('<div class="player-block-head" style="margin-top:12px"><h3 style="font-size:15px">투수 상대팀별</h3></div><table class="stat-table player-vs-opp"><thead><tr><th class="sticky-l1">상대</th><th>경기</th><th>이닝</th><th>피안타</th><th>실점</th><th>자책</th><th>볼넷</th><th>탈삼진</th><th>ERA</th><th>WHIP</th><th>승-패-세</th></tr></thead><tbody>' + prows +
        '<tr class="total-row"><td class="sticky-l1">합계</td><td>' + pg + '</td><td>' + outsToIpJS(pouts).replace("이닝", "") + '</td><td>' + ph + '</td><td>' + pr + '</td><td>' + per + '</td><td>' + pbb + '</td><td>' + pso + '</td><td>' + tEra + '</td><td>' + tWhip + '</td><td>' + pw + '-' + pl + '-' + psv + '</td></tr></tbody></table>');
      labels.push("투수");
    }
    return { html: parts.join("") + '<p class="vso-note">2026 정규시즌 144경기 박스스코어를 상대 구단별로 자동 합산했습니다(추가 수집 0). ERA = 자책×9÷이닝, WHIP = (피안타+볼넷)÷이닝 · 박스 점표기 이닝은 KBO 방식(0.1=⅓, 0.2=⅔)입니다.</p>', label: labels.join("·") + " · 9개 구단 상대 전적" };
  }

  // ======================================================================
  // v4.1: 선수 상세 확장 — BvP · 수비 기록 · 퓨처스(2군) · 1군 등록/말소 이력
  // ======================================================================
  function defenseHTML(p) {
    var d = p.defense;
    if (!d || !d.rows || !d.rows.length) return '<p class="split-note">2026 1군 수비 기록이 없습니다(KBO 공식 수비 기록 미수록 · 1군 출전 기록 없음).</p>';
    var hasC = d.rows.some(function (r) { return r.pos === "포수"; });
    var head = '<th class="sticky-l1">포지션</th><th>경기</th><th>선발</th><th>수비이닝</th><th>실책</th><th>자살</th><th>보살</th><th>병살</th><th>수비율</th>' +
      (hasC ? '<th>포일</th><th>도루허용</th><th>도루저지</th><th>저지율</th>' : '');
    var rows = d.rows.map(function (r) {
      return '<tr><td class="sticky-l1">' + esc(r.pos) + '</td><td>' + esc(r.g) + '</td><td>' + esc(r.gs) + '</td><td>' + esc(r.ip) + '</td><td>' + esc(r.e) + '</td><td>' + esc(r.po) + '</td><td>' + esc(r.a) + '</td><td>' + esc(r.dp) + '</td><td>' + esc(r.fpt) + '</td>' +
        (hasC ? '<td>' + (r.pos === "포수" ? esc(r.pb) : "—") + '</td><td>' + (r.pos === "포수" ? esc(r.sb) : "—") + '</td><td>' + (r.pos === "포수" ? esc(r.cs) : "—") + '</td><td>' + (r.pos === "포수" ? esc(r.csPct) : "—") + '</td>' : '') + '</tr>';
    }).join("");
    var t = d.totals || {};
    var totalRow = '<tr class="total-row"><td class="sticky-l1">합계</td><td>—</td><td>—</td><td>' + esc(t.ip || "—") + '</td><td>' + esc(t.e || "0") + '</td><td>' + esc(t.po || "0") + '</td><td>' + esc(t.a || "0") + '</td><td>' + esc(t.dp || "0") + '</td><td>' + esc(t.fpt || "-") + '</td>' +
      (hasC ? '<td>' + esc(t.pb || "0") + '</td><td>' + esc(t.sb || "0") + '</td><td>' + esc(t.cs || "0") + '</td><td>' + esc(t.csPct || "-") + '</td>' : '') + '</tr>';
    return '<table class="stat-table"><thead><tr>' + head + '</tr></thead><tbody>' + rows + totalRow + '</tbody></table>' +
      '<p class="split-note">출처: KBO 공식 기록실 수비 기록(Record/Player/Defense/Basic.aspx · 두산 필터) · 포지션별 경기·선발·수비이닝·실책(E)·자살(PO)·보살(A)·병살(DP)·수비율(FPCT), 포수는 포일(PB)·도루 허용(SB)·도루 저지(CS)·저지율입니다. 수비 경기 수는 포지션별로 각각 집계되어 합계가 실제 출장 경기 수보다 많을 수 있습니다(합계 행은 — 표기).</p>';
  }
  function futuresHTML(p) {
    var f = p.futures;
    if (!f || !f.stats) return '<p class="split-note">2026 KBO 퓨처스리그 기록이 확인되지 않습니다(퓨처스리그 출전 기록 없음 · KBO 공식 기록실 퓨처스 선수 기록 조회 기준).</p>';
    var s = f.stats;
    if (f.type === "hitter") {
      return '<table class="stat-table"><thead><tr><th class="sticky-l1">구분</th><th>경기</th><th>타석</th><th>타수</th><th>득점</th><th>안타</th><th>2루타</th><th>3루타</th><th>홈런</th><th>타점</th><th>도루</th><th>볼넷</th><th>사구</th><th>삼진</th><th>타율</th><th>출루율</th><th>장타율</th></tr></thead><tbody>' +
        '<tr><td class="sticky-l1">퓨처스</td><td>' + esc(s.G) + '</td><td>' + esc(s.PA) + '</td><td>' + esc(s.AB) + '</td><td>' + esc(s.R) + '</td><td>' + esc(s.H) + '</td><td>' + esc(s["2B"]) + '</td><td>' + esc(s["3B"]) + '</td><td>' + esc(s.HR) + '</td><td>' + esc(s.RBI) + '</td><td>' + esc(s.SB) + '</td><td>' + esc(s.BB) + '</td><td>' + esc(s.HBP) + '</td><td>' + esc(s.SO) + '</td><td>' + esc(s.AVG) + '</td><td>' + esc(s.OBP) + '</td><td>' + esc(s.SLG) + '</td></tr></tbody></table>' +
        '<p class="split-note">출처: KBO 공식 기록실 퓨처스리그 선수 기록(2026 시즌 · 팀=두산, Futures/Player/Hitter.aspx).</p>';
    }
    return '<table class="stat-table"><thead><tr><th class="sticky-l1">구분</th><th>경기</th><th>ERA</th><th>승</th><th>패</th><th>세</th><th>홀</th><th>승률</th><th>이닝</th><th>피안타</th><th>피홈런</th><th>볼넷</th><th>사구</th><th>탈삼진</th><th>실점</th><th>자책</th></tr></thead><tbody>' +
      '<tr><td class="sticky-l1">퓨처스</td><td>' + esc(s.G) + '</td><td>' + esc(s.ERA) + '</td><td>' + esc(s.W) + '</td><td>' + esc(s.L) + '</td><td>' + esc(s.SV) + '</td><td>' + esc(s.HLD) + '</td><td>' + esc(s.WPCT) + '</td><td>' + esc(s.IP) + '</td><td>' + esc(s.H) + '</td><td>' + esc(s.HR) + '</td><td>' + esc(s.BB) + '</td><td>' + esc(s.HBP) + '</td><td>' + esc(s.SO) + '</td><td>' + esc(s.R) + '</td><td>' + esc(s.ER) + '</td></tr></tbody></table>' +
      '<p class="split-note">출처: KBO 공식 기록실 퓨처스리그 선수 기록(2026 시즌 · 팀=두산, Futures/Player/Pitcher.aspx).</p>';
  }
  function playerBvpHTML(p) {
    var B = BVP_DOC;
    if (!B || !B.playerVsPitcher) return '<p class="split-note">맞대결(BvP) 데이터를 불러오는 중이에요…</p>';
    if (p.group !== "투수") {
      var batts = B.playerVsPitcher.batters || [];
      if (batts.indexOf(p.name) === -1) return { html: '<p class="split-note">BvP(상대 투수 맞대결)는 KBO 공식 기록실 ‘투수 VS 타자’ 공개 조회로 핵심 타자 ' + batts.length + '명만 수집했습니다. ' + esc(p.name) + ' 선수는 조사 대상 밖이에요 — 위 🆚 상대팀별 전적을 참고해 주세요.</p>', label: "핵심 타자만 수집" };
      var rows = B.playerVsPitcher.rows.filter(function (r) { return r.batter === p.name; });
      var h = rows.map(function (r) {
        return '<tr><td class="sticky-l1">' + esc(r.pitcher) + '</td><td>' + esc(r.pitTeam) + '</td><td>' + r.pa + '</td><td>' + r.ab + '</td><td>' + r.h + '</td><td>' + r.b2 + '</td><td>' + r.b3 + '</td><td class="' + (+r.hr > 0 ? 'em-hit' : '') + '">' + r.hr + '</td><td>' + r.rbi + '</td><td>' + r.bb + '</td><td>' + r.hbp + '</td><td>' + r.so + '</td><td>' + esc(r.avg) + '</td><td>' + esc(r.obp) + '</td><td>' + esc(r.slg) + '</td><td>' + esc(r.ops) + '</td></tr>';
      }).join("");
      return { html: '<table class="stat-table"><thead><tr><th class="sticky-l1">상대 투수</th><th>소속</th><th>타석</th><th>타수</th><th>안타</th><th>2루타</th><th>3루타</th><th>홈런</th><th>타점</th><th>볼넷</th><th>사구</th><th>삼진</th><th>타율</th><th>출루율</th><th>장타율</th><th>OPS</th></tr></thead><tbody>' + h + '</tbody></table>' +
        '<p class="split-note">출처: KBO 공식 기록실 ‘투수 VS 타자’(Record/Etc/HitVsPit.aspx) 2026년 최종 · ' + esc(p.name) + ' 선수가 2026 시즌 두산전 10이닝 이상 상대 투수 ' + (B.playerVsPitcher.pitchersCount || "") + '명과 실제로 맞대결한 기록만 싣습니다(전체 조합 전수 수집 아님).</p>', label: "우리 타자 vs 상대 투수 · " + rows.length + "명의 투수" };
    }
    var pits = B.playerVsBatter.pitchers || [];
    if (pits.indexOf(p.name) === -1) return { html: '<p class="split-note">BvP(상대 타자 맞대결)는 KBO 공식 기록실 ‘투수 VS 타자’ 공개 조회로 핵심 투수 ' + pits.length + '명만 수집했습니다. ' + esc(p.name) + ' 선수는 조사 대상 밖이에요 — 위 🆚 상대팀별 전적을 참고해 주세요.</p>', label: "핵심 투수만 수집" };
    var rows2 = B.playerVsBatter.rows.filter(function (r) { return r.pitcher === p.name; });
    var h2 = rows2.map(function (r) {
      return '<tr><td class="sticky-l1">' + esc(r.batter) + '</td><td>' + esc(r.hitTeam) + '</td><td>' + r.pa + '</td><td>' + r.ab + '</td><td>' + r.h + '</td><td>' + r.b2 + '</td><td>' + r.b3 + '</td><td class="' + (+r.hr > 0 ? 'em-hit' : '') + '">' + r.hr + '</td><td>' + r.rbi + '</td><td>' + r.bb + '</td><td>' + r.hbp + '</td><td>' + r.so + '</td><td>' + esc(r.avg) + '</td><td>' + esc(r.obp) + '</td><td>' + esc(r.slg) + '</td><td>' + esc(r.ops) + '</td></tr>';
    }).join("");
    return { html: '<table class="stat-table"><thead><tr><th class="sticky-l1">상대 타자</th><th>소속</th><th>타석</th><th>타수</th><th>안타</th><th>2루타</th><th>3루타</th><th>홈런</th><th>타점</th><th>볼넷</th><th>사구</th><th>삼진</th><th>상대 타율</th><th>출루율</th><th>장타율</th><th>OPS</th></tr></thead><tbody>' + h2 + '</tbody></table>' +
      '<p class="split-note">출처: KBO 공식 기록실 ‘투수 VS 타자’ 2026년 최종 · 상대 타자(각 팀의 두산전 타수 상위 4명) ' + (B.playerVsBatter.battersCount || "") + '명 중 ' + esc(p.name) + ' 선수와 실제로 맞대결한 기록만 싣습니다. 표의 타율·OPS는 상대 타자가 우리 투수를 상대로 기록한 성적입니다.</p>', label: "우리 투수 vs 상대 타자 · " + rows2.length + "명의 타자" };
  }
  function playerEntryHTML(p) {
    var en = p.entry || {};
    var evs = (ENTRIES_DOC && ENTRIES_DOC.byPlayer && ENTRIES_DOC.byPlayer[p.name]) || en.events || [];
    var html = "";
    if (evs.length) {
      html += '<div class="entry-tl">' + evs.map(function (e) {
        return '<span class="etl-item"><b class="etl-date">' + esc(e.date.replace(/-/g, ".")) + '</b><span class="etl-badge ' + (e.type === "in" ? "in" : "out") + '">' + (e.type === "in" ? "⬆️ 1군 등록" : "⬇️ 1군 말소") + '</span></span>';
      }).join('<i class="etl-arrow" aria-hidden="true">→</i>') + '</div>';
    } else {
      html += '<p class="split-note">2026 시즌 중 KBO 일자별 1군 등록·말소 변동이 없습니다' + (en.daysIn ? ' (시즌 엔트리 등록 일수 ' + en.daysIn + '일)' : '') + '.</p>';
    }
    if (en.daysIn || en.daysOut) {
      var il = (en["in"] || []).filter(function (x) { return x.note; });
      html += '<p class="split-note">KBO 공식 선수 페이지 기준 — 2026 엔트리 등록 일수 <b>' + (en.daysIn || 0) + '일</b> · 말소 일수 <b>' + (en.daysOut || 0) + '일</b>' +
        (il.length ? ' · ' + il.map(function (x) { return esc(x.note) + ' ' + esc(x.start.replace(/-/g, ".")) + '~' + esc(x.end.replace(/-/g, ".")) + (x.days ? " (" + esc(x.days) + "일)" : ""); }).join(", ") : '') + '</p>';
    }
    html += '<p class="split-note">일자별 등록·말소는 KBO 공식 홈페이지 ‘선수 등록 현황(일자별 등·말소 현황)’ 두산 탭을 2026-03-28~10-12 매일 조회한 기록입니다.</p>';
    return html;
  }
  function renderPlayerExtras(p) {
    var bvp = playerBvpHTML(p);
    var bvpEl = $("#playerBvp"); if (bvpEl) bvpEl.innerHTML = bvp.html;
    var bvpLb = $("#playerBvpLabel"); if (bvpLb) bvpLb.textContent = bvp.label || "";
    var dEl = $("#playerDefense"); if (dEl) dEl.innerHTML = defenseHTML(p);
    var dLb = $("#playerDefenseLabel"); if (dLb) dLb.textContent = p.defense ? "KBO 공식 수비 기록 · 포지션별" : "수비 기록 없음";
    var fEl = $("#playerFutures"); if (fEl) fEl.innerHTML = futuresHTML(p);
    var fLb = $("#playerFuturesLabel"); if (fLb) fLb.textContent = p.futures ? "KBO 퓨처스리그 공식 기록" : "퓨처스 기록 미확인";
    var eEl = $("#playerEntry"); if (eEl) eEl.innerHTML = playerEntryHTML(p);
    var eLb = $("#playerEntryLabel"); if (eLb) eLb.textContent = "KBO 공식 일자별 등록·말소";
  }

  function setPlayerDetailOpen(open) {
    state.playerDetailOpen = !!open;
    var dt = $("#playerDetail"); if (dt) dt.hidden = !state.playerDetailOpen;
    var tb = $("#playerDetailToggle");
    if (tb) {
      tb.textContent = state.playerDetailOpen ? "자세히 보기 닫기 ▴" : "자세히 보기 ▾";
      tb.setAttribute("aria-expanded", state.playerDetailOpen ? "true" : "false");
    }
  }
  function focusPlayer(name) {
    if (!PLAYER_BY_NAME[name]) return;
    // v5: 전역 검색·분석 탭에서 선수 카드를 누르면 #players 탭으로 전환하고 해당 선수 상세를 자동으로 연다.
    if (state.activeTab !== "players") activateTab("players", { scroll: false });
    state.playerPos = "all"; renderPlayerPosChips(); renderPlayerSelect();
    renderPlayerSection(name);
    setPlayerDetailOpen(true);
    var shell = $("#playerShell");
    if (shell) {
      scrollToEl(shell, 10);
      shell.classList.remove("flash"); void shell.offsetWidth; shell.classList.add("flash");
    }
    toast(name + " 선수 2026 시즌 기록으로 이동했어요");
  }

  function bindPlayerSection() {
    if (!PLAYERS.length) return;
    renderPlayerPosChips(); renderPlayerSelect();
    renderPlayerSection(state.playerName || PLAYERS[0].name);
    $("#playerSelect").addEventListener("change", function () { state.playerName = this.value; renderPlayerSection(this.value); });
    $("#playerYear").addEventListener("change", function () { toast("2027 시즌 기록은 시즌 시작 후 업데이트됩니다"); this.value = "2026"; });
    var chips = $("#playerPosChips");
    if (chips) chips.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-pos]"); if (!b) return;
      state.playerPos = b.dataset.pos; renderPlayerPosChips(); renderPlayerSelect();
      var list = playersByPos();
      if (list.length && !list.some(function (p) { return p.name === state.playerName; })) { state.playerName = list[0].name; }
      renderPlayerSection(state.playerName);
    });
    var tb = $("#playerDetailToggle");
    if (tb) tb.addEventListener("click", function () {
      state.playerDetailOpen = !state.playerDetailOpen;
      var p = PLAYER_BY_NAME[state.playerName];
      if (!p) return;
      var dt = $("#playerDetail"); if (dt) dt.hidden = !state.playerDetailOpen;
      tb.textContent = state.playerDetailOpen ? "자세히 보기 닫기 ▴" : "자세히 보기 ▾";
      tb.setAttribute("aria-expanded", state.playerDetailOpen ? "true" : "false");
    });
    var pcPrev = $("#pcPrev"), pcNext = $("#pcNext");
    if (pcPrev) pcPrev.addEventListener("click", function () { if (state.playerCalMonth > 1) { state.playerCalMonth--; state.playerCalSel = null; renderPlayerCalendar(PLAYER_BY_NAME[state.playerName]); } });
    if (pcNext) pcNext.addEventListener("click", function () { if (state.playerCalMonth < 12) { state.playerCalMonth++; state.playerCalSel = null; renderPlayerCalendar(PLAYER_BY_NAME[state.playerName]); } });
    var pcGrid = $("#playerCalGrid");
    if (pcGrid) pcGrid.addEventListener("click", function (e) {
      var c = e.target.closest(".pcal-cell[data-piso]"); if (!c) return;
      var iso = c.dataset.piso; var p = PLAYER_BY_NAME[state.playerName]; if (!p) return;
      var apps = playerAppearances(p.name);
      if (!apps[iso]) { state.playerCalSel = null; renderPlayerCalendar(p); return; }
      state.playerCalSel = iso; renderPlayerCalendar(p);
    });
    var shellEl = $("#playerShell");
    if (shellEl) shellEl.addEventListener("click", function (e) {
      var b = e.target.closest("[data-open-game]"); if (!b) return;
      openGame(b.dataset.openGame);
    });
    if (shellEl) shellEl.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var b = e.target.closest("tr[data-open-game]"); if (!b) return;
      e.preventDefault(); openGame(b.dataset.openGame);
    });
    var ps = $("#playerSearchInput");
    if (ps) ps.addEventListener("input", function () {
      var q = this.value.trim(); var box = $("#playerQuickAnswer");
      if (!box) return;
      if (!q) { box.innerHTML = ""; return; }
      var qa = oneLineAnswer(q);
      box.innerHTML = qa ? quickAnswerCard(qa, q) : "";
      var m = matchPlayers(q);
      if (m.length) {
        state.playerPos = "all"; renderPlayerPosChips(); renderPlayerSelect();
        state.playerName = m[0].name; renderPlayerSection(m[0].name);
      }
    });
    var pq = $("#playerQuickAnswer");
    if (pq) pq.addEventListener("click", function (e) {
      var b = e.target.closest("[data-player]"); if (b) focusPlayer(b.dataset.player);
    });
  }

  // ======================================================================
  // v4: 기록 분석 — 상대 전적(9개 구단) · 월별 흐름 · 요일/구장 징크스 · 시리즈 스코어
  //   2026 정규시즌 144경기(캘린더·수록 경기) 자동 집계 · 추가 수집 0 · 제미나이 0회
  // ======================================================================
  var H2H_OPPS = ["LG", "한화", "SSG", "삼성", "NC", "KT", "롯데", "KIA", "키움"];
  var DOW_NAMES = ["일", "월", "화", "수", "목", "금", "토"];

  function playedCal() {
    return (DATA.calendar || []).filter(function (c) { return c && c.result && c.result !== "취소"; });
  }
  function fmtWinPct(w, l) { var d = w + l; return d ? (w / d).toFixed(3).replace(/^0/, "") : "-"; }
  function fmtPctPct(w, l) { var d = w + l; return d ? (w / d * 100).toFixed(1) + "%" : "-"; }

  function renderH2H() {
    var wrap = $("#h2hTableWrap"); if (!wrap) return;
    var cal = playedCal();
    var rows = H2H_OPPS.map(function (opp) {
      var gs = cal.filter(function (c) { return c.opp === opp; });
      var w = 0, d = 0, l = 0, hw = 0, hd = 0, hl = 0, aw = 0, ad = 0, al = 0, ds = 0, os = 0;
      gs.forEach(function (c) {
        if (c.result === "승") w++; else if (c.result === "무") d++; else if (c.result === "패") l++;
        if (c.ha === "홈") { if (c.result === "승") hw++; else if (c.result === "무") hd++; else hl++; }
        else { if (c.result === "승") aw++; else if (c.result === "무") ad++; else al++; }
        ds += (+c.ds || 0); os += (+c.oppScore || 0);
      });
      return { opp: opp, n: gs.length, w: w, d: d, l: l, hw: hw, hd: hd, hl: hl, aw: aw, ad: ad, al: al, avgDs: gs.length ? ds / gs.length : 0, avgOs: gs.length ? os / gs.length : 0 };
    });
    var tw = 0, td = 0, tl = 0;
    rows.forEach(function (r) { tw += r.w; td += r.d; tl += r.l; });
    var html = '<table class="h2h-table"><thead><tr><th style="text-align:left">상대 구단</th><th>승</th><th>패</th><th>무</th><th>승률</th><th>홈</th><th>원정</th><th>평균 득점</th><th>평균 실점</th></tr></thead><tbody>' +
      rows.map(function (r) {
        var active = state.oppFilter === r.opp;
        return '<tr data-opp="' + esc(r.opp) + '" class="' + (active ? "is-active" : "") + '" tabindex="0" role="button" aria-pressed="' + (active ? "true" : "false") + '" aria-label="' + esc(r.opp + " 상대 전적 필터") + '">' +
          '<td class="h2h-team">' + esc(r.opp) + ' <span class="h2h-go">' + (active ? "필터 중 ✓" : "경기 보기 →") + '</span></td>' +
          '<td class="h2h-w">' + r.w + '</td><td class="h2h-l">' + r.l + '</td><td class="h2h-d">' + r.d + '</td>' +
          '<td class="h2h-pct">' + fmtWinPct(r.w, r.l) + '</td>' +
          '<td class="h2h-ha">' + r.hw + '승 ' + r.hd + '무 ' + r.hl + '패</td>' +
          '<td class="h2h-ha">' + r.aw + '승 ' + r.ad + '무 ' + r.al + '패</td>' +
          '<td class="h2h-avg ' + (r.avgDs >= r.avgOs ? "up" : "down") + '">' + r.avgDs.toFixed(1) + '</td>' +
          '<td class="h2h-avg">' + r.avgOs.toFixed(1) + '</td></tr>';
      }).join("") +
      '</tbody><tfoot><tr><td class="h2h-team">합계</td><td class="h2h-w">' + tw + '</td><td class="h2h-l">' + tl + '</td><td class="h2h-d">' + td + '</td><td class="h2h-pct">' + fmtWinPct(tw, tl) + '</td><td colspan="4" class="h2h-ha">2026 정규시즌 ' + cal.length + '경기</td></tr></tfoot></table>';
    wrap.innerHTML = html;
    var foot = $("#h2hFoot");
    if (foot) foot.innerHTML = '승률 = 승 ÷ (승+패), 무승부 제외 · 평균 득·실점은 경기당(소수 1자리) · 팀 이름을 누르면 그 상대 경기만 ‘수록 경기’에 필터돼요.' +
      (state.oppFilter ? '<button type="button" class="h2h-reset" id="h2hReset">' + esc(state.oppFilter) + ' 상대 필터 해제 ✕</button>' : '');
  }

  function monthStats() {
    var cal = playedCal(), out = [];
    for (var m = 1; m <= 12; m++) {
      var gs = cal.filter(function (c) { return +c.month === m; });
      if (!gs.length) continue;
      var w = 0, d = 0, l = 0;
      gs.forEach(function (c) { if (c.result === "승") w++; else if (c.result === "무") d++; else l++; });
      out.push({ m: m, w: w, d: d, l: l, n: gs.length, pct: (w + l) ? w / (w + l) : 0 });
    }
    return out;
  }

  function renderMonthChart() {
    var box = $("#monthChart"); if (!box) return;
    var ms = monthStats();
    if (!ms.length) { box.innerHTML = '<p class="box-empty">표시할 월별 기록이 없어요.</p>'; return; }
    var W = 640, H = 236, L = 30, R = 42, T = 16, PH = 150;
    var step = (W - L - R) / ms.length;
    var maxN = Math.max.apply(null, ms.map(function (x) { return x.n; })) || 1;
    var bw = Math.min(34, step * 0.55);
    var y0 = T + PH;
    var svg = '<svg class="mc-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="월별 승패 막대와 승률 추이 차트">';
    var y50 = y0 - 0.5 * PH;
    svg += '<line x1="' + L + '" y1="' + y0 + '" x2="' + (W - R) + '" y2="' + y0 + '" stroke="#c9d0e3" stroke-width="1"/>';
    svg += '<line x1="' + L + '" y1="' + y50.toFixed(1) + '" x2="' + (W - R) + '" y2="' + y50.toFixed(1) + '" stroke="#d9deea" stroke-dasharray="4 4" stroke-width="1"/>';
    svg += '<text x="' + (W - R + 4) + '" y="' + (y50 + 4).toFixed(1) + '" font-size="10" fill="#8a91a8">.500</text>';
    var pts = [];
    ms.forEach(function (x, i) {
      var cx = L + step * i + step / 2;
      var bx = cx - bw / 2;
      var hW = (x.w / maxN) * PH, hD = (x.d / maxN) * PH, hL = (x.l / maxN) * PH;
      var yy = y0;
      svg += '<rect x="' + bx.toFixed(1) + '" y="' + (yy - hW).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + hW.toFixed(1) + '" rx="2" fill="#ed1c24"><title>' + x.m + '월 ' + x.w + '승</title></rect>';
      yy -= hW;
      if (hD > 0.5) svg += '<rect x="' + bx.toFixed(1) + '" y="' + (yy - hD).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + hD.toFixed(1) + '" fill="#aab1c6"><title>' + x.m + '월 ' + x.d + '무</title></rect>';
      yy -= hD;
      svg += '<rect x="' + bx.toFixed(1) + '" y="' + (yy - hL).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + hL.toFixed(1) + '" rx="2" fill="#1c1e4a"><title>' + x.m + '월 ' + x.l + '패</title></rect>';
      svg += '<text x="' + cx.toFixed(1) + '" y="' + (y0 + 18) + '" text-anchor="middle" font-size="11" font-weight="800" fill="#5d647b">' + x.m + '월</text>';
      pts.push([cx, y0 - x.pct * PH, x.pct]);
    });
    svg += '<polyline fill="none" stroke="#f2b705" stroke-width="2.5" stroke-linejoin="round" points="' + pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(" ") + '"/>';
    pts.forEach(function (p) {
      svg += '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3.5" fill="#fff" stroke="#f2b705" stroke-width="2"/>';
      svg += '<text x="' + p[0].toFixed(1) + '" y="' + (p[1] - 8).toFixed(1) + '" text-anchor="middle" font-size="10" font-weight="800" fill="#9a7400">' + p[2].toFixed(3).replace(/^0/, "") + '</text>';
    });
    svg += '</svg>';
    var maxW = 0, maxL = 0, curW = 0, curL = 0, cal = playedCal();
    cal.forEach(function (c) {
      if (c.result === "승") { curW++; curL = 0; } else if (c.result === "패") { curL++; curW = 0; } else { curW = 0; curL = 0; }
      maxW = Math.max(maxW, curW); maxL = Math.max(maxL, curL);
    });
    box.innerHTML = svg +
      '<div class="mc-legend"><span><i style="background:#ed1c24"></i>승</span><span><i style="background:#aab1c6"></i>무</span><span><i style="background:#1c1e4a"></i>패</span><span><i style="background:#f2b705"></i>승률(노란 선)</span></div>' +
      '<div class="mc-months">' + ms.map(function (x) { return '<div class="mc-month"><span><b>' + x.m + '월</b> ' + x.w + '승 ' + x.d + '무 ' + x.l + '패</span><span class="mc-pct">' + fmtWinPct(x.w, x.l) + '</span></div>'; }).join("") + '</div>' +
      '<div class="mc-streak">🔥 시즌 최장 연승 <span class="chip">' + maxW + '연승</span> · 🌧️ 최장 연패 <span class="chip">' + maxL + '연패</span> <span style="color:var(--muted-2);font-weight:600">(무승부는 연승·연패를 끊지 않음)</span></div>';
  }

  function venueKeyOf(v) {
    if (!v) return "기타";
    if (v.indexOf("잠실") === 0) return "잠실";
    var keys = ["사직", "수원", "대구", "광주", "대전", "인천", "창원", "고척"];
    for (var i = 0; i < keys.length; i++) if (v.indexOf(keys[i]) !== -1) return keys[i];
    return v;
  }
  function jinxCardHTML(name, gs, note) {
    if (!gs || !gs.length) return '<div class="jinx-card is-none"><div class="jx-top"><span class="jx-name">' + esc(name) + '</span><span class="jx-pct">-</span></div><div class="jx-rec">경기 없음</div></div>';
    var w = 0, d = 0, l = 0;
    gs.forEach(function (c) { if (c.result === "승") w++; else if (c.result === "무") d++; else l++; });
    var n = w + d + l;
    var wp = Math.round(w / n * 100), dp = Math.round(d / n * 100), lp = Math.max(0, 100 - wp - dp);
    return '<div class="jinx-card"><div class="jx-top"><span class="jx-name">' + esc(name) + '</span><span class="jx-pct">' + fmtWinPct(w, l) + '</span></div>' +
      '<div class="jx-rec">' + n + '경기 ' + w + '승 ' + d + '무 ' + l + '패</div>' +
      '<div class="jx-bar"><i class="jb-w" style="width:' + wp + '%"></i><i class="jb-d" style="width:' + dp + '%"></i><i class="jb-l" style="width:' + lp + '%"></i></div>' +
      (note ? '<div class="jx-note">' + esc(note) + '</div>' : '') + '</div>';
  }
  function renderJinx() {
    var cal = playedCal();
    var dowBox = $("#dowJinx"), vBox = $("#venueJinx");
    if (dowBox) {
      var order = [2, 3, 4, 5, 6, 0];
      if (cal.some(function (c) { return isoDow(c.iso) === 1; })) order.push(1);
      dowBox.innerHTML = order.map(function (dw) {
        var gs = cal.filter(function (c) { return isoDow(c.iso) === dw; });
        var hgm = gs.filter(function (c) { return c.ha === "홈"; }).length;
        var hw = gs.filter(function (c) { return c.ha === "홈" && c.result === "승"; }).length;
        var aw = gs.filter(function (c) { return c.ha === "원정" && c.result === "승"; }).length;
        return jinxCardHTML(DOW_NAMES[dw] + "요일", gs, hgm ? "홈 " + hw + "승 / 원정 " + aw + "승" : "");
      }).join("");
    }
    if (vBox) {
      var order2 = ["잠실", "사직", "수원", "대구", "광주", "대전", "인천", "창원", "고척"];
      vBox.innerHTML = order2.map(function (vk) {
        var gs = cal.filter(function (c) { return venueKeyOf(c.venue) === vk; });
        var names = [];
        gs.forEach(function (c) { if (names.indexOf(c.venue) === -1) names.push(c.venue); });
        return jinxCardHTML(vk, gs, names.join(" · "));
      }).join("");
    }
  }

  function renderSeries() {
    var box = $("#seriesList"); if (!box) return;
    var map = {}, order = [];
    GAMES.forEach(function (g) {
      if (g.cancelled || !g.seriesSummary) return;
      if (!map[g.seriesSummary]) { map[g.seriesSummary] = []; order.push(g.seriesSummary); }
      map[g.seriesSummary].push(g);
    });
    box.innerHTML = order.map(function (key) {
      var gs = map[key].slice().sort(function (a, b) { return a.iso < b.iso ? -1 : 1; });
      var w = 0, d = 0, l = 0;
      gs.forEach(function (g) { if (g.result === "승") w++; else if (g.result === "무") d++; else if (g.result === "패") l++; });
      var n = w + d + l;
      var badge = "draw", badgeTxt = "무", label = w + "승 " + d + "무 " + l + "패";
      if (n <= 1) { badge = "single"; badgeTxt = "단일"; label = n === 1 ? (w ? "1승" : l ? "1패" : "1무") : "경기 없음"; }
      else if (w === n && n >= 3) { badge = "win"; badgeTxt = "스윕"; label = w + "승 " + l + "패 스윕"; }
      else if (w > l) { badge = "win"; badgeTxt = "위닝"; label = w + "승 " + d + "무 " + l + "패 위닝"; }
      else if (l > w) { badge = "loss"; badgeTxt = "루징"; label = w + "승 " + d + "무 " + l + "패 루징"; }
      else { badge = "draw"; badgeTxt = "무"; label = w + "승 " + d + "무 " + l + "패 무승부"; }
      var g0 = gs[0], g1 = gs[gs.length - 1];
      var dates = g0.mmdd + (gs.length > 1 ? "~" + g1.mmdd : "");
      return '<details class="series-item"><summary><span class="sr-date">' + esc(dates) + '</span><span class="sr-opp">vs ' + esc(g0.opp) + '</span><span class="sr-rec">' + esc(label) + '</span><span class="sr-badge ' + badge + '">' + esc(badgeTxt) + '</span></summary>' +
        '<div class="series-games">' + gs.map(function (g) {
          return '<button type="button" class="series-game" data-open-game="' + esc(g.id) + '"><span class="sg-date">' + esc(g.mmdd) + ' (' + esc(g.day) + ')</span><span>' + (g.ha === "홈" ? "홈 vs " : "원정 @ ") + esc(g.opp) + '</span><span class="sg-score">' + esc(g.result === "취소" ? "우천취소" : g.dsScore + ":" + g.oppScore) + '</span><span class="sg-res ' + resClass(g.result) + '">' + esc(g.result) + '</span></button>';
        }).join("") + '</div></details>';
    }).join("");
  }

  // ======================================================================
  // v4.1: 2026 팀 승률 종합 요약 카드 (144경기 games.json 실시간 검산)
  // ======================================================================
  function tsBucket(list) {
    var w = 0, d = 0, l = 0;
    list.forEach(function (g) { if (g.result === "승") w++; else if (g.result === "패") l++; else if (g.result === "무") d++; });
    var denom = w + l;
    return { n: list.length, w: w, d: d, l: l, pct: denom ? w / denom : null };
  }
  function firstScorerOf(g) {
    if (!g.line || !g.line.teams) return null;
    var ds = g.line.teams["두산"], op = g.line.teams[g.opp];
    if (!ds || !op) return null;
    var a = ds.runs || [], b = op.runs || [];
    var len = Math.max(a.length, b.length);
    for (var i = 0; i < len; i++) {
      var x = parseInt(a[i], 10) || 0, y = parseInt(b[i], 10) || 0;
      if (x > 0 || y > 0) return x > 0 ? "ds" : "opp";
    }
    return null;
  }
  function isExtraGame(g) {
    return !!(g.line && g.line.innings && g.line.innings.length > 9);
  }
  function teamSummaryData() {
    var played = GAMES.filter(function (g) { return !g.cancelled && g.result && g.result !== "취소"; });
    var firstDs = [], firstOpp = [], noFirstRun = 0;
    played.forEach(function (g) {
      var fs = firstScorerOf(g);
      if (fs === "ds") firstDs.push(g); else if (fs === "opp") firstOpp.push(g); else noFirstRun++;
    });
    var oneRun = played.filter(function (g) { return Math.abs((+g.dsScore || 0) - (+g.oppScore || 0)) === 1; });
    var extra = played.filter(isExtraGame);
    var wd = played.filter(function (g) { return ["화", "수", "목", "금"].indexOf(g.day) !== -1; });
    var we = played.filter(function (g) { return ["토", "일"].indexOf(g.day) !== -1; });
    return {
      played: played, n: played.length,
      all: tsBucket(played),
      home: tsBucket(played.filter(function (g) { return g.ha === "홈"; })),
      away: tsBucket(played.filter(function (g) { return g.ha !== "홈"; })),
      first: tsBucket(firstDs), firstOpp: tsBucket(firstOpp), noFirstRun: noFirstRun,
      oneRun: tsBucket(oneRun), extra: tsBucket(extra), weekday: tsBucket(wd), weekend: tsBucket(we),
      monday: played.filter(function (g) { return g.day === "월"; }).length
    };
  }
  function pctTxt(p) { return p == null ? "-" : p.toFixed(3).replace(/^0/, ""); }
  function tsCardHTML(label, sub, b, note) {
    if (!b || !b.n) return '<div class="ts-item is-none"><div class="ts-label">' + esc(label) + '</div><div class="ts-pct">-</div><div class="ts-rec">경기 없음</div></div>';
    var wp = b.w + b.l ? Math.round(b.w / (b.w + b.l) * 100) : 0;
    return '<div class="ts-item"><div class="ts-label">' + esc(label) + (sub ? '<span class="ts-sub">' + esc(sub) + '</span>' : '') + '</div>' +
      '<div class="ts-pct">' + esc(pctTxt(b.pct)) + '</div>' +
      '<div class="ts-rec">' + b.w + '승 ' + b.l + '패' + (b.d ? ' ' + b.d + '무' : '') + ' <span class="ts-n">(' + b.n + '경기)</span></div>' +
      '<div class="ts-bar"><i style="width:' + Math.max(0, Math.min(100, wp)) + '%"></i></div>' +
      (note ? '<div class="ts-note">' + esc(note) + '</div>' : '') + '</div>';
  }
  function renderTeamSummary() {
    var box = $("#teamSummaryCard"); if (!box) return;
    var d = teamSummaryData();
    if (!d.n) { box.innerHTML = '<p class="box-empty">표시할 2026 시즌 경기 기록이 없어요.</p>'; return; }
    var a = d.all;
    box.innerHTML = '<div class="ts-head">' +
      '<div class="ts-title"><span class="ts-kicker">2026 TEAM SUMMARY · 두산 베어스</span><h3>📊 2026 팀 승률 종합 요약</h3><p class="ts-desc">144경기 <code>games.json</code> 원자료를 불러올 때마다 실시간으로 다시 계산합니다(추가 수집 0 · 제미나이 0회).</p></div>' +
      '<div class="ts-overall"><span class="ts-ov-k">전체 승률</span><span class="ts-ov-pct">' + esc(pctTxt(a.pct)) + '</span><span class="ts-ov-rec">' + a.w + '승 ' + a.l + '패 ' + a.d + '무 · ' + a.n + '경기</span><span class="ts-ov-note">승률 = 승 ÷ (승+패) · KBO 공식 기준(무승부 제외)</span></div>' +
      '</div>' +
      '<div class="ts-grid">' +
        tsCardHTML("🏠 홈 승률", "잠실", d.home) +
        tsCardHTML("✈️ 원정 승률", "원정", d.away) +
        tsCardHTML("🥇 선취점 시 승률", "먼저 득점", d.first) +
        tsCardHTML("🥈 피선취점 시 승률", "상대가 먼저 득점", d.firstOpp) +
        tsCardHTML("🔥 1점차 승률", "점수차 1", d.oneRun) +
        tsCardHTML("⏱️ 연장전 승률", "10회 이상", d.extra) +
        tsCardHTML("📅 평일 승률", "화~금", d.weekday) +
        tsCardHTML("🎉 주말 승률", "토·일", d.weekend) +
      '</div>' +
      '<p class="analysis-foot">원천: <b>data/games.json</b> 2026 정규시즌 ' + d.n + '경기(취소 1경기 제외) · <b>선취점/피선취점</b>은 경기별 이닝별 스코어(line)에서 양 팀 중 먼저 득점한 팀으로 판정(무득점 무승부 ' + d.noFirstRun + '경기는 제외) · <b>연장전</b>은 이닝 표가 9회를 넘는 경기 · <b>1점차</b>는 최종 점수차 1점 · <b>평일</b>은 화~금, <b>주말</b>은 토·일 경기 기준' + (d.monday ? ' (월요일 편성 경기 ' + d.monday + '경기는 어느 구분에도 넣지 않음)' : '') + '입니다.</p>';
  }

  // ======================================================================
  // v4.1: 맞대결 2×3 매트릭스 — 우리 팀/우리 선수 × 상대 팀/상대 투수/상대 타자
  // ======================================================================
  function mxNum(v, digits) { return (v == null || isNaN(v)) ? "-" : (+v).toFixed(digits == null ? 2 : digits); }
  function mxAvg(v) { return (v == null || isNaN(v)) ? "-" : (+v).toFixed(3).replace(/^0/, ""); }
  function mxOpts(list, cur) { return list.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === cur ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join(""); }
  function renderMatchupMatrix() {
    var box = $("#matchupMatrix"); if (!box) return;
    var B = BVP_DOC;
    if (!B || !B.playerVsPitcher) { box.innerHTML = '<p class="box-empty">맞대결 데이터를 불러오는 중이에요…</p>'; return; }
    var teams = ["LG", "한화", "SSG", "삼성", "NC", "KT", "롯데", "KIA", "키움"];
    // ① 우리 팀 vs 상대 팀 (v4 h2h 요약)
    var cal = playedCal(), om = {};
    cal.forEach(function (c) { var o = om[c.opp] || (om[c.opp] = { w: 0, d: 0, l: 0 }); if (c.result === "승") o.w++; else if (c.result === "무") o.d++; else if (c.result === "패") o.l++; });
    var arr = Object.keys(om).map(function (k) { return { opp: k, w: om[k].w, d: om[k].d, l: om[k].l }; });
    var best = arr.slice().sort(function (x, y) { return y.w - x.w || x.l - y.l; })[0] || null;
    var worst = arr.slice().sort(function (x, y) { return y.l - x.l || x.w - y.w; })[0] || null;
    var teamOppCell = '<article class="mx-cell mx-c1"><div class="mx-cell-head"><span class="mx-tag t1">상대 팀</span><h4>우리 팀(두산) vs 상대 팀</h4></div>' +
      '<p class="mx-desc">9개 구단 상대 전적은 위 <b>‘우리 팀(두산) vs 상대 팀’ 표</b>에서 승·패·무·승률·평균 득실점을 확인할 수 있어요(v4 구현).</p>' +
      (best && worst ? '<div class="mx-mini"><span class="mx-chip win">최다 승 ' + esc(best.opp) + ' ' + best.w + '승</span><span class="mx-chip loss">최다 패 ' + esc(worst.opp) + ' ' + worst.l + '패</span><span class="mx-chip">총 ' + cal.length + '경기</span></div>' : '') +
      '<button type="button" class="mx-linkbtn" data-mx-scroll="h2hCard">상대 전적 표 보기 ↑</button></article>';
    // ② 우리 팀 vs 상대 투수
    var tp = B.teamVsOppPitcher.rows.filter(function (r) { return state.mxOppPitTeam === "all" || r.team === state.mxOppPitTeam; });
    var tpShow = state.mxOppPitAll ? tp : tp.slice(0, 12);
    var pitRows = tpShow.map(function (r) {
      return '<tr><td class="sticky-l1">' + esc(r.name) + '</td><td>' + esc(r.team) + '</td><td>' + r.g + '</td><td>' + esc(r.ip) + '</td><td>' + r.h + '</td><td>' + r.r + '</td><td>' + r.er + '</td><td>' + r.bb + '</td><td>' + r.so + '</td><td>' + r.hr + '</td><td>' + mxNum(r.era) + '</td><td>' + mxNum(r.whip) + '</td></tr>';
    }).join("");
    var teamPitCell = '<article class="mx-cell mx-c2"><div class="mx-cell-head"><span class="mx-tag t2">상대 투수</span><h4>우리 팀(두산) 타선 vs 상대 투수 <span class="mx-cnt">' + B.teamVsOppPitcher.count + '명</span></h4></div>' +
      '<p class="mx-desc">상대 투수가 두산을 상대로 기록한 성적(경기·이닝·피안타·실점·자책·4사구·탈삼진·피홈런·ERA·WHIP) · <b>144경기 박스스코어 자동 집계</b></p>' +
      '<div class="mx-controls"><label>팀 <select data-mx="oppPitTeam">' + mxOpts([["all", "전체"]].concat(teams.map(function (t) { return [t, t]; })), state.mxOppPitTeam) + '</select></label><span class="mx-count-n">' + tp.length + '명' + (state.mxOppPitTeam === "all" ? " (전체)" : " · " + esc(state.mxOppPitTeam)) + '</span></div>' +
      '<div class="table-wrap"><table class="stat-table mx-table"><thead><tr><th class="sticky-l1">투수</th><th>팀</th><th>경기</th><th>이닝</th><th>피안타</th><th>실점</th><th>자책</th><th>4사구</th><th>탈삼진</th><th>피홈런</th><th>ERA</th><th>WHIP</th></tr></thead><tbody>' + (pitRows || '<tr><td colspan="12">조건에 맞는 투수가 없어요</td></tr>') + '</tbody></table></div>' +
      (tp.length > 12 ? '<button type="button" class="mx-more-btn" data-mx-toggle="mxOppPitAll">' + (state.mxOppPitAll ? '접기 ▴ (상위 12명만)' : '전체 ' + tp.length + '명 펼치기 ▾') + '</button>' : '') + '</article>';
    // ③ 우리 팀 vs 상대 타자
    var tb = B.teamVsOppBatter.rows.filter(function (r) { return state.mxOppBatTeam === "all" || r.team === state.mxOppBatTeam; });
    tb = tb.slice().sort(function (a, b) { return b.ab - a.ab || b.h - a.h; });
    var tbShow = state.mxOppBatAll ? tb : tb.slice(0, 12);
    var batRows = tbShow.map(function (r) {
      return '<tr><td class="sticky-l1">' + esc(r.name) + '</td><td>' + esc(r.team) + '</td><td>' + r.g + '</td><td>' + r.ab + '</td><td>' + r.h + '</td><td>' + r.hr + '</td><td>' + r.rbi + '</td><td>' + r.r + '</td><td>' + r.bb + '</td><td>' + r.so + '</td><td>' + mxAvg(r.avg) + '</td></tr>';
    }).join("");
    var teamBatCell = '<article class="mx-cell mx-c3"><div class="mx-cell-head"><span class="mx-tag t3">상대 타자</span><h4>우리 팀(두산) 투수진 vs 상대 타자 <span class="mx-cnt">' + B.teamVsOppBatter.count + '명</span></h4></div>' +
      '<p class="mx-desc">상대 타자가 두산 투수진을 상대로 기록한 성적(경기·타수·안타·홈런·타점·득점·4사구·삼진·타율) · <b>144경기 박스스코어 자동 집계</b></p>' +
      '<div class="mx-controls"><label>팀 <select data-mx="oppBatTeam">' + mxOpts([["all", "전체"]].concat(teams.map(function (t) { return [t, t]; })), state.mxOppBatTeam) + '</select></label><span class="mx-count-n">' + tb.length + '명' + (state.mxOppBatTeam === "all" ? " (전체)" : " · " + esc(state.mxOppBatTeam)) + '</span></div>' +
      '<div class="table-wrap"><table class="stat-table mx-table"><thead><tr><th class="sticky-l1">타자</th><th>팀</th><th>경기</th><th>타수</th><th>안타</th><th>홈런</th><th>타점</th><th>득점</th><th>4사구</th><th>삼진</th><th>타율</th></tr></thead><tbody>' + (batRows || '<tr><td colspan="11">조건에 맞는 타자가 없어요</td></tr>') + '</tbody></table></div>' +
      (tb.length > 12 ? '<button type="button" class="mx-more-btn" data-mx-toggle="mxOppBatAll">' + (state.mxOppBatAll ? '접기 ▴ (상위 12명만)' : '전체 ' + tb.length + '명 펼치기 ▾') + '</button>' : '') + '</article>';
    // ④ 우리 선수 vs 상대 팀 (v4 playerVsOpp 재사용)
    var playable = PLAYERS.filter(function (p) { return p.inBox !== false; });
    if (!playable.some(function (p) { return p.name === state.mxPlayer; })) state.mxPlayer = playable.length ? playable[0].name : (PLAYERS[0] ? PLAYERS[0].name : "");
    var pvo = state.mxPlayer ? playerVsOppHTML(state.mxPlayer) : { html: "", label: "" };
    var playerOppCell = '<article class="mx-cell mx-c4"><div class="mx-cell-head"><span class="mx-tag t1">상대 팀</span><h4>우리 선수 vs 상대 팀 <span class="mx-cnt">' + playable.length + '명</span></h4></div>' +
      '<p class="mx-desc">선수를 고르면 그 선수의 <b>2026 정규시즌 상대 구단별 전적</b>을 보여줘요(144경기 박스스코어 자동 합산 · v4 구현). 선수 상세의 ‘🆚 상대팀별 전적’과 같은 표입니다.</p>' +
      '<div class="mx-controls"><label>선수 <select data-mx="mxPlayer">' + mxOpts(playable.map(function (p) { return [p.name, p.name + " (" + (p.posGroup || p.group) + ")"]; }), state.mxPlayer) + '</select></label><button type="button" class="mx-linkbtn" data-mx-player="' + esc(state.mxPlayer) + '">선수 상세로 이동 →</button></div>' +
      '<div class="stat-scroll">' + pvo.html + '</div></article>';
    // ⑤ 우리 선수 vs 상대 투수 BvP
    var batts = B.playerVsPitcher.batters || [];
    if (batts.indexOf(state.mxBatter) === -1) state.mxBatter = batts[0] || "";
    var pvpRows = B.playerVsPitcher.rows.filter(function (r) { return r.batter === state.mxBatter; });
    var pvpHtml = pvpRows.map(function (r) {
      return '<tr><td class="sticky-l1">' + esc(r.pitcher) + '</td><td>' + esc(r.pitTeam) + '</td><td>' + r.pa + '</td><td>' + r.ab + '</td><td>' + r.h + '</td><td>' + r.b2 + '</td><td>' + r.hr + '</td><td>' + r.rbi + '</td><td>' + r.bb + '</td><td>' + r.so + '</td><td class="' + (+r.hr > 0 ? 'em-hit' : '') + '">' + esc(r.avg) + '</td><td>' + esc(r.ops) + '</td></tr>';
    }).join("");
    var bvp1Cell = '<article class="mx-cell mx-c5"><div class="mx-cell-head"><span class="mx-tag t2">상대 투수</span><h4>우리 타자 vs 상대 투수 <span class="mx-cnt">BvP</span></h4></div>' +
      '<p class="mx-desc">KBO 공식 기록실 <b>‘투수 VS 타자’ 공개 조회</b>로 확인된 맞대결 전적 · 우리 타자 <b>' + batts.length + '명</b> × 두산전 10이닝 이상 상대 투수 <b>' + (B.playerVsPitcher.pitchersCount || "") + '명</b> (' + B.playerVsPitcher.withStats + '쌍에 기록 · 전체 조합 전수 수집 아님)</p>' +
      '<div class="mx-controls"><label>우리 타자 <select data-mx="mxBatter">' + mxOpts(batts.map(function (n) { return [n, n]; }), state.mxBatter) + '</select></label><span class="mx-count-n">' + pvpRows.length + '명의 투수와 맞대결 기록</span></div>' +
      '<div class="table-wrap"><table class="stat-table mx-table"><thead><tr><th class="sticky-l1">상대 투수</th><th>소속</th><th>타석</th><th>타수</th><th>안타</th><th>2루타</th><th>홈런</th><th>타점</th><th>볼넷</th><th>삼진</th><th>타율</th><th>OPS</th></tr></thead><tbody>' + (pvpHtml || '<tr><td colspan="12">이 타자는 수집된 맞대결 기록이 없어요</td></tr>') + '</tbody></table></div>' +
      '<p class="analysis-foot">출처: KBO 공식 기록실 ‘투수 VS 타자’(Record/Etc/HitVsPit.aspx) 2026년 최종 · 타율·OPS는 해당 타자의 맞대결 성적입니다.</p></article>';
    // ⑥ 우리 선수 vs 상대 타자 BvP
    var pits = B.playerVsBatter.pitchers || [];
    if (pits.indexOf(state.mxPitcher) === -1) state.mxPitcher = pits[0] || "";
    var pvbRows = B.playerVsBatter.rows.filter(function (r) { return r.pitcher === state.mxPitcher; });
    var pvbHtml = pvbRows.map(function (r) {
      return '<tr><td class="sticky-l1">' + esc(r.batter) + '</td><td>' + esc(r.hitTeam) + '</td><td>' + r.pa + '</td><td>' + r.ab + '</td><td>' + r.h + '</td><td>' + r.hr + '</td><td>' + r.rbi + '</td><td>' + r.bb + '</td><td>' + r.so + '</td><td class="' + (+r.hr > 0 ? 'em-hit' : '') + '">' + esc(r.avg) + '</td><td>' + esc(r.ops) + '</td></tr>';
    }).join("");
    var bvp2Cell = '<article class="mx-cell mx-c6"><div class="mx-cell-head"><span class="mx-tag t3">상대 타자</span><h4>우리 투수 vs 상대 타자 <span class="mx-cnt">BvP</span></h4></div>' +
      '<p class="mx-desc">KBO 공식 기록실 <b>‘투수 VS 타자’ 공개 조회</b> · 우리 투수 <b>' + pits.length + '명</b> × 상대 팀별 두산전 타수 상위 4명 <b>' + (B.playerVsBatter.battersCount || "") + '명</b> (' + B.playerVsBatter.withStats + '쌍에 기록 · 전체 조합 전수 수집 아님)</p>' +
      '<div class="mx-controls"><label>우리 투수 <select data-mx="mxPitcher">' + mxOpts(pits.map(function (n) { return [n, n]; }), state.mxPitcher) + '</select></label><span class="mx-count-n">' + pvbRows.length + '명의 타자와 맞대결 기록</span></div>' +
      '<div class="table-wrap"><table class="stat-table mx-table"><thead><tr><th class="sticky-l1">상대 타자</th><th>소속</th><th>타석</th><th>타수</th><th>안타</th><th>홈런</th><th>타점</th><th>볼넷</th><th>삼진</th><th>상대 타율</th><th>OPS</th></tr></thead><tbody>' + (pvbHtml || '<tr><td colspan="11">이 투수는 수집된 맞대결 기록이 없어요</td></tr>') + '</tbody></table></div>' +
      '<p class="analysis-foot">출처: KBO 공식 기록실 ‘투수 VS 타자’ 2026년 최종 · 표의 타율·OPS는 <b>상대 타자</b>가 우리 투수를 상대로 기록한 성적입니다.</p></article>';
    box.innerHTML =
      '<div class="mx-row"><div class="mx-rowhead"><span class="mx-row-tag our">우리 팀</span><b>두산 베어스</b><span class="mx-vs">vs</span><span class="mx-row-opp">상대</span></div><div class="mx-cells">' + teamOppCell + teamPitCell + teamBatCell + '</div></div>' +
      '<div class="mx-row"><div class="mx-rowhead"><span class="mx-row-tag player">우리 선수</span><b>2026 두산 선수</b><span class="mx-vs">vs</span><span class="mx-row-opp">상대</span></div><div class="mx-cells">' + playerOppCell + bvp1Cell + bvp2Cell + '</div></div>' +
      '<p class="analysis-foot mx-foot">수록 요약 — ① 우리 팀 vs 상대 팀: 9개 구단 상대 전적 · ② 우리 팀 vs 상대 투수: ' + B.teamVsOppPitcher.count + '명 · ③ 우리 팀 vs 상대 타자: ' + B.teamVsOppBatter.count + '명 · ④ 우리 선수 vs 상대 팀: 선수별 9개 구단 상대 전적 · ⑤ 우리 타자 vs 상대 투수(BvP): ' + B.playerVsPitcher.withStats + '쌍 · ⑥ 우리 투수 vs 상대 타자(BvP): ' + B.playerVsBatter.withStats + '쌍. BvP는 핵심 쌍만 KBO 공식 조회로 확인했고(요청 ' + (B.coverage ? B.coverage.requestedPairs : "") + '쌍 중 ' + (B.coverage ? B.coverage.emptyPairs : "") + '쌍은 2026 맞대결 기록 없음), 공개 조회로 확인되지 않은 조합은 수록하지 않았습니다.</p>';
  }
  function bindMatrixEvents() {
    var box = $("#matchupMatrix"); if (!box) return;
    box.addEventListener("change", function (e) {
      var t = e.target.closest("[data-mx]"); if (!t) return;
      var k = t.dataset.mx;
      if (k === "oppPitTeam") { state.mxOppPitTeam = t.value; state.mxOppPitAll = false; }
      else if (k === "oppBatTeam") { state.mxOppBatTeam = t.value; state.mxOppBatAll = false; }
      else if (k === "mxPlayer") { state.mxPlayer = t.value; }
      else if (k === "mxBatter") { state.mxBatter = t.value; }
      else if (k === "mxPitcher") { state.mxPitcher = t.value; }
      renderMatchupMatrix();
    });
    box.addEventListener("click", function (e) {
      var tg = e.target.closest("[data-mx-toggle]");
      if (tg) { state[tg.dataset.mxToggle] = !state[tg.dataset.mxToggle]; renderMatchupMatrix(); return; }
      var sc = e.target.closest("[data-mx-scroll]");
      if (sc) { var el = document.getElementById(sc.dataset.mxScroll); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
      var mp = e.target.closest("[data-mx-player]");
      if (mp) { focusPlayer(mp.dataset.mxPlayer); }
    });
  }

  function renderAnalysis() {
    renderTeamSummary(); renderH2H(); renderMonthChart(); renderJinx(); renderSeries(); renderMatchupMatrix();
  }
  function toggleOppFilter(opp) {
    state.oppFilter = (state.oppFilter === opp) ? null : opp;
    renderGames(); renderAnalysis();
    if (state.oppFilter) {
      // v5: 전적·분석 탭에서 상대 팀을 누르면 캘린더·경기 탭의 '수록 경기' 필터로 이동한다.
      if (state.activeTab !== "calendar") activateTab("calendar", { scroll: false });
      var sec = $("#games"); if (sec) scrollToEl(sec, 10);
      toast(state.oppFilter + " 상대 " + filteredGames().length + "경기만 표시해요");
    } else toast("상대 필터를 해제했어요");
  }
  function bindAnalysis() {
    var wrap = $("#h2hTableWrap");
    if (wrap) {
      wrap.addEventListener("click", function (e) { var tr = e.target.closest("tr[data-opp]"); if (tr) toggleOppFilter(tr.dataset.opp); });
      wrap.addEventListener("keydown", function (e) {
        if (e.key !== "Enter" && e.key !== " ") return;
        var tr = e.target.closest("tr[data-opp]"); if (!tr) return;
        e.preventDefault(); toggleOppFilter(tr.dataset.opp);
      });
    }
    var foot = $("#h2hFoot");
    if (foot) foot.addEventListener("click", function (e) { if (e.target.closest("#h2hReset")) { state.oppFilter = null; renderGames(); renderAnalysis(); } });
    var sl = $("#seriesList");
    if (sl) sl.addEventListener("click", function (e) { var b = e.target.closest("[data-open-game]"); if (b) openGame(b.dataset.openGame); });
    bindMatrixEvents();
    document.addEventListener("click", function (e) {
      var rg = e.target.closest('[data-action="random-game"]'); if (!rg) return;
      openRandomGame();
    });
  }

  // ======================================================================
  // v4: `? 태그 기준 보기` 팝업 (5대 분류 + 팬 감성 태그 7종 전체 기준)
  // ======================================================================
  function renderTagGuide() {
    var body = $("#tagGuideBody"); if (!body) return;
    var cnt = tagCounts();
    var guide = DATA.tagGuide || {};
    body.innerHTML = DATA.tagGroups.map(function (grp, gi) {
      var isFan = grp.id === "g6";
      return '<section class="tg-body-group' + (isFan ? " tg-fan" : "") + '"><h4><span class="tg-num">' + (gi + 1) + '</span>' + esc(grp.name) + '<span class="tg-hint">' + esc((DATA.tagGroupHints || {})[grp.id] || "") + '</span></h4><div class="tg-tags">' +
        grp.tags.map(function (t) {
          return '<div class="tg-tag"><b>' + esc(TAG_LABEL(t)) + ' <span class="tg-cnt">' + (cnt[t] || 0) + '건</span></b><span>' + esc(guide[t] || "기준 설명 준비 중") + '</span></div>';
        }).join("") + '</div></section>';
    }).join("") + '<p class="analysis-foot">모든 태그는 2026 정규시즌 144경기 기준으로 박스스코어·라인스코어에서 자동 판별하고, 기사·영상으로만 확인 가능한 항목은 수동 확인값입니다. 경기 모달의 ‘이 경기에 붙은 태그’ 아래에는 그 경기에 붙은 이유(tagNotes)가 함께 표시돼요.</p>';
  }
  function openTagGuide() {
    renderTagGuide();
    var b = $("#tagGuideBackdrop"); if (!b) return;
    lastFocus = document.activeElement;
    b.hidden = false; document.body.style.overflow = "hidden";
    var c = $("#tagGuideClose"); if (c) c.focus();
  }
  function closeTagGuide() {
    var b = $("#tagGuideBackdrop"); if (!b) return;
    b.hidden = true; if ($("#modalBackdrop").hidden) document.body.style.overflow = "";
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
  }
  function bindTagGuide() {
    var c = $("#tagGuideClose"); if (c) c.addEventListener("click", closeTagGuide);
    var b = $("#tagGuideBackdrop");
    if (b) b.addEventListener("mousedown", function (e) { if (e.target === b) closeTagGuide(); });
  }

  // ======================================================================
  // v4: 과거 오늘의 베어스 (On This Day — 다년도 데이터 확장 대비 상단 카드)
  // ======================================================================
  function renderOtd() {
    var el = $("#otdCard"); if (!el) return;
    var now = new Date();
    var mm = pad2(now.getMonth() + 1), dd = pad2(now.getDate());
    var md = mm + "." + dd;
    var label = (now.getMonth() + 1) + "월 " + now.getDate() + "일";
    var hits = GAMES.filter(function (g) { return g.mmdd === md; });
    if (hits.length) {
      el.innerHTML = '<span class="otd-kicker">🕰️ 과거 오늘의 베어스</span><span class="otd-main">' + esc(label) + ' — ' + esc((DATA.season && DATA.season.year) || state.year) + ' 시즌 오늘의 기록</span><span class="otd-sub">' + hits.length + '경기</span><div class="otd-list">' +
        hits.map(function (g) { return '<button type="button" class="otd-game" data-open-game="' + esc(g.id) + '">' + esc(g.mmdd + " vs " + g.opp + " · " + (g.cancelled ? "우천취소" : g.dsScore + ":" + g.oppScore + " " + g.result)) + '</button>'; }).join("") + '</div>';
    } else {
      el.innerHTML = '<span class="otd-kicker">🕰️ 과거 오늘의 베어스</span><span class="otd-main">오늘(' + esc(label) + ')은 2026 시즌에 경기가 없던 날이에요.</span><span class="otd-sub">2025·2024 시즌이 추가되면 이 날의 과거 경기를 여기서 바로 보여드릴게요. (연도 선택기에서 시즌 전환)</span>';
    }
  }
  function bindOtd() {
    var el = $("#otdCard");
    if (el) el.addEventListener("click", function (e) { var b = e.target.closest("[data-open-game]"); if (b) openGame(b.dataset.openGame); });
  }

  // ======================================================================
  // v4: 팬 인터랙션 — 직관 도장(localStorage) · 백업/복원 · 랜덤 명경기 · 공유 링크
  // ======================================================================
  function stadiumMap() {
    var m = LS.get(LS_KEYS.stadium, {});
    if (!m || typeof m !== "object" || Array.isArray(m)) return {};
    return m;
  }
  function isStadium(iso) { return !!stadiumMap()[iso]; }
  function stadiumStats() {
    var map = stadiumMap(), keys = Object.keys(map).filter(function (k) { return map[k]; });
    var w = 0, d = 0, l = 0;
    keys.forEach(function (iso) {
      var c = CAL_MAP[iso]; if (!c) return;
      if (c.result === "승") w++; else if (c.result === "패") l++; else if (c.result === "무") d++;
    });
    return { keys: keys, n: keys.length, w: w, d: d, l: l, pctTxt: fmtPctPct(w, l) };
  }
  function renderInductionBadge() {
    var el = $("#inductionBadge");
    var st = stadiumStats();
    if (el) {
      if (!st.n) { el.innerHTML = '<span class="ib-emoji">🎟️</span><span class="ib-title">내 직관 기록</span><span class="ib-empty">아직 직관 기록이 없어요 — 경기 모달에서 ‘직관했어요 🎟️’를 눌러보세요</span>'; }
      else el.innerHTML = '<span class="ib-emoji">🎟️</span><span class="ib-title">내 직관 기록</span><span class="ib-num">' + st.n + '경기 · ' + st.w + '승 ' + st.l + '패 ' + st.d + '무</span><span class="ib-pct">승률 ' + st.pctTxt + '</span>';
    }
    renderStampList();
  }
  // v5: 내 직관 탭 — 직관 승률 요약 + 직관한 경기 목록
  function renderStampList() {
    var listEl = $("#stampList"), empty = $("#stampEmpty"), badge = $("#stampsCountBadge"), cntEl = $("#stampListCount"), ins = $("#stampInsight");
    if (!listEl) return;
    var map = stadiumMap();
    var keys = Object.keys(map).filter(function (k) { return map[k]; }).sort().reverse();
    var st = stadiumStats();
    // 홈·원정 직관 성적
    var hw = 0, hd = 0, hl = 0, aw = 0, ad = 0, al = 0;
    keys.forEach(function (iso) {
      var c = CAL_MAP[iso]; if (!c || !c.result || c.result === "취소") return;
      var home = c.ha === "홈";
      if (c.result === "승") { if (home) hw++; else aw++; }
      else if (c.result === "패") { if (home) hl++; else al++; }
      else if (c.result === "무") { if (home) hd++; else ad++; }
    });
    if (badge) badge.textContent = st.n + "경기";
    if (cntEl) cntEl.textContent = st.n ? (st.n + "경기 · 최신 직관순") : "";
    if (ins) {
      if (!st.n) ins.innerHTML = "";
      else ins.innerHTML =
        '<div class="stamp-kpi"><span class="sk">직관 경기</span><b class="sv">' + st.n + '경기</b></div>' +
        '<div class="stamp-kpi"><span class="sk">직관 성적</span><b class="sv">' + st.w + '승 ' + st.d + '무 ' + st.l + '패</b></div>' +
        '<div class="stamp-kpi"><span class="sk">직관 승률</span><b class="sv red">' + esc(st.pctTxt) + '</b></div>' +
        '<div class="stamp-kpi"><span class="sk">홈 (잠실)</span><b class="sv">' + (hw + hd + hl) + '경기 · ' + hw + '승 ' + hd + '무 ' + hl + '패</b></div>' +
        '<div class="stamp-kpi"><span class="sk">원정</span><b class="sv">' + (aw + ad + al) + '경기 · ' + aw + '승 ' + ad + '무 ' + al + '패</b></div>';
    }
    if (empty) empty.hidden = keys.length !== 0;
    listEl.innerHTML = keys.map(function (iso) {
      var c = CAL_MAP[iso];
      var g = c && c.gameId ? BY_ID[c.gameId] : null;
      var rc = c && c.result ? resClass(c.result) : "cancel";
      var d = iso.split("-");
      var dateTxt = d[0] + "." + d[1] + "." + d[2];
      var scoreTxt = c ? (c.result === "취소" ? "우천취소" : ("두산 " + c.ds + " : " + c.oppScore + " " + (c.ha === "홈" ? "vs " : "@ ") + c.opp)) : "이 시즌 경기 기록 없음";
      var title = g ? g.headline : (c ? "경기 상세 기록이 없는 날" : "현재 시즌 데이터에 없는 직관 기록");
      var venue = c && c.venue ? c.venue : (g && g.venue ? g.venue : "");
      return '<div class="stamp-row r-' + rc + '">' +
        '<div class="stamp-date"><b>' + esc(dateTxt) + '</b><span>' + esc(DOW_KO[isoDow(iso)] || "") + '요일</span></div>' +
        '<div class="stamp-main"><div class="stamp-top">' + (c ? '<span class="res-badge ' + rc + '">' + esc(c.result) + '</span>' : '') +
          '<b>' + esc(scoreTxt) + '</b>' + (venue ? '<span class="stamp-venue">' + esc(venue) + '</span>' : '') + '</div>' +
          '<div class="stamp-title">' + esc(title) + '</div></div>' +
        '<div class="stamp-row-actions">' +
          (g ? '<button type="button" class="btn btn-toggle" data-stamp-open="' + esc(g.id) + '">경기 보기</button>' : '') +
          '<button type="button" class="btn btn-ghost" data-stamp-remove="' + esc(iso) + '">도장 지우기</button>' +
        '</div></div>';
    }).join("");
  }
  function toggleStadium(iso) {
    var map = stadiumMap();
    if (map[iso]) delete map[iso]; else map[iso] = true;
    LS.set(LS_KEYS.stadium, map);
    renderInductionBadge();
    if (state.openGameId && BY_ID[state.openGameId]) renderModalHead(BY_ID[state.openGameId]);
    toast(map[iso] ? "🎟️ 직관 도장을 찍었어요! (이 브라우저에 저장)" : "직관 도장을 지웠어요");
  }
  function backupStadium() {
    var map = stadiumMap();
    var isoList = Object.keys(map).filter(function (k) { return map[k]; }).sort();
    var doc = { app: "bears-log", kind: "stadium-stamps", version: 1, exportedAt: new Date().toISOString(), games: isoList };
    try {
      var blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
      var a = document.createElement("a");
      var url = URL.createObjectURL(blob);
      a.href = url; a.download = "bears-log-stadium-" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + ".json";
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    } catch (e) {}
    toast("직관 기록 " + isoList.length + "경기를 JSON으로 백업했어요");
    return doc;
  }
  function restoreStadiumFromText(text) {
    var doc = null;
    try { doc = JSON.parse(text); } catch (e) { toast("JSON 파일을 읽지 못했어요"); return false; }
    var arr = Array.isArray(doc) ? doc : (doc && Array.isArray(doc.games) ? doc.games : null);
    if (!arr) { toast("백업 JSON 형식이 아니에요 (games 배열 필요)"); return false; }
    var map = stadiumMap(), added = 0;
    arr.forEach(function (iso) { if (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(iso) && !map[iso]) { map[iso] = true; added++; } });
    LS.set(LS_KEYS.stadium, map);
    renderInductionBadge();
    if (state.openGameId && BY_ID[state.openGameId]) renderModalHead(BY_ID[state.openGameId]);
    toast("직관 기록을 복원했어요 (" + added + "경기 추가 · 현재 " + stadiumStats().n + "경기)");
    return true;
  }
  function bindInduction() {
    var sl = $("#stampList");
    if (sl) sl.addEventListener("click", function (e) {
      var rm = e.target.closest("[data-stamp-remove]");
      if (rm) { toggleStadium(rm.dataset.stampRemove); return; }
      var op = e.target.closest("[data-stamp-open]");
      if (op) { openGame(op.dataset.stampOpen); }
    });
    var bk = $("#inductionBackup"); if (bk) bk.addEventListener("click", backupStadium);
    var rb = $("#inductionRestoreBtn"), rf = $("#inductionRestoreFile");
    if (rb && rf) {
      rb.addEventListener("click", function () { rf.value = ""; rf.click(); });
      rf.addEventListener("change", function () {
        var f = rf.files && rf.files[0]; if (!f) return;
        var rd = new FileReader();
        rd.onload = function () { restoreStadiumFromText(String(rd.result || "")); };
        rd.onerror = function () { toast("파일을 읽지 못했어요"); };
        rd.readAsText(f);
      });
    }
    renderInductionBadge();
  }
  function openRandomGame() {
    var pool = GAMES.filter(function (g) { return g.result === "승" && !g.cancelled; });
    if (!pool.length) { toast("뽑을 승리 경기가 없어요"); return; }
    var g = pool[Math.floor(Math.random() * pool.length)];
    for (var t = 0; t < 6 && pool.length > 1 && g.id === state.openGameId; t++) g = pool[Math.floor(Math.random() * pool.length)];
    toast("🎲 랜덤 명경기: " + g.mmdd + " " + (g.ha === "홈" ? "홈 vs " : "원정 @ ") + g.opp + " (" + g.dsScore + ":" + g.oppScore + " 승)");
    openGame(g.id);
  }
  function shareUrlOf(g) { return SHARE_BASE + "?game=" + encodeURIComponent(g.iso); }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement("textarea"); ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.top = "-1000px";
      document.body.appendChild(ta); ta.select(); document.execCommand("copy"); document.body.removeChild(ta);
    } catch (e) {}
  }
  function copyText(text, okMsg) {
    var done = function () { toast(okMsg); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
      } else { fallbackCopy(text); done(); }
    } catch (e) { fallbackCopy(text); done(); }
  }
  function openFromUrl() {
    var search = String((window.location && window.location.search) || "").replace(/^\?/, "");
    if (!search) return;
    var qs = {};
    search.split("&").forEach(function (p) {
      var kv = p.split("=");
      if (!kv[0]) return;
      try { qs[decodeURIComponent(kv[0])] = decodeURIComponent((kv[1] || "").replace(/\+/g, " ")); } catch (e) { qs[kv[0]] = kv[1] || ""; }
    });
    var iso = qs.game || qs.date;
    if (!iso) return;
    var c = CAL_MAP[iso];
    if (c && c.gameId && BY_ID[c.gameId]) { setTimeout(function () { openGame(c.gameId); }, 30); return; }
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) setTimeout(function () { openDay(iso); }, 30);
  }

  // ======================================================================
  // 뉴스 섹션
  // ======================================================================
  var NEWS_CAT_MAP = {};
  function rebuildNewsCatMap() { NEWS_CAT_MAP = {}; NEWS_CATS.forEach(function (c) { NEWS_CAT_MAP[c.id] = c; }); }
  rebuildNewsCatMap();

  function renderNews() {
    rebuildNewsCatMap();
    var cats = NEWS_CATS;
    var counts = { all: NEWS.length };
    NEWS.forEach(function (n) { counts[n.cat] = (counts[n.cat] || 0) + 1; });
    $("#newsChips").innerHTML = cats.map(function (c) {
      var active = state.newsCat === c.id;
      return '<button type="button" role="tab" aria-selected="' + (active ? "true" : "false") + '" class="chip' + (active ? " is-active" : "") + '" data-cat="' + esc(c.id) + '">' + esc(c.emoji) + ' ' + esc(c.label) + '<span class="cnt">' + (counts[c.id] || 0) + '</span></button>';
    }).join("");
    var list = NEWS.filter(function (n) { return state.newsCat === "all" || n.cat === state.newsCat; });
    var newsGrid = $("#newsGrid");
    newsGrid.innerHTML = list.map(function (n) {
      var cat = NEWS_CAT_MAP[n.cat] || { emoji: "📰", label: n.cat };
      var d = n.date.split("-");
      return '<article class="news-card" data-date="' + esc(n.date) + '">' +
        '<div class="news-top"><span>' + esc(d[0] + "." + d[1] + "." + d[2]) + '</span><span class="news-cat c-' + esc(n.cat) + '">' + esc(cat.emoji) + ' ' + esc(cat.label) + '</span></div>' +
        '<h3 class="news-title">' + esc(n.title) + '</h3>' +
        '<p class="news-summary">' + esc(n.summary) + '</p>' +
        '<div class="news-foot"><span class="news-outlet">' + esc(n.outlet) + '</span><a class="news-link" href="' + esc(n.url) + '" target="_blank" rel="noopener noreferrer">기사 원문 보기 →</a></div>' +
        '</article>';
    }).join("");
    var $yc = $("#newsYearInfo");
    if ($yc) $yc.textContent = "2026년 " + NEWS.length + "건 · 최신순 · 연도별 누적(data/news-2026.json)";
    // 카테고리 전환으로 목록이 짧아져도 문서 높이가 줄어 스크롤이 위로 튀지 않도록 최대 높이를 유지한다.
    if (state.newsCat !== "all" && NEWS_GRID_MAX_H > 0) newsGrid.style.minHeight = NEWS_GRID_MAX_H + "px";
    else newsGrid.style.minHeight = "";
  }
  var NEWS_GRID_MAX_H = 0;
  function restoreScrollY(y) {
    var root = document.documentElement;
    var prev = root.style.scrollBehavior;
    root.style.scrollBehavior = "auto";
    window.scrollTo(0, y);
    root.style.scrollBehavior = prev;
  }
  function bindNews() {
    $("#newsChips").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-cat]"); if (!b) return;
      e.preventDefault();
      var cat = b.dataset.cat;
      if (state.newsCat === cat) return;
      var y = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
      var grid = $("#newsGrid");
      if (grid && grid.offsetHeight > NEWS_GRID_MAX_H) NEWS_GRID_MAX_H = grid.offsetHeight;
      state.newsCat = cat;
      renderNews();
      restoreScrollY(y);
      requestAnimationFrame(function () { restoreScrollY(y); });
    });
  }

  // ======================================================================
  // v5: 구단·KBO 주요 이벤트 목록 (소식·인터뷰 탭)
  // ======================================================================
  function renderEvents() {
    var chips = $("#eventChips"), listEl = $("#eventList"), badge = $("#eventsCountBadge"), empty = $("#eventEmpty");
    if (!chips || !listEl) return;
    var counts = { all: EVENTS.length };
    EVENTS.forEach(function (ev) { counts[ev.cat] = (counts[ev.cat] || 0) + 1; });
    var cats = (EVENT_CATS && EVENT_CATS.length) ? EVENT_CATS : [{ id: "all", label: "전체", emoji: "🏛️" }];
    chips.innerHTML = cats.map(function (c) {
      var active = state.eventCat === c.id;
      return '<button type="button" role="tab" aria-selected="' + (active ? "true" : "false") + '" class="chip' + (active ? " is-active" : "") + '" data-event-cat="' + esc(c.id) + '">' + esc(c.emoji || "🏛️") + ' ' + esc(c.label) + '<span class="cnt">' + (counts[c.id] || 0) + '</span></button>';
    }).join("");
    var evs = EVENTS.filter(function (ev) { return state.eventCat === "all" || ev.cat === state.eventCat; })
      .slice().sort(function (a, b) { return a.iso < b.iso ? -1 : (a.iso > b.iso ? 1 : 0); });
    listEl.innerHTML = evs.map(function (ev) {
      var cat = eventCatOf(ev.cat);
      var d = String(ev.iso || "").split("-");
      return '<article class="event-item">' +
        '<div class="event-date"><b>' + esc((d[1] || "") + "." + (d[2] || "")) + '</b><span>' + esc(d[0] || "") + '</span></div>' +
        '<div class="event-body"><div class="event-top"><span class="event-cat">' + esc((cat.emoji || "🏛️") + " " + cat.label) + '</span><span class="event-iso">' + esc(isoDateLabel(ev.iso)) + '</span></div>' +
        '<div class="event-title">' + esc(ev.title) + '</div>' +
        '<div class="event-desc">' + esc(ev.desc || "") + '</div>' +
        '<div class="event-foot"><a href="' + esc(ev.source) + '" target="_blank" rel="noopener noreferrer">출처 보기 →</a><span>' + esc(ev.sourceLabel || "") + '</span></div></div></article>';
    }).join("");
    if (badge) badge.textContent = (state.eventCat === "all") ? (EVENTS.length + "건") : (evs.length + "건 / " + EVENTS.length);
    if (empty) empty.hidden = evs.length !== 0;
  }
  function bindEvents() {
    var chips = $("#eventChips");
    if (chips) chips.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-event-cat]"); if (!b) return;
      state.eventCat = b.dataset.eventCat; renderEvents();
    });
  }

  // ======================================================================
  // v3: 국제전 섹션 (2026 WBC · 2026 아시안게임)
  // ======================================================================
  function renderInternational() {
    var box = $("#intlCards"); if (!box) return;
    var comps = (INTL_DOC.competitions || []).map(function (c) {
      return '<div class="intl-comp-card"><div class="icc-top"><span class="intl-badge">🌏 ' + esc(c.name) + '</span><span>' + esc(c.team) + ' · 감독 ' + esc(c.manager) + '</span></div>' +
        '<div class="icc-result">' + esc(c.result) + '</div><div class="icc-doosan"><b>두산 소속 참가 선수</b><ul>' + (c.doosan || []).map(function (d) { return '<li>' + esc(d) + '</li>'; }).join("") + '</ul></div>' +
        '<div class="icc-foot"><a href="' + esc(c.source) + '" target="_blank" rel="noopener noreferrer">대회/기록 출처 →</a></div></div>';
    }).join("");
    var games = INTL_GAMES.slice().sort(function (a, b) { return a.iso < b.iso ? 1 : -1; }).map(function (g) {
      var rc = g.result === "승" ? "win" : (g.result === "패" ? "loss" : "draw");
      return '<article class="intl-game-card" data-iso="' + esc(g.iso) + '"><div class="igc-top"><span>' + esc(g.iso.slice(5).replace("-", ".")) + '</span><span class="intl-badge">' + esc(g.compName) + '</span><span>' + esc(g.round) + '</span></div>' +
        '<div class="igc-score-row"><b class="igc-score">' + esc(g.score) + '</b><span class="res-badge ' + rc + '">' + esc(g.result) + '</span><span>vs ' + esc(g.opp) + '</span><span class="igc-venue">' + esc(g.venue) + '</span></div>' +
        '<div class="igc-detail">' + esc(g.detail) + '</div><div class="igc-meta">두산: ' + esc(g.doosan) + ' · <a href="' + esc(g.source) + '" target="_blank" rel="noopener noreferrer">출처 →</a></div></article>';
    }).join("");
    box.innerHTML = '<div class="intl-comp-grid">' + comps + '</div><div class="intl-game-grid">' + games + '</div>';
    var $cnt = $("#intlCountBadge"); if ($cnt) $cnt.textContent = "2026 · " + INTL_GAMES.length + "경기";
  }

  // ======================================================================
  // 팬 비하인드 제보
  // ======================================================================
  function renderReportSelect() {
    var sel = $("#reportGame");
    var opts = ['<option value="">선택 안 함</option>'];
    GAMES.slice().reverse().forEach(function (g) {
      var score = g.result === "취소" ? "우천취소" : (g.dsScore + ":" + g.oppScore + " " + g.result);
      opts.push('<option value="' + esc(g.id) + '">' + esc(g.mmdd + " (" + g.day + ") " + (g.ha === "홈" ? "vs" : "@") + " " + g.opp + " · " + score) + '</option>');
    });
    sel.innerHTML = opts.join("");
  }
  function reportLabel(gid) {
    var g = BY_ID[gid]; if (!g) return "";
    return g.mmdd + " " + (g.ha === "홈" ? "vs " : "@ ") + g.opp + " (" + g.result + ")";
  }
  function renderReports() {
    var list = LS.get(LS_KEYS.reports, []);
    var ul = $("#reportList");
    if (!list.length) { ul.innerHTML = ""; return; }
    ul.innerHTML = list.slice().reverse().map(function (r) {
      var dt = new Date(r.iso);
      var when = isNaN(dt) ? "" : (pad2(dt.getMonth() + 1) + "." + pad2(dt.getDate()) + " " + pad2(dt.getHours()) + ":" + pad2(dt.getMinutes()));
      return '<li class="report-item"><div><div class="meta">' + esc(when) + (r.nick ? " · " + esc(r.nick) : " · 익명") + (r.gameLabel ? " · " + esc(r.gameLabel) : "") + '</div><div>' + esc(r.text) + '</div></div>' +
        '<button type="button" data-del="' + esc(r.id) + '" aria-label="제보 삭제">삭제</button></li>';
    }).join("");
  }
  function bindReport() {
    renderReportSelect();
    $("#reportForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var text = $("#reportText").value.trim();
      if (!text) { toast("제보 내용을 적어 주세요"); return; }
      var gid = $("#reportGame").value;
      var item = { id: "r" + Date.now() + Math.floor(Math.random() * 1000), iso: new Date().toISOString(), gameId: gid, gameLabel: gid ? reportLabel(gid) : "", text: text, nick: $("#reportNick").value.trim() };
      var list = LS.get(LS_KEYS.reports, []); list.push(item);
      LS.set(LS_KEYS.reports, list);
      $("#reportText").value = ""; $("#reportNick").value = ""; $("#reportGame").value = "";
      renderReports();
      toast("제보가 저장됐어요! 고마워요 🐻 (이 브라우저에만 저장)");
      if (API_ENABLED) apiPost("/api/reports", { gameId: gid, text: item.text, nick: item.nick }).catch(function () {});
    });
    $("#reportList").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-del]"); if (!b) return;
      var list = LS.get(LS_KEYS.reports, []).filter(function (r) { return r.id !== b.dataset.del; });
      LS.set(LS_KEYS.reports, list); renderReports(); toast("제보를 삭제했어요");
    });
    renderReports();
  }

  function apiPost(url, body) {
    if (!API_ENABLED) return Promise.reject(new Error("api disabled"));
    return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(function (r) {
      if (!r.ok) throw new Error("api " + r.status);
      return r.json();
    });
  }

  // ======================================================================
  // 공감 리액션 & 우리 MVP 투표 (실시간 KV 공유 + localStorage 폴백)
  //   GET/POST /api/reactions · GET/POST /api/mvp  (Cloudflare Pages Functions)
  //   - KV 가 200 JSON(kvBound:true) 으로 응답하면 '실시간 합산' 공유 카운트 표시
  //   - 404/503/HTML 폴백/네트워크 오류면 조용히 '기기 저장'(localStorage) 모드로 동작
  // ======================================================================
  var rxLive = {};        // gameId -> { fire:n, ... }  (서버 실시간 합산)
  var mvpLive = {};       // gameId -> { counts:{ name:n }, total:n }
  var rxInflight = {};    // gameId -> Promise (동시 중복 GET 방지)
  var mvpInflight = {};
  var rxSeq = {};         // gameId -> POST 성공 시퀀스 (뒤늦게 도착한 GET 이 최신값을 덮지 않게)
  var mvpSeq = {};
  var rxLocalMode = {};   // gameId -> true 이면 이 세션에서 KV 없음 확인 → 불필요한 POST 생략
  var mvpLocalMode = {};

  function normalizeRxCounts(src) {
    var out = {};
    DATA.reactionTypes.forEach(function (rt) {
      var n = Number(src && src[rt.id]);
      out[rt.id] = (isFinite(n) && n > 0) ? Math.floor(n) : 0;
    });
    return out;
  }
  function normalizeMvpCounts(src) {
    var out = {};
    if (src && typeof src === "object") {
      Object.keys(src).forEach(function (k) {
        var n = Number(src[k]);
        if (isFinite(n) && n > 0) out[k] = Math.floor(n);
      });
    }
    return out;
  }
  function totalOfCounts(counts) {
    return Object.keys(counts || {}).reduce(function (a, k) { return a + (counts[k] || 0); }, 0);
  }
  function sourceBadgeHTML(live) {
    return live
      ? '<span class="src-badge live" data-src-badge="live" title="모두의 리액션·표를 실시간으로 합산">실시간 합산</span>'
      : '<span class="src-badge local" data-src-badge="local" title="이 기기 브라우저에만 저장">기기 저장</span>';
  }
  function fetchApiJSON(url, opts) {
    if (typeof fetch !== "function") return Promise.resolve(null);
    return fetch(url, opts || {}).then(function (r) {
      if (!r || !r.ok) return null;
      var ct = "";
      try { ct = String(r.headers.get("content-type") || "").toLowerCase(); } catch (e) {}
      if (ct.indexOf("json") === -1) return null; // SPA HTML 폴백(200 text/html)은 API 아님
      return r.json().then(function (d) { return (d && d.ok === true) ? d : null; }, function () { return null; });
    }).catch(function () { return null; });
  }
  function getVoterId() {
    var id = LS.get(LS_KEYS.voterId, null);
    if (typeof id === "string" && /^[0-9A-Za-z_-]{8,64}$/.test(id)) return id;
    var rnd = "";
    try {
      var a = new Uint8Array(12);
      window.crypto.getRandomValues(a);
      for (var i = 0; i < a.length; i++) rnd += ("0" + a[i].toString(16)).slice(-2);
    } catch (e) {
      rnd = String(Date.now()) + Math.random().toString(36).slice(2, 12);
    }
    id = "v" + rnd.replace(/[^0-9a-z]/gi, "").slice(0, 30);
    if (!/^[0-9A-Za-z_-]{8,64}$/.test(id)) id = "v" + String(Date.now());
    LS.set(LS_KEYS.voterId, id);
    return id;
  }

  // 경기 모달을 열 때마다 GET /api/reactions + /api/mvp 를 동시에 호출해 최신 공유 집계를 받아온다.
  function loadEngagement(g) {
    if (!g || g.cancelled) return;
    var gid = g.id;
    var q = encodeURIComponent(gid);
    delete rxLocalMode[gid];
    delete mvpLocalMode[gid];

    if (!rxInflight[gid]) {
      var rxStartSeq = rxSeq[gid] || 0;
      rxInflight[gid] = fetchApiJSON("/api/reactions?game=" + q, { cache: "no-store", headers: { "Accept": "application/json" } })
        .then(function (d) {
          rxInflight[gid] = null;
          if ((rxSeq[gid] || 0) !== rxStartSeq) return; // 그 사이 POST 성공값이 더 최신
          if (d && d.kvBound === true && d.counts && typeof d.counts === "object") {
            rxLive[gid] = normalizeRxCounts(d.counts);
            delete rxLocalMode[gid];
          } else {
            delete rxLive[gid];
            rxLocalMode[gid] = true;
          }
          if (state.openGameId === gid && BY_ID[gid]) renderModalFoot(BY_ID[gid]);
        });
    }

    if (!mvpInflight[gid]) {
      var mvpStartSeq = mvpSeq[gid] || 0;
      mvpInflight[gid] = fetchApiJSON("/api/mvp?game=" + q, { cache: "no-store", headers: { "Accept": "application/json" } })
        .then(function (d) {
          mvpInflight[gid] = null;
          if ((mvpSeq[gid] || 0) !== mvpStartSeq) return;
          if (d && d.kvBound === true && d.counts && typeof d.counts === "object") {
            var counts = normalizeMvpCounts(d.counts);
            mvpLive[gid] = { counts: counts, total: totalOfCounts(counts) };
            delete mvpLocalMode[gid];
          } else {
            delete mvpLive[gid];
            mvpLocalMode[gid] = true;
          }
          if (state.openGameId === gid && BY_ID[gid]) {
            if (state.modalTab === "vote") {
              var bodyEl = $("#modalBody");
              var keepScroll = bodyEl ? bodyEl.scrollTop : 0;
              renderModalBody(BY_ID[gid]);
              if (bodyEl) bodyEl.scrollTop = keepScroll;
            }
            renderModalFoot(BY_ID[gid]);
          }
        });
    }
  }

  function reactionCounts(g) {
    var mine = (LS.get(LS_KEYS.reactions, {})[g.id]) || {};
    var live = rxLive[g.id];
    return DATA.reactionTypes.map(function (rt) {
      var count = live ? (live[rt.id] || 0) : ((g.reactionSeed[rt.id] || 0) + (mine[rt.id] ? 1 : 0));
      return { def: rt, count: count, mine: !!mine[rt.id] };
    });
  }
  function toggleReaction(g, rid) {
    var all = LS.get(LS_KEYS.reactions, {});
    var mine = all[g.id] || {};
    var turningOn = !mine[rid];
    if (turningOn) mine[rid] = 1; else delete mine[rid];
    all[g.id] = mine; LS.set(LS_KEYS.reactions, all);
    var delta = turningOn ? 1 : -1;

    // 낙관적 즉시 반영
    var live = rxLive[g.id];
    var prevCount = null;
    if (live) {
      prevCount = live[rid] || 0;
      live[rid] = Math.max(0, prevCount + delta);
      rxSeq[g.id] = (rxSeq[g.id] || 0) + 1;
    }
    renderModalFoot(g);

    // 이 세션에서 이미 KV 없음(기기 저장) 확인된 경기 → 로컬 토글만으로 동작
    if (rxLocalMode[g.id] && !rxLive[g.id]) return;

    fetchApiJSON("/api/reactions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ gameId: g.id, key: rid, delta: delta })
    }).then(function (d) {
      if (d && d.kvBound === true && d.counts && typeof d.counts === "object") {
        rxSeq[g.id] = (rxSeq[g.id] || 0) + 1;
        rxLive[g.id] = normalizeRxCounts(d.counts);
        delete rxLocalMode[g.id];
      } else if (rxLive[g.id] && prevCount !== null) {
        // 실시간 모드에서 POST 실패 → 낙관적 반영 원복 후 GET 재동기화
        rxLive[g.id][rid] = prevCount;
        var all2 = LS.get(LS_KEYS.reactions, {});
        var m2 = all2[g.id] || {};
        if (turningOn) delete m2[rid]; else m2[rid] = 1;
        all2[g.id] = m2; LS.set(LS_KEYS.reactions, all2);
        delete rxInflight[g.id];
        loadEngagement(g);
      } else {
        rxLocalMode[g.id] = true;
      }
      if (state.openGameId === g.id && BY_ID[g.id]) renderModalFoot(g);
    });
  }

  function myVote(g) { return LS.get(LS_KEYS.votes, {})[g.id] || null; }
  function voteCounts(g) {
    var my = myVote(g);
    var live = mvpLive[g.id];
    var arr = g.mvpCandidates.map(function (c) {
      var votes = live ? (live.counts[c.name] || 0) : ((g.voteSeed[c.name] || 0) + (my === c.name ? 1 : 0));
      return { name: c.name, group: c.group, stat: c.stat, pos: c.pos, votes: votes, mine: my === c.name };
    });
    var total = arr.reduce(function (a, b) { return a + b.votes; }, 0);
    arr.forEach(function (a) { a.pct = total ? (a.votes / total * 100) : 0; });
    var max = arr.reduce(function (m, a) { return Math.max(m, a.votes); }, -1);
    arr.forEach(function (a) { a.lead = total > 0 && a.votes === max; });
    return { arr: arr, total: total, my: my, live: !!live };
  }
  function castVote(g, name) {
    var votes = LS.get(LS_KEYS.votes, {});
    if (votes[g.id]) { toast("이미 투표했어요 · 1경기 1표"); return; }
    if (state.voteBusy) return;
    var liveBefore = mvpLive[g.id];
    var prevLive = liveBefore ? { counts: Object.assign({}, liveBefore.counts), total: liveBefore.total } : null;

    votes[g.id] = name; LS.set(LS_KEYS.votes, votes);
    // 낙관적 즉시 반영
    if (liveBefore) {
      liveBefore.counts[name] = (liveBefore.counts[name] || 0) + 1;
      liveBefore.total = totalOfCounts(liveBefore.counts);
      mvpSeq[g.id] = (mvpSeq[g.id] || 0) + 1;
    }
    renderModalBody(g);
    toast("투표 완료! " + name + " 🐻 (1경기 1표)");

    if (mvpLocalMode[g.id] && !liveBefore) return; // 기기 저장 모드 확정
    state.voteBusy = true;
    fetchApiJSON("/api/mvp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ gameId: g.id, player: name, prevPlayer: null, voterId: getVoterId() })
    }).then(function (d) {
      state.voteBusy = false;
      if (d && d.kvBound === true && d.counts && typeof d.counts === "object") {
        mvpSeq[g.id] = (mvpSeq[g.id] || 0) + 1;
        var counts = normalizeMvpCounts(d.counts);
        mvpLive[g.id] = { counts: counts, total: totalOfCounts(counts) };
        delete mvpLocalMode[g.id];
      } else if (prevLive) {
        // 실시간 모드에서 POST 실패 → 낙관적 표 원복 후 재동기화
        var v2 = LS.get(LS_KEYS.votes, {});
        if (v2[g.id] === name) { delete v2[g.id]; LS.set(LS_KEYS.votes, v2); }
        mvpLive[g.id] = prevLive;
        delete mvpInflight[g.id];
        loadEngagement(g);
      } else {
        mvpLocalMode[g.id] = true;
      }
      if (state.openGameId === g.id && BY_ID[g.id]) {
        if (state.modalTab === "vote") renderModalBody(g);
        renderModalFoot(g);
      }
    });
  }

  // ======================================================================
  // 경기 상세 모달
  // ======================================================================
  var MODAL_TABS = [
    { id: "story", label: "📖 경기 이야기" },
    { id: "box", label: "📋 출전 선수 & 기록" },
    { id: "video", label: "🎬 영상" },
    { id: "vote", label: "👑 우리 MVP 투표" }
  ];

  var lastFocus = null;
  function openGame(id) {
    var g = BY_ID[id]; if (!g) return;
    state.openGameId = id; state.modalDayIso = null; state.modalTab = "story"; state.boxMode = "bat";
    lastFocus = document.activeElement;
    $("#modalBackdrop").hidden = false;
    document.body.style.overflow = "hidden";
    renderModalHead(g); renderModalTabs(g); renderModalBody(g); renderModalFoot(g);
    loadEngagement(g);
    var c = $("#modalClose"); if (c) c.focus();
  }

  // v3: 캘린더 날짜를 누르면 — 경기 있는 날은 경기 모달(추가 탭: 그날 소식·콘텐츠),
  // 경기 없는 날은 같은 모달의 '데이 모드'로 그날 소식·콘텐츠·국제전을 전부 보여준다.
  function openCalendarDay(iso) {
    var c = CAL_MAP[iso];
    if (c && c.gameId) { openGame(c.gameId); return; }
    openDay(iso);
  }
  function openDay(iso) {
    state.openGameId = null; state.modalDayIso = iso; state.modalTab = "day";
    lastFocus = document.activeElement;
    $("#modalBackdrop").hidden = false;
    document.body.style.overflow = "hidden";
    renderDayHead(iso);
    $("#modalTabs").innerHTML = "";
    $("#modalBody").innerHTML = dayHTML(iso);
    $("#modalBody").scrollTop = 0;
    $("#modalFoot").innerHTML = "";
    var c = $("#modalClose"); if (c) c.focus();
  }
  function renderDayHead(iso) {
    var cal = CAL_MAP[iso];
    var ns = NEWS_BY_ISO[iso] || [], cts = CONTENT_BY_ISO[iso] || [], its = INTL_BY_ISO[iso] || [], evs = EVENT_BY_ISO[iso] || [];
    var ents = entryEventsOf(iso);
    var gameTxt = cal ? ((cal.ha === "홈" ? "vs " : "@ ") + cal.oppFull + " · " + cal.result + (cal.result !== "취소" ? " " + cal.ds + ":" + cal.oppScore : "")) : "";
    $("#modalHead").innerHTML =
      '<div class="mh-top"><span>' + esc(isoDateLabel(iso)) + '</span><span>' + (cal ? (cal.ha === "홈" ? "홈 (잠실)" : "원정") : "비시즌·이벤트 데이") + '</span>' + (cal ? '<span class="mh-venue">' + esc(cal.venue) + '</span>' : '') + '</div>' +
      '<div class="mh-main"><span class="mh-opp" style="font-size:20px;margin-left:0">' + (cal ? esc(gameTxt) : "📅 " + esc(isoDateLabel(iso))) + '</span></div>' +
      '<div class="mh-title" id="modalTitle">그날의 베어스 로그</div>' +
      '<div class="mh-deck">' + (ents.length ? '📋 1군 엔트리 ' + esc(entryBadgeText(ents)) + ' · ' : '') + '🏛️ 구단·KBO 이벤트 ' + evs.length + '건 · 📰 소식·인터뷰 ' + ns.length + '건 · 🎬 BEARS TV 콘텐츠 ' + cts.length + '편 · 🌏 국제전 ' + its.length + '경기</div>';
  }
  function closeGame() {
    $("#modalBackdrop").hidden = true;
    document.body.style.overflow = "";
    state.openGameId = null; state.modalDayIso = null;
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
  }

  function renderModalHead(g) {
    var rc = resClass(g.result);
    var scoreTxt = g.result === "취소" ? "우천취소" : (g.dsScore + " <span style=\"opacity:.55\">:</span> " + g.oppScore);
    var haTxt = g.ha === "홈" ? "홈 (잠실)" : "원정";
    var badges = "";
    if (g.cancelled) badges += '<span class="mh-badge">우천취소</span>';
    else badges += '<span class="mh-badge ' + (g.result === "승" ? "red" : "") + '">' + esc(g.result) + '</span>';
    if (g.seriesSummary && !g.cancelled) badges += '<span class="mh-badge">' + esc(g.seriesSummary) + '</span>';
    if (!g.cancelled) badges += '<span class="mh-badge">경기 후 ' + esc(g.recordAfter) + '</span>';
    $("#modalHead").innerHTML =
      '<div class="mh-top"><span>' + esc("2026." + g.mmdd) + ' (' + esc(g.day) + ')</span><span>' + esc(haTxt) + '</span><span class="mh-venue">' + esc(g.venue) + '</span></div>' +
      '<div class="mh-main"><span class="mh-score">' + scoreTxt + '</span><span class="mh-opp">vs ' + esc(g.oppFull) + '</span></div>' +
      '<div class="mh-title" id="modalTitle">' + esc(g.headline) + '</div>' +
      '<div class="mh-deck">' + esc(g.deck) + '</div>' +
      '<div class="mh-badges">' + badges + '</div>' +
      '<div class="mh-actions">' +
        (!g.cancelled ? '<button type="button" class="mh-action stadium-toggle' + (isStadium(g.iso) ? " is-on" : "") + '" data-stadium-toggle="' + esc(g.iso) + '" aria-pressed="' + (isStadium(g.iso) ? "true" : "false") + '">' + (isStadium(g.iso) ? "🎟️ 직관 도장 찍음 ✓" : "🎟️ 직관했어요") + '</button>' : '') +
        '<button type="button" class="mh-action share" data-share-game="' + esc(g.iso) + '" aria-label="이 경기 공유 링크 복사">🔗 이 경기 공유하기</button>' +
      '</div>';
  }

  function modalTabsFor(g) {
    var tabs = MODAL_TABS.slice();
    if (g && g.iso) {
      var n = (NEWS_BY_ISO[g.iso] || []).length + (CONTENT_BY_ISO[g.iso] || []).length + (INTL_BY_ISO[g.iso] || []).length + (EVENT_BY_ISO[g.iso] || []).length;
      tabs.push({ id: "day", label: "📰 소식·콘텐츠" + (n ? " (" + n + ")" : "") });
    }
    return tabs;
  }
  function renderModalTabs(g) {
    $("#modalTabs").innerHTML = modalTabsFor(g).map(function (t) {
      return '<button type="button" role="tab" class="modal-tab" data-tab="' + t.id + '" aria-selected="' + (state.modalTab === t.id ? "true" : "false") + '">' + t.label + '</button>';
    }).join("");
  }

  // ── v3: 그날 소식·콘텐츠·국제전 카드 ───────────────────────────
  function catOf(id) {
    for (var i = 0; i < NEWS_CATS.length; i++) if (NEWS_CATS[i].id === id) return NEWS_CATS[i];
    return { emoji: "📰", label: id };
  }
  function newsDayCardHTML(n) {
    var cat = catOf(n.cat);
    return '<article class="day-news-card"><div class="dnc-top"><span>' + esc(n.date.replace(/-/g, ".")) + '</span><span class="news-cat c-' + esc(n.cat) + '">' + esc(cat.emoji) + ' ' + esc(cat.label) + '</span><span class="news-outlet">' + esc(n.outlet) + '</span></div>' +
      '<a class="dnc-title" href="' + esc(n.url) + '" target="_blank" rel="noopener noreferrer">' + esc(n.title) + '</a>' +
      '<p class="news-summary">' + esc(n.summary) + '</p>' +
      '<div class="dnc-foot"><a class="news-link" href="' + esc(n.url) + '" target="_blank" rel="noopener noreferrer">기사 원문 보기 →</a></div></article>';
  }
  function contentCardHTML(c) {
    var yt = c.url || ("https://www.youtube.com/watch?v=" + encodeURIComponent(c.id));
    var chapters = c.chapters || [];
    var chHtml;
    if (chapters.length) {
      chHtml = '<div class="ch-block"><div class="ch-head">챕터 · 미리보기 <span class="ch-cnt">' + chapters.length + '개</span></div><div class="ch-list">' + chapters.map(function (ch) {
        return '<a class="ch-item" href="' + esc(yt + "&t=" + ch.seconds + "s") + '" target="_blank" rel="noopener noreferrer" data-seconds="' + ch.seconds + '"><span class="ch-time">' + esc(ch.time) + '</span><span class="ch-label">' + esc(ch.label) + '</span></a>';
      }).join("") + '</div></div>';
    } else if (c.descSummary) {
      chHtml = '<div class="ch-block"><div class="ch-head">설명 요약</div><p class="ch-summary">' + esc(c.descSummary) + '</p></div>';
    } else {
      chHtml = '<div class="ch-block"><p class="ch-none">등록된 챕터 정보 없음</p></div>';
    }
    var dur = c.duration ? (Math.floor(c.duration / 60) + ":" + pad2(c.duration % 60)) : "";
    return '<article class="day-content-card" data-vid="' + esc(c.id) + '">' +
      '<div class="dcc-top"><span class="dcc-label">' + esc(c.label) + '</span><span class="dcc-dur">🎬 BEARS TV' + (dur ? ' · ' + esc(dur) : '') + '</span></div>' +
      '<a class="dcc-title" href="' + esc(yt) + '" target="_blank" rel="noopener noreferrer">' + esc(c.title) + '</a>' +
      chHtml +
      '<div class="dcc-foot"><a href="' + esc(yt) + '" target="_blank" rel="noopener noreferrer">▶ 유튜브에서 보기 →</a></div></article>';
  }
  function intlDayCardHTML(g) {
    var rc = g.result === "승" ? "win" : (g.result === "패" ? "loss" : "draw");
    return '<article class="day-intl-card"><div class="dic-top"><span class="intl-badge">🌏 ' + esc(g.compName) + '</span><span>' + esc(g.round) + '</span></div>' +
      '<div class="dic-score"><b>' + esc(g.score) + '</b> <span class="res-badge ' + rc + '">' + esc(g.result) + '</span> vs ' + esc(g.opp) + '</div>' +
      '<div class="dic-detail">' + esc(g.detail) + '</div>' +
      '<div class="dic-meta">📍 ' + esc(g.venue) + ' · 두산: ' + esc(g.doosan) + ' · <a href="' + esc(g.source) + '" target="_blank" rel="noopener noreferrer">출처 →</a></div></article>';
  }
  function eventCatOf(id) {
    for (var i = 0; i < EVENT_CATS.length; i++) if (EVENT_CATS[i].id === id) return EVENT_CATS[i];
    return { id: id, label: id, emoji: "🏛️" };
  }
  function eventDayCardHTML(ev) {
    var cat = eventCatOf(ev.cat);
    return '<article class="day-event-card"><div class="dec-top"><span class="dec-cat">' + esc(cat.emoji) + ' ' + esc(cat.label) + '</span><span>🏛️ 구단·KBO 주요 이벤트</span></div>' +
      '<div class="dec-title">' + esc(ev.title) + '</div>' +
      '<div class="dec-desc">' + esc(ev.desc || "") + '</div>' +
      '<div class="dec-foot"><a href="' + esc(ev.source) + '" target="_blank" rel="noopener noreferrer">출처 보기 →</a><span>' + esc(ev.sourceLabel || "") + '</span></div></article>';
  }
  function dayHTML(iso) {
    var ns = NEWS_BY_ISO[iso] || [], cts = CONTENT_BY_ISO[iso] || [], its = INTL_BY_ISO[iso] || [], evs = EVENT_BY_ISO[iso] || [];
    var ents = entryEventsOf(iso);
    var cal = CAL_MAP[iso];
    var parts = [];
    if (cal) parts.push("경기 " + (cal.ha === "홈" ? "홈 " : "원정 ") + "vs " + cal.opp + " (" + cal.result + (cal.result !== "취소" ? " " + cal.ds + ":" + cal.oppScore : "") + ")");
    if (ents.length) parts.push("1군 엔트리 " + entryBadgeText(ents));
    if (evs.length) parts.push("구단·KBO 이벤트 " + evs.length + "건");
    if (its.length) parts.push("국제전 " + its.length + "경기");
    if (ns.length) parts.push("소식·인터뷰 " + ns.length + "건");
    if (cts.length) parts.push("BEARS TV 콘텐츠 " + cts.length + "편");
    var html = '<div class="day-summary"><b>' + esc(isoDateLabel(iso)) + '</b> · ' + esc(parts.length ? parts.join(" · ") : "수록된 소식·콘텐츠·경기가 없어요") + '</div>';
    if (cal && cal.gameId) {
      html = '<button type="button" class="btn btn-primary day-open-game" data-open-game="' + esc(cal.gameId) + '">그날 경기 상세 열기 (하이라이트·잠실직캠·박스스코어·MVP 투표) →</button>' + html;
    }
    if (!its.length && !ns.length && !cts.length && !evs.length && !ents.length) {
      html += '<div class="box-empty">이 날짜에는 아직 수록된 기사·BEARS TV 콘텐츠·국제전이 없어요.' + (cal ? ' 경기 상세는 ‘📖 경기 이야기’ 탭에서 볼 수 있어요.' : '') + '</div>';
      return html;
    }
    if (ents.length) html += entryDayHTML(iso);
    if (evs.length) html += '<section class="day-sec"><h4 class="block-title">🏛️ 구단·KBO 주요 이벤트 (' + evs.length + ')</h4><div class="day-list">' + evs.map(eventDayCardHTML).join("") + '</div></section>';
    if (its.length) html += '<section class="day-sec"><h4 class="block-title">🌏 국제전 (' + its.length + ')</h4><div class="day-list">' + its.map(intlDayCardHTML).join("") + '</div></section>';
    if (ns.length) html += '<section class="day-sec"><h4 class="block-title">📰 그날 소식·인터뷰 (' + ns.length + ')</h4><div class="day-list">' + ns.map(newsDayCardHTML).join("") + '</div></section>';
    if (cts.length) html += '<section class="day-sec"><h4 class="block-title">🎬 BEARS TV 콘텐츠 (' + cts.length + ')</h4><div class="day-list">' + cts.map(contentCardHTML).join("") + '</div></section>';
    return html;
  }

  function lineScoreHTML(g) {
    if (!g.line) return "";
    var L = g.line, order = L.order;
    var head = '<th>팀</th>' + L.innings.map(function (i) { return '<th>' + i + '</th>'; }).join("") + '<th class="tot">R</th><th class="tot">H</th><th class="tot">E</th><th class="tot">B</th>';
    var rows = order.map(function (team) {
      var t = L.teams[team];
      var cells = t.runs.map(function (v) { return '<td>' + esc(v) + '</td>'; }).join("");
      return '<tr' + (team === "두산" ? ' class="ds-row"' : '') + '><td>' + esc(team) + '</td>' + cells + '<td class="tot">' + esc(t.R) + '</td><td class="tot">' + esc(t.H) + '</td><td class="tot">' + esc(t.E) + '</td><td class="tot">' + esc(t.B) + '</td></tr>';
    }).join("");
    return '<div class="line-box scrollable"><h4 class="block-title">🧮 이닝별 스코어</h4><div class="line-scroll"><table class="line-table"><thead><tr>' + head + '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="line-foot">R 득점 · H 안타 · E 실책 · B 4사구(볼넷+몸에 맞는 공) · 출처: KBO 경기 기록(kbo-dashboard.co.kr)</div></div>';
  }

  function storyHTML(g) {
    var summary = g.summary.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join("");
    var hl = g.highlights.map(function (h) { return '<li>' + esc(h) + '</li>'; }).join("");
    var fanItems = g.fan.items.map(function (it) {
      return '<div class="fan-item"><div class="fi-title">' + esc(it.icon) + ' ' + esc(it.title) + '</div><div class="fi-text">' + esc(it.text) + '</div></div>';
    }).join("");
    var tagHtml = g.tags.map(function (t) { return '<span class="gc-tag">' + esc(TAG_LABEL(t)) + '</span>'; }).join("");
    var notes = Object.keys(g.tagNotes || {}).map(function (k) { return '<span class="tn"><b>' + esc(TAG_LABEL(k)) + '</b> · ' + esc(g.tagNotes[k]) + '</span>'; }).join("");
    var src = (g.sources || []).map(function (s) { return '<a class="news-link" style="margin-right:10px;font-size:12.5px;display:inline-block;margin-top:4px" href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' + esc(s.label) + ' →</a>'; }).join("");
    var mvpShortcut = (g.mvpCandidates && g.mvpCandidates.length)
      ? '<button type="button" class="mvp-shortcut" data-goto-tab="vote" aria-label="오늘의 두산 MVP 투표하러 가기"><span class="ms-emoji" aria-hidden="true">👑</span><span>오늘의 두산 MVP 투표하러 가기</span><span class="ms-arrow" aria-hidden="true">→</span></button>'
      : '';
    return '<div class="story-wrap">' + mvpShortcut + '<div class="story-grid">' +
      '<div class="story-summary">' + summary + '</div>' +
      '<div class="highlight-box"><h4 class="block-title">⭐ 이 경기의 포인트</h4><ul class="highlight-list">' + hl + '</ul></div>' +
      lineScoreHTML(g) +
      '<div class="fan-box"><div class="fan-note">💬 팬 반응 3단 요약 · ' + esc(g.fan.note) + '</div><div class="fan-items">' + fanItems + '</div></div>' +
      '<div><h4 class="block-title">🏷️ 이 경기에 붙은 태그 (' + g.tags.length + ')</h4><div class="gc-tags">' + tagHtml + '</div>' +
      (notes ? '<div class="tag-note-list" style="margin-top:8px">' + notes + '</div>' : '') + '</div>' +
      '<div><h4 class="block-title">🔗 출처 · 확인 링크</h4>' + src + '</div>' +
      '</div>' + mvpShortcut + '</div>';
  }

  function boxHTML(g) {
    if (!g.box) {
      return '<div class="box-empty">' + (g.cancelled ? "우천 취소된 경기라 박스스코어가 없어요." : "박스스코어가 아직 없어요.") + '</div>';
    }
    var hustle = g.hustlePlayer
      ? '<div class="hc-icon">👑</div><div><div class="hc-k">공식 허슬 플레이어 · 오늘의 MVP</div><div class="hc-v">' + esc(g.hustlePlayer.name) + '</div><div class="hc-note">' + esc(g.hustlePlayer.note || "") + '</div></div>'
      : '<div class="hc-icon">👑</div><div><div class="hc-k">공식 허슬 플레이어 · 오늘의 MVP</div><div class="hc-v pending">확인 전</div><div class="hc-note">' + esc(g.hustleNote) + '</div></div>';
    var mode = state.boxMode;
    var table = "";
    if (mode === "bat") {
      var rows = g.box.batters.map(function (b) {
        var isSub = !b.order || b.order === "—";
        return '<tr' + (isSub ? ' class="is-sub"' : '') + '>' +
          '<td>' + esc(isSub ? "—" : b.order) + '</td>' +
          '<td class="name">' + esc(b.name) + '</td>' +
          '<td>' + esc(b.pos || "—") + '</td>' +
          '<td>' + esc(b.ab) + '</td><td>' + esc(b.h) + '</td>' +
          '<td class="' + (+b.hr > 0 ? "hero-num" : "") + '">' + esc(b.hr) + '</td>' +
          '<td>' + esc(b.rbi) + '</td><td>' + esc(b.r) + '</td><td>' + esc(b.bb) + '</td><td>' + esc(b.so) + '</td><td>' + esc(b.sb) + '</td></tr>';
      }).join("");
      table = '<div class="table-wrap"><table class="box-table"><thead><tr><th>타순</th><th class="name">선수</th><th>포지션</th><th>타수</th><th>안타</th><th>홈런</th><th>타점</th><th>득점</th><th>볼넷/사구</th><th>삼진</th><th>도루</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    } else {
      var rowsP = g.box.pitchers.map(function (p) {
        var decCls = p.dec && p.dec !== "—" ? ' dec dec-' + esc(p.dec) : '';
        return '<tr>' +
          '<td class="name">' + esc(p.name) + '</td>' +
          '<td>' + esc(p.role || "—") + '</td>' +
          '<td>' + (p.dec && p.dec !== "—" ? '<span class="' + decCls + '">' + esc(p.dec) + '</span>' : "—") + '</td>' +
          '<td><b>' + esc(p.ip) + '이닝</b></td>' +
          '<td>' + esc(p.h) + '</td><td>' + esc(p.r) + '</td><td>' + esc(p.er) + '</td><td>' + esc(p.bb) + '</td>' +
          '<td class="' + (+p.so >= 9 ? "hero-num" : "") + '">' + esc(p.so) + '</td><td>' + esc(p.np) + '</td></tr>';
      }).join("");
      table = '<div class="table-wrap"><table class="box-table"><thead><tr><th class="name">선수</th><th>역할</th><th>결과</th><th>이닝</th><th>피안타</th><th>실점</th><th>자책</th><th>볼넷/사구</th><th>삼진</th><th>투구수</th></tr></thead><tbody>' + rowsP + '</tbody></table></div>';
    }
    return '<div class="story-grid">' +
      '<div class="hustle-card">' + hustle + '</div>' +
      '<div class="box-toolbar"><div class="box-switch">' +
        '<button type="button" data-box="bat" class="' + (mode === "bat" ? "is-active" : "") + '">타자 (' + g.box.batters.length + ')</button>' +
        '<button type="button" data-box="pit" class="' + (mode === "pit" ? "is-active" : "") + '">투수 (' + g.box.pitchers.length + ')</button>' +
      '</div><span style="font-size:12px;color:var(--muted)">' + esc(g.mmdd + " (" + g.day + ") 두산 " + (g.result === "취소" ? "" : g.dsScore + "-" + g.oppScore + " " + g.opp)) + '</span></div>' +
      table +
      '<p class="box-footnote">출처: KBO 경기 기록 기반 박스스코어(kbo-dashboard.co.kr)를 보도 기사와 교차 확인했습니다. · 이닝 표기는 KBO 표기(0.1이닝 = ⅓이닝, 0.2이닝 = ⅔이닝)입니다. · 볼넷/사구는 KBO 기록의 4사구(볼넷+몸에 맞는 공) 합계입니다. · 도루 등 확인되지 않은 칸은 <b>—</b>로 비워 두었으며, 배포 후 scripts/sync_season.py로 KBO 공식 박스스코어를 전수 수집하면 자동으로 채워집니다.</p>' +
      '</div>';
  }

  function videoCardHTML(v) {
    var cls = v.role === "공식 하이라이트" ? "" : (v.role === "잠실직캠" ? " fan" : " extra");
    var ch = v.channel || "";
    var badgeOk = v.role === "공식 하이라이트" ? (ch === "BEARS TV" ? "승리일 · BEARS TV 공식" : (ch === "KBO" ? "패배/무승부 · KBO 공식" : ch)) : (v.role === "잠실직캠" ? "BEARS TV 직캠" : v.role);
    return '<div class="video-card">' +
      '<div class="video-frame"><iframe src="https://www.youtube-nocookie.com/embed/' + esc(v.id) + '?rel=0" title="' + esc(v.title) + '" loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>' +
      '<div class="video-info"><div class="video-badge-row"><span class="video-badge' + cls + '">' + esc(badgeOk) + '</span><span class="video-badge ok">제목·채널 확인 2026-12-20</span></div>' +
      '<div class="video-title">' + esc(v.title) + '</div>' +
      '<div class="video-meta"><span>' + esc(ch) + '</span><a href="https://www.youtube.com/watch?v=' + esc(v.id) + '" target="_blank" rel="noopener noreferrer">유튜브에서 보기 →</a></div></div></div>';
  }

  function videoHTML(g) {
    var vids = [];
    if (g.videos.highlight) vids.push(g.videos.highlight);
    (g.videos.fancam || []).forEach(function (v) { vids.push(v); });
    (g.videos.extra || []).forEach(function (v) { vids.push(v); });
    if (!vids.length) {
      return '<div class="box-empty">' + (g.cancelled ? "우천 취소된 경기라 영상이 없어요." : "이 경기에 임베드된 영상이 아직 없어요.") + '</div>';
    }
    return '<div class="video-rule"><b>영상 임베드 규칙</b> — 이긴 날(<b>승</b>): BEARS TV(두산 베어스 공식) 하이라이트 + 잠실직캠 · 진 날(<b>패</b>): KBO 공식 하이라이트 · 무승부: KBO 공식 하이라이트. 임베드된 모든 영상은 제목·채널을 2026-12-20 기준으로 개별 확인했습니다.</div>' +
      '<div class="video-list" style="margin-top:12px">' + vids.map(videoCardHTML).join("") + '</div>';
  }

  function voteHTML(g) {
    if (!g.box || !g.mvpCandidates.length) {
      return '<div class="box-empty">이 경기에는 투표할 출전 선수 기록이 없어요.</div>';
    }
    var vc = voteCounts(g);
    var voted = !!vc.my;
    var live = vc.live;
    var showResults = voted || live;
    var leader = (vc.arr.slice().sort(function (a, b) { return b.votes - a.votes; })[0] || {}).name || "";
    var intro = '<div class="vote-intro"><b>👑 오늘의 두산 MVP 뽑기</b> — 이날 출전한 <b>두산 선수</b> 중 최고의 활약을 한 1명을 골라 주세요. <b>한 경기당 1표</b>만 행사할 수 있고, 투표 후에는 바꿀 수 없어요. ' + sourceBadgeHTML(live) + '</div>' +
      '<div class="vote-status ' + (voted ? "done" : "open") + '">' + (voted ? '✅ 투표 완료 · 1경기 1표 · 내 선택: ' + esc(vc.my) : '🗳️ 아직 투표하지 않았어요 · 1경기 1표') + '</div>';
    var groups = ["타자", "투수"].map(function (grp) {
      var list = vc.arr.filter(function (a) { return a.group === grp; });
      list.sort(function (a, b) { return b.votes - a.votes; });
      var rows = list.map(function (a) {
        var w = Math.max(2, Math.round(a.pct));
        return '<button type="button" class="vote-row' + (a.mine ? " is-me" : "") + (a.lead && showResults ? " is-leader" : "") + '" data-vote="' + esc(a.name) + '"' + (voted ? " disabled" : "") + '>' +
          '<span class="vote-name">' + (a.lead && showResults ? "👑 " : "") + esc(a.name) + ' <span class="vote-pos">' + esc(a.pos || "") + '</span></span>' +
          '<span class="vote-stat">' + esc(a.stat) + '</span>' +
          '<span class="vote-bar-wrap"><span class="vote-bar"><i style="width:' + (showResults ? w : 0) + '%"></i></span><span class="vote-pct">' + (showResults ? esc(a.pct.toFixed(1)) + "% · " + a.votes + "표" : (a.mine ? "내 선택" : "투표 전")) + '</span></span>' +
          '</button>';
      }).join("");
      return '<div class="vote-group"><div class="vote-group-title">' + esc(grp) + '</div><div class="vote-list">' + rows + '</div></div>';
    }).join("");
    var hint;
    if (live) {
      hint = vc.total > 0
        ? '현재 <b>' + vc.total + '표</b> 실시간 합산 · 1위 ' + esc(leader) + ' 👑'
        : '아직 표가 없어요 · ' + (voted ? '내 선택: ' + esc(vc.my) : '첫 표를 던져 보세요!') + ' · 실시간 합산';
    } else {
      hint = '현재 ' + (voted ? '<b>' + vc.total + '표</b> 집계 · 1위 ' + esc(leader) + ' 👑' : '투표 전 집계 숨김 (0표에서 시작)') + ' · 기기 저장(이 브라우저에만 저장)';
    }
    return intro +
      '<div class="vote-groups">' + groups + '</div>' +
      '<p class="vote-hint">' + hint + '</p>';
  }

  function renderModalBody(g) {
    var body = $("#modalBody");
    body.scrollTop = 0;
    if (state.modalTab === "story") body.innerHTML = storyHTML(g);
    else if (state.modalTab === "box") body.innerHTML = boxHTML(g);
    else if (state.modalTab === "video") body.innerHTML = videoHTML(g);
    else if (state.modalTab === "day") body.innerHTML = dayHTML(g.iso);
    else body.innerHTML = voteHTML(g);
    $$("#modalTabs .modal-tab").forEach(function (t) { t.setAttribute("aria-selected", t.dataset.tab === state.modalTab ? "true" : "false"); });
  }

  function renderModalFoot(g) {
    var foot = $("#modalFoot");
    if (g.cancelled) {
      foot.innerHTML = '<div class="reaction-title">공감 리액션 <span class="demo-note">우천 취소 경기에는 리액션을 열지 않았어요</span></div>';
      return;
    }
    var rc = reactionCounts(g);
    var live = !!rxLive[g.id];
    foot.innerHTML = '<div class="reaction-title"><span>공감 리액션 <span style="font-weight:600;color:var(--muted-2)">— 댓글 대신 7가지 마음으로 표현해요</span></span>' + sourceBadgeHTML(live) + '</div>' +
      '<div class="reaction-grid">' + rc.map(function (r) {
        return '<button type="button" class="react-btn' + (r.mine ? " is-mine" : "") + '" data-react="' + esc(r.def.id) + '" aria-pressed="' + (r.mine ? "true" : "false") + '">' +
          '<span class="emoji">' + esc(r.def.emoji) + '</span><span class="lbl">' + esc(r.def.label) + '</span><span class="num">' + r.count + '</span></button>';
      }).join("") + '</div>';
  }

  function bindModal() {
    $("#modalClose").addEventListener("click", closeGame);
    $("#modalBackdrop").addEventListener("mousedown", function (e) { if (e.target === $("#modalBackdrop")) closeGame(); });
    $("#modalTabs").addEventListener("click", function (e) {
      var t = e.target.closest(".modal-tab[data-tab]"); if (!t) return;
      var g = BY_ID[state.openGameId]; if (!g) return;
      state.modalTab = t.dataset.tab; renderModalBody(g);
    });
    $("#modalBody").addEventListener("click", function (e) {
      var og = e.target.closest("[data-open-game]");
      if (og) { openGame(og.dataset.openGame); return; }
      var g = BY_ID[state.openGameId]; if (!g) return;
      var gt = e.target.closest("button[data-goto-tab]");
      if (gt) { state.modalTab = gt.dataset.gotoTab; renderModalBody(g); return; }
      var bs = e.target.closest("button[data-box]");
      if (bs) { state.boxMode = bs.dataset.box; renderModalBody(g); return; }
      var vr = e.target.closest("button[data-vote]");
      if (vr) { if (vr.disabled) return; castVote(g, vr.dataset.vote); return; }
    });
    $("#modalFoot").addEventListener("click", function (e) {
      var g = BY_ID[state.openGameId]; if (!g) return;
      var b = e.target.closest("button[data-react]"); if (!b) return;
      toggleReaction(g, b.dataset.react);
    });
    var mh = $("#modalHead");
    if (mh) mh.addEventListener("click", function (e) {
      var st = e.target.closest("[data-stadium-toggle]");
      if (st) { toggleStadium(st.dataset.stadiumToggle); return; }
      var sh = e.target.closest("[data-share-game]");
      if (sh) {
        var iso = sh.dataset.shareGame;
        var url = SHARE_BASE + "?game=" + encodeURIComponent(iso);
        copyText(url, "🔗 공유 링크를 복사했어요: " + url);
        return;
      }
    });
  }

  // ======================================================================
  // 이스터에그 ① 로고 7번 연속 클릭 → 패스코드 → 플로팅 챗봇
  // ======================================================================
  // 로컬 데모 패스코드: 'ㅎㅈㅇㄷ' (앞뒤 공백 제거 후 정확히 일치). 서버 검증을 붙일 때는 BEARS_PASSCODE에서 판별.
  var EASTER_PASSCODE = "ㅎㅈㅇㄷ";
  function normPasscode(v) { return String(v == null ? "" : v).normalize("NFC").trim(); }

  function bindLogoEasterEgg() {
    var btn = $("#logoBtn");
    btn.addEventListener("click", function () {
      state.logoClicks++;
      clearTimeout(state.logoTimer);
      state.logoTimer = setTimeout(function () { state.logoClicks = 0; }, 5200);
      if (state.logoClicks >= 7) {
        state.logoClicks = 0; clearTimeout(state.logoTimer);
        openPassModal();
      }
    });
  }

  function openPassModal() {
    $("#passBackdrop").hidden = false;
    $("#passError").textContent = ""; $("#passInput").value = "";
    setTimeout(function () { $("#passInput").focus(); }, 30);
  }
  function closePassModal() { $("#passBackdrop").hidden = true; }
  function bindPassModal() {
    $("#passClose").addEventListener("click", closePassModal);
    $("#passBackdrop").addEventListener("mousedown", function (e) { if (e.target === $("#passBackdrop")) closePassModal(); });
    $("#passForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var v = normPasscode($("#passInput").value);
      verifyPasscode(v).then(function (ok) {
        if (ok) {
          closePassModal();
          openChat();
        } else {
          $("#passError").textContent = "앗, 패스코드가 맞지 않아. 다시 한 번 곰곰이 생각해 봐!";
          var body = $(".pass-body"); body.classList.remove("shake"); void body.offsetWidth; body.classList.add("shake");
          $("#passInput").select();
        }
      });
    });
  }
  function verifyPasscode(v) {
    v = normPasscode(v);
    if (!API_ENABLED) return Promise.resolve(v === EASTER_PASSCODE);
    // 배포 환경: 서버(functions/api/bears-chat.js)에서 패스코드 검증. 실패 시 로컬 규칙으로 폴백하지 않음.
    return apiPost("/api/bears-chat", { action: "verify", passcode: v }).then(function (r) { return !!r.ok; }).catch(function () { return false; });
  }

  // ---------- 챗봇 ----------
  var chatHistory = [];
  function openChat() {
    var w = $("#chatWidget");
    if (!state.chatOpen) {
      w.hidden = false;
      state.chatOpen = true;
      requestAnimationFrame(function () { w.classList.add("is-open"); });
      if (!chatHistory.length) {
        pushChat("bot", "안녕! 나는 베어스 로그의 곰돌이 친구야 🐻⚾\n2026 시즌 두산 베어스 경기라면 뭐든 물어봐 — 날짜(\"9월 30일 경기 어땠어?\"), 상황(\"끝내기 이긴 날\"), 선수(\"곽빈\", \"양의지\"), 박스스코어 숫자 계산(\"곽빈 단일경기 최다 삼진 경기\", \"곽빈 시즌 누적 삼진\"), 연속·연투 기록(\"김택연 연투 기록\", \"박준순 최다 연속 안타 경기\", \"박준순 연속 멀티\", \"두산 최다 연승\"), 그리고 BEARS TV 콘텐츠·뉴스·인터뷰·국제전·KBO 이벤트 검색(\"두런두런\", \"시구 비하인드\", \"정수빈 인터뷰\", \"아시안게임 일본\", \"상무\", \"올스타\")까지 전부 정확하게 찾아 줄게! 결과는 하나도 자르지 않고 전부 보여줘.\n(지금은 로컬 데모 모드라 실제 Gemini 호출 없이, 이 아카이브에 수록된 144경기 박스스코어와 콘텐츠·뉴스 데이터만으로 대답해. · v4.1 추가: \"양의지 vs 구창모\" 맞대결(BvP), \"곽빈 엔트리\" 등록·말소 이력, \"두산 승률\" 팀 승률 종합도 물어봐!)");
        renderChatSuggest();
      }
    }
    setTimeout(function () { var i = $("#chatInput"); if (i) i.focus(); }, 220);
  }
  function closeChat() {
    var w = $("#chatWidget");
    w.classList.remove("is-open"); state.chatOpen = false;
    setTimeout(function () { if (!state.chatOpen) w.hidden = true; }, 230);
  }
  // v2.1: 챗봇 결과 목록(버튼)까지 렌더링 — 결과 건수 제한 없음
  function chatMsgHTML(m) {
    var hasList = !!(m.list && m.list.items && m.list.items.length);
    var html = esc(m.text);
    if (hasList) {
      html += '<div class="chat-list-wrap">' +
        (m.list.title ? '<div class="chat-list-title">' + esc(m.list.title) + '</div>' : '') +
        '<div class="chat-list" role="group" aria-label="' + esc(m.list.title || "결과 목록") + '">' +
        m.list.items.map(function (it) {
          var inner = (it.rank ? '<span class="ci-rank">' + esc(it.rank) + '</span>' : '') +
            '<span class="ci-body"><span class="ci-main">' + esc(it.main) + '</span>' +
            (it.meta ? '<span class="ci-meta">' + esc(it.meta) + '</span>' : '') +
            '</span>';
          if (it.href) return '<a class="chat-item chat-link' + (it.top ? ' is-top' : '') + '" href="' + esc(it.href) + '" target="_blank" rel="noopener noreferrer">' + inner + '</a>';
          return '<button type="button" class="chat-item' + (it.top ? ' is-top' : '') + '" data-open-game="' + esc(it.gameId) + '">' + inner + '</button>';
        }).join("") +
        '</div></div>';
    }
    if (m.action) {
      html += '<div class="chat-act"><button type="button" data-open-game="' + esc(m.action.gameId) + '">' + esc(m.action.label) + '</button></div>';
    }
    return '<div class="chat-msg ' + m.who + (hasList ? ' has-list' : '') + '">' + html + '</div>';
  }
  function pushChat(who, text, action, list) {
    var m = { who: who, text: text, action: action || null, list: list || null };
    chatHistory.push(m);
    var box = $("#chatMessages");
    if (!box) return;
    var tmp = document.createElement("div");
    tmp.innerHTML = chatMsgHTML(m);
    while (tmp.firstChild) box.appendChild(tmp.firstChild);
    box.scrollTop = box.scrollHeight;
  }
  function renderChatMessages() {
    var box = $("#chatMessages");
    if (!box) return;
    box.innerHTML = chatHistory.map(chatMsgHTML).join("");
    box.scrollTop = box.scrollHeight;
  }
  function renderChatSuggest() {
    var qs = ["9월 30일 경기 어땠어?", "곽빈 최고의 경기 찾아줘", "끝내기 이긴 날 알려줘", "역전승만 보여줘", "곽빈 단일경기 최다 삼진 경기", "양의지 이번 시즌 홈런 몇 개"];
    $("#chatSuggest").innerHTML = qs.map(function (q) { return '<button type="button" data-cq="' + esc(q) + '">' + esc(q) + '</button>'; }).join("");
  }
  function bindChat() {
    $("#chatClose").addEventListener("click", closeChat);
    $("#chatForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var input = $("#chatInput"); var q = input.value.trim(); if (!q) return;
      input.value = ""; pushChat("user", q);
      if (API_ENABLED) {
        apiPost("/api/bears-chat", { action: "chat", message: q, passcode: "session-verified" }).then(function (r) {
          pushChat("bot", r.reply || "음… 대답을 불러오지 못했어.", r.gameId ? { gameId: r.gameId, label: "이 경기 열어보기 →" } : null, null);
        }).catch(function (err) {
          if (String(err && err.message).indexOf("429") !== -1) pushChat("bot", "오늘은 곰돌이 친구가 할 말을 다 썼어! 내일 다시 만나자 🐻💤");
          else { var lr = localChatReply(q); pushChat("bot", lr.text, lr.action, lr.list); }
        });
      } else {
        setTimeout(function () { var lr = localChatReply(q); pushChat("bot", lr.text, lr.action, lr.list); }, 180);
      }
    });
    $("#chatSuggest").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-cq]"); if (!b) return;
      var i = $("#chatInput"); i.value = b.dataset.cq; $("#chatForm").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    });
    $("#chatMessages").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-open-game]"); if (!b) return;
      var id = b.dataset.openGame; if (BY_ID[id]) { closeChat(); openGame(id); }
    });
  }

  // ======================================================================
  // 🧮 박스스코어 숫자 비교·집계 엔진 (로컬 계산 · 제미나이 호출 0회) — v2.1
  //   data의 144경기 box.pitchers / box.batters / line을 실시간 집계한다.
  //   · 선수 단일경기 최다/최소 · 시즌 누적 · 숫자 조건(이상/초과/이하/미만/멀티)
  //   · 팀 단일경기 최다/최소 · 선수 이름 없는 전체 선수 랭킹 · 결과 전체 표시
  // ======================================================================
  var ROLE_MAP = {};
  GAMES.forEach(function (g) {
    if (!g.box) return;
    g.box.pitchers.forEach(function (p) { (ROLE_MAP[p.name] || (ROLE_MAP[p.name] = { pit: 0, bat: 0 })).pit++; });
    g.box.batters.forEach(function (b) { (ROLE_MAP[b.name] || (ROLE_MAP[b.name] = { pit: 0, bat: 0 })).bat++; });
  });
  var PLAYER_ALIAS = {};
  Object.keys(SYN).forEach(function (k) {
    var syn = SYN[k]; if (!syn || !syn.terms) return;
    for (var t = 0; t < syn.terms.length; t++) { if (ROLE_MAP[syn.terms[t]]) PLAYER_ALIAS[norm(k)] = syn.terms[t]; }
  });
  var ALL_PLAYER_NAMES = Object.keys(ROLE_MAP).sort(function (a, b) { return b.length - a.length; });

  function toInt(v) { var n = parseInt(String(v == null ? "" : v).replace(/[^0-9]/g, ""), 10); return isNaN(n) ? 0 : n; }
  function ipToOutsJS(s) {
    var m = String(s == null ? "" : s).trim().match(/^(\d+)(?:\s*[.]([0-2])|\s*(1\/3|2\/3))?$/);
    if (!m) return 0;
    var o = (+m[1]) * 3;
    if (m[2]) o += +m[2];
    else if (m[3] === "1/3") o += 1; else if (m[3] === "2/3") o += 2;
    return o;
  }
  function outsToIpJS(o) {
    o = Math.max(0, Math.round(o));
    var w = Math.floor(o / 3), r = o % 3;
    return w + (r === 1 ? " 1/3" : r === 2 ? " 2/3" : "") + "이닝";
  }
  var STAT_UNITS = { r: "실점", er: "자책", h_p: "피안타", hr_p: "피홈런", h_b: "안타", hr_b: "홈런", rbi: "타점", r_b: "득점", ab: "타수", e: "실책" };
  function fmtStat(stId, side, v) {
    if (stId === "ip") return outsToIpJS(v);
    if (stId === "so") return v + (side === "bat" ? "삼진" : "탈삼진");
    if (stId === "bb") return v + "사구";
    if (stId === "np") return v + "구";
    return v + (STAT_UNITS[stId] || "");
  }
  function statLabel(stId, side) {
    if (stId === "so") return side === "bat" ? "삼진(당한)" : "탈삼진";
    if (stId === "bb") return "4사구(볼넷+사구)";
    var l = { ip: "이닝", r: "실점", er: "자책점", h_p: "피안타", hr_p: "피홈런", np: "투구수", h_b: "안타", hr_b: "홈런", rbi: "타점", r_b: "득점", ab: "타수", e: "실책" }[stId];
    return l || stId;
  }
  function teamLabel(stId, side) {
    if (stId === "r_b") return "득점";
    if (stId === "r") return "실점";
    if (stId === "so") return side === "bat" ? "타자 삼진" : "투수진 탈삼진";
    if (stId === "bb") return side === "bat" ? "타자 4사구" : "투수진 4사구";
    return statLabel(stId, side);
  }
  var STAT_DEFS = {
    so:   { sides: { pit: 1, bat: 1 }, pv: function (p) { return toInt(p.so); }, bv: function (b) { return toInt(b.so); }, offP: "SO", offB: "SO" },
    ip:   { sides: { pit: 1 }, pv: function (p) { return ipToOutsJS(p.ip); }, offP: "IP" },
    r:    { sides: { pit: 1 }, pv: function (p) { return toInt(p.r); }, offP: "R" },
    er:   { sides: { pit: 1 }, pv: function (p) { return toInt(p.er); }, offP: "ER" },
    h_p:  { sides: { pit: 1 }, pv: function (p) { return toInt(p.h); }, offP: "H" },
    hr_p: { sides: { pit: 1 }, pv: function (p) { return toInt(p.hr); }, offP: "HR" },
    bb:   { sides: { pit: 1, bat: 1 }, pv: function (p) { return toInt(p.bb); }, bv: function (b) { return toInt(b.bb); } },
    np:   { sides: { pit: 1 }, pv: function (p) { return toInt(p.np); }, offP: "NP" },
    h_b:  { sides: { bat: 1 }, bv: function (b) { return toInt(b.h); }, offB: "H" },
    hr_b: { sides: { bat: 1 }, bv: function (b) { return toInt(b.hr); }, offB: "HR" },
    rbi:  { sides: { bat: 1 }, bv: function (b) { return toInt(b.rbi); }, offB: "RBI" },
    r_b:  { sides: { bat: 1 }, bv: function (b) { return toInt(b.r); }, offB: "R" },
    ab:   { sides: { bat: 1 }, bv: function (b) { return toInt(b.ab); }, offB: "AB" },
    e:    { sides: {} },
    sb:   { sides: {}, unsupported: 1 }
  };
  var STAT_KW_LIST = [
    ["피홈런", "hr_p"], ["피안타", "h_p"], ["탈삼진", "so", "pit"], ["스트라이크아웃", "so", "pit"],
    ["자책점", "er"], ["자책", "er"], ["투구수", "np"], ["구수", "np"], ["이닝", "ip"],
    ["실점", "r"], ["홈런", "hr_b"], ["타점", "rbi"], ["득점", "r_b"], ["안타", "h_b"],
    ["볼넷", "bb"], ["사사구", "bb"], ["4사구", "bb"], ["포볼", "bb"], ["몸에맞는공", "bb"],
    ["삼진", "so"], ["타수", "ab"], ["실책", "e"], ["도루", "sb"]
  ].sort(function (a, b) { return b[0].length - a[0].length; });

  function detectStat(nq0) {
    var kNum = nq0.match(/(\d+)k(?=$|[^a-z])/);
    if (kNum) return { id: "so", kw: "k", idx: kNum.index + kNum[1].length, sideHint: "pit" };
    for (var i = 0; i < STAT_KW_LIST.length; i++) {
      var e = STAT_KW_LIST[i], idx = nq0.indexOf(e[0]);
      if (idx !== -1) return { id: e[1], kw: e[0], idx: idx, sideHint: e[2] || null };
    }
    if (/(^|[^a-z])k($|[^a-z])/.test(nq0)) return { id: "so", kw: "k", idx: nq0.indexOf("k"), sideHint: "pit" };
    return null;
  }
  function detectPlayerName(nq0) {
    for (var i = 0; i < ALL_PLAYER_NAMES.length; i++) {
      if (nq0.indexOf(norm(ALL_PLAYER_NAMES[i])) !== -1) return ALL_PLAYER_NAMES[i];
    }
    var ak = Object.keys(PLAYER_ALIAS);
    for (var j = 0; j < ak.length; j++) {
      if (ak[j].length >= 2 && nq0.indexOf(ak[j]) !== -1) return PLAYER_ALIAS[ak[j]];
    }
    return null;
  }
  function playerRole(name) {
    var p = PLAYER_BY_NAME[name];
    if (p) return p.group === "투수" ? "pit" : "bat";
    var r = ROLE_MAP[name];
    if (!r) return null;
    if (r.pit && !r.bat) return "pit";
    if (r.bat && !r.pit) return "bat";
    return r.pit >= r.bat ? "pit" : "bat";
  }
  function resolveSide(nq0, st, pl) {
    var def = STAT_DEFS[st.id];
    if (!def || !def.sides) return null;
    var hasP = !!def.sides.pit, hasB = !!def.sides.bat;
    if (!hasP && !hasB) return null;
    if (hasP && !hasB) return "pit";
    if (hasB && !hasP) return "bat";
    if (st.sideHint) return st.sideHint;
    if (pl) { var r = playerRole(pl); if (r) return r; }
    if (/타자|타선|타격|당한|먹은|헛스윙|안타친|홈런친|쳐|쳤|때린/.test(nq0)) return "bat";
    if (/투수|마운드|피칭|등판|선발|불펜/.test(nq0)) return "pit";
    return st.id === "bb" ? "bat" : "pit";
  }
  function detectDir(nq0) {
    if (/최소|최저|최하|가장적|제일적|적은|적게|가장낮|제일낮|낮은|미니멈/.test(nq0)) return "min";
    if (/최다|최고|최대|가장많|제일많|많은|많이|1위|베스트|탑|높은|가장높|제일높/.test(nq0)) return "max";
    return null;
  }
  function isCumQuery(nq0) { return /시즌|올해|올시즌|누적|합계|합산|총|다합|모두합|합치면|몇개|얼마|총계/.test(nq0); }
  function opWordToSym(w) {
    if (!w) return null;
    if (/초과|넘는|넘/.test(w)) return ">";
    if (/미만/.test(w)) return "<";
    if (/이하/.test(w)) return "<=";
    if (/이상/.test(w)) return ">=";
    return null;
  }
  function opLabel(op) { return { ">=": "이상", ">": "초과", "<=": "이하", "<": "미만" }[op] || ""; }
  function cmpVal(v, cond) {
    if (cond.op === ">=") return v >= cond.val;
    if (cond.op === ">") return v > cond.val;
    if (cond.op === "<=") return v <= cond.val;
    if (cond.op === "<") return v < cond.val;
    return v === cond.val;
  }
  function parseCond(nq0, st, side) {
    if (st.id === "sb" || st.id === "e") return null;
    if (st.id === "hr_b" && /멀티홈런|연타석홈런|투홈런/.test(nq0)) return { op: ">=", val: 2, txt: "2홈런 이상" };
    if (st.id === "h_b" && /멀티히트|멀티안타/.test(nq0)) return { op: ">=", val: 2, txt: "2안타 이상" };
    if (st.id === "r" && /무실점/.test(nq0)) return { op: "<=", val: 0, txt: "무실점" };
    if (st.id === "er" && /무자책/.test(nq0)) return { op: "<=", val: 0, txt: "무자책" };
    var kw = st.kw, idx = nq0.indexOf(kw);
    if (idx === -1) return null;
    var prefix = nq0.slice(0, idx), suffix = nq0.slice(idx + kw.length);
    var unit = "(?:개|번|회|점|이닝|구|타수|명)?";
    var ops = "(이상|초과|이하|미만|넘는|넘|이상인|이하인|미만인)?";
    var pm = prefix.match(new RegExp("(\\d+)" + unit + ops + "$"));
    var pVal = pm ? +pm[1] : null, pOp = pm && pm[2] ? pm[2] : null;
    var sLead = suffix.match(/^(이상|초과|이하|미만|넘는|넘|이상인|이하인|미만인)/);
    if (!pOp && sLead) pOp = sLead[1];
    var sm = suffix.match(new RegExp("^(\\d+)" + unit + ops));
    var sVal = sm ? +sm[1] : null, sOp = sm && sm[2] ? sm[2] : null;
    var sRest = sm ? suffix.slice(sm[0].length) : "";
    if (sVal != null && !sOp && /^(위|순위|번째)/.test(sRest)) sVal = null;
    var valRaw = null, word = null;
    if (sVal != null && sOp) { valRaw = sVal; word = sOp; }
    else if (pVal != null && pVal <= 200) { valRaw = pVal; word = pOp; }
    else if (sVal != null && sVal <= 200) { valRaw = sVal; word = sOp; }
    if (valRaw == null || valRaw > 200) return null;
    var op = opWordToSym(word);
    if (!op) op = valRaw === 0 ? "<=" : ">=";
    var val = st.id === "ip" ? valRaw * 3 : valRaw;
    return { op: op, val: val, raw: valRaw, txt: fmtStat(st.id, side, val) + " " + opLabel(op) };
  }
  function haOppText(g) { return g.mmdd + " (" + g.day + ") " + (g.ha === "홈" ? "홈 vs " : "원정 @ ") + g.opp; }
  function scoreFull(g) { return g.cancelled ? "우천취소" : "두산 " + g.dsScore + ":" + g.oppScore + " " + g.result; }
  function pitcherLine(p) {
    var s = p.ip + "이닝 " + p.r + "실점";
    if (toInt(p.er) !== toInt(p.r)) s += "(" + p.er + "자책)";
    s += " · " + p.so + "탈삼진";
    if (p.dec && p.dec !== "—") s += " (" + p.dec + ")";
    return s;
  }
  function batterLine(b) { return b.ab + "타수 " + b.h + "안타 · " + b.hr + "홈런 " + b.rbi + "타점 " + b.r + "득점"; }
  function sumField(arr, f) { var s = 0; for (var i = 0; i < arr.length; i++) s += toInt(arr[i][f]); return s; }
  function teamStatValue(g, statId, side) {
    if (!g.box || !g.line) return null;
    var ds = g.line.teams["두산"] || {}, opp = null, k;
    for (k in g.line.teams) { if (k !== "두산") { opp = g.line.teams[k]; break; } }
    if (statId === "e") return toInt(ds.E);
    if (statId === "r_b") return g.dsScore;
    if (statId === "r") return g.oppScore;
    if (statId === "h_b") return toInt(ds.H);
    if (statId === "hr_b") return sumField(g.box.batters, "hr");
    if (statId === "h_p") return opp ? toInt(opp.H) : 0;
    if (statId === "hr_p") return sumField(g.box.pitchers, "hr");
    if (statId === "so") return side === "bat" ? sumField(g.box.batters, "so") : sumField(g.box.pitchers, "so");
    if (statId === "bb") return side === "bat" ? sumField(g.box.batters, "bb") : sumField(g.box.pitchers, "bb");
    if (statId === "er") return sumField(g.box.pitchers, "er");
    if (statId === "ab") return sumField(g.box.batters, "ab");
    if (statId === "rbi") return sumField(g.box.batters, "rbi");
    if (statId === "np") return sumField(g.box.pitchers, "np");
    if (statId === "ip") { var o = 0; g.box.pitchers.forEach(function (p) { o += ipToOutsJS(p.ip); }); return o; }
    return null;
  }
  function buildPlayerEntries(name, statId, side) {
    var def = STAT_DEFS[statId], out = [];
    if (!def) return out;
    GAMES.forEach(function (g) {
      if (!g.box || g.cancelled) return;
      if (side === "pit" && def.pv) g.box.pitchers.forEach(function (p) { if (p.name === name) out.push({ game: g, value: def.pv(p), who: name, role: "pit", raw: p }); });
      else if (side === "bat" && def.bv) g.box.batters.forEach(function (b) { if (b.name === name) out.push({ game: g, value: def.bv(b), who: name, role: "bat", raw: b }); });
    });
    return out;
  }
  function buildAllEntries(statId, side) {
    var def = STAT_DEFS[statId], out = [];
    if (!def) return out;
    GAMES.forEach(function (g) {
      if (!g.box || g.cancelled) return;
      if (side === "pit" && def.pv) g.box.pitchers.forEach(function (p) { out.push({ game: g, value: def.pv(p), who: p.name, role: "pit", raw: p }); });
      else if (side === "bat" && def.bv) g.box.batters.forEach(function (b) { out.push({ game: g, value: def.bv(b), who: b.name, role: "bat", raw: b }); });
    });
    return out;
  }
  function buildTeamEntries(statId, side) {
    var out = [];
    GAMES.forEach(function (g) {
      if (!g.box || !g.line || g.cancelled) return;
      var v = teamStatValue(g, statId, side);
      if (v != null) out.push({ game: g, value: v, who: "두산", role: "team" });
    });
    return out;
  }
  function filterScope(entries, dateKey, month) {
    return entries.filter(function (e) {
      if (dateKey && e.game.key !== dateKey) return false;
      if (month && e.game.month !== month) return false;
      return true;
    });
  }
  function sortEntries(entries, dir) {
    var arr = entries.slice().sort(function (a, b) {
      if (a.value !== b.value) return dir === "min" ? a.value - b.value : b.value - a.value;
      return a.game.iso < b.game.iso ? -1 : a.game.iso > b.game.iso ? 1 : 0;
    });
    var prev = null, pr = 0;
    arr.forEach(function (e, i) { if (prev === null || e.value !== prev) { pr = i + 1; prev = e.value; } e.rank = pr; });
    return arr;
  }
  function entryDetail(e, stId, side) {
    if (e.role === "pit") {
      var p = e.raw, a = [];
      if (stId !== "ip") a.push(p.ip + "이닝");
      if (stId !== "r") a.push(p.r + "실점");
      if (stId !== "er" && toInt(p.er) !== toInt(p.r)) a.push(p.er + "자책");
      if (stId !== "h_p") a.push(p.h + "피안타");
      if (stId !== "so") a.push(p.so + "탈삼진");
      if (p.dec && p.dec !== "—") a.push(p.dec);
      return a.join(" · ");
    }
    if (e.role === "bat") {
      var b = e.raw, c = [];
      if (stId !== "ab") c.push(b.ab + "타수");
      if (stId !== "h_b") c.push(b.h + "안타");
      if (stId !== "hr_b" && toInt(b.hr) > 0) c.push(b.hr + "홈런");
      if (stId !== "rbi" && toInt(b.rbi) > 0) c.push(b.rbi + "타점");
      if (stId !== "r_b" && toInt(b.r) > 0) c.push(b.r + "득점");
      return c.join(" · ");
    }
    var g = e.game, ds = (g.line && g.line.teams["두산"]) || {}, t = [];
    if (stId !== "h_b" && ds.H != null) t.push("두산 " + ds.H + "안타");
    if (stId !== "e" && ds.E != null) t.push("실책 " + ds.E);
    return t.join(" · ");
  }
  function rankRows(sorted, stId, side, compact) {
    return sorted.map(function (e) {
      var main = fmtStat(stId, side, e.value) + " · " + (e.role === "team" ? "두산" : e.who);
      var meta = haOppText(e.game) + " · " + scoreFull(e.game);
      if (!compact) { var d = entryDetail(e, stId, side); if (d) meta += " · " + d; }
      return { gameId: e.game.id, rank: e.rank + "위", main: main, meta: meta, top: e.rank === 1 };
    });
  }
  function dateRows(sorted, stId, side) {
    return sorted.map(function (e) {
      var d = entryDetail(e, stId, side);
      return { gameId: e.game.id, main: haOppText(e.game) + " · " + scoreFull(e.game), meta: fmtStat(stId, side, e.value) + (d ? " · " + d : ""), top: e.rank === 1 };
    });
  }
  function tiePhrase(sorted) {
    var n = sorted.filter(function (e) { return e.rank === 1; }).length;
    return n > 1 ? "공동 1위 " + n + "건(전부 위에 표시)" : "단독 1위";
  }
  function topSentence(sorted, stId, side, dir) {
    var top = sorted[0];
    var who = top.role === "team" ? "" : top.who + " ";
    return (dir === "min" ? "최소" : "최다") + " 기록은 " + fmtStat(stId, side, top.value) + " — " + who + "(" + haOppText(top.game) + " · " + scoreFull(top.game) + ") · " + tiePhrase(sorted);
  }
  function periodLabel(dateKey, month) {
    if (dateKey) { var p = dateKey.split("/"); return (+p[0]) + "월 " + (+p[1]) + "일 경기"; }
    if (month) return "2026 정규시즌 " + month + "월";
    return "2026 정규시즌";
  }
  function gwa(s) { var t = String(s || ""); if (!t) return t + "과"; var c = t.charCodeAt(t.length - 1); if (c >= 0xAC00 && c <= 0xD7A3) return t + ((c - 0xAC00) % 28 ? "과" : "와"); return t + "과"; }
  function officialCheck(name, stId, side, total) {
    var p = PLAYER_BY_NAME[name];
    if (!p || !p.stats) return null;
    var def = STAT_DEFS[stId];
    if (!def) return null;
    if (stId === "bb") {
      if (side === "bat" && p.stats.BB != null && p.stats.HBP != null && toInt(p.stats.BB) + toInt(p.stats.HBP) === total) {
        return "KBO 공식 BB " + p.stats.BB + " + HBP " + p.stats.HBP + " 합과 일치";
      }
      return null;
    }
    var key = side === "pit" ? def.offP : def.offB;
    if (!key || p.stats[key] == null) return null;
    var offStr = String(p.stats[key]);
    if (stId === "ip") {
      var oo = ipToOutsJS(offStr);
      return oo === total ? "KBO 공식 기록 " + gwa(outsToIpJS(oo)) + " 일치" : "박스스코어 합산 " + outsToIpJS(total) + " (KBO 공식 " + outsToIpJS(oo) + ")";
    }
    var offNum = toInt(offStr);
    return offNum === total ? "KBO 공식 기록 " + gwa(fmtStat(stId, side, offNum)) + " 일치" : "박스스코어 합산 " + fmtStat(stId, side, total) + " (KBO 공식 " + fmtStat(stId, side, offNum) + ")";
  }
  function sideMismatchReply(pl, stId, side) {
    var role = playerRole(pl);
    if (role === "pit" && side === "bat") return { text: pl + " 선수는 투수라서 타격 기록(" + statLabel(stId, "bat") + ")은 이 아카이브에 없어. 투수 기록은 탈삼진·이닝·실점·자책점·피안타·피홈런·4사구·투구수를 정확히 계산해 줄게! (예: \"" + pl + " 단일경기 최다 탈삼진 경기\", \"" + pl + " 시즌 누적 삼진\")" };
    if (role === "bat" && side === "pit") return { text: pl + " 선수는 타자라서 투수 기록(" + statLabel(stId, "pit") + ")은 이 아카이브에 없어. 타자 기록은 안타·홈런·타점·득점·타수·삼진·4사구를 정확히 계산해 줄게! (예: \"" + pl + " 이번 시즌 홈런 몇 개\", \"" + pl + " 멀티홈런 경기\")" };
    return null;
  }

  function numericChatReply(q, nq, dateKey) {
    var st = detectStat(nq);
    if (!st) return null;
    var pl = detectPlayerName(nq);
    var teamFlag = !pl && (/팀/.test(nq) || /타선|마운드|투수진|불펜진|수비진/.test(nq) || (/두산/.test(nq) && /득점|실점|실책|피안타/.test(nq)));
    if (st.id === "e" && !pl) teamFlag = true;
    if (!pl && !teamFlag && /무실점호투/.test(nq)) return null; // 상황 태그 검색으로
    if (st.id === "sb") {
      if (pl || teamFlag) return { text: "도루 기록은 이 아카이브 박스스코어에 대부분 '—'로 비어 있어 정확히 집계할 수 없어. 미안! 안타·홈런·타점·득점·삼진·볼넷(4사구)·타수처럼 채워진 기록은 전부 정확히 계산해 줄게." };
      return null;
    }
    var def = STAT_DEFS[st.id];
    if (!def) return null;
    var side = resolveSide(nq, st, pl);
    var dir = detectDir(nq);
    var cond = parseCond(nq, st, side || "pit");
    if (!pl && !teamFlag && !dir && !cond) return null; // 태그/상황 검색으로
    if (/통산/.test(nq) && (pl || teamFlag)) return { text: "숫자 엔진은 2026 정규시즌 144경기 박스스코어만 계산해. 통산 기록은 계산할 수 없으니 '곽빈 시즌 누적 삼진'처럼 2026 시즌 기준으로 물어봐! 🐻" };
    var month = null;
    if (!dateKey) { var mm = nq.match(/(\d{1,2})월/); if (mm) { var mv = +mm[1]; if (mv >= 3 && mv <= 10) month = mv; } }
    var scope = periodLabel(dateKey, month);

    if (pl) {
      var role = playerRole(pl);
      var dsides = def.sides || {};
      if (role === "pit" && dsides.bat && !dsides.pit) return sideMismatchReply(pl, st.id, "bat");
      if (role === "bat" && dsides.pit && !dsides.bat) return sideMismatchReply(pl, st.id, "pit");
      if (st.id === "so" && role === "bat" && side === "pit") return { text: pl + " 선수는 타자라서 '탈삼진'(투수 기록)은 없어. 타자가 당한 삼진은 \"" + pl + " 시즌 누적 삼진\"처럼 '삼진'으로 물어보면 정확히 계산해 줄게!" };
      if (st.id === "so" && role === "pit" && side === "bat") return { text: pl + " 선수는 투수라서 타자 삼진(당한) 기록은 없어. \"" + pl + " 시즌 누적 탈삼진\"처럼 '탈삼진·삼진'으로 물어보면 정확히 계산해 줄게!" };
      if (!side) return { text: statLabel(st.id, "pit") + "은 팀 단위 기록으로만 집계했어. \"팀 최다 " + statLabel(st.id, "pit") + "\"처럼 물어봐!" };
      var entriesP = filterScope(buildPlayerEntries(pl, st.id, side), dateKey, month);
      var lbl = statLabel(st.id, side);
      var roleWordP = side === "pit" ? "투수" : "타자";
      if (!entriesP.length) return { text: scope + " " + pl + " 선수의 " + lbl + " 기록을 이 아카이브 박스스코어에서 찾지 못했어." };
      if (cond) {
        var hitP = entriesP.filter(function (e) { return cmpVal(e.value, cond); });
        if (!hitP.length) {
          var vals = entriesP.map(function (e) { return e.value; });
          return { text: scope + " " + pl + " " + lbl + " " + cond.txt + " 경기는 없어. (" + pl + " " + entriesP.length + "경기 범위: " + fmtStat(st.id, side, Math.min.apply(null, vals)) + " ~ " + fmtStat(st.id, side, Math.max.apply(null, vals)) + ")" };
        }
        var dirPc = (cond.op === "<" || cond.op === "<=") ? "min" : "max";
        var sortedPc = sortEntries(hitP, dirPc);
        var titlePc = pl + " " + cond.txt + " 경기";
        return {
          text: titlePc + " — 총 " + sortedPc.length + "경기 찾았어! (" + scope + " 박스스코어 기준)\n" + topSentence(sortedPc, st.id, side, dirPc) + "\n아래 전체 " + sortedPc.length + "건을 누르면 해당 경기 상세가 바로 열려!",
          list: { title: titlePc + " · 전체 " + sortedPc.length + "건", items: rankRows(sortedPc, st.id, side, false) }
        };
      }
      if (dir) {
        var sortedPd = sortEntries(entriesP, dir);
        var topP = sortedPd[0];
        var wordP = dir === "min" ? "최소" : "최다";
        return {
          text: scope + " " + pl + " 단일경기 " + wordP + " " + lbl + " 기록은 " + fmtStat(st.id, side, topP.value) + " — " + haOppText(topP.game) + " (" + scoreFull(topP.game) + " · " + (topP.role === "pit" ? pitcherLine(topP.raw) : batterLine(topP.raw)) + "). " + tiePhrase(sortedPd) +
                "\n" + pl + " " + entriesP.length + "경기 전체를 " + lbl + " " + (dir === "min" ? "적은" : "많은") + " 순으로 정렬했어 — 아래 전체 " + sortedPd.length + "건.",
          list: { title: pl + " " + lbl + " 순위 · 전체 " + sortedPd.length + "건", items: rankRows(sortedPd, st.id, side, false) }
        };
      }
      var totalP = entriesP.reduce(function (a, e) { return a + e.value; }, 0);
      var withValP = entriesP.filter(function (e) { return e.value > 0; });
      var sortedPk = sortEntries(withValP, "max");
      var offP = (!dateKey && !month) ? officialCheck(pl, st.id, side, totalP) : null;
      var txtPk = scope + " " + pl + " " + roleWordP + " " + lbl + " 누적 합계는 " + fmtStat(st.id, side, totalP) + "이야. (박스스코어 " + entriesP.length + "경기 합산" + (offP ? " · " + offP : "") + ")";
      if (sortedPk.length) txtPk += "\n기록이 나온 경기 " + sortedPk.length + "경기 전부야 (값 높은 순 · 아래 전체 " + sortedPk.length + "건을 누르면 경기 상세가 열려).";
      else txtPk += "\n기록이 나온 경기는 없어.";
      return { text: txtPk, list: sortedPk.length ? { title: pl + " " + lbl + " 기록 경기 · 전체 " + sortedPk.length + "건", items: dateRows(sortedPk, st.id, side) } : null };
    }

    if (teamFlag) {
      var tSide = side || "pit";
      var entriesT = filterScope(buildTeamEntries(st.id, tSide), dateKey, month);
      var tlbl = teamLabel(st.id, tSide);
      if (!entriesT.length) return { text: "두산 팀 " + tlbl + " 기록을 이 아카이브에서 계산하지 못했어." };
      if (cond) {
        var hitT = entriesT.filter(function (e) { return cmpVal(e.value, cond); });
        if (!hitT.length) {
          var valsT = entriesT.map(function (e) { return e.value; });
          return { text: scope + " 두산 팀 " + cond.txt + " 경기는 없어. (" + entriesT.length + "경기 범위: " + fmtStat(st.id, tSide, Math.min.apply(null, valsT)) + " ~ " + fmtStat(st.id, tSide, Math.max.apply(null, valsT)) + ")" };
        }
        var dirTc = (cond.op === "<" || cond.op === "<=") ? "min" : "max";
        var sortedTc = sortEntries(hitT, dirTc);
        var titleTc = "두산 팀 " + cond.txt + " 경기";
        return {
          text: titleTc + " — 총 " + sortedTc.length + "경기 찾았어! (" + scope + " 박스스코어 기준)\n" + topSentence(sortedTc, st.id, tSide, dirTc) + "\n아래 전체 " + sortedTc.length + "건을 누르면 해당 경기 상세가 바로 열려!",
          list: { title: titleTc + " · 전체 " + sortedTc.length + "건", items: rankRows(sortedTc, st.id, tSide, false) }
        };
      }
      if (dir) {
        var sortedTd = sortEntries(entriesT, dir);
        var topT = sortedTd[0];
        var wordT = dir === "min" ? "최소" : "최다";
        var dT = entryDetail(topT, st.id, tSide);
        return {
          text: scope + " 두산 팀 단일경기 " + wordT + " " + tlbl + " 기록은 " + fmtStat(st.id, tSide, topT.value) + " — " + haOppText(topT.game) + " (" + scoreFull(topT.game) + (dT ? " · " + dT : "") + "). " + tiePhrase(sortedTd) +
                "\n" + entriesT.length + "경기 전체를 " + tlbl + " " + (dir === "min" ? "적은" : "많은") + " 순으로 정렬했어 — 아래 전체 " + sortedTd.length + "건.",
          list: { title: "두산 팀 " + tlbl + " 순위 · 전체 " + sortedTd.length + "건", items: rankRows(sortedTd, st.id, tSide, false) }
        };
      }
      var totalT = entriesT.reduce(function (a, e) { return a + e.value; }, 0);
      var withValT = entriesT.filter(function (e) { return e.value > 0; });
      var sortedTk = sortEntries(withValT, "max");
      var txtTk = scope + " 두산 팀 " + tlbl + " 누적 합계는 " + fmtStat(st.id, tSide, totalT) + "이야. (" + entriesT.length + "경기 박스스코어 합산)";
      if (sortedTk.length) txtTk += "\n기록이 나온 경기 " + sortedTk.length + "경기 전부야 (값 높은 순 · 아래 전체 " + sortedTk.length + "건).";
      return { text: txtTk, list: sortedTk.length ? { title: "두산 팀 " + tlbl + " 기록 경기 · 전체 " + sortedTk.length + "건", items: dateRows(sortedTk, st.id, tSide) } : null };
    }

    // 선수 이름도 팀도 없는 전체 두산 선수 랭킹
    var sideG = side || "pit";
    var all = filterScope(buildAllEntries(st.id, sideG), dateKey, month);
    if (!all.length) return null;
    var roleWordG = sideG === "pit" ? "투수" : "타자";
    var lblG = statLabel(st.id, sideG);
    if (cond) {
      var hitG = all.filter(function (e) { return cmpVal(e.value, cond); });
      if (!hitG.length) return { text: scope + " 두산 " + roleWordG + " 기록 중 " + lblG + " " + cond.txt + " 경기는 없어." };
      var dirGc = (cond.op === "<" || cond.op === "<=") ? "min" : "max";
      var sortedGc = sortEntries(hitG, dirGc);
      var titleGc = "두산 " + roleWordG + " " + cond.txt + " 경기";
      return {
        text: titleGc + " — 총 " + sortedGc.length + "건 찾았어! (" + scope + " 박스스코어 기준)\n" + topSentence(sortedGc, st.id, sideG, dirGc) + "\n아래 전체 " + sortedGc.length + "건을 누르면 해당 경기 상세가 바로 열려!",
        list: { title: titleGc + " · 전체 " + sortedGc.length + "건", items: rankRows(sortedGc, st.id, sideG, true) }
      };
    }
    var sortedGd = sortEntries(all, dir);
    var topG = sortedGd[0];
    var wordG = dir === "min" ? "최소" : "최다";
    return {
      text: scope + " 두산 " + roleWordG + " 단일경기 " + wordG + " " + lblG + " 기록은 " + fmtStat(st.id, sideG, topG.value) + " — " + topG.who + " (" + haOppText(topG.game) + " · " + scoreFull(topG.game) + "). " + tiePhrase(sortedGd) +
            "\n두산 " + roleWordG + " " + all.length + "건 전체를 " + lblG + " " + (dir === "min" ? "적은" : "많은") + " 순으로 정렬했어 — 아래 전체 " + sortedGd.length + "건.",
      list: { title: "두산 " + roleWordG + " 단일경기 " + lblG + " 전체 순위 · 총 " + sortedGd.length + "건", items: rankRows(sortedGd, st.id, sideG, true) }
    };
  }

  function playerOnlyReply(name, dateKey) {
    var hits = [];
    GAMES.forEach(function (g) {
      if (!g.box || g.cancelled) return;
      if (dateKey && g.key !== dateKey) return;
      var p = null, b = null, i;
      for (i = 0; i < g.box.pitchers.length; i++) if (g.box.pitchers[i].name === name) { p = g.box.pitchers[i]; break; }
      for (i = 0; i < g.box.batters.length; i++) if (g.box.batters[i].name === name) { b = g.box.batters[i]; break; }
      if (p) hits.push({ game: g, role: "pit", raw: p });
      else if (b) hits.push({ game: g, role: "bat", raw: b });
    });
    if (!hits.length) {
      if (!dateKey) return { text: name + " 선수는 이 아카이브 수록 경기에서는 아직 확인된 기록이 없어." };
      var anyGame = GAMES.filter(function (x) { return x.key === dateKey; })[0];
      if (!anyGame) return null;
      return { text: dateKey.split("/")[0] + "월 " + dateKey.split("/")[1] + "일 경기에는 " + name + " 선수가 출전 기록에 없어." };
    }
    if (dateKey) {
      var h0 = hits[0], g0 = h0.game;
      return {
        text: g0.mmdd + " (" + g0.day + ") " + (g0.ha === "홈" ? "홈 vs " : "원정 @ ") + g0.opp + " — " + scoreFull(g0) + "\n" + name + " 기록: " + (h0.role === "pit" ? pitcherLine(h0.raw) : batterLine(h0.raw)) + "\n" + g0.headline,
        action: { gameId: g0.id, label: "이 경기 열어보기 →" }
      };
    }
    var scored = hits.map(function (h) {
      var score = 0;
      if (h.role === "bat") { var b = h.raw; score = toInt(b.hr) * 10 + toInt(b.rbi) * 2 + toInt(b.h) * 2 + toInt(b.r); }
      else { var p = h.raw; score = toInt(p.so) + (toInt(p.r) === 0 ? 6 : 0) + (p.dec === "승" ? 8 : p.dec === "세" ? 4 : 0); }
      return { g: h.game, role: h.role, raw: h.raw, score: score };
    }).sort(function (a, b2) { return b2.score - a.score || (a.g.iso < b2.g.iso ? -1 : 1); });
    var rows = scored.map(function (x) {
      return { gameId: x.g.id, main: haOppText(x.g) + " · " + scoreFull(x.g), meta: x.role === "pit" ? pitcherLine(x.raw) : batterLine(x.raw) };
    });
    return {
      text: name + " 선수(두산 " + (playerRole(name) === "pit" ? "투수" : "타자") + ")가 박스스코어에 나온 경기 " + hits.length + "경기 전부야 — 활약도 높은 순으로 정렬했어. 아래 전체 " + hits.length + "건을 누르면 경기 상세가 바로 열려. 🐻",
      action: { gameId: scored[0].g.id, label: "활약 1위 경기 열어보기 →" },
      list: { title: name + " 출전 " + hits.length + "경기 전체 (총 " + hits.length + "건)", items: rows }
    };
  }

  var CHAT_STOP_RE = /(알려줘|알려줄래|보여줘|보여줄래|찾아줘|찾아줄래|해줘|해줄래|싶어|궁금해|있어\??|있나\??|있니\??|뭐야\??|뭐지\??|목록|전부|모두|다\s*보여|리스트|그날|당시|어땠어\??|어땠었어\??|알고싶어|볼수있어|볼래|이긴\s*날|이긴날|진\s*날|진날|이겼던|이겼어|승리한|패한\s*날|패한날|패한|패배한|졌던|졌어|좀|제발)/g;
  var CHAT_STOP_WORDS = ["경기", "날", "때", "다", "한", "했던", "했는", "한날", "모든", "전체", "것", "건", "거", "그", "이", "저", "만"];
  function cleanSituationQuery(q) {
    var s = String(q || "").replace(CHAT_STOP_RE, " ");
    var toks = s.split(/\s+/).filter(Boolean).filter(function (tk) { return CHAT_STOP_WORDS.indexOf(norm(tk)) === -1; });
    toks = toks.map(function (tk) {
      var c = tk.replace(/(은|는|이|가|을|를|만|의|도|요)$/u, "");
      return c || tk;
    }).filter(function (tk) { return tk && CHAT_STOP_WORDS.indexOf(norm(tk)) === -1; });
    return toks.join(" ").trim();
  }
  function situationReply(q, nq) {
    var cleaned = cleanSituationQuery(q);
    if (!cleaned) return null;
    var res = searchGames(cleaned);
    var list = res.results;
    var winOnly = /이긴|이겼|승리한|승리했/.test(nq);
    var loseOnly = /진날|졌|패한|패배/.test(nq);
    if (winOnly) list = list.filter(function (r) { return r.game.result === "승"; });
    if (loseOnly) list = list.filter(function (r) { return r.game.result === "패"; });
    if (!list.length) return null;
    var first = list[0].game;
    var condTxt = "\"" + cleaned + "\"" + (winOnly ? " (이긴 경기만)" : loseOnly ? " (진 경기만)" : "");
    var rows = list.map(function (r) {
      var g = r.game;
      var why = (r.why && r.why.length) ? r.why.join(", ") : "";
      return { gameId: g.id, main: haOppText(g) + " · " + scoreFull(g), meta: g.headline + (why ? " · " + why : "") };
    });
    return {
      text: condTxt + "에 어울리는 경기 " + list.length + "개를 전부 찾았어! 🐻\n가장 먼저 추천하는 경기: " + first.key + " " + first.headline + "\n아래 전체 " + list.length + "건을 누르면 그 경기 상세가 바로 열려.",
      action: { gameId: first.id, label: "첫 경기 열어보기 →" },
      list: { title: cleaned + " 경기 전체 " + list.length + "건 (총 " + list.length + "경기)", items: rows }
    };
  }

  // ======================================================================
  // 🔥 v4: 연속(스트릭)·연투 엔진 — 144경기 박스스코어 자동 계산 · 제미나이 0회
  //   · 투수 연투(달력상 연속 날짜 vs 팀 경기 기준 연속 등판 둘 다 표기)
  //   · 팀 최다 연승 / 연패 구간
  //   · 조건부 연속 일반화: 연속 안타·출루·홈런·타점·득점·무실점·QS,
  //     "연속 멀티(히트)"·연속 멀티홈런·멀티타점, "연속 N안타 이상" 등 임의 조건 + 연속
  // ======================================================================
  var _streakPlayed = null, _streakStamp = null;
  function streakTeamPlayed() {
    var stamp = GAMES.length + "|" + (GAMES[0] ? GAMES[0].iso : "") + "|" + (GAMES[GAMES.length - 1] ? GAMES[GAMES.length - 1].iso : "");
    if (_streakPlayed && _streakStamp === stamp) return _streakPlayed;
    _streakPlayed = GAMES.filter(function (g) { return g.box && !g.cancelled; }).slice().sort(function (a, b) { return a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0; });
    _streakStamp = stamp;
    return _streakPlayed;
  }
  function isoDayNum(iso) { var p = iso.split("-"); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
  function streakAppearances(name, role) {
    var out = [];
    streakTeamPlayed().forEach(function (g) {
      if (role === "pit") g.box.pitchers.forEach(function (p) { if (p.name === name) out.push({ game: g, role: "pit", raw: p }); });
      else g.box.batters.forEach(function (b) { if (b.name === name) out.push({ game: g, role: "bat", raw: b }); });
    });
    return out;
  }
  function valueRuns(items, pred) {
    var runs = [], cur = [];
    for (var i = 0; i < items.length; i++) {
      if (pred(items[i])) cur.push(items[i]);
      else { if (cur.length) runs.push(cur); cur = []; }
    }
    if (cur.length) runs.push(cur);
    return runs;
  }
  function dateConsecutiveRuns(items, gap) {
    var runs = [], cur = [];
    for (var i = 0; i < items.length; i++) {
      if (!cur.length) { cur = [items[i]]; continue; }
      var prev = cur[cur.length - 1].game.iso;
      var d = isoDayNum(items[i].game.iso) - isoDayNum(prev);
      if (d === (gap || 1)) cur.push(items[i]);
      else { runs.push(cur); cur = [items[i]]; }
    }
    if (cur.length) runs.push(cur);
    return runs;
  }
  function teamGameConsecutiveRuns(items) {
    var played = streakTeamPlayed(), pos = {};
    played.forEach(function (g, i) { pos[g.id] = i; });
    var runs = [], cur = [];
    for (var i = 0; i < items.length; i++) {
      if (!cur.length) { cur = [items[i]]; continue; }
      var d = pos[items[i].game.id] - pos[cur[cur.length - 1].game.id];
      if (d === 1) cur.push(items[i]);
      else { runs.push(cur); cur = [items[i]]; }
    }
    if (cur.length) runs.push(cur);
    return runs;
  }
  function sortRuns(runs) {
    return runs.slice().sort(function (a, b) { return b.length - a.length || (a[0].game.iso < b[0].game.iso ? -1 : 1); });
  }
  function runRange(run) {
    var a = run[0].game, b = run[run.length - 1].game;
    return a === b ? a.mmdd : a.mmdd + "~" + b.mmdd;
  }
  function itemLine(it) { return it.role === "pit" ? pitcherLine(it.raw) : batterLine(it.raw); }

  function teamStreakReply(nq) {
    var isLoss = /연패/.test(nq) && !/연승/.test(nq);
    var type = isLoss ? "패" : "승";
    var played = streakTeamPlayed();
    var runs = [], cur = [];
    played.forEach(function (g) {
      if (g.result === "무") return; // 무승부는 연승·연패를 끊지 않고 기록에서도 제외
      if (g.result === type) cur.push({ game: g });
      else { if (cur.length) runs.push(cur); cur = []; }
    });
    if (cur.length) runs.push(cur);
    var multi = sortRuns(runs.filter(function (r) { return r.length >= 2; }));
    if (!multi.length) return { text: "2026 정규시즌에 2연" + type + " 이상 구간이 없어." };
    var top = multi[0], topCnt = multi.filter(function (r) { return r.length === top.length; }).length;
    var totalGames = multi.reduce(function (a, r) { return a + r.length; }, 0);
    var ranges = multi.filter(function (r) { return r.length === top.length; }).map(function (r) { return runRange(r); }).join(", ");
    var txt = "🐻 두산 2026 정규시즌 최다 연" + type + (type === "승" ? "은 " : "는 ") + top.length + "연" + type + (topCnt > 1 ? " (공동 " + topCnt + "구간)" : "") + " — " + ranges + ".\n" +
      "2연" + type + " 이상 구간은 모두 " + multi.length + "개(총 " + totalGames + "경기)야. 아래 전체를 누르면 각 경기 상세가 바로 열려!\n※ 무승부는 연승·연패를 끊지 않고 기록에서도 제외했어.";
    var items = [];
    multi.forEach(function (r) {
      r.forEach(function (it, i) {
        var g = it.game;
        items.push({
          gameId: g.id, rank: (i + 1) + "/" + r.length, top: r.length === top.length,
          main: r.length + "연" + type + " (" + runRange(r) + ") · " + haOppText(g),
          meta: scoreFull(g) + " · " + g.headline
        });
      });
    });
    return {
      text: txt,
      action: { gameId: top[top.length - 1].game.id, label: "최다 연" + type + " 구간 마지막 경기 열어보기 →" },
      list: { title: "두산 최다 연" + type + " 구간 전체 · " + multi.length + "구간 / " + totalGames + "경기", items: items }
    };
  }

  function pitcherStreakReply(q, nq, pl) {
    var mMin = nq.match(/(\d+)연투/) || nq.match(/(\d+)일연속/) || nq.match(/(\d+)연속등판/);
    var minRun = mMin ? Math.max(2, +mMin[1]) : 2;
    function runsFor(name) {
      var apps = streakAppearances(name, "pit");
      var cal = sortRuns(dateConsecutiveRuns(apps, 1).filter(function (r) { return r.length >= 2; }));
      var team = sortRuns(teamGameConsecutiveRuns(apps).filter(function (r) { return r.length >= 2; }));
      return { apps: apps, cal: cal, team: team };
    }
    if (pl) {
      if (playerRole(pl) !== "pit") return { text: pl + " 선수는 타자라서 투수 연투 기록이 없어. 타자 연속 기록은 \"" + pl + " 최다 연속 안타 경기\", \"" + pl + " 연속 멀티\"처럼 물어봐!" };
      var r = runsFor(pl);
      if (!r.apps.length) return { text: "2026 정규시즌 박스스코어에 " + pl + " 선수의 등판 기록이 없어." };
      var shown = r.cal.filter(function (run) { return run.length >= minRun; });
      if (!shown.length) shown = r.cal;
      var bc = r.cal[0], bt = r.team[0];
      var totalGames = shown.reduce(function (a, run) { return a + run.length; }, 0);
      var txt = "🐻 " + pl + " 2026시즌 등판 " + r.apps.length + "경기 기준이야.\n" +
        "① 달력상 연속 날짜 연투: " + r.cal.length + "회" + (bc ? " · 최장 " + bc.length + "일 연속 (" + runRange(bc) + ")" : " 없음") + "\n" +
        "② 팀 경기 기준 연속 등판(등판 사이에 팀 경기가 끼지 않은 연속 등판): " + r.team.length + "회" + (bt ? " · 최장 " + bt.length + "경기 연속 (" + runRange(bt) + ")" : " 없음") + "\n" +
        "두 기준은 달라서 둘 다 따로 적었어. " + (minRun > 2 ? minRun + "일 이상 연투만 골랐고, " : "") + "아래 전체 " + shown.length + "개 구간(총 " + totalGames + "경기)을 누르면 그 경기 상세가 바로 열려!";
      var items = [], maxLen = shown.length ? shown[0].length : 0;
      shown.forEach(function (run) {
        run.forEach(function (it, i) {
          var g = it.game;
          items.push({
            gameId: g.id, rank: (i + 1) + "/" + run.length, top: run.length === maxLen,
            main: run.length + "일 연속 (" + runRange(run) + ") · " + haOppText(g),
            meta: pitcherLine(it.raw) + " · " + scoreFull(g)
          });
        });
      });
      return {
        text: txt,
        action: bc ? { gameId: bc[bc.length - 1].game.id, label: "최장 연투 마지막 경기 열어보기 →" } : null,
        list: items.length ? { title: pl + " 연투 구간 전체 · " + shown.length + "구간 / " + items.length + "경기", items: items } : null
      };
    }
    // 선수 이름 없는 "연투 최다" → 투수별 최장 연투 랭킹
    var names = Object.keys(ROLE_MAP).filter(function (n) { return ROLE_MAP[n].pit > 0; });
    var rows = [];
    names.forEach(function (n) {
      var rr = runsFor(n);
      if (rr.cal.length) rows.push({ name: n, cal: rr.cal, team: rr.team, best: rr.cal[0] });
    });
    rows.sort(function (a, b) { return b.best.length - a.best.length || b.cal.length - a.cal.length || (a.name < b.name ? -1 : 1); });
    if (!rows.length) return { text: "2026시즌 연투 기록이 없어." };
    var topLen = rows[0].best.length;
    var leaders = rows.filter(function (x) { return x.best.length === topLen; });
    var txt = "🐻 2026시즌 최장 연투(달력상 연속 날짜 등판)는 " + topLen + "일 연속 — " + leaders.map(function (x) { return x.name + " (" + runRange(x.best) + ")"; }).join(", ") + " (공동 " + leaders.length + "명).\n" +
      "연투(2일 이상)가 있는 투수 " + rows.length + "명 전체를 최장 순으로 정렬했어. 아래를 누르면 각 투수의 최장 연투 마지막 경기가 열려!\n※ 달력상 연속 날짜 기준이며, 팀 경기 기준 연속 등판과는 다릅니다.";
    var items = rows.map(function (x, i) {
      var last = x.best[x.best.length - 1].game;
      return {
        gameId: last.id, rank: (i + 1) + "위", top: x.best.length === topLen,
        main: x.name + " · 최장 " + x.best.length + "일 연속 (" + runRange(x.best) + ") · 연투 " + x.cal.length + "회",
        meta: "팀 경기 기준 최장 " + (x.team[0] ? x.team[0].length + "경기 (" + runRange(x.team[0]) + ")" : "-") + " · 최장 연투 마지막 경기 " + haOppText(last)
      };
    });
    return { text: txt, list: { title: "연투 최다 투수 랭킹 · 총 " + rows.length + "명", items: items } };
  }

  function parseStreakCondition(nq, pl) {
    var role = pl ? playerRole(pl) : null;
    if (/qs/.test(nq) && /연속|스트릭/.test(nq)) {
      if (pl && role === "bat") return { ok: false, text: pl + " 선수는 타자라서 QS(선발 6이닝 3자책 이하) 기록이 없어." };
      return {
        ok: true, kind: "qs", side: "pit", condTxt: "QS", onlyStarters: true,
        pred: function (it) { return it.raw.role === "선발" && ipToOutsJS(it.raw.ip) >= 18 && toInt(it.raw.er) <= 3; }
      };
    }
    if (/출루/.test(nq)) {
      if (pl && role === "pit") return { ok: false, text: pl + " 선수는 투수라서 연속 출루 기록이 없어." };
      return { ok: true, kind: "reach", side: "bat", condTxt: "출루(안타 또는 4사구)", pred: function (it) { return toInt(it.raw.h) > 0 || toInt(it.raw.bb) > 0; } };
    }
    if (/멀티/.test(nq)) {
      var mStat = null, mWord = "";
      if (/멀티홈런/.test(nq)) { mStat = "hr_b"; mWord = "홈런"; }
      else if (/멀티히트|멀티안타/.test(nq)) { mStat = "h_b"; mWord = "안타"; }
      else if (/멀티타점/.test(nq)) { mStat = "rbi"; mWord = "타점"; }
      else if (/멀티득점/.test(nq)) { mStat = "r_b"; mWord = "득점"; }
      else if (/멀티탈삼진/.test(nq)) { mStat = "so"; mWord = "탈삼진"; }
      if (!mStat) {
        if (role === "pit" || (!role && /투수|탈삼진|이닝|실점/.test(nq))) {
          return { ok: false, text: "투수에게는 '멀티히트' 같은 기준이 없어. \"곽빈 연속 9탈삼진 이상\", \"곽빈 연속 무실점\"처럼 조건을 붙여 물어봐!" };
        }
        mStat = "h_b"; mWord = "안타";
      }
      var mSide = (mStat === "so") ? "pit" : "bat";
      if (pl) {
        if (mSide === "bat" && role === "pit") return { ok: false, text: sideMismatchReply(pl, mStat, "bat").text };
        if (mSide === "pit" && role === "bat") return { ok: false, text: sideMismatchReply(pl, mStat, "pit").text };
      }
      var mDef = STAT_DEFS[mStat];
      var mPv = mSide === "pit" ? mDef.pv : mDef.bv;
      var mCond = { op: ">=", val: 2, txt: "2" + mWord + " 이상 (멀티)" };
      return { ok: true, kind: "stat", side: mSide, statId: mStat, cond: mCond, condTxt: mCond.txt, pred: function (it) { return cmpVal(mPv(it.raw), mCond); } };
    }
    var st = detectStat(nq);
    if (!st || st.id === "sb" || st.id === "e") return null;
    var def = STAT_DEFS[st.id]; if (!def) return null;
    var side = resolveSide(nq, st, pl);
    if (!side) return null;
    if (pl) {
      if (role === "pit" && def.sides.bat && !def.sides.pit) { var mm1 = sideMismatchReply(pl, st.id, side); if (mm1) return { ok: false, text: mm1.text }; }
      if (role === "bat" && def.sides.pit && !def.sides.bat) { var mm2 = sideMismatchReply(pl, st.id, side); if (mm2) return { ok: false, text: mm2.text }; }
      if (st.id === "so" && role === "bat" && side === "pit") return { ok: false, text: pl + " 선수는 타자라서 '탈삼진'(투수 기록)은 없어. \"" + pl + " 연속 삼진\"처럼 '삼진'으로 물어보면 정확히 계산해 줄게!" };
      if (st.id === "so" && role === "pit" && side === "bat") return { ok: false, text: pl + " 선수는 투수라서 타자 삼진은 없어. \"" + pl + " 연속 탈삼진\"으로 물어보면 정확히 계산해 줄게!" };
    }
    var cond = parseCond(nq, st, side);
    if (st.id === "r" && /무실점/.test(nq)) cond = { op: "<=", val: 0, txt: "무실점" };
    if (!cond) cond = { op: ">=", val: 1, txt: statLabel(st.id, side) + " 1 이상" };
    var pv = side === "pit" ? def.pv : def.bv;
    if (!pv) return null;
    return { ok: true, kind: "stat", side: side, statId: st.id, cond: cond, condTxt: cond.txt, pred: function (it) { return cmpVal(pv(it.raw), cond); } };
  }

  function statStreakReply(q, nq, pl, dateKey) {
    var parsed = parseStreakCondition(nq, pl);
    if (!parsed) return null;
    if (parsed.ok === false) return { text: parsed.text };
    var month = null;
    if (!dateKey) { var mm = nq.match(/(\d{1,2})월/); if (mm) { var mv = +mm[1]; if (mv >= 3 && mv <= 10) month = mv; } }
    var scope = month ? "2026 정규시즌 " + month + "월" : "2026 정규시즌";
    var roleWord = parsed.side === "pit" ? "투수" : "타자";
    if (pl) {
      var apps = streakAppearances(pl, parsed.side);
      if (parsed.onlyStarters) apps = apps.filter(function (it) { return it.raw.role === "선발"; });
      if (month) apps = apps.filter(function (it) { return it.game.month === month; });
      if (!apps.length) return { text: scope + " " + pl + " 선수의 " + roleWord + " 출장 기록이 이 아카이브 박스스코어에 없어." };
      var runs = sortRuns(valueRuns(apps, parsed.pred).filter(function (r) { return r.length >= 2; }));
      var label = parsed.condTxt;
      if (!runs.length) {
        var hits = apps.filter(parsed.pred);
        return {
          text: scope + " " + pl + " " + roleWord + " " + label + " 연속 기록은 2경기 이상 없어. (조건을 만족한 경기는 " + hits.length + "경기)" + (hits.length ? "\n아래 " + hits.length + "건을 누르면 경기 상세가 바로 열려!" : ""),
          list: hits.length ? { title: pl + " " + label + " 경기 · 총 " + hits.length + "건", items: hits.map(function (it) { return { gameId: it.game.id, main: haOppText(it.game) + " · " + scoreFull(it.game), meta: itemLine(it) }; }) } : null
        };
      }
      var best = runs[0], bestCnt = runs.filter(function (r) { return r.length === best.length; }).length;
      var totalGames = runs.reduce(function (a, r) { return a + r.length; }, 0);
      var txt = "🐻 " + scope + " " + pl + " " + roleWord + " " + label + " 연속 기록 최장은 " + best.length + "경기 연속 — " + runRange(best) + (bestCnt > 1 ? " (공동 " + bestCnt + "구간)" : "") + ".\n" +
        "2경기 이상 연속 구간은 총 " + runs.length + "개(총 " + totalGames + "경기)야. 아래 전체 " + totalGames + "경기를 누르면 경기 상세가 바로 열려! (출장 경기 기준)";
      var items = [];
      runs.forEach(function (r) {
        r.forEach(function (it, i) {
          var g = it.game;
          items.push({
            gameId: g.id, rank: (i + 1) + "/" + r.length, top: r.length === best.length,
            main: r.length + "경기 연속 (" + runRange(r) + ") · " + haOppText(g),
            meta: itemLine(it) + " · " + scoreFull(g)
          });
        });
      });
      return {
        text: txt,
        action: { gameId: best[best.length - 1].game.id, label: "최장 연속 마지막 경기 열어보기 →" },
        list: { title: pl + " " + label + " 연속 구간 전체 · " + runs.length + "구간 / " + totalGames + "경기", items: items }
      };
    }
    // 선수 이름 없는 경우: 전체 선수 최장 연속 랭킹 (결과 제한 없음)
    var names = Object.keys(ROLE_MAP).filter(function (n) { return parsed.side === "pit" ? ROLE_MAP[n].pit > 0 : ROLE_MAP[n].bat > 0; });
    var rows = [];
    names.forEach(function (n) {
      var a = streakAppearances(n, parsed.side);
      if (parsed.onlyStarters) a = a.filter(function (it) { return it.raw.role === "선발"; });
      if (month) a = a.filter(function (it) { return it.game.month === month; });
      var rs = sortRuns(valueRuns(a, parsed.pred).filter(function (r) { return r.length >= 2; }));
      if (rs.length) rows.push({ name: n, best: rs[0], count: rs.length, total: rs.reduce(function (x, r) { return x + r.length; }, 0) });
    });
    rows.sort(function (a, b) { return b.best.length - a.best.length || (a.best[0].game.iso < b.best[0].game.iso ? -1 : 1); });
    if (!rows.length) return { text: scope + " " + parsed.condTxt + " 2경기 이상 연속 기록을 만든 선수가 없어." };
    var topLen = rows[0].best.length;
    var leaders = rows.filter(function (x) { return x.best.length === topLen; });
    var txt = "🐻 " + scope + " " + parsed.condTxt + " 연속 최장 기록은 " + topLen + "경기 연속 — " + leaders.map(function (x) { return x.name + " (" + runRange(x.best) + ")"; }).join(", ") + " (공동 " + leaders.length + "명).\n" +
      "2경기 이상 연속을 만든 선수 " + rows.length + "명 전체를 최장 순으로 정렬했어. 이름을 넣어 물으면 그 선수의 모든 연속 구간을 경기별로 보여줄게! (예: \"박준순 최다 연속 안타 경기\")";
    var items = rows.map(function (x, i) {
      var last = x.best[x.best.length - 1].game;
      return {
        gameId: last.id, rank: (i + 1) + "위", top: x.best.length === topLen,
        main: x.name + " · " + x.best.length + "경기 연속 (" + runRange(x.best) + ")",
        meta: "연속 구간 " + x.count + "회(총 " + x.total + "경기) · 최장 연속 마지막 경기 " + haOppText(last)
      };
    });
    return { text: txt, list: { title: parsed.condTxt + " 연속 선수 랭킹 · 총 " + rows.length + "명", items: items } };
  }

  function streakChatReply(q, nq, dateKey) {
    if (!/연투|연속|스트릭|연승|연패|연타/.test(nq)) return null;
    var pl = detectPlayerName(nq);
    if (!pl && /연승|연패/.test(nq)) { var tr = teamStreakReply(nq); if (tr) return tr; }
    if (/연투|연속등판|일연속등판/.test(nq)) { var pr = pitcherStreakReply(q, nq, pl); if (pr) return pr; }
    var sr = statStreakReply(q, nq, pl, dateKey);
    if (sr) return sr;
    return null;
  }

  // ======================================================================
  // 🔎 v4: 곰돌이 통합 검색 — BEARS TV 237편(챕터 1,863개 포함) · 뉴스/인터뷰 89건 ·
  //   국제전 11경기 · 구단·KBO 이벤트 35건. 제미나이 0회, 결과 제한 없음.
  //   콘텐츠 매칭은 유튜브 링크, 챕터 매칭은 &t={seconds}s 타임스탬프 링크로 연결.
  // ======================================================================
  var INTEG_ALIAS = {
    "국대": ["국가대표", "대표팀", "아시안게임", "wbc"],
    "fa": ["fa", "자유계약"],
    "스캠": ["스프링캠프", "캠프"],
    "곰모": ["곰들의모임", "곰들의 모임"],
    "상무": ["상무", "국군체육부대"],
    "드래프트": ["드래프트", "지명"]
  };
  function integClean(q) {
    var s = String(q || "");
    s = s.replace(/(\d{4})\s*[-.\/]\s*(\d{1,2})\s*[-.\/]\s*(\d{1,2})/g, " ");
    s = s.replace(/(\d{1,2})\s*[월\/.]\s*(\d{1,2})\s*일?/g, " ");
    s = s.replace(/(알려줘|알려줄래|보여줘|보여줄래|찾아줘|찾아줄래|해줘|해줄래|뭐야|뭐지|있어|있나|있니|싶어|궁금해|관련|대해서|대해|어때|어땠어|알고싶어|볼래|목록|리스트|전부|모두|모든|제발|좀|경기|날짜|때|그날|영상들|영상|콘텐츠들|콘텐츠|기사들|기사|뉴스들|뉴스|거|것|건)/g, " ");
    var parts = s.split(/\s+/).map(function (t) { return t.replace(/[?!.,"'`~()\[\]{}]/g, ""); }).filter(Boolean);
    var out = [];
    parts.forEach(function (t) {
      var c = t.length > 1 ? t.replace(/(은|는|이|가|을|를|의|에|에서|으로|로|와|과|도|만|이랑|랑)$/u, "") : t;
      if (c) out.push(c);
    });
    return out;
  }
  function integDateFilter(q) {
    var s = String(q || "");
    var m = s.match(/(\d{4})\s*[-.\/]\s*(\d{1,2})\s*[-.\/]\s*(\d{1,2})/);
    if (m) return m[1] + "-" + pad2(+m[2]) + "-" + pad2(+m[3]);
    m = s.match(/(\d{1,2})\s*[월\/.]\s*(\d{1,2})\s*일?/);
    if (m) { var mm = +m[1], dd = +m[2]; if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) return "2026-" + pad2(mm) + "-" + pad2(dd); }
    return null;
  }
  function integTokenHit(hayNorm, words, tok) {
    var nt = norm(tok); if (!nt) return false;
    if (hayNorm.indexOf(nt) !== -1) return true;
    var al = INTEG_ALIAS[nt];
    if (al) { for (var a = 0; a < al.length; a++) if (hayNorm.indexOf(norm(al[a])) !== -1) return true; }
    if (nt.length >= 2) {
      for (var i = 0; i < words.length; i++) { if (fuzzyEq(nt, words[i])) return true; }
    }
    return false;
  }
  var INTEG_CACHE = null, INTEG_STAMP = "";
  function integIndex() {
    var stamp = CONTENT_ITEMS.length + "|" + NEWS.length + "|" + INTL_GAMES.length + "|" + EVENTS.length;
    if (INTEG_CACHE && INTEG_STAMP === stamp) return INTEG_CACHE;
    function wordsOf(str) {
      var set = {};
      String(str || "").split(/[^0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ]+/).forEach(function (w) { if (w) set[w] = true; });
      return Object.keys(set);
    }
    var content = CONTENT_ITEMS.map(function (c) {
      var chHay = (c.chapters || []).map(function (ch) { return ch.label; }).join(" ");
      var hay = [c.iso, c.label, c.title, c.descSummary || "", chHay, c.author || ""].join(" ");
      return { hayNorm: norm(hay), words: wordsOf(hay) };
    });
    var news = NEWS.map(function (n) {
      var cat = catOf(n.cat);
      var hay = [n.date, n.outlet || "", n.title, n.summary || "", cat.label, cat.id].join(" ");
      return { hayNorm: norm(hay), words: wordsOf(hay) };
    });
    var intl = INTL_GAMES.map(function (g) {
      var hay = [g.iso, g.compName, g.comp, g.round, g.opp, g.score, g.result, g.venue, g.detail, g.doosan].join(" ");
      return { hayNorm: norm(hay), words: wordsOf(hay) };
    });
    var events = EVENTS.map(function (ev) {
      var cat = eventCatOf(ev.cat);
      var hay = [ev.iso, cat.label, ev.title, ev.desc || "", ev.sourceLabel || ""].join(" ");
      return { hayNorm: norm(hay), words: wordsOf(hay) };
    });
    INTEG_CACHE = { content: content, news: news, intl: intl, events: events };
    INTEG_STAMP = stamp;
    return INTEG_CACHE;
  }
  function integratedSearchReply(q, nq) {
    var toks = integClean(q);
    var isoFilter = integDateFilter(q);
    var idx = integIndex();
    var res = { content: [], news: [], intl: [], events: [] };
    if (!toks.length) {
      // 주제어 없이 '뉴스 보여줘' · '영상' 같은 범주만 있으면 그 범주 전체 목록
      if (/뉴스|기사|소식/.test(nq) && !/국제전|이벤트/.test(nq)) res.news = NEWS.slice();
      else if (/영상|콘텐츠/.test(nq)) res.content = CONTENT_ITEMS.slice();
      else if (/국제전/.test(nq)) res.intl = INTL_GAMES.slice();
      else if (/이벤트/.test(nq)) res.events = EVENTS.slice();
      else return null;
      return integBuildReply(res, ["전체"], isoFilter, false);
    }
    function run(andMode) {
      var rr = { content: [], news: [], intl: [], events: [] };
      function ok(hayNorm, words) {
        var hits = 0;
        for (var i = 0; i < toks.length; i++) if (integTokenHit(hayNorm, words, toks[i])) hits++;
        return andMode ? hits === toks.length : hits > 0;
      }
      idx.content.forEach(function (e, i) { var c = CONTENT_ITEMS[i]; if ((!isoFilter || c.iso === isoFilter) && ok(e.hayNorm, e.words)) rr.content.push(c); });
      idx.news.forEach(function (e, i) { var n = NEWS[i]; if ((!isoFilter || n.date === isoFilter) && ok(e.hayNorm, e.words)) rr.news.push(n); });
      idx.intl.forEach(function (e, i) { var g = INTL_GAMES[i]; if ((!isoFilter || g.iso === isoFilter) && ok(e.hayNorm, e.words)) rr.intl.push(g); });
      idx.events.forEach(function (e, i) { var ev = EVENTS[i]; if ((!isoFilter || ev.iso === isoFilter) && ok(e.hayNorm, e.words)) rr.events.push(ev); });
      return rr;
    }
    res = run(true);
    var total = res.content.length + res.news.length + res.intl.length + res.events.length;
    var orMode = false;
    if (!total && toks.length > 1) { res = run(false); orMode = true; total = res.content.length + res.news.length + res.intl.length + res.events.length; }
    if (!total) return null;
    return integBuildReply(res, toks, isoFilter, orMode);
  }
  function integBuildReply(res, toks, isoFilter, orMode) {
    var items = [], chapterCnt = 0;
    res.content.slice().sort(function (a, b) { return a.iso < b.iso ? 1 : a.iso > b.iso ? -1 : 0; }).forEach(function (c, ci) {
      var url = c.url || ("https://www.youtube.com/watch?v=" + encodeURIComponent(c.id));
      var chs = c.chapters || [];
      var chHits = chs.filter(function (ch) {
        var hl = norm(ch.label);
        for (var i = 0; i < toks.length; i++) if (hl.indexOf(norm(toks[i])) !== -1) return true;
        return false;
      });
      items.push({
        href: url, rank: "🎬", top: ci === 0,
        main: c.label + " · " + c.title,
        meta: c.iso + " · BEARS TV" + (chs.length ? " · 챕터 " + chs.length + "개" : (c.descSummary ? " · " + c.descSummary.slice(0, 90) : "")) + (chHits.length ? " · 매칭 챕터 " + chHits.length + "개 ↓" : "") + " · 유튜브에서 보기 ↗"
      });
      chHits.forEach(function (ch) {
        chapterCnt++;
        var turl = url + "&t=" + ch.seconds + "s";
        items.push({ href: turl, rank: "▶" + ch.time, main: "챕터 · " + ch.label, meta: c.label + " · " + c.iso + " · " + ch.time + "부터 바로 보기(유튜브) ↗" });
      });
    });
    res.news.slice().sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; }).forEach(function (n) {
      var cat = catOf(n.cat);
      items.push({ href: n.url, rank: "📰", main: n.title, meta: n.date + " · " + (n.outlet || "") + " · " + cat.label + (n.summary ? " — " + String(n.summary).slice(0, 100) : "") + " · 원문 보기 ↗" });
    });
    res.intl.slice().sort(function (a, b) { return a.iso < b.iso ? -1 : 1; }).forEach(function (g) {
      items.push({ href: g.source, rank: "🌏", main: g.compName + " " + g.round + " · vs " + g.opp + " " + g.score + " " + g.result, meta: g.iso + " · " + g.venue + " · " + g.detail + (g.doosan ? " · 두산: " + g.doosan : "") + " · 출처 보기 ↗" });
    });
    res.events.slice().sort(function (a, b) { return a.iso < b.iso ? -1 : 1; }).forEach(function (ev) {
      var cat = eventCatOf(ev.cat);
      items.push({ href: ev.source, rank: "🏛️", main: ev.title, meta: ev.iso + " · " + cat.label + (ev.desc ? " — " + String(ev.desc).slice(0, 100) : "") + " · 출처 보기 ↗" });
    });

    var txt = "🐻 곰돌이 통합 검색 — \"" + toks.join(" ") + "\"" + (isoFilter ? " · " + isoFilter : "") + (orMode ? " (정확히 다 맞는 항목이 없어 하나라도 걸린 것까지)" : "") + " 결과를 경기 외 데이터까지 전부 찾았어!\n" +
      "🎬 BEARS TV " + res.content.length + "편" + (chapterCnt ? " (매칭 챕터 " + chapterCnt + "개)" : "") + " · 📰 뉴스·인터뷰 " + res.news.length + "건 · 🌏 국제전 " + res.intl.length + "경기 · 🏛️ 구단·KBO 이벤트 " + res.events.length + "건\n" +
      "아래는 🎬 콘텐츠 → ▶챕터 → 📰 뉴스 → 🌏 국제전 → 🏛️ 이벤트 순서야. 🎬·▶챕터는 유튜브(챕터는 그 시간으로 점프), 나머지는 원문 링크로 바로 이어져!";
    return { text: txt, list: { title: "통합 검색 결과 · 총 " + items.length + "건 (제한 없음)", items: items } };
  }

  // ======================================================================
  // v4.1: 곰돌이 챗봇 — BvP 맞대결 · 1군 엔트리 등록/말소 · 팀 승률 종합
  // ======================================================================
  function v41ChatReply(q, nq, dateKey) {
    var B = BVP_DOC;
    // 1) 팀 승률 종합
    if (/승률/.test(nq) && /(팀|두산|우리|시즌|전체|홈|원정|1점차|연장|평일|주말|선취점)/.test(nq) && !/(vs|맞대결)/.test(nq)) {
      var d = teamSummaryData();
      if (d.n) {
        function ln(lb, b) { return lb + " " + pctTxt(b.pct) + " (" + b.w + "승 " + b.l + "패" + (b.d ? " " + b.d + "무" : "") + " · " + b.n + "경기)"; }
        return { text: "📊 2026 두산 베어스 팀 승률 종합 (144경기 실시간 검산 · 승률 = 승÷(승+패), 무승부 제외)\n" +
          ln("전체", d.all) + "\n" + ln("홈", d.home) + " / " + ln("원정", d.away) + "\n" +
          ln("선취점 시", d.first) + "\n" + ln("피선취점 시", d.firstOpp) + "\n" + ln("1점차", d.oneRun) + "\n" + ln("연장전", d.extra) + "\n" +
          ln("평일(화~금)", d.weekday) + " / " + ln("주말(토·일)", d.weekend) +
          "\n\n상세 카드는 🏟️ 상대 전적·월별 흐름 섹션 맨 위 ‘2026 팀 승률 종합 요약’에서 볼 수 있어." };
      }
    }
    // 2) 1군 엔트리 등록·말소
    if (/(엔트리|등록|말소|콜업|승격)/.test(nq)) {
      var pl = detectPlayerName(nq);
      var ents = (ENTRIES_DOC && ENTRIES_DOC.byPlayer) || {};
      if (pl) {
        var evs = ents[pl] || [];
        var p = PLAYER_BY_NAME[pl] || {};
        var en = p.entry || {};
        if (evs.length) {
          return { text: pl + " 2026 1군 엔트리 등록·말소 이력 (KBO 공식 일자별 등록·말소 기준)\n" +
            evs.map(function (e) { return "· " + e.date.replace(/-/g, ".") + (e.type === "in" ? " ⬆️ 1군 등록" : " ⬇️ 1군 말소"); }).join("\n") +
            "\n\nKBO 공식 선수 페이지 기준 — 등록 일수 " + (en.daysIn || 0) + "일 · 말소 일수 " + (en.daysOut || 0) + "일" };
        }
        return { text: pl + " 선수는 2026 시즌 KBO 일자별 1군 등록·말소 변동이 없어" + (en.daysIn ? " (시즌 엔트리 등록 일수 " + en.daysIn + "일)" : "") + ". KBO 공식 홈페이지 ‘선수 등록 현황’ 2026-03-28~10-12 일자별 조회 기준이야." };
      }
      if (dateKey) {
        var pr = dateKey.split("/");
        var iso = "2026-" + pad2(+pr[0]) + "-" + pad2(+pr[1]);
        var de = ((ENTRIES_DOC && ENTRIES_DOC.byDate) || {})[iso] || [];
        if (de.length) return { text: dateKey + " 1군 엔트리 등록·말소 (" + de.length + "건 · KBO 공식)\n" + de.map(function (x) { return (x.type === "in" ? "⬆️ 등록: " : "⬇️ 말소: ") + x.player; }).join("\n") };
        return { text: dateKey + "에는 1군 엔트리 등록·말소가 없었어 (KBO 공식 일자별 등록·말소 기준)." };
      }
      var cnt = (ENTRIES_DOC && ENTRIES_DOC.counts) || {};
      var rds = Object.keys((ENTRIES_DOC && ENTRIES_DOC.byDate) || {}).sort().slice(-5).reverse();
      return { text: "📋 2026 두산 베어스 1군 엔트리 등록·말소 — 등록 " + (cnt["in"] || 0) + "건 · 말소 " + (cnt.out || 0) + "건 (등록·말소가 있던 " + (cnt.dates || 0) + "일 · KBO 공식 일자별 등록·말소 199일 조회)\n선수 이름을 붙여 물어보면 그 선수의 이력을 보여줄게 (예: \"곽빈 엔트리\").\n최근 변동일: " + rds.map(function (dt) { return dt.slice(5).replace("-", "."); }).join(", ") };
    }
    // 3) BvP 맞대결 (우리 타자 vs 상대 투수 / 우리 투수 vs 상대 타자)
    if (B && B.playerVsPitcher) {
      var hits = [];
      B.playerVsPitcher.rows.forEach(function (r) { if (nq.indexOf(norm(r.batter)) !== -1 && nq.indexOf(norm(r.pitcher)) !== -1) hits.push({ k: "pvp", r: r }); });
      B.playerVsBatter.rows.forEach(function (r) { if (nq.indexOf(norm(r.pitcher)) !== -1 && nq.indexOf(norm(r.batter)) !== -1) hits.push({ k: "pvb", r: r }); });
      if (hits.length) {
        var out = hits.slice(0, 6).map(function (h) {
          var r = h.r;
          if (h.k === "pvp") return "⚔️ " + r.batter + " vs " + r.pitcher + "(" + r.pitTeam + ") 2026 맞대결: " + r.pa + "타석 " + r.ab + "타수 " + r.h + "안타 " + r.hr + "홈런 " + r.rbi + "타점 " + r.bb + "볼넷 " + r.so + "삼진 · 타율 " + r.avg + " · OPS " + r.ops;
          return "⚔️ " + r.pitcher + " vs " + r.batter + "(" + r.hitTeam + "): " + r.batter + "의 " + r.pitcher + " 상대 2026 맞대결 " + r.pa + "타석 " + r.ab + "타수 " + r.h + "안타 " + r.hr + "홈런 " + r.rbi + "타점 · 상대 타율 " + r.avg + " · OPS " + r.ops;
        }).join("\n");
        return { text: out + "\n(KBO 공식 기록실 ‘투수 VS 타자’ 2026년 최종 기준)" };
      }
    }
    return null;
  }

  function localChatReply(q) {
    var nq = norm(q);
    if (/^(안녕|하이|ㅎㅇ|헬로|반가)/.test(nq)) {
      return { text: "반가워! 🐻 날짜(\"9월 30일 경기 어땠어?\"), 상황(\"끝내기 이긴 날\"), 선수 기록(\"곽빈\", \"양의지\")은 물론이고, 박스스코어 숫자 계산도 정확히 해 줄게 — \"곽빈 단일경기 최다 삼진 경기\", \"곽빈 시즌 누적 삼진\", \"양의지 이번 시즌 홈런 몇 개\", \"곽빈 10탈삼진 이상 경기\", \"팀 최다 득점\"처럼 물어봐!" };
    }
    // 날짜
    var dateKey = null, m = q.match(/(\d{1,2})\s*[월\/.\-]\s*(\d{1,2})\s*일?/);
    if (m) { var dm = +m[1], dd = +m[2]; if (dm >= 1 && dm <= 12 && dd >= 1 && dd <= 31) dateKey = dm + "/" + dd; }
    if (!dateKey) { m = q.match(/\b(\d{2})(\d{2})\b/); if (m) { var dm2 = +m[1], dd2 = +m[2]; if (dm2 >= 1 && dm2 <= 12 && dd2 >= 1 && dd2 <= 31) dateKey = dm2 + "/" + dd2; } }
    // 1) v4 연속(스트릭)·연투 엔진 (박스스코어 정확 계산 · 조건부 연속 일반화)
    var sk = streakChatReply(q, nq, dateKey);
    if (sk) return sk;
    // 1.5) v4.1 BvP 맞대결 · 1군 엔트리 등록/말소 · 팀 승률 종합
    var v41 = v41ChatReply(q, nq, dateKey);
    if (v41) return v41;
    // 2) 숫자 비교·집계 엔진 (박스스코어 정확 계산)
    var num = numericChatReply(q, nq, dateKey);
    if (num) return num;
    // 2.5) v4 통합 검색: 콘텐츠·뉴스·인터뷰·국제전·KBO 이벤트 키워드가 있으면 먼저
    var integKw = /두런두런|영상|콘텐츠|비하인드|직캠|하이라이트|인터뷰|기사|뉴스|소식|올스타|상무|국대|국가대표|wbc|아시안게임|드래프트|fa|골든글러브|스프링캠프|캠프|이벤트|챕터|시구|시상식|곰들의모임|곰모|계약|트레이드|엔트리/.test(nq);
    if (integKw) { var integA = integratedSearchReply(q, nq); if (integA) return integA; }
    // 3) 선수 이름 (이름만 있으면 활약 순 전체 목록)
    var foundPlayer = detectPlayerName(nq);
    if (foundPlayer) {
      var pr = playerOnlyReply(foundPlayer, dateKey);
      if (pr) return pr;
    }
    // 3) 날짜 질문
    if (dateKey) {
      var g = GAMES.filter(function (x) { return x.key === dateKey; })[0];
      if (g) {
        var line = g.cancelled ? (g.mmdd + " " + g.headline) : (g.mmdd + " (" + g.day + ") " + (g.ha === "홈" ? "홈" : "원정") + " vs " + g.opp + " — 두산 " + g.dsScore + ":" + g.oppScore + " " + g.result + "!");
        return { text: line + "\n" + g.headline + "\n" + g.deck + "\n\n" + g.summary[0], action: { gameId: g.id, label: "이 경기 열어보기 →" } };
      }
      return { text: dateKey + " 경기는 이 아카이브에 상세가 없어. 수록된 경기는 캘린더의 ★ 표시를 찾아봐!" };
    }
    // 4) 태그/상황 검색 — 결과 전체 표시
    var sit = situationReply(q, nq);
    if (sit) return sit;
    // 5) 경기 외 데이터 통합 검색 (콘텐츠·뉴스·국제전·이벤트)
    var integB = integratedSearchReply(q, nq);
    if (integB) return integB;
    return { text: "음, 이 아카이브의 " + GAMES.length + "경기·" + CONTENT_ITEMS.length + "편 콘텐츠·" + NEWS.length + "건 뉴스·" + INTL_GAMES.length + "경기 국제전·" + EVENTS.length + "건 이벤트에서는 바로 찾지 못했어. 😅\n날짜(예: \"9월 30일\"), 선수 이름(예: \"곽빈\"), 상황 키워드(끝내기·역전승·무실점호투·잠실직캠), 숫자·연속 기록(예: \"곽빈 단일경기 최다 삼진 경기\", \"김택연 연투 기록\", \"박준순 최다 연속 안타 경기\", \"박준순 연속 멀티\", \"두산 최다 연승\"), 콘텐츠·뉴스 검색(예: \"두런두런\", \"시구 비하인드\", \"정수빈 인터뷰\", \"아시안게임 일본\")으로 다시 물어봐!" };
  }

  // ======================================================================
  // v5: 상단 5개 탭 SPA 해시 라우팅 (#calendar #players #stats #news #stamps)
  //   - 페이지 새로고침 0 · 탭 전환 즉시(instant) · location.hash는 history.replaceState로 갱신
  //   - ?game= 딥링크(location.search)는 그대로 유지
  // ======================================================================
  var TAB_IDS = ["calendar", "players", "stats", "news", "stamps"];
  var LEGACY_HASH_TAB = {
    calendar: "calendar", onthisday: "calendar", filters: "calendar", games: "calendar", search: "calendar",
    players: "players",
    stats: "stats", analysis: "stats",
    news: "news", events: "news", international: "news", report: "news",
    stamps: "stamps"
  };
  function tabFromHash(hash) {
    var h = String(hash || "").replace(/^#/, "").trim();
    if (!h) return null;
    if (TAB_IDS.indexOf(h) !== -1) return h;
    return LEGACY_HASH_TAB[h] || null;
  }
  function headerHeight() {
    var h = document.querySelector(".site-header");
    return h ? h.getBoundingClientRect().height : 0;
  }
  function updateStickyVar() {
    var hh = headerHeight();
    if (hh) document.documentElement.style.setProperty("--sticky-h", Math.round(hh) + "px");
  }
  function scrollToEl(el, extra) {
    if (!el) return;
    var root = document.documentElement;
    var prev = root.style.scrollBehavior;
    root.style.scrollBehavior = "auto";
    var docTop = el.getBoundingClientRect().top + (window.pageYOffset || root.scrollTop || 0);
    var y = docTop - headerHeight() - (extra == null ? 8 : extra);
    window.scrollTo(0, Math.max(0, y));
    root.style.scrollBehavior = prev;
  }
  function scrollToPanel(tabId) {
    var panel = document.querySelector('.tab-panel[data-tab-panel="' + tabId + '"]');
    if (panel) scrollToEl(panel, 8);
  }
  function syncTabBarScroll(tabId) {
    var nav = $("#tabNav"), btn = document.querySelector('#tabNav .tab-btn[data-tab="' + tabId + '"]');
    if (!nav || !btn || nav.scrollWidth <= nav.clientWidth) return;
    var nr = nav.getBoundingClientRect(), br = btn.getBoundingClientRect();
    var target = nav.scrollLeft + (br.left - nr.left) - (nav.clientWidth - br.width) / 2;
    try { nav.scrollTo({ left: Math.max(0, target), behavior: "smooth" }); } catch (e) { nav.scrollLeft = Math.max(0, target); }
  }
  function activateTab(tabId, opts) {
    opts = opts || {};
    if (TAB_IDS.indexOf(tabId) === -1) tabId = "calendar";
    state.activeTab = tabId;
    $$(".tab-panel[data-tab-panel]").forEach(function (p) {
      var on = p.getAttribute("data-tab-panel") === tabId;
      p.hidden = !on;
      p.classList.toggle("is-active", on);
    });
    $$("#tabNav .tab-btn").forEach(function (b) {
      var on = b.getAttribute("data-tab") === tabId;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
      b.tabIndex = on ? 0 : -1;
    });
    document.body.setAttribute("data-active-tab", tabId);
    if (opts.hash !== false) {
      var canon = tabId;
      try { history.replaceState(null, "", window.location.pathname + window.location.search + "#" + canon); }
      catch (e) { try { window.location.hash = "#" + canon; } catch (e2) {} }
    }
    updateStickyVar();
    if (opts.scroll !== false) scrollToPanel(tabId);
    syncTabBarScroll(tabId);
  }
  function initTabsRouting() {
    var nav = $("#tabNav");
    if (nav) nav.addEventListener("click", function (e) {
      var btn = e.target.closest(".tab-btn[data-tab]"); if (!btn) return;
      activateTab(btn.getAttribute("data-tab"));
    });
    if (nav) nav.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      var cur = state.activeTab, i = TAB_IDS.indexOf(cur);
      if (i === -1) return;
      e.preventDefault();
      var next = TAB_IDS[(i + (e.key === "ArrowRight" ? 1 : TAB_IDS.length - 1)) % TAB_IDS.length];
      activateTab(next);
      var nb = document.querySelector('#tabNav .tab-btn[data-tab="' + next + '"]'); if (nb) nb.focus();
    });
    document.addEventListener("click", function (e) {
      var g = e.target.closest("[data-goto-main-tab]"); if (!g) return;
      activateTab(g.getAttribute("data-goto-main-tab"));
    });
    window.addEventListener("hashchange", function () {
      var t = tabFromHash(window.location.hash);
      if (t && t !== state.activeTab) activateTab(t, { hash: true });
    });
    window.addEventListener("resize", function () { updateStickyVar(); });
    updateStickyVar();
    var initial = tabFromHash(window.location.hash);
    if (initial) {
      var hadHash = !!window.location.hash;
      activateTab(initial, { hash: true, scroll: false });
      if (hadHash && initial !== "calendar") requestAnimationFrame(function () { scrollToPanel(initial); });
    } else {
      activateTab("calendar", { hash: true, scroll: false });
    }
  }

  // ======================================================================
  // 전역 키보드
  // ======================================================================
  function bindGlobalKeys() {
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        if (!$("#passBackdrop").hidden) { closePassModal(); return; }
        if (!$("#tagGuideBackdrop").hidden) { closeTagGuide(); return; }
        if (!$("#modalBackdrop").hidden) { closeGame(); return; }
        if (state.chatOpen) { closeChat(); return; }
      }
    });
  }

  // ======================================================================
  // 초기화
  // ======================================================================
  function init() {
    renderHero();
    bindCalendar(); renderCalendar();
    renderAnalysis(); bindAnalysis();
    renderOtd(); bindOtd();
    bindPlayerSection();
    renderTagGroups(); bindFilters(); renderGames();
    bindTagGuide();
    bindInduction();
    bindSearch();
    bindNews(); renderNews();
    bindEvents(); renderEvents();
    renderInternational();
    bindReport();
    bindModal();
    bindLogoEasterEgg();
    bindPassModal();
    bindChat();
    bindGlobalKeys();
    initTabsRouting();
    loadNews2026();
    loadEvents2026();
    loadSeasonsIndex();
    loadV41Data();
    renderSeasonControls();
    openFromUrl();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
