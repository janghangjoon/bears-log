# -*- coding: utf-8 -*-
"""베어스 로그 자동 태그·데이터 기반 경기 요약·콘텐츠 라벨 모듈 (무료 · 제미나이 0회).

- 자동 태그: `scripts/autotag.py`(2026 빌드용)의 규칙을 그대로 옮겨 와 KBO 박스스코어 IP 표기
  ('4.1' KBO 소수 표기·'1⅔'·'1 2/3')를 모두 처리하도록 보완했습니다.
- 경기 요약: `scripts/gen_content.py` 가 박스스코어·라인스코어만으로 만들던 문장 조합을
  새 경기/과거 시즌 수집용 함수로 옮겼습니다(기사·인터뷰·댓글 미수집 → fan note 에 표시).
- BEARS TV 콘텐츠 라벨 규칙(두런두런 EP.00 · [대괄호] · [베어스티비] 제외/| 뒤 문구)과
  설명란 챕터 파싱.
"""
from __future__ import annotations

import re

TAG_GROUPS = [
    {"id": "g1", "name": "경기 결과·흐름", "tags": [
        "승", "패", "무", "우천취소", "역전승", "대역전극", "역전패", "끝내기승", "끝내기패", "연장전",
        "대승(5점차+)", "대패(5점차+)", "1점차승부", "콜드게임"]},
    {"id": "g2", "name": "타선·득점", "tags": [
        "만루홈런", "역전만루홈런", "멀티홈런", "백투백홈런", "결승홈런", "타선폭발(10안타+)", "영봉패", "결승타", "잔루폭발"]},
    {"id": "g3", "name": "투수·마운드", "tags": [
        "QS", "완투/완봉", "무실점호투", "프로1군첫등판", "연투(2일연속)", "3일연속등판", "대실점(5실점+)",
        "조기강판", "짧은등판(0.1~1이닝)", "불펜무실점", "세이브", "홀드", "탈삼진쇼", "볼넷/사구난조"]},
    {"id": "g4", "name": "수비·주루·특이", "tags": [
        "호수비", "실책연발", "병살타", "도루/주루", "비디오판독", "감독마운드방문", "벤치클리어링/퇴장", "우천중단"]},
    {"id": "g5", "name": "일정·맥락", "tags": [
        "홈(잠실)", "원정", "개막전", "잠실더비(LG)", "위닝시리즈", "루징시리즈", "시리즈스윕", "연승중", "연패탈출",
        "상대:LG", "상대:SSG", "상대:KT", "상대:NC", "상대:KIA", "상대:삼성", "상대:롯데", "상대:한화", "상대:키움"]},
    {"id": "g6", "name": "팬 감성 태그", "tags": [
        "고구마100개", "극장승", "도깨비타선", "처음부터끝까지리드", "불펜데이", "피안타실종", "홈런공장"]},
]

TAG_ORDER = {}
for _gi, _grp in enumerate(TAG_GROUPS):
    for _ti, _t in enumerate(_grp["tags"]):
        TAG_ORDER[_t] = (_gi, _ti)

REACTION_IDS = ["fire", "heart", "popcorn", "lol", "tear", "cheer", "sigh"]

FAN_HEADINGS = {
    "win": ["🔥 베스트 반응", "⭐ 명장면·포인트", "📈 다음 경기 기대"],
    "loss": ["💭 솔직히 아쉬웠던 점", "🌿 그래도 잘한 점(위안거리)", "📈 다음 경기 기대 포인트"],
    "draw": ["💭 스코어로는 아쉬웠던 점", "🌿 그래도 잘한 점", "📈 다음 경기 기대 포인트"],
    "cancel": ["💭 안내", "🌿 참고", "📈 다음 일정"],
}

AUTO_NOTE = "박스스코어·일정 데이터 기반 요약 (기사·인터뷰·댓글 미수집)"
HUSTLE_NOTE = "구단 공식 '베어스 허슬 플레이어'는 경기별 공식 발표가 확인되지 않아 '확인 전'으로 표시합니다."


# ── 이닝 표기 ────────────────────────────────────────────────
def ip_to_outs(s):
    """KBO 표기('4.1' = 4⅓, '1.2' = 1⅔) · '1⅔' · '1 2/3' · '6' 모두 → 아웃 수."""
    s = (s or "").strip()
    if s in ("", "-", "—"):
        return None
    m = re.match(r"^(\d+)\s+(\d+)/(\d+)$", s)
    if m:
        whole, num, den = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if den == 3 and num in (1, 2):
            return whole * 3 + num
        return int(round((whole + num / den) * 3))
    m = re.match(r"^(\d+)/(\d+)$", s)
    if m:
        num, den = int(m.group(1)), int(m.group(2))
        return int(round(num / den * 3))
    m = re.match(r"^(\d*)([⅔⅓]?)$", s)
    if m and (m.group(1) or m.group(2)):
        whole = int(m.group(1)) if m.group(1) else 0
        frac = {"⅔": 2, "⅓": 1}.get(m.group(2), 0)
        return whole * 3 + frac
    m = re.match(r"^(\d+)\.(\d)$", s)  # KBO 소수 표기: 4.1 = 4⅓
    if m:
        frac = int(m.group(2))
        return int(m.group(1)) * 3 + frac
    try:
        return int(round(float(s) * 3))
    except Exception:  # noqa: BLE001
        return None


def outs_to_ip(outs):
    return "%d.%d" % (outs // 3, outs % 3)


def ip_disp(ip):
    """화면 문장용: '6.0' → '6', '1.2' → '1.2'."""
    s = str(ip or "").strip()
    if s.endswith(".0"):
        return s[:-2]
    return s


def _int(v):
    try:
        return int(str(v).strip())
    except Exception:  # noqa: BLE001
        return None


# ── 라인스코어 시뮬레이션 (autotag.py 이식) ────────────────────
def simulate(line):
    keys = [k for k in line["rows"].keys() if k != "팀"]
    away, home = keys[0], keys[1]
    n_inn = max(int(h) for h in line["head"] if str(h).isdigit())
    runs = {away: [], home: []}
    for i in range(n_inn):
        runs[away].append(_int(line["rows"][away][i]))
        runs[home].append(_int(line["rows"][home][i]))
    score = {away: 0, home: 0}
    halves = []
    walkoff_team = None
    for i in range(n_inn):
        r = runs[away][i]
        if r is not None:
            before = dict(score)
            score[away] += r
            halves.append({"inn": i + 1, "half": "초", "team": away, "runs": r,
                           "before": before, "after": dict(score)})
        r2 = runs[home][i]
        if r2 is not None:
            before = dict(score)
            score[home] += r2
            halves.append({"inn": i + 1, "half": "말", "team": home, "runs": r2,
                           "before": before, "after": dict(score)})
            if i == n_inn - 1 and before[home] <= before[away] and score[home] > score[away]:
                walkoff_team = home
    return {"away": away, "home": home, "n_inn": n_inn, "halves": halves, "final": dict(score),
            "walkoff_team": walkoff_team, "runs": runs}


def _team_totals(line, team):
    keys = [k for k in line["rows"].keys() if k != "팀"]
    n_inn = max(int(h) for h in line["head"] if str(h).isdigit())
    vals = line["rows"][team]
    return {"R": _int(vals[n_inn]), "H": _int(vals[n_inn + 1]), "E": _int(vals[n_inn + 2]), "B": _int(vals[n_inn + 3])}


def line_internal(line_app):
    """앱 line(dict) → autotag.py 가 쓰던 {'head': [...], 'rows': {away: [...], home: [...]}}."""
    teams = line_app.get("teams") or {}
    order = list(line_app.get("order") or teams.keys())
    head = ["팀"] + [str(x) for x in line_app.get("innings") or []] + ["R", "H", "E", "B"]
    rows = {"팀": []}
    for t in order:
        tt = teams.get(t) or {}
        runs = [("0" if r in ("", "-", None) else str(r)) for r in (tt.get("runs") or [])]
        rows[t] = runs + [str(tt.get("R", "")), str(tt.get("H", "")), str(tt.get("E", "")), str(tt.get("B", ""))]
    return {"head": head, "rows": rows}


# ── 자동 태그 엔진 (scripts/autotag.py 이식) ────────────────────
def auto_tags(iso, g, line, box, meta, ctx):
    """한 경기의 자동 태그/근거note. g: date, ha, short, ds, opp, res 를 담은 dict."""
    tags = {}
    notes = {}

    def add(t, note=None):
        tags[t] = True
        if note:
            notes[t] = note

    res = g["res"]
    opp = g["short"]
    sim = simulate(line)
    away, home = sim["away"], sim["home"]
    ds_is_home = (home == "두산")
    ds_vals = _team_totals(line, "두산")
    opp_vals = _team_totals(line, opp)
    n_inn = sim["n_inn"]

    # ── g1 경기 결과·흐름 ──
    add(res)
    diff = ds_vals["R"] - opp_vals["R"]
    add("홈(잠실)" if ds_is_home else "원정")
    max_deficit = 0
    led = False
    trailed = False
    for h in sim["halves"]:
        d = h["after"].get("두산", 0) - h["after"].get(opp, 0)
        if d > 0:
            led = True
        if d < 0:
            trailed = True
        max_deficit = max(max_deficit, -d)
    if res == "승":
        if trailed:
            add("역전승", "%d점차 열세를 뒤집어 %d-%d 승" % (max_deficit, ds_vals["R"], opp_vals["R"]))
            if max_deficit >= 4:
                add("대역전극", "최대 %d점차 열세 → %d-%d 역전" % (max_deficit, ds_vals["R"], opp_vals["R"]))
        if sim["walkoff_team"] == "두산":
            add("끝내기승", "9회말" if n_inn == 9 else "연장 %d회말" % n_inn)
        if abs(diff) >= 5:
            add("대승(5점차+)", "%d점 차(%d-%d)" % (abs(diff), ds_vals["R"], opp_vals["R"]))
    elif res == "패":
        if led:
            add("역전패", "%d-%d 패배(리드했던 경기)" % (ds_vals["R"], opp_vals["R"]))
        if sim["walkoff_team"] == opp and not ds_is_home:
            add("끝내기패")
        if abs(diff) >= 5:
            add("대패(5점차+)", "%d점 차(%d-%d)" % (abs(diff), ds_vals["R"], opp_vals["R"]))
    if abs(diff) == 1:
        add("1점차승부", "1점 차(%d-%d)" % (ds_vals["R"], opp_vals["R"]))
    if n_inn > 9:
        add("연장전", "연장 %d회" % n_inn)

    # ── g2 타선·득점 ──
    bats = [b for b in box["두산"]["bat"] if b["name"] != "선수" and b["ab"] != "타수"]
    if ds_vals["H"] is not None and ds_vals["H"] >= 10:
        add("타선폭발(10안타+)", "두산 %d안타" % ds_vals["H"])
    if res == "패" and ds_vals["R"] == 0 and ds_vals["H"] is not None:
        add("영봉패", "두산 0득점(%d안타) 패배" % ds_vals["H"])
    for b in bats:
        hr = _int(b.get("hr")) or 0
        if hr >= 2:
            add("멀티홈런", "%s %d홈런" % (b["name"], hr))
    ds_homers = [h for h in (meta.get("homers") or []) if h.get("team") == "두산"]
    if res == "승":
        go_half = None
        for idx, h in enumerate(sim["halves"]):
            d_after = h["after"].get("두산", 0) - h["after"].get(opp, 0)
            if d_after > 0:
                ok = True
                for h2 in sim["halves"][idx + 1:]:
                    if h2["after"].get("두산", 0) - h2["after"].get(opp, 0) <= 0:
                        ok = False
                        break
                if ok:
                    go_half = (h["inn"], h["half"])
                    break
        if go_half:
            for h in ds_homers:
                if (h.get("inn"), h.get("half")) == go_half:
                    add("결승홈런", "%s %d회%s 홈런%s" % (
                        h["name"], h["inn"], h["half"],
                        "(상대 %s)" % h["pitcher"] if h.get("pitcher") else ""))
                    break

    # ── g3 투수·마운드 ──
    pits = [p for p in box["두산"]["pit"] if p["name"] != "선수"]
    starters = [p for p in pits if p.get("role") == "선발"]
    relievers = [p for p in pits if p.get("role") != "선발"]
    st = starters[0] if starters else None

    def pdesc(p):
        return "%s %s이닝 %s실점" % (p["name"], ip_disp(p["ip"]), p["r"])

    if st:
        outs = ip_to_outs(st["ip"])
        r = _int(st["r"])
        er = _int(st["er"])
        so = _int(st["so"])
        if outs is not None and outs >= 18 and er is not None and er <= 3:
            add("QS", "%s %s이닝 %s실점%s" % (st["name"], ip_disp(st["ip"]), st["r"],
                                             "" if r == er else "(%s자책)" % er))
        if outs is not None and outs >= 12 and r == 0:
            add("무실점호투", "%s %s이닝 무실점" % (st["name"], ip_disp(st["ip"])))
        if r is not None and r >= 5:
            add("대실점(5실점+)", pdesc(st))
        if outs is not None and outs < 15 and r is not None and r >= 3:
            add("조기강판", "선발 %s %s이닝 %d실점" % (st["name"], ip_disp(st["ip"]), r))
        if so is not None and so >= 9:
            add("탈삼진쇼", "%s %d탈삼진" % (st["name"], so))
    for p in relievers:
        outs = ip_to_outs(p["ip"])
        r = _int(p["r"])
        so = _int(p["so"])
        if r is not None and r >= 5:
            add("대실점(5실점+)", pdesc(p))
        if outs is not None and outs <= 3 and r is not None and r >= 2:
            add("짧은등판(0.1~1이닝)", pdesc(p))
        if so is not None and so >= 9:
            add("탈삼진쇼", "%s %d탈삼진" % (p["name"], so))
    if relievers and all((_int(p["r"]) or 0) == 0 for p in relievers):
        add("불펜무실점", "%d명 불펜 무실점" % len(relievers))
    for p in pits:
        if p.get("dec") == "세":
            add("세이브", "%s %s이닝 %s실점" % (p["name"], ip_disp(p["ip"]), p["r"]))
        if p.get("dec") == "홀":
            if "홀드" not in tags:
                add("홀드", "%s 외" % p["name"])
            else:
                notes["홀드"] += ", " + p["name"]
    if opp_vals["R"] == 0 and res == "승":
        if st and ip_to_outs(st["ip"]) == 27 and len(relievers) == 0:
            add("완투/완봉", "%s 완봉" % st["name"])
        else:
            add("완투/완봉", "팀 합작 완봉" if relievers else "완봉")
    team_bb = sum((_int(p["bb"]) or 0) for p in pits)
    if team_bb >= 8:
        add("볼넷/사구난조", "두산 투수진 4사구 %d개" % team_bb)
    two_day = [p["name"] for p in pits if p["name"] in (ctx.get("prev_game_pitchers") or set())]
    three_day = [n for n in two_day if n in (ctx.get("prev2_game_pitchers") or set())]
    if two_day:
        add("연투(2일연속)", "·".join(dict.fromkeys(two_day)) + " 이틀 연속 등판")
    if three_day:
        add("3일연속등판", "·".join(dict.fromkeys(three_day)) + " 3일 연속 등판")

    # ── g4 수비·주루·특이 ──
    if (ds_vals["E"] or 0) >= 4:
        add("실책연발", "두산 수비 %d실책" % ds_vals["E"])

    # ── g5 일정·맥락 ──
    if opp == "LG":
        add("잠실더비(LG)", "LG가 홈 팀으로 치른 잠실 경기" if not ds_is_home else "잠실 라이벌 LG전")
    add("상대:%s" % opp)
    ser = ctx.get("series")
    if ser and ser.get("multi"):
        if res == "승" and ser.get("won") and (ser.get("clinched_w") or ser.get("final_here")):
            add("위닝시리즈", ser.get("summary"))
        if res == "승" and ser.get("sweep") and ser.get("final_here"):
            add("시리즈스윕", ser.get("summary"))
        if ser.get("lost") and (ser.get("clinched_l") or ser.get("final_here")):
            add("루징시리즈", ser.get("summary"))
    if res == "승" and ctx.get("streak_after", 0) >= 2:
        add("연승중", "%d연승" % ctx["streak_after"])
    if res == "승" and ctx.get("streak_before", 0) <= -2:
        add("연패탈출", "%d연패 탈출" % (-ctx["streak_before"]))
    if g.get("opener") or g.get("date") == "3/28":
        add("개막전")

    # ── g6 팬 감성 태그 7종 ──
    ds_r = ds_vals["R"]; ds_h = ds_vals["H"]; opp_r = opp_vals["R"]
    if ds_h is not None and ds_r is not None and ds_h >= 8 and ds_r <= 2:
        add("고구마100개", "두산 %d안타 %d득점" % (ds_h, ds_r))
    if res == "승" and ds_r is not None and opp_r is not None and 1 <= (ds_r - opp_r) <= 2:
        late_opp_runs = any(h["inn"] >= 8 and h["team"] == opp and (h["runs"] or 0) > 0 for h in sim["halves"])
        late_go = False
        for h in sim["halves"]:
            if h["inn"] >= 8 and h["team"] == "두산":
                b = h["before"].get("두산", 0) - h["before"].get(opp, 0)
                a = h["after"].get("두산", 0) - h["after"].get(opp, 0)
                if b <= 0 < a:
                    late_go = True
        if late_opp_runs or late_go:
            why = []
            if late_opp_runs:
                why.append("후반 상대 득점")
            if late_go:
                why.append("후반 추격·역전")
            add("극장승", "%d-%d %d점차 승 · %s" % (ds_r, opp_r, ds_r - opp_r, "·".join(why)))
    prev_r = ctx.get("prev_game_ds_runs")
    if ds_r is not None and ds_r >= 10 and prev_r is not None and prev_r <= 2:
        add("도깨비타선", "직전 경기 %d득점 → 이날 %d득점" % (prev_r, ds_r))
    if res == "승":
        first_half = next((h for h in sim["halves"] if (h["runs"] or 0) > 0), None)
        if first_half and first_half["team"] == "두산" and first_half["inn"] == 1:
            never_lost = True
            started = False
            for h in sim["halves"]:
                if h is first_half:
                    started = True
                d = h["after"].get("두산", 0) - h["after"].get(opp, 0)
                if started and d <= 0:
                    never_lost = False
                    break
            if never_lost:
                add("처음부터끝까지리드", "1회 %s 선취점 → %d-%d 리드 유지" % (first_half["half"], ds_r, opp_r))
    if st and ip_to_outs(st["ip"]) is not None and ip_to_outs(st["ip"]) <= 9 and len(relievers) >= 5:
        add("불펜데이", "선발 %s %s이닝 · 불펜 %d명" % (st["name"], ip_disp(st["ip"]), len(relievers)))
    if st and ip_to_outs(st["ip"]) is not None and ip_to_outs(st["ip"]) >= 18:
        sh = _int(st.get("h"))
        if sh is not None and sh <= 2:
            add("피안타실종", "%s %s이닝 %d피안타" % (st["name"], ip_disp(st["ip"]), sh))
    team_hr = sum((_int(b.get("hr")) or 0) for b in bats)
    if team_hr >= 3:
        add("홈런공장", "두산 팀 홈런 %d개" % team_hr)
    return list(tags.keys()), notes


def order_tags(tags):
    return sorted(set(tags), key=lambda t: TAG_ORDER.get(t, (99, 99)))


# ── 일정 문맥(연속·시리즈·직전 득점) 계산 ─────────────────────
def build_season_context(sched):
    """sched: fetch_kbo_schedule 결과(정렬됨). autotag 이 쓰는 ctx 와 경기/캘린더용 시리즈 필드 계산.

    반환 (by_iso, ctx, series_fields)
      ctx[iso] = {series:{...}, streak_before, streak_after, prev_game_ds_runs}
      series_fields[iso] = {recordAfter, streakAfter, seriesSummary, seriesFinal}
    """
    import datetime as dt_

    for s in sched:
        if not s.get("uid"):
            s["uid"] = s["iso"]
    by_iso = {s["uid"]: s for s in sched}
    # 직전 경기 득점
    prev_r = None
    for s in sched:
        s["_prev_ds_runs"] = prev_r
        if s["result"] in ("승", "패", "무"):
            try:
                prev_r = int(s["ds"])
            except Exception:  # noqa: BLE001
                pass
    # 연속 기록
    streak = 0
    for s in sched:
        s["_streak_before"] = streak
        if s["result"] == "취소":
            s["_streak_after"] = streak
            continue
        if s["result"] == "승":
            streak = streak + 1 if streak > 0 else 1
        elif s["result"] == "패":
            streak = streak - 1 if streak < 0 else -1
        else:
            streak = 0
        s["_streak_after"] = streak
    # 시리즈 묶음: 같은 상대, 직전 경기와 4일 이내
    series, cur = [], []
    for s in sched:
        d = dt_.date.fromisoformat(s["iso"])
        if cur and cur[-1]["opp"] == s["opp"] and (d - dt_.date.fromisoformat(cur[-1]["iso"])).days <= 4:
            cur.append(s)
        else:
            if cur:
                series.append(cur)
            cur = [s]
    if cur:
        series.append(cur)

    ctx = {}
    fields = {}
    # 누적 전적(취소 제외)
    w = d_ = l = 0
    for s in sched:
        uid = s["uid"]
        if s["result"] == "취소":
            fields.setdefault(uid, {})["recordAfter"] = "%d승 %d무 %d패" % (w, d_, l)
            fields[uid]["streakAfter"] = s.get("_streak_after", streak)
            fields[uid]["seriesSummary"] = None
            fields[uid]["seriesFinal"] = False
            continue
        if s["result"] == "승":
            w += 1
        elif s["result"] == "패":
            l += 1
        elif s["result"] == "무":
            d_ += 1
        fields.setdefault(uid, {})
        fields[uid]["recordAfter"] = "%d승 %d무 %d패" % (w, d_, l)
        fields[uid]["streakAfter"] = s.get("_streak_after", 0)

    for ser in series:
        played = [x for x in ser if x["result"] != "취소"]
        if not played:
            continue
        n_played = len(played)
        multi = n_played >= 2
        need = n_played // 2 + 1
        w_total = sum(1 for x in played if x["result"] == "승")
        l_total = sum(1 for x in played if x["result"] == "패")
        d_total = sum(1 for x in played if x["result"] == "무")
        summary = "%s~%s %s %d경기 %d승 %d무 %d패" % (
            played[0]["date"], played[-1]["date"], played[0]["opp"], n_played, w_total, d_total, l_total)
        ww = ll = 0
        for x in ser:
            xuid = x["uid"]
            if x["result"] == "취소":
                fields.setdefault(xuid, {})["seriesSummary"] = summary
                fields[xuid]["seriesFinal"] = False
                continue
            if x["result"] == "승":
                ww += 1
            elif x["result"] == "패":
                ll += 1
            clinched_w = (x["result"] == "승" and ww == need and w_total >= need)
            clinched_l = (x["result"] == "패" and ll == need and l_total >= need)
            is_final = (x is played[-1])
            won = w_total > l_total
            lost = l_total > w_total
            sweep = (n_played >= 3 and w_total == n_played)
            ctx[xuid] = {
                "series": {"multi": multi, "won": won, "lost": lost, "sweep": sweep, "summary": summary,
                           "clinched_w": clinched_w, "clinched_l": clinched_l, "final_here": is_final,
                           "opp": played[0]["opp"]},
                "streak_before": x.get("_streak_before", 0), "streak_after": x.get("_streak_after", 0),
                "prev_game_ds_runs": x.get("_prev_ds_runs"),
            }
            fields.setdefault(xuid, {})
            fields[xuid]["seriesSummary"] = summary
            fields[xuid]["seriesFinal"] = is_final
    return by_iso, ctx, fields


def pitchers_by_date(games):
    """[{iso, box:{batters,pitchers}}] → {iso: {그날 등판한 두산 투수 이름}} (연투 판정용)."""
    out = {}
    for g in games or []:
        iso = g.get("iso")
        box = g.get("box")
        if not iso or not box:
            continue
        pits = (box.get("pitchers") if isinstance(box, dict) else None) or []
        names = {p["name"] for p in pits if p.get("name") and p.get("name") != "선수"}
        if names:
            out.setdefault(iso, set()).update(names)
    return out


def game_ctx_with_pitchers(ctx, pitchers_date, uid, iso):
    """ctx[uid] 에 달력상 전날·전전날 등판 투수를 채운다(연투·3일연속등판 판정)."""
    import datetime as dt_
    c = dict(ctx.get(uid) or {})
    d = dt_.date.fromisoformat(iso)
    c["prev_game_pitchers"] = set(pitchers_date.get((d - dt_.timedelta(days=1)).isoformat()) or set())
    c["prev2_game_pitchers"] = set(pitchers_date.get((d - dt_.timedelta(days=2)).isoformat()) or set())
    return c


# ── 시즌 요약(순위·승률·홈/원정·월별) ───────────────────────────
def build_season_summary(year, sched, standings=None, today=None):
    w = d_ = l = 0
    hw = hd = hl = aw = ad = al = 0
    monthly = {}
    for s in sched:
        res = s["result"]
        if res not in ("승", "패", "무"):
            continue
        m = s["month"]
        mm = monthly.setdefault(m, {"w": 0, "d": 0, "l": 0})
        if res == "승":
            w += 1; mm["w"] += 1
            if s["ha"] == "홈": hw += 1
            else: aw += 1
        elif res == "패":
            l += 1; mm["l"] += 1
            if s["ha"] == "홈": hl += 1
            else: al += 1
        else:
            d_ += 1; mm["d"] += 1
            if s["ha"] == "홈": hd += 1
            else: ad += 1
    pct = (w / (w + l)) if (w + l) else 0.0
    months = [{"m": "%d월" % m, "w": monthly[m]["w"], "d": monthly[m]["d"], "l": monthly[m]["l"]} for m in sorted(monthly)]
    start_month = min(monthly) if monthly else 3
    rank = "-"
    gb = "-"
    if standings and standings.get("rank"):
        rank = "%d위" % standings["rank"]
        if standings.get("gb") is not None:
            gb = "%.1f" % standings["gb"]
    return {
        "year": year, "name": "%d 정규시즌" % year, "startMonth": start_month,
        "record": "%d승 %d무 %d패" % (w, d_, l), "rank": rank, "pct": ("%.3f" % pct)[1:] if (w + l) else "-",
        "gb": gb, "home": "%d승 %d무 %d패" % (hw, hd, hl), "away": "%d승 %d무 %d패" % (aw, ad, al),
        "monthly": months,
        "postseason": "정규시즌 기록만 자동 수집(포스트시즌 미수집)",
        "runnersUpNote": "KBO 공식 일정·기록실 자동 수집(%s)" % (today or ""),
    }


# ── 경기 요약 생성 (scripts/gen_content.py 이식) ────────────────
_DIGIT_FINAL = {"0": True, "1": True, "2": False, "3": True, "4": False, "5": False, "6": True, "7": True, "8": True, "9": False}
_L_DIGITS = {"1", "7", "8"}


def _has_batchim(ch):
    if "가" <= ch <= "힣":
        return (ord(ch) - 0xAC00) % 28 != 0
    if ch.isdigit():
        return _DIGIT_FINAL[ch]
    return False


def _is_rieul(ch):
    if "가" <= ch <= "힣":
        return (ord(ch) - 0xAC00) % 28 == 8
    return ch in _L_DIGITS


def josa(word, kind):
    w = str(word).strip()
    ch = w[-1] if w else ""
    b = _has_batchim(ch)
    if kind == "은는":
        return w + ("은" if b else "는")
    if kind == "이가":
        return w + ("이" if b else "가")
    if kind == "과와":
        return w + ("과" if b else "와")
    if kind == "을를":
        return w + ("을" if b else "를")
    if kind == "으로로":
        return w + ("로" if (not b or _is_rieul(ch)) else "으로")
    return w


def _clean_batters(b):
    return [x for x in (b or []) if x.get("name") != "선수" and x.get("ab") != "타수"]


def _clean_pitchers(b):
    return [p for p in (b or []) if p.get("name") != "선수"]


def _runs_str(runs):
    parts = []
    for i, r in enumerate(runs):
        if r and r > 0:
            parts.append("%d회 %d점" % (i + 1, r))
    return "·".join(parts)


def _go_ahead_half(sim, opp):
    hs = sim["halves"]
    for idx, h in enumerate(hs):
        d = h["after"].get("두산", 0) - h["after"].get(opp, 0)
        if d > 0:
            if all(h2["after"].get("두산", 0) - h2["after"].get(opp, 0) > 0 for h2 in hs[idx + 1:]):
                return h
    return None


def _opp_go_ahead_half(sim, opp):
    hs = sim["halves"]
    for idx, h in enumerate(hs):
        d = h["after"].get(opp, 0) - h["after"].get("두산", 0)
        if d > 0:
            if all(h2["after"].get(opp, 0) - h2["after"].get("두산", 0) > 0 for h2 in hs[idx + 1:]):
                return h
    return None


def _stat_phrase(b):
    h = _int(b.get("h")) or 0
    hr = _int(b.get("hr")) or 0
    rbi = _int(b.get("rbi")) or 0
    parts = []
    if h:
        parts.append("%d안타" % h)
    if hr:
        parts.append("%d홈런" % hr)
    if rbi:
        parts.append("%d타점" % rbi)
    return " ".join(parts) if parts else "출전(타석 0)"


def _top_batters(bats, n=2):
    def order_num(b):
        try:
            return int(b.get("order") or 99)
        except Exception:  # noqa: BLE001
            return 99

    def score(b):
        return ((_int(b.get("hr")) or 0) * 3 + (_int(b.get("rbi")) or 0) * 2 + (_int(b.get("h")) or 0)
                + (_int(b.get("r")) or 0) * 0.5, _int(b.get("h")) or 0, -order_num(b))

    cand = [b for b in bats
            if ((_int(b.get("h")) or 0) + (_int(b.get("rbi")) or 0) + (_int(b.get("r")) or 0) + (_int(b.get("hr")) or 0)) > 0]
    cand.sort(key=score, reverse=True)
    return cand[:n]


def _hr_phrase(h):
    d = (" " + h["dist"]) if h.get("dist") else ""
    return "%s %d회%s%s 홈런(상대 투수 %s)" % (h["name"], h["inn"], h["half"], d, h.get("pitcher", ""))


def build_game_content(s, line_app, box_ds, box_opp, homers, ctx, next_game=None):
    """박스스코어·라인스코어에서만 문장을 조합한다(제미나이 0회). 반환: dict."""
    opp = s["opp"]
    opp_full = s["oppFull"]
    ha = s["ha"]
    res = s["result"]
    iso = s["iso"]
    date = s["date"]
    mm, dd = [int(x) for x in date.split("/")]
    day = s.get("dow") or ""
    venue = s.get("venue") or ""
    year = iso[:4]
    line = line_internal(line_app)
    box = {"두산": {"bat": _clean_batters(box_ds.get("batters")), "pit": _clean_pitchers(box_ds.get("pitchers"))},
           opp: {"bat": _clean_batters(box_opp.get("batters")), "pit": _clean_pitchers(box_opp.get("pitchers"))}}
    meta = {"homers": homers or []}
    sim = simulate(line)
    tot_ds = _team_totals(line, "두산")
    tot_opp = _team_totals(line, opp)
    n_inn = sim["n_inn"]
    bats = box["두산"]["bat"]
    pits = box["두산"]["pit"]
    opp_bats = box[opp]["bat"]
    opp_pits = box[opp]["pit"]
    st = next((p for p in pits if p.get("role") == "선발"), None)
    relievers = [p for p in pits if p.get("role") != "선발"]
    opp_st = next((p for p in opp_pits if p.get("role") == "선발"), None)
    dec = {}
    for side, plist in (("두산", pits), (opp, opp_pits)):
        for p in plist:
            if p.get("dec") in ("승", "패", "세"):
                dec.setdefault(p["dec"], {"name": p["name"], "team": side})
    ds_homers = [h for h in (homers or []) if h.get("team") == "두산"]
    opp_homers = [h for h in (homers or []) if h.get("team") != "두산"]
    dsR = tot_ds["R"]; oppR = tot_opp["R"]
    mode = {"승": "win", "패": "loss", "무": "draw"}[res]
    score_txt = "%d-%d" % (dsR, oppR)
    score_ro = josa(score_txt, "으로로")

    hero_b = (_top_batters(bats, 1) or [None])[0]
    opp_hero_b = (_top_batters(opp_bats, 1) or [None])[0]
    go = _go_ahead_half(sim, opp) if res == "승" else None
    og = _opp_go_ahead_half(sim, opp) if res == "패" else None
    md = max([0] + [h["after"].get(opp, 0) - h["after"].get("두산", 0) for h in sim["halves"]])
    ml = max([0] + [h["after"].get("두산", 0) - h["after"].get(opp, 0) for h in sim["halves"]])
    walkoff = (sim["walkoff_team"] == "두산")
    walkoff_loss = (sim["walkoff_team"] == opp)

    ds_rstr = _runs_str(sim["runs"]["두산"]); opp_rstr = _runs_str(sim["runs"][opp])
    ha_kr = "홈" if ha == "홈" else "원정"
    # p1. 결과·이닝 흐름
    if res == "무":
        p1 = "%d월 %d일(%s) %s에서 열린 %s의 %s 정규시즌 %s 경기는 연장 %d회까지 가는 접전 끝에 %s 무승부로 끝났다." % (
            mm, dd, day, venue, josa(opp_full, "과와"), year, ha_kr, n_inn, score_txt)
    else:
        verb = "이겼다" if res == "승" else "졌다"
        p1 = "%d월 %d일(%s) %s에서 열린 %s의 %s 정규시즌 %s 경기에서 두산이 %s %s." % (
            mm, dd, day, venue, josa(opp_full, "과와"), year, ha_kr, score_ro, verb)
    if dsR == 0 and oppR == 0:
        p1 += " 양 팀 타선이 모두 무득점에 묻혔다."
    elif dsR == 0:
        p1 += " 두산 타선은 %d안타로 무득점에 그쳤고, %s %s을 냈다." % (tot_ds["H"], josa(opp_full, "은는"), opp_rstr)
    elif oppR == 0:
        p1 += " 두산은 %s을 냈고, %s 타선은 %d안타 무득점으로 막혔다." % (ds_rstr, opp_full, tot_opp["H"])
    else:
        p1 += " 두산은 %s을 냈고, %s %s을 냈다." % (ds_rstr, josa(opp_full, "은는"), opp_rstr)
    if res == "승":
        if md > 0:
            if go:
                p1 += " 두산은 최대 %d점차 뒤졌다가 %d회%s %d-%d로 경기를 뒤집은 뒤 리드를 지켰다." % (
                    md, go["inn"], go["half"], go["after"]["두산"], go["after"][opp])
            else:
                p1 += " 두산은 최대 %d점차 열세를 딛고 역전에 성공했다." % md
        else:
            tied = any(h["after"]["두산"] == h["after"][opp] and h["after"]["두산"] > 0 for h in sim["halves"])
            p1 += " 두산이 선취점을 낸 뒤 리드를 지켰다." if not tied else " 두산이 앞서 나갔다가 동점을 허용했지만 다시 리드를 되찾았다."
        if walkoff:
            p1 += " 마지막 %d회말 득점으로 경기를 끝냈다." % n_inn
    elif res == "패":
        if ml > 0:
            if og:
                p1 += " 두산은 %d점차 앞서기도 했지만 %d회%s %d-%d로 역전을 허용한 뒤 되돌리지 못했다." % (
                    ml, og["inn"], og["half"], og["after"][opp], og["after"]["두산"])
            else:
                p1 += " 두산은 최대 %d점차 앞섰지만 역전을 허용했다." % ml
        else:
            p1 += " 두산은 이날 한 번도 앞서지 못했다."
        if walkoff_loss:
            p1 += " 마지막 %d회말 끝내기 득점을 허용했다." % n_inn
    else:
        if ml > 0 and md > 0:
            p1 += " 두산이 앞서기도 하고 뒤지기도 하며 리드가 여러 차례 바뀌었지만 승부를 가리지 못했다."
        elif ml > 0:
            p1 += " 두산이 앞서 나갔지만 동점을 허용해 무승부로 끝났다."
        elif md > 0:
            p1 += " 두산이 뒤지다 동점을 따라잡았지만 역전하지 못했다."

    # p2. 투구
    p2 = ""
    if st:
        st_line = "%s이닝 %s피안타 %s사사구 %s탈삼진 %s실점" % (
            ip_disp(st["ip"]), st["h"], st["bb"], st["so"], st["r"])
        detail = ("%s자책, %s구" % (st["er"], st["np"]) if str(st["er"]) != str(st["r"]) else "%s구" % st["np"])
        if st.get("dec") == "승":
            tail = "을 기록하며 승리투수가 됐다."
        elif st.get("dec") == "패":
            tail = "을 기록하며 패전투수가 됐다."
        else:
            tail = "을 기록했다."
        p2 = "선발 %s %s(%s)%s" % (josa(st["name"], "은는"), st_line, detail, tail)
        if res == "패":
            if opp_st and dec.get("승", {}).get("name") == opp_st["name"]:
                p2 += " 상대 선발 %s %s이닝 %s실점(%s구)으로 두산 타선을 막았다." % (
                    josa(opp_st["name"], "은는"), ip_disp(opp_st["ip"]), opp_st["r"], opp_st["np"])
            elif dec.get("승"):
                p2 += " 상대는 %s %s 승리투수가 됐다." % (dec["승"]["team"], josa(dec["승"]["name"], "이가"))
    if relievers:
        def rel_txt(p):
            return "%s %s이닝 %s" % (p["name"], ip_disp(p["ip"]), "무실점" if (_int(p["r"]) or 0) == 0 else "%s실점" % p["r"])
        if all((_int(p["r"]) or 0) == 0 for p in relievers):
            p2 += " 이어 나온 불펜은 %s으로 모두 무실점 피칭을 이어 갔다." % ", ".join(rel_txt(p) for p in relievers)
        else:
            p2 += " 이어 나온 불펜은 %s 순으로 이어졌다." % ", ".join(rel_txt(p) for p in relievers)
    if dec.get("세") and dec["세"]["name"] in [p["name"] for p in relievers] and dec["세"]["name"] != (st["name"] if st else None):
        p2 += " %s 세이브를 챙겼다." % josa(dec["세"]["name"], "은는")
    if dec.get("승") and dec["승"]["name"] in [p["name"] for p in relievers]:
        p2 += " %s 구원승을 챙겼다." % josa(dec["승"]["name"], "은는")

    # p3. 타선
    if tot_ds["B"] is not None:
        p3 = "두산 타선은 %d안타 %d득점, 4사구 %d개를 기록했다." % (tot_ds["H"], dsR, tot_ds["B"])
    else:
        p3 = "두산 타선은 %d안타 %d득점을 기록했다." % (tot_ds["H"], dsR)
    if ds_homers:
        p3 += " 홈런은 %d개로 %s." % (len(ds_homers), ", ".join(_hr_phrase(h) for h in ds_homers))
    if opp_homers:
        p3 += " 상대도 홈런 %d개(%s)를 쳤다." % (
            len(opp_homers), ", ".join("%s %d회%s" % (h["name"], h["inn"], h["half"]) for h in opp_homers))
    tb = [b for b in _top_batters(bats, 3)
          if (_int(b.get("h")) or 0) + (_int(b.get("rbi")) or 0) + (_int(b.get("hr")) or 0) > 0]
    if tb:
        p3 += " 타선에서는 %s 등이 돋보였다." % ", ".join("%s %s" % (b["name"], _stat_phrase(b)) for b in tb)
    if res == "패" and opp_hero_b:
        oh = opp_hero_b
        p3 += " %s %s(%s안타 %s타점)을 앞세워 %d안타를 집중시켰다." % (
            josa(opp_full, "은는"), oh["name"], oh["h"], oh["rbi"], tot_opp["H"])
    summary = [x for x in (p1, p2, p3) if x]

    # highlights
    cand = []
    if walkoff:
        cand.append("%d회말 끝내기 득점 — %s 승리" % (n_inn, score_txt))
    if walkoff_loss:
        cand.append("%d회말 끝내기 실점 — %s 패배" % (n_inn, score_txt))
    for h in ds_homers[:2]:
        cand.append(_hr_phrase(h))
    if st:
        cand.append("선발 %s %s이닝 %s피안타 %s사사구 %s탈삼진 %s실점(%s구)" % (
            st["name"], ip_disp(st["ip"]), st["h"], st["bb"], st["so"], st["r"], st["np"]))
    if hero_b and ((_int(hero_b.get("h")) or 0) >= 2 or (_int(hero_b.get("rbi")) or 0) >= 2 or (_int(hero_b.get("hr")) or 0) >= 1):
        cand.append("%s %s" % (hero_b["name"], _stat_phrase(hero_b)))
    if dec.get("세"):
        sp = next((p for p in pits if p["name"] == dec["세"]["name"]), None)
        if sp:
            cand.append("%s 세이브 (%s이닝 %s)" % (sp["name"], ip_disp(sp["ip"]),
                                                "무실점" if (_int(sp["r"]) or 0) == 0 else "%s실점" % sp["r"]))
    if res == "패" and opp_hero_b:
        cand.append("상대 %s %s안타 %s타점" % (opp_hero_b["name"], opp_hero_b["h"], opp_hero_b["rbi"]))
    if not ds_homers and res == "승":
        cand.append("두산 타선 %d안타 %d득점" % (tot_ds["H"], dsR))
    if not cand:
        cand.append("두산 %d안타 %d득점 · %s %d안타 %d득점" % (tot_ds["H"], dsR, opp_full, tot_opp["H"], oppR))
    highlights = []
    for c in cand:
        if c not in highlights:
            highlights.append(c)
    highlights = highlights[:3]
    if len(highlights) < 3 and opp_st:
        highlights.append("상대 선발 %s %s이닝 %s실점" % (opp_st["name"], ip_disp(opp_st["ip"]), opp_st["r"]))
    if len(highlights) < 3:
        highlights.append("%s %d안타 %d득점" % (opp_full, tot_opp["H"], oppR))
    highlights = highlights[:3]

    # headline & deck
    if res == "승":
        if walkoff:
            headline = "%s%d회말 끝내기… %s %s 제압" % ("연장 " if n_inn > 9 else "", n_inn, opp_full, score_ro)
        elif md >= 3:
            headline = "%d점차 뒤집은 역전승… %s %s" % (md, opp_full, score_txt)
            if ds_homers:
                hh = ds_homers[-1]
                headline += " (%s %d회 홈런)" % (hh["name"], hh["inn"])
        elif dsR - oppR >= 5:
            sub = "%s %s" % (hero_b["name"], _stat_phrase(hero_b)) if hero_b else "%d안타" % tot_ds["H"]
            headline = "%s 완승… %s" % (score_txt, sub)
        else:
            sub = "%s %s" % (hero_b["name"], _stat_phrase(hero_b)) if hero_b else "%d안타" % tot_ds["H"]
            headline = "%s… %s %s 승" % (sub, opp_full, score_txt)
    elif res == "패":
        if walkoff_loss:
            headline = "%d회말 끝내기 실점… %s 패" % (n_inn, score_txt)
        elif st and (_int(st["r"]) or 0) >= 5:
            headline = "%s 패… 선발 %s %s이닝 %s실점" % (score_txt, st["name"], ip_disp(st["ip"]), st["r"])
        elif dsR <= 2:
            headline = "%s 패… 타선 %d안타 %d득점에 묶여" % (score_txt, tot_ds["H"], dsR)
        else:
            headline = "%s 패… %s 공세에 밀려" % (score_txt, opp_full)
    else:
        headline = "%s 무승부… 연장 %d회 승부 가리지 못해" % (score_txt, n_inn)

    deck_parts = []
    if st:
        deck_parts.append("선발 %s %s이닝 %s실점" % (st["name"], ip_disp(st["ip"]), st["r"]))
    if ds_homers:
        deck_parts.append("%s 홈런%s" % (ds_homers[0]["name"], (" 외 %d개" % (len(ds_homers) - 1)) if len(ds_homers) > 1 else ""))
    if hero_b and ((_int(hero_b.get("h")) or 0) >= 2 or (_int(hero_b.get("rbi")) or 0) >= 2):
        deck_parts.append("%s %s" % (hero_b["name"], _stat_phrase(hero_b)))
    if res == "무":
        deck_parts.append("연장 %d회 무승부" % n_inn)
    deck = " · ".join(deck_parts)

    # 팬 반응 3단
    nxt_txt = ""
    if next_game:
        n_ha = next_game["ha"]
        n_venue = "잠실" if n_ha == "홈" else next_game.get("venue", "")
        nxt_txt = "다음 경기는 %s(%s) %s %s전(%s)." % (next_game["date"], next_game.get("dow", ""), n_ha, next_game["oppFull"], n_venue)
    if res == "승":
        if walkoff:
            fan1 = "%d회말 끝내기 득점으로 %s 승리를 챙겼다." % (n_inn, score_ro)
        elif md > 0:
            fan1 = "최대 %d점차 열세를 뒤집어 %s 이겼다." % (md, score_ro)
        else:
            fan1 = "%s 앞서 나가며 승리를 챙겼다." % score_ro
        if st:
            fan1 += " 선발 %s %s이닝 %s실점." % (josa(st["name"], "은는"), ip_disp(st["ip"]), st["r"])
        if ds_homers:
            fan2 = "홈런: " + "; ".join(_hr_phrase(h) for h in ds_homers) + "."
        elif hero_b:
            fan2 = "%s %s 타선을 이끌었다." % (josa(hero_b["name"], "은는"), josa(_stat_phrase(hero_b), "으로로"))
        else:
            fan2 = "두산 타선은 %d안타 %d득점." % (tot_ds["H"], dsR)
        if dec.get("세"):
            fan2 += " %s 세이브를 기록했다." % josa(dec["세"]["name"], "은는")
        fan3 = (nxt_txt + " 이 흐름을 이어갈 수 있을지 지켜볼 포인트.") if nxt_txt else "정규시즌 일정을 마무리했다."
    elif res == "패":
        if st and (_int(st["r"]) or 0) >= 4:
            fan1 = "선발 %s %s이닝 %s실점으로 내려오며 어렵게 출발했다." % (josa(st["name"], "이가"), ip_disp(st["ip"]), st["r"])
        elif st and ip_to_outs(st["ip"]) is not None and ip_to_outs(st["ip"]) <= 3:
            fan1 = "선발 %s %s이닝 %s실점으로 일찍 내려왔고, 타선이 %d득점에 그쳤다." % (
                josa(st["name"], "이가"), ip_disp(st["ip"]), st["r"], dsR)
        elif st:
            fan1 = "선발 %s %s이닝 %s실점으로 버텼지만 타선이 %d득점에 그쳤다." % (
                josa(st["name"], "은는"), ip_disp(st["ip"]), st["r"], dsR)
        else:
            fan1 = "두산은 %d안타 %d득점에 그치며 %s 졌다." % (tot_ds["H"], dsR, score_ro)
        hero2 = _top_batters(bats, 1)
        if hero2 and ((_int(hero2[0].get("h")) or 0) >= 2 or (_int(hero2[0].get("rbi")) or 0) >= 1):
            fan2 = "%s %s — 이날 타선에서 가장 돋보인 기록." % (hero2[0]["name"], _stat_phrase(hero2[0]))
        elif relievers and all((_int(p["r"]) or 0) == 0 for p in relievers):
            fan2 = "불펜이 무실점으로 막아 추가 실점을 줄였다."
        else:
            fan2 = "두산 타선은 %d안타 %d득점." % (tot_ds["H"], dsR)
        fan3 = (nxt_txt + " 반등이 필요한 다음 경기.") if nxt_txt else "정규시즌 일정을 마무리했다."
    else:
        fan1 = "%s 무승부. 연장 %d회까지 가는 접전이었다." % (score_txt, n_inn)
        if st:
            fan1 += " 선발 %s %s이닝 %s실점." % (josa(st["name"], "은는"), ip_disp(st["ip"]), st["r"])
        if ds_homers:
            fan2 = "홈런: " + "; ".join(_hr_phrase(h) for h in ds_homers) + "."
        else:
            fan2 = "두산 타선은 %d안타 %d득점." % (tot_ds["H"], dsR)
        fan3 = (nxt_txt + " 다음 경기 승부가 기대되는 포인트.") if nxt_txt else "정규시즌 일정을 마무리했다."

    return {
        "mode": mode, "headline": headline, "deck": deck, "summary": summary, "highlights": highlights,
        "fan_texts": [fan1.strip(), fan2.strip(), fan3.strip()],
    }


# ── 경기·캘린더 객체 조립 ─────────────────────────────────────
def make_fan(mode, texts):
    heads = FAN_HEADINGS[mode]
    items = []
    for i in range(3):
        h = heads[i]
        icon, _, title = h.partition(" ")
        items.append({"icon": icon, "title": title, "text": texts[i]})
    return {"mode": mode, "note": AUTO_NOTE, "items": items}


def make_mvp_candidates(box):
    candidates = []
    if not box:
        return candidates
    for b in box.get("batters") or []:
        if (b.get("ab") == "0" and b.get("r") == "0" and b.get("h") == "0"
                and b.get("bb") == "0" and b.get("so") == "0"):
            continue
        candidates.append({"name": b["name"], "group": "타자",
                           "stat": "%s안타 %s홈런 %s타점" % (b.get("h", "0"), b.get("hr", "0"), b.get("rbi", "0")),
                           "pos": b.get("pos", "—")})
    for p in box.get("pitchers") or []:
        candidates.append({"name": p["name"], "group": "투수",
                           "stat": "%s이닝 %s실점 %sK%s" % (p.get("ip", ""), p.get("r", ""), p.get("so", ""),
                                                          "" if p.get("dec", "—") == "—" else " (%s)" % p["dec"]),
                           "pos": p.get("dec") if p.get("dec", "—") != "—" else "구원"})
    return candidates


def make_game_object(s, line, box, content, tags, notes, videos, sources, series_fields, game_id=None):
    """시즌 문서 games[] 한 항목(2026 games.json 과 같은 스키마)."""
    mode = content["mode"]
    iso = s["iso"]
    cands = make_mvp_candidates(box)
    return {
        "id": game_id or ("%s-%s" % (iso, mode)), "key": s["date"], "iso": iso, "mmdd": s["mmdd"],
        "month": s["month"], "day": s.get("dow", ""), "ha": s["ha"], "venue": s["venue"],
        "opp": s["opp"], "oppFull": s["oppFull"], "dsScore": s["ds"], "oppScore": s["opp_score"],
        "result": s["result"], "recordAfter": series_fields.get("recordAfter", ""),
        "streakAfter": series_fields.get("streakAfter", 0),
        "seriesSummary": series_fields.get("seriesSummary"), "seriesFinal": bool(series_fields.get("seriesFinal")),
        "headline": content["headline"], "deck": content["deck"], "summary": content["summary"],
        "highlights": content["highlights"], "tags": order_tags(tags), "tagNotes": notes,
        "fan": make_fan(mode, content["fan_texts"]),
        "box": box, "line": line,
        "hustlePlayer": None, "hustleNote": HUSTLE_NOTE,
        "mvpCandidates": cands, "voteSeed": {c["name"]: 0 for c in cands},
        "reactionSeed": {r: 0 for r in REACTION_IDS},
        "videos": videos or {"highlight": None, "fancam": [], "extra": []},
        "sources": sources or [], "cancelled": False,
    }


def make_cancel_game(s, series_fields, schedule_url="", game_id=None):
    iso = s["iso"]
    date = s["date"]
    mm, dd = [int(x) for x in date.split("/")]
    mode = "cancel"
    tags = order_tags(["우천취소", "홈(잠실)" if s["ha"] == "홈" else "원정", "상대:%s" % s["opp"]])
    note_txt = "%s %s %s전 취소(KBO 공식 일정)" % (iso, s["venue"], s["opp"])
    texts = [
        "%d월 %d일 %s %s전은 경기가 열리지 않았습니다. 스코어·박스스코어는 없습니다." % (mm, dd, s["venue"], s["opp"]),
        "KBO 공식 일정에 결과가 기록되지 않은 취소 경기입니다(사유 세부 내용은 수집하지 않음).",
        "취소된 경기의 재편성 일정은 KBO 공식 일정에서 확인하세요.",
    ]
    return {
        "id": game_id or ("%s-cancel" % iso), "key": date, "iso": iso, "mmdd": s["mmdd"], "month": s["month"],
        "day": s.get("dow", ""), "ha": s["ha"], "venue": s["venue"], "opp": s["opp"], "oppFull": s["oppFull"],
        "dsScore": None, "oppScore": None, "result": "취소",
        "recordAfter": series_fields.get("recordAfter", ""), "streakAfter": series_fields.get("streakAfter", 0),
        "seriesSummary": series_fields.get("seriesSummary"), "seriesFinal": bool(series_fields.get("seriesFinal")),
        "headline": "경기 취소 — %d월 %d일 %s전(%s)" % (mm, dd, s["opp"], s["venue"]),
        "deck": "", "summary": texts, "highlights": [], "tags": tags,
        "tagNotes": {"우천취소": note_txt},
        "fan": make_fan(mode, texts),
        "box": None, "line": None, "hustlePlayer": None, "hustleNote": HUSTLE_NOTE,
        "mvpCandidates": [], "voteSeed": {}, "reactionSeed": {r: 0 for r in REACTION_IDS},
        "videos": {"highlight": None, "fancam": [], "extra": []},
        "sources": ([{"label": "KBO 공식 일정", "url": schedule_url}] if schedule_url else []),
        "cancelled": True,
    }


def make_calendar_entry(s, game_id=None, series_fields=None):
    series_fields = series_fields or {}
    return {
        "iso": s["iso"], "date": s["date"], "mmdd": s["mmdd"], "month": s["month"], "day": s.get("dow", ""),
        "ha": s["ha"], "opp": s["opp"], "venue": s["venue"], "result": s["result"],
        "ds": s["ds"], "oppScore": s["opp_score"],
        "recordAfter": series_fields.get("recordAfter", ""), "gameId": game_id,
    }


# ── BEARS TV 콘텐츠 라벨 규칙 · 챕터 파싱 ─────────────────────
def content_label(title: str) -> str:
    """확정 라벨 규칙: 1) 두런두런→두런두런 EP.00 2) [대괄호] 단어([베어스티비] 제외)
    3) [베어스티비]는 | 뒤 문구(없으면 태그 제거) 4) 그 외 제목 자체."""
    t = re.sub(r"\s+", " ", title or "").strip()
    m = re.search(r"두런두런\s*[Ee][Pp]\.?\s*(\d+)", t)
    if m:
        return "두런두런 EP.%02d" % int(m.group(1))
    if "[베어스티비]" in t:
        if "|" in t:
            t2 = re.sub(r"\s+", " ", t.rsplit("|", 1)[1].replace("[베어스티비]", "")).strip()
            if t2:
                t = t2
        else:
            t = re.sub(r"\s+", " ", t.replace("[베어스티비]", "")).strip()
    m2 = re.search(r"\[([^\[\]]+)\]", t)
    if m2 and m2.group(1).strip() and m2.group(1).strip() != "베어스티비":
        return m2.group(1).strip()
    return t.strip()


def parse_chapters(desc: str):
    out = []
    for line in (desc or "").split("\n"):
        m = re.match(r"^\s*(\d{1,2}:\d{2}(?::\d{2})?)\s+(\S.*)$", line.strip())
        if not m:
            continue
        parts = [int(x) for x in m.group(1).split(":")]
        secs = parts[0] * 60 + parts[1] if len(parts) == 2 else parts[0] * 3600 + parts[1] * 60 + parts[2]
        label = re.sub(r"\s+", " ", m.group(2)).strip()
        if label and (not out or secs >= out[-1]["seconds"]):
            out.append({"time": m.group(1), "seconds": secs, "label": label})
    return out if len(out) >= 2 else []


def desc_summary(desc: str, limit: int = 200) -> str:
    for line in (desc or "").split("\n"):
        s = re.sub(r"\s+", " ", line).strip()
        if not s or s.startswith("#"):
            continue
        if re.match(r"^\d{1,2}:\d{2}", s):
            continue
        return s[:limit]
    return ""


def is_highlight_title(title: str) -> bool:
    t = title or ""
    return bool(re.search(r"\bH/L\b", t) or "하이라이트" in t or "HIGHLIGHT" in t.upper())


FANCAM_KEYS = ("잠실직캠", "원정직캠", "덕아웃캠", "주형캠", "영현캠", "승민캠", "꼬꼬캠", "재훈캠", "직캠")


def is_fancam_title(title: str) -> bool:
    return any(k in (title or "") for k in FANCAM_KEYS)
