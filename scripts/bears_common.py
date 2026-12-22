# -*- coding: utf-8 -*-
"""베어스 로그 무료 자동화 공통 모듈 (GitHub Actions · 피클/제미나이 호출 0회).

이 파일은 `scripts/daily_update.py` 와 `scripts/backfill_season.py` 가 함께 쓰는
수집·파싱 도구 모음입니다.

원칙
  * 외부 요청은 전부 `Polite` 를 통해서만: 1.15초 + 랜덤 간격의 순차 요청,
    HTTP 429/403/503 은 백오프 후 재시도, 실패 시 `SourceError` 로 그 단계만 중단.
  * KBO 공식(일정·라인스코어·박스스코어·선수 등록 현황·팀 기록), YouTube 공개 검색/oEmbed,
    공개 RSS 만 사용한다. 로그인·API 키·유료 호출 없음.
  * LLM(제미나이 등) 호출 없음. 문장은 모두 수집한 수치에서만 조합한다(또는 원문 제목 그대로).
  * 토큰·비밀값은 읽지도 쓰지도 않는다.
"""
from __future__ import annotations

import datetime as dt
import email.utils
import html
import http.cookiejar
import json
import os
import random
import re
import time
import urllib.error
import urllib.parse
import urllib.request

KBO_BASE = "https://www.koreabaseball.com"
KBO_WS = KBO_BASE + "/ws"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/124.0 Safari/537.36")
KST = dt.timezone(dt.timedelta(hours=9))

BEARS_TV_CHANNEL_ID = "UCsebzRfMhwYfjeBIxNX1brg"
BEARS_TV_RSS = "https://www.youtube.com/feeds/videos.xml?channel_id=" + BEARS_TV_CHANNEL_ID
DAUM_BEARS_VOD = ("https://m.daum.net/api/view/video/node/key/channel_cliplinks_recent"
                  "?channelId=553041&size=20")
YONHAP_SPORTS_RSS = "https://www.yna.co.kr/rss/sports.xml"
GOOGLE_NEWS_RSS = ("https://news.google.com/rss/search?q={q}&hl=ko&gl=KR&ceid=KR:ko")
# Google 뉴스 RSS 검색어 — "두산 베어스" 한 갈래만으로는 FA·인터뷰·외국인/퓨처스 등 다른 각도의 기사가
# 첫 화면에 밀린다. 주제별로 나눠 훑는다(쿼리당 외부 요청 1회, 순차·간격 제한은 Polite 가 지킨다).
GOOGLE_NEWS_QUERIES = (
    '"두산 베어스"',
    '"두산 베어스" (FA OR 계약 OR 영입 OR 트레이드 OR 오피셜)',
    '"두산 베어스" (인터뷰 OR 소감 OR 다짐)',
    '"두산 베어스" (외국인 OR 외인 OR 캠프 OR 2군 OR 퓨처스 OR 코치)',
    '"베어스" (야구 OR 프로야구 OR KBO)',
    # 부상·재활·복귀 / 상무·입대·전역·대표팀 — 부상으로 빠지고 돌아오는 소식, 군 복무·대표팀 차출
    '"두산 베어스" (부상 OR 검진 OR 재활 OR 수술 OR 복귀 OR 부상자)',
    '"두산 베어스" (상무 OR 입대 OR 전역 OR 제대 OR 은퇴 OR 방출 OR 대표팀)',
    # 두산 베어스 담당 기자별 추적 — 스포츠동아 강산, 스포츠조선 이종서, 엑스포츠뉴스 김근한
    '"스포츠동아" 강산 두산',
    '"이종서" 두산',
    '"김근한" 두산',
)


def google_news_url(query: str, days: int = 0) -> str:
    """Google 뉴스 RSS 검색 URL. days>0 이면 Google 뉴스 검색 문법 when:Nd 로 기간을 좁힌다."""
    q = (query or "").strip()
    if days and days > 0:
        q = "%s when:%dd" % (q, days)
    return GOOGLE_NEWS_RSS.format(q=urllib.parse.quote(q))

# KBO 팀 약칭 → 전체 이름(구단 명칭 변천 포함: 현대·SK·넥센·히어로즈)
OPP_FULL = {
    "LG": "LG 트윈스", "삼성": "삼성 라이온즈", "KIA": "KIA 타이거즈", "롯데": "롯데 자이언츠",
    "한화": "한화 이글스", "SK": "SK 와이번스", "현대": "현대 유니콘스", "넥센": "넥센 히어로즈",
    "히어로즈": "히어로즈", "우리": "우리 히어로즈", "키움": "키움 히어로즈", "NC": "NC 다이노스",
    "KT": "kt wiz", "SSG": "SSG 랜더스", "쌍방울": "쌍방울 레이더스", "OB": "두산 베어스",
    "두산": "두산 베어스",
}

# KBO 일정 API의 구장 약칭 → 화면 표기(2026 데이터와 같은 이름). 모르는 구장은 약칭 그대로 둔다.
VENUE_FULL = {
    "잠실": "잠실야구장", "대구": "대구 삼성라이온즈파크", "고척": "고척스카이돔",
    "광주": "광주-기아 챔피언스필드", "인천": "인천 SSG랜더스필드", "문학": "인천 SSG랜더스필드",
    "사직": "사직야구장", "대전": "대전 한화생명 볼파크", "한밭": "대전 한화생명 볼파크",
    "수원": "수원 KT위즈파크", "창원": "창원NC파크", "마산": "창원NC파크", "목동": "목동야구장",
    "포항": "포항야구장", "울산": "울산문수야구장", "청주": "청주야구장", "군산": "군산월명야구장",
    "원주": "원주종합운동장", "전주": "전주야구장", "제주": "제주야구장",
}

NEWS_CATEGORIES = [
    {"id": "all", "label": "전체", "emoji": "🗂️"},
    {"id": "contract", "label": "계약·FA·외국인", "emoji": "✍️"},
    {"id": "manager", "label": "감독·코치 인터뷰", "emoji": "🎙️"},
    {"id": "player", "label": "선수 인터뷰", "emoji": "💬"},
    {"id": "record", "label": "기록·수상", "emoji": "🏆"},
    {"id": "official", "label": "구단 공식·국제대회", "emoji": "📢"},
    {"id": "event", "label": "캠프·행사·연습경기", "emoji": "🎪"},
    {"id": "injury", "label": "엔트리·부상", "emoji": "🩹"},
]

AJAX_HEADERS = {
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    "X-Requested-With": "XMLHttpRequest",
}


class SourceError(Exception):
    """외부 소스 요청 실패(차단·타임아웃·구조 변경 등). 그 단계만 건너뛰도록 호출부에서 잡는다."""


class BudgetExceeded(Exception):
    """--max-requests / --dry-run 예산 소진."""


def kst_now() -> dt.datetime:
    return dt.datetime.now(KST)


def kst_today() -> dt.date:
    return kst_now().date()


def clean_text(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s or "")).strip()


def read_json(path: str):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path: str, obj, indent: int = 1) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=indent)
    os.replace(tmp, path)


# ---------------------------------------------------------------------------
# 공통 HTTP (1.15초+랜덤 순차 · 429/403 백오프 · 요청 예산)
# ---------------------------------------------------------------------------
class Polite:
    """모든 외부 요청을 한 곳에서 순차·간격 제한한다."""

    def __init__(self, min_interval: float = 1.15, max_interval: float = 1.65,
                 max_requests: int | None = None, logger=print):
        self.min_interval = min_interval
        self.max_interval = max_interval
        self.max_requests = max_requests
        self.count = 0
        self.log = logger
        self._last = 0.0

    def remaining(self):
        if self.max_requests is None:
            return None
        return max(0, self.max_requests - self.count)

    def _wait(self):
        if self.max_requests is not None and self.count >= self.max_requests:
            raise BudgetExceeded("요청 예산(%d회)을 다 썼어요" % self.max_requests)
        gap = random.uniform(self.min_interval, self.max_interval)
        dt_ = time.monotonic() - self._last
        if dt_ < gap:
            time.sleep(gap - dt_)
        self._last = time.monotonic()
        self.count += 1

    def request(self, url: str, data=None, headers: dict | None = None, method: str | None = None,
                timeout: int = 30, retries: int = 3):
        last_err = None
        for attempt in range(retries):
            self._wait()
            body = None
            if isinstance(data, dict):
                body = urllib.parse.urlencode(data).encode()
            elif isinstance(data, (bytes, bytearray)):
                body = bytes(data)
            h = {"User-Agent": UA, "Accept-Language": "ko-KR,ko;q=0.9"}
            if headers:
                h.update(headers)
            req = urllib.request.Request(url, data=body, headers=h, method=method)
            try:
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    return r.status, r.read()
            except urllib.error.HTTPError as e:
                last_err = e
                if e.code in (429, 403, 503):
                    wait = random.uniform(20, 35) * (attempt + 1)
                    self.log("  … HTTP %d 차단/제한 — %.0f초 대기 후 재시도(%d/%d)" % (e.code, wait, attempt + 1, retries))
                    time.sleep(wait)
                    continue
                raise SourceError("HTTP %d %s" % (e.code, url))
            except Exception as e:  # noqa: BLE001
                last_err = e
                time.sleep(random.uniform(3, 6) * (attempt + 1))
        raise SourceError("요청 실패 %s (%s)" % (url, last_err))

    def get_text(self, url: str, headers: dict | None = None, timeout: int = 30) -> str:
        return self.request(url, headers=headers, timeout=timeout)[1].decode("utf-8", "ignore")

    def post_form(self, url: str, data: dict, referer: str = "", timeout: int = 30) -> str:
        h = dict(AJAX_HEADERS)
        if referer:
            h["Referer"] = referer
        return self.request(url, data=data, headers=h, method="POST", timeout=timeout)[1].decode("utf-8", "ignore")


class CookieSession:
    """ASP.NET 포스트백(뷰스테이트·세션 쿠키 필요)용 소형 세션. `Polite` 예산·간격을 그대로 따른다."""

    def __init__(self, polite: Polite):
        self.polite = polite
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def get(self, url: str, timeout: int = 30) -> str:
        self.polite._wait()
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "ko-KR,ko;q=0.9"})
        try:
            with self.opener.open(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "ignore")
        except urllib.error.HTTPError as e:
            raise SourceError("HTTP %d %s" % (e.code, url))
        except Exception as e:  # noqa: BLE001
            raise SourceError("요청 실패 %s (%s)" % (url, e))

    def post(self, url: str, fields: dict, referer: str = "", timeout: int = 30) -> str:
        self.polite._wait()
        body = urllib.parse.urlencode(fields).encode()
        h = {"User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded",
             "Accept-Language": "ko-KR,ko;q=0.9", "Origin": KBO_BASE}
        if referer:
            h["Referer"] = referer
        req = urllib.request.Request(url, data=body, headers=h)
        try:
            with self.opener.open(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "ignore")
        except urllib.error.HTTPError as e:
            raise SourceError("HTTP %d %s" % (e.code, url))
        except Exception as e:  # noqa: BLE001
            raise SourceError("요청 실패 %s (%s)" % (url, e))


# ---------------------------------------------------------------------------
# data/games.json · assets/data.js 동기화
# ---------------------------------------------------------------------------
_DATA_JS_RE = re.compile(r"window\.BEARS_DATA\s*=\s*(\{.*\});\s*$", re.S)


def load_data_js(root: str):
    path = os.path.join(root, "assets", "data.js")
    with open(path, encoding="utf-8") as f:
        s = f.read()
    m = _DATA_JS_RE.search(s)
    if not m:
        raise SourceError("assets/data.js 구조를 읽지 못했어요")
    return json.loads(m.group(1)), s[:m.start(1)]


def save_data_js(root: str, payload, header: str) -> None:
    path = os.path.join(root, "assets", "data.js")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        # 원본 assets/data.js 와 같은 콤팩트 형식(공백 없음)으로 쓴다.
        f.write(header + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n")
    os.replace(tmp, path)


def update_payload_files(root: str, changes: dict, dry: bool = False) -> bool:
    """data/games.json 과 assets/data.js 의 최상위 키를 같은 내용으로 바꾼다.

    두 파일은 `players` 키 크기만 다르므로(각자 보존) 바꿀 키만 덮어쓴다.
    """
    changed = False
    gp = os.path.join(root, "data", "games.json")
    gj = read_json(gp)
    dj, header = load_data_js(root)
    for k, v in changes.items():
        if json.dumps(gj.get(k), ensure_ascii=False, sort_keys=True) != json.dumps(v, ensure_ascii=False, sort_keys=True):
            changed = True
            gj[k] = v
        if json.dumps(dj.get(k), ensure_ascii=False, sort_keys=True) != json.dumps(v, ensure_ascii=False, sort_keys=True):
            changed = True
            dj[k] = v
    if changed and not dry:
        write_json(gp, gj, indent=1)
        save_data_js(root, dj, header)
    return changed


# ---------------------------------------------------------------------------
# KBO 공식 일정 API
# ---------------------------------------------------------------------------
def _parse_play_text(text: str):
    """"두산 3 vs 13 삼성" / "두산6vs3한화" / "키움 vs 두산" → (away, away_score, home_score, home)."""
    t = clean_text(text)
    if "vs" not in t:
        return None
    left, right = t.split("vs", 1)
    lm = re.match(r"^(.*?)\s*(\d+)?\s*$", left.strip())
    rm = re.match(r"^\s*(\d+)?\s*(.*?)\s*$", right.strip())
    if not lm or not rm:
        return None
    away = (lm.group(1) or "").strip()
    a_score = int(lm.group(2)) if lm.group(2) else None
    h_score = int(rm.group(1)) if rm.group(1) else None
    home = (rm.group(2) or "").strip()
    if not away or not home:
        return None
    return away, a_score, h_score, home


def fetch_kbo_schedule(polite: Polite, year: int, months=None):
    """KBO 공식 일정 API(GetScheduleList, 리그 전체 행)로 해당 연도 두산 정규시즌 경기를 모은다.

    팀 필터(teamId=OB) 응답은 더블헤더 2차전 행을 빼고 주는 경우가 있어(예: 2025-05-11 NC전)
    리그 전체 응답에서 두산 경기만 걸러낸다. 날짜 칸이 RowSpan 으로 비어 있는 행은 직전 날짜를 이어 쓴다.

    반환: 정렬된 리스트. 각 항목
      uid(경기 고유키 — gameId 또는 iso#순번), iso, date("M/D"), mmdd("MM.DD"), month, day(일), dow(요일),
      seq(그날 몇 번째 경기, 1부터), time, ha("홈"/"원정"), opp(약칭), oppFull, venue,
      result("승"/"패"/"무"/"취소"/None), ds, opp_score, state("final"/"cancelled"/"scheduled"),
      game_id, status_text
    """
    if months is None:
        months = ["%02d" % m for m in range(1, 13)]
    out, seen_uid = [], set()
    for mm in months:
        raw = polite.post_form(
            KBO_WS + "/Schedule.asmx/GetScheduleList",
            {"leId": "1", "srIdList": "0", "seasonId": str(year), "gameMonth": mm, "teamId": ""},
            referer="%s/Schedule/Schedule.aspx?seasonId=%d" % (KBO_BASE, year),
        )
        try:
            j = json.loads(raw)
        except Exception as e:  # noqa: BLE001
            raise SourceError("KBO 일정 응답이 JSON 이 아니에요: %s" % e)
        cur_day = None
        seq_by_iso = {}
        for r in j.get("rows") or []:
            cells = r.get("row") or []
            if not cells:
                continue
            by_class, day_cell, play_cell = {}, "", ""
            for c in cells:
                cl = (c.get("Class") or "").strip()
                tx = c.get("Text") or ""
                if cl and cl not in by_class:
                    by_class[cl] = tx
                if cl == "day":
                    day_cell = tx
                elif cl == "play":
                    play_cell = tx
            if clean_text(day_cell):
                cur_day = clean_text(day_cell)
            dm = re.match(r"^(\d{1,2})\.(\d{1,2})\((\S)\)$", cur_day or "")
            if not dm:
                continue
            play = _parse_play_text(play_cell)
            if not play:
                continue
            away, a_score, h_score, home = play
            if "두산" in away:
                ha, opp, ds_sc, opp_sc = "원정", home, a_score, h_score
            elif "두산" in home:
                ha, opp, ds_sc, opp_sc = "홈", away, h_score, a_score
            else:
                continue
            month, day_num, dow = int(dm.group(1)), int(dm.group(2)), dm.group(3)
            texts = [c.get("Text") or "" for c in cells]
            status_text = clean_text(texts[-1]) if texts else ""
            venue_short = clean_text(texts[-2]) if len(texts) >= 2 else ""
            game_id = ""
            for tx in texts:
                gm = re.search(r"gameId=([A-Za-z0-9]+)", tx)
                if gm:
                    game_id = gm.group(1)
                    break
            if ds_sc is not None and opp_sc is not None:
                state = "final"
                result = "승" if ds_sc > opp_sc else ("패" if ds_sc < opp_sc else "무")
            elif status_text and status_text != "-":
                state, result = "cancelled", "취소"
            else:
                state, result = "scheduled", None
            iso = "%04d-%02d-%02d" % (year, month, day_num)
            seq = seq_by_iso.get(iso, 0) + 1
            seq_by_iso[iso] = seq
            uid = game_id or ("%s#%d" % (iso, seq))
            if uid in seen_uid:
                continue
            seen_uid.add(uid)
            if ha == "홈":
                venue = "잠실야구장"
            elif opp == "LG" and venue_short == "잠실":
                venue = "잠실야구장(LG 홈)"
            else:
                venue = VENUE_FULL.get(venue_short, venue_short)
            out.append({
                "uid": uid, "iso": iso, "date": "%d/%d" % (month, day_num), "mmdd": "%02d.%02d" % (month, day_num),
                "month": month, "day": day_num, "dow": dow, "seq": seq,
                "time": clean_text(by_class.get("time", "")).replace(" ", ""),
                "ha": ha, "opp": opp, "oppFull": OPP_FULL.get(opp, opp), "venue": venue,
                "result": result, "ds": ds_sc, "opp_score": opp_sc, "state": state,
                "game_id": game_id, "status_text": status_text,
            })
    out.sort(key=lambda x: (x["iso"], x["seq"]))
    return out


def fetch_league_standings(polite: Polite, year: int):
    """리그 전체 일정(12개월)으로 팀별 승·무·패를 집계해 두산 순위·승차를 계산한다."""
    totals = {}
    for mm in ["%02d" % m for m in range(1, 13)]:
        raw = polite.post_form(
            KBO_WS + "/Schedule.asmx/GetScheduleList",
            {"leId": "1", "srIdList": "0", "seasonId": str(year), "gameMonth": mm, "teamId": ""},
            referer="%s/Schedule/Schedule.aspx?seasonId=%d" % (KBO_BASE, year),
        )
        try:
            j = json.loads(raw)
        except Exception:  # noqa: BLE001
            continue
        for r in j.get("rows") or []:
            cells = r.get("row") or []
            play_txt = ""
            for c in cells:
                if (c.get("Class") or "") == "play":
                    play_txt = c.get("Text") or ""
                    break
            p = _parse_play_text(play_txt)
            if not p:
                continue
            away, a, h, home = p
            if a is None or h is None:
                continue
            for t in (away, home):
                if t not in ("두산",) and t not in OPP_FULL:
                    # 리그에 없는 이름(올스타 등)이면 건너뛰되 집계에는 넣지 않는다.
                    pass
                totals.setdefault(t, {"w": 0, "d": 0, "l": 0})
            if a > h:
                totals[away]["w"] += 1; totals[home]["l"] += 1
            elif a < h:
                totals[home]["w"] += 1; totals[away]["l"] += 1
            else:
                totals[away]["d"] += 1; totals[home]["d"] += 1
    if "두산" not in totals:
        return None
    rows = []
    for t, v in totals.items():
        g = v["w"] + v["l"]
        pct = (v["w"] / g) if g else 0.0
        rows.append({"team": t, "w": v["w"], "d": v["d"], "l": v["l"], "pct": round(pct, 3)})
    rows.sort(key=lambda x: (-x["pct"], -x["w"]))
    rank = next((i + 1 for i, x in enumerate(rows) if x["team"] == "두산"), None)
    leader = rows[0] if rows else None
    gb = None
    ds_row = next((x for x in rows if x["team"] == "두산"), None)
    if leader and ds_row:
        gb = ((leader["w"] - ds_row["w"]) + (ds_row["l"] - leader["l"])) / 2.0
    return {"rows": rows, "rank": rank, "leader": leader, "gb": gb}


# ---------------------------------------------------------------------------
# KBO 공식 라인스코어 · 박스스코어 (GameCenter ReviewNew)
# ---------------------------------------------------------------------------
def _kbo_game_ref(season: int, game_id: str) -> str:
    return "%s/Schedule/GameCenter/ReviewNew.aspx?gameDate=%s&gameId=%s" % (KBO_BASE, game_id[:8], game_id)


def kbo_linescore(polite: Polite, season: int, game_id: str, opp_short: str, ds_is_home: bool):
    """KBO 공식 GetScoreBoard → 앱 line 스키마(dict) 반환."""
    raw = polite.post_form(
        KBO_WS + "/Schedule.asmx/GetScoreBoard",
        {"leId": "1", "srId": "0", "seasonId": str(season), "gameId": game_id},
        referer=_kbo_game_ref(season, game_id),
    )
    sb = json.loads(raw)
    if not isinstance(sb, list) or len(sb) < 2:
        raise SourceError("KBO 라인스코어 응답 구조가 달라졌어요")
    meta = sb[0][0] if isinstance(sb[0], list) and sb[0] else {}
    table = None
    for x in (sb[1] if isinstance(sb[1], list) else [sb[1]]):
        try:
            t = json.loads(x) if isinstance(x, str) else x
        except Exception:  # noqa: BLE001
            continue
        if isinstance(t, dict) and t.get("headers"):
            table = t
            break
    if not table:
        raise SourceError("KBO 라인스코어 표를 찾지 못했어요")
    headers = [str(c.get("Text", "")).strip() for c in table["headers"][0]["row"]]
    num_idx = [i for i, h in enumerate(headers) if h.isdigit()]
    try:
        r_idx, h_idx, e_idx, b_idx = (headers.index(k) for k in ("R", "H", "E", "B"))
    except ValueError as e:
        raise SourceError("KBO 라인스코어 헤더에 R/H/E/B가 없어요") from e
    rows = table.get("rows") or []
    if len(rows) < 2:
        raise SourceError("KBO 라인스코어 행이 부족해요")
    away_id = str(meta.get("AWAY_ID", "")).strip()
    home_id = str(meta.get("HOME_ID", "")).strip()

    def row_is_id(row, tid):
        cells = row.get("row") or []
        if len(cells) < 2:
            return False
        return bool(tid) and ("initial_%s.png" % tid) in str(cells[1].get("Text", ""))

    raw0, raw1 = rows[0], rows[1]
    r0 = [str(c.get("Text", "")).strip() for c in raw0.get("row") or []]
    r1 = [str(c.get("Text", "")).strip() for c in raw1.get("row") or []]
    if row_is_id(raw0, away_id):
        away_row, home_row = r0, r1
    elif row_is_id(raw1, away_id):
        away_row, home_row = r1, r0
    else:
        away_row, home_row = r0, r1  # KBO 표준 순서(원정 먼저)

    def cell(row, i):
        return row[i] if i < len(row) else ""

    last = 0
    for k, idx in enumerate(num_idx, start=1):
        a, h = cell(away_row, idx), cell(home_row, idx)
        if a.isdigit() or h.isdigit():
            last = k
    if last == 0:
        raise SourceError("KBO 라인스코어에 이닝 점수가 없어요")
    away_runs, home_runs = [], []
    for idx in num_idx[:last]:
        a, h = cell(away_row, idx), cell(home_row, idx)
        away_runs.append(a if a.isdigit() else "0")
        home_runs.append(h if h.isdigit() else "X")

    def totals(row):
        return {"runs": None, "R": cell(row, r_idx), "H": cell(row, h_idx),
                "E": cell(row, e_idx), "B": cell(row, b_idx)}

    away_t = totals(away_row); away_t["runs"] = away_runs
    home_t = totals(home_row); home_t["runs"] = home_runs
    order = [opp_short, "두산"] if ds_is_home else ["두산", opp_short]
    teams = {}
    if ds_is_home:
        teams[opp_short] = away_t
        teams["두산"] = home_t
    else:
        teams["두산"] = away_t
        teams[opp_short] = home_t
    return {"innings": [str(k) for k in range(1, last + 1)], "teams": teams, "order": order}


# KBO 박스스코어 타석 코드 → 투구 결과 분류
_RE_SO = re.compile(r"(삼진|낫아웃)")
_RE_BB = re.compile(r"(4구|고의4구|자동고의|사구|몸에\s*맞)")
_RE_HR = re.compile(r"(홈런|홈$|홈\b)")


def _ip_kbo(s: str) -> str:
    """'4 1/3' → '4.1', '2/3' → '0.2', '6' → '6.0', '1⅔' → '1.2'."""
    t = (s or "").strip().replace(" ", " ")
    if not t or t in ("-", "—"):
        return "—"
    m = re.match(r"^(\d+)\s+(\d+)/(\d+)$", t)
    if m:
        whole, num, den = int(m.group(1)), int(m.group(2)), int(m.group(3))
        frac = 1 if num * 3 == den else (2 if num * 3 == 2 * den else 0)
        return "%d.%d" % (whole, frac)
    m = re.match(r"^(\d+)/(\d+)$", t)
    if m:
        num, den = int(m.group(1)), int(m.group(2))
        frac = 1 if num * 3 == den else (2 if num * 3 == 2 * den else 0)
        return "0.%d" % frac
    t2 = t.replace("⅓", " 1/3").replace("⅔", " 2/3").strip()
    if t2 != t:
        return _ip_kbo(t2)
    m = re.match(r"^(\d+)(?:\.(\d))?$", t)
    if m:
        return "%s.%s" % (m.group(1), m.group(2) if m.group(2) is not None else "0")
    return t


_POS_MAP = {"一": "1루", "二": "2루", "三": "3루"}


def _norm_pos(p: str) -> str:
    p = (p or "").strip()
    if not p:
        return "—"
    if p in _POS_MAP:
        return _POS_MAP[p]
    if p.startswith("주"):
        return "주"
    if p.startswith("타") or p == "대":
        return "타"
    if p.startswith("투"):
        return "투"
    return p


def kbo_boxscore(polite: Polite, season: int, game_id: str, ds_is_home: bool, opp_short: str):
    """KBO 공식 GetBoxScoreScroll → 두산 박스스코어(앱 box 스키마) + 홈런·도루·특이사항."""
    raw = polite.post_form(
        KBO_WS + "/Schedule.asmx/GetBoxScoreScroll",
        {"leId": "1", "srId": "0", "seasonId": str(season), "gameId": game_id},
        referer=_kbo_game_ref(season, game_id),
    )
    d = json.loads(raw)
    if not isinstance(d, dict) or str(d.get("code")) not in ("100", "100.0"):
        raise SourceError("KBO 박스스코어 응답 코드가 100이 아니에요: %s" % (d.get("msg") if isinstance(d, dict) else d))
    arr_h = d.get("arrHitter") or []
    arr_p = d.get("arrPitcher") or []
    if len(arr_h) < 2 or len(arr_p) < 2:
        raise SourceError("KBO 박스스코어 배열 길이가 부족해요")
    ds_idx = 1 if ds_is_home else 0
    opp_idx = 1 - ds_idx

    # ── 특이사항(결승타·홈런·도루 등) ─────────────────────────
    facts = {}
    try:
        etc = json.loads(d.get("tableEtc") or "{}")
        for row in etc.get("rows") or []:
            cells = [clean_text(c.get("Text", "")) for c in row.get("row") or []]
            if len(cells) >= 2 and cells[0]:
                facts[cells[0]] = cells[1]
    except Exception:  # noqa: BLE001
        pass

    def hitter_rows(side):
        t1 = json.loads(side["table1"]); t2 = json.loads(side["table2"]); t3 = json.loads(side["table3"])
        out = []
        for r1, r2, r3 in zip(t1.get("rows") or [], t2.get("rows") or [], t3.get("rows") or []):
            out.append({
                "order": clean_text(r1["row"][0].get("Text", "")) if len(r1["row"]) > 0 else "",
                "pos": clean_text(r1["row"][1].get("Text", "")) if len(r1["row"]) > 1 else "",
                "name": clean_text(r1["row"][2].get("Text", "")) if len(r1["row"]) > 2 else "",
                "codes": [clean_text(c.get("Text", "")) for c in (r2.get("row") or [])],
                "ab": clean_text(r3["row"][0].get("Text", "")) if len(r3["row"]) > 0 else "0",
                "h": clean_text(r3["row"][1].get("Text", "")) if len(r3["row"]) > 1 else "0",
                "rbi": clean_text(r3["row"][2].get("Text", "")) if len(r3["row"]) > 2 else "0",
                "r": clean_text(r3["row"][3].get("Text", "")) if len(r3["row"]) > 3 else "0",
            })
        return out

    def pitcher_rows(side):
        t = json.loads(side["table"])
        out = []
        for row in t.get("rows") or []:
            c = [clean_text(x.get("Text", "")) for x in row.get("row") or []]
            if len(c) < 17:
                continue
            name, deungpan, result, w, l, sv = c[0], c[1], c[2], c[3], c[4], c[5]
            role = "선발" if deungpan == "선발" else "—"
            if result in ("승", "패"):
                dec = result
            elif "홀" in result:
                dec = "홀"
            elif sv == "1":
                dec = "세"
            else:
                dec = "—"
            out.append({
                "name": name, "role": role, "dec": dec, "ip": _ip_kbo(c[6]),
                "h": c[10], "r": c[14], "er": c[15], "bb": c[12], "so": c[13],
                "np": c[8], "bf": c[7], "hr": c[11],
            })
        return out

    ds_hit = hitter_rows(arr_h[ds_idx])
    opp_hit = hitter_rows(arr_h[opp_idx])
    ds_pit = pitcher_rows(arr_p[ds_idx])
    opp_pit = pitcher_rows(arr_p[opp_idx])
    ds_names = {b["name"] for b in ds_hit}
    opp_names = {b["name"] for b in opp_hit}

    # 도루(특이사항) → 선수별 개수
    steals = {}
    for m in re.finditer(r"([가-힣A-Za-z]+)\s*\(([^)]*)\)", facts.get("도루", "") or ""):
        nm = m.group(1).strip()
        if nm:
            steals[nm] = steals.get(nm, 0) + 1

    def build_batters(hit_rows):
        rows_out, prev = [], None
        for b in hit_rows:
            order = b["order"]
            is_sub = (order == prev) if order else False
            if not is_sub:
                prev = order
            hr = bb = so = 0
            for code in b["codes"]:
                for part in re.split(r"[/\n]", code):
                    part = part.strip()
                    if not part or part == "&nbsp;":
                        continue
                    if _RE_HR.search(part):
                        hr += 1
                    if _RE_SO.search(part):
                        so += 1
                    if _RE_BB.search(part):
                        bb += 1
            sb_n = steals.get(b["name"], 0)
            rows_out.append({
                "order": "—" if is_sub else (order or "—"),
                "name": b["name"], "pos": _norm_pos(b["pos"]),
                "ab": b["ab"] or "0", "h": b["h"] or "0", "hr": str(hr), "rbi": b["rbi"] or "0",
                "r": b["r"] or "0", "bb": str(bb), "so": str(so),
                "sb": str(sb_n) if sb_n else "—", "note": "대타/교체" if is_sub else "",
            })
        return rows_out

    batters = build_batters(ds_hit)
    opp_batters = build_batters(opp_hit)

    # 홈런 목록 → 자동 태그용 {inn, half, name, team, pitcher, dist}
    homers = []
    ds_bats_half = "말" if ds_is_home else "초"
    opp_bats_half = "초" if ds_is_home else "말"
    for m in re.finditer(r"([가-힣A-Za-z]+?)\s*(\d+)호\s*\((\d+)회\s*(\d+)점\s*([^)]*)\)", facts.get("홈런", "") or ""):
        nm, inn, pitcher = m.group(1), int(m.group(3)), (m.group(5) or "").strip().split(" ")[-1]
        team = "두산" if nm in ds_names else (opp_short if nm in opp_names else "상대")
        homers.append({"inn": inn, "half": ds_bats_half if team == "두산" else opp_bats_half,
                       "name": nm, "team": team, "pitcher": pitcher, "dist": ""})

    opp_box = {"batters": opp_batters, "pitchers": opp_pit}
    box = {"batters": batters, "pitchers": ds_pit}
    return {"box": box, "opp_box": opp_box, "homers": homers, "steals": steals, "facts": facts}


# ---------------------------------------------------------------------------
# KBO 공식 팀 기록(팀 타격·팀 투구) — 시즌 선택은 ASP.NET 포스트백
# ---------------------------------------------------------------------------
def _hidden_inputs(page: str) -> dict:
    form = re.search(r"<form[^>]*>(.*?)</form>", page, re.S)
    body = form.group(1) if form else page
    fields = {}
    for m in re.finditer(r"<input([^>]*)>", body):
        at = m.group(1)
        n = re.search(r'name="([^"]*)"', at)
        if not n:
            continue
        t = re.search(r'type="([^"]*)"', at)
        typ = (t.group(1) if t else "text").lower()
        if typ in ("checkbox", "radio", "submit", "button", "image"):
            continue
        v = re.search(r'value="([^"]*)"', at)
        fields[html.unescape(n.group(1))] = html.unescape(v.group(1)) if v else ""
    for m in re.finditer(r"<select([^>]*)>(.*?)</select>", body, re.S):
        n = re.search(r'name="([^"]*)"', m.group(1))
        if not n:
            continue
        sel = re.search(r'<option[^>]*selected="selected"[^>]*value="([^"]*)"', m.group(2))
        opts = re.findall(r'<option[^>]*value="([^"]*)"', m.group(2))
        fields[html.unescape(n.group(1))] = html.unescape(sel.group(1)) if sel else (opts[0] if opts else "")
    return fields


def _kbo_table_rows(page: str):
    m = re.search(r'<table[^>]*class="tData[^"]*"[^>]*>(.*?)</table>', page, re.S)
    if not m:
        return None, None
    t = m.group(1)
    heads = [clean_text(c) for c in re.findall(r"<th[^>]*>(.*?)</th>", t, re.S)]
    rows = []
    for tr in re.findall(r"<tr>(.*?)</tr>", t, re.S):
        cells = [clean_text(c) for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, re.S)]
        if cells:
            rows.append(cells)
    return heads, rows


def kbo_team_records(polite: Polite, year: int):
    """KBO 공식 기록실 '팀 기록' 페이지에서 해당 시즌 두산 한 줄을 뽑는다(팀 타격·팀 투구)."""
    pre = "ctl00$ctl00$ctl00$cphContents$cphContents$cphContents$"
    result = {}
    for kind, path in (("hitter", "Record/Team/Hitter/Basic1.aspx"), ("pitcher", "Record/Team/Pitcher/Basic1.aspx")):
        url = KBO_BASE + "/" + path
        try:
            sess = CookieSession(polite)
            page = sess.get(url)
            fields = _hidden_inputs(page)
            if not any(k.endswith("ddlSeason$ddlSeason") for k in fields):
                continue
            for k in list(fields):
                if k.endswith("ddlSeason$ddlSeason"):
                    fields[k] = str(year)
                if k.endswith("ddlSeries$ddlSeries"):
                    fields[k] = "0"
            fields["__EVENTTARGET"] = pre + "ddlSeason$ddlSeason"
            fields["__EVENTARGUMENT"] = ""
            h2 = sess.post(url, fields, referer=url)
            heads, rows = _kbo_table_rows(h2)
            if not heads or not rows:
                continue
            doosan = None
            for r in rows:
                if any(c in ("두산", "두산 베어스") for c in r):
                    doosan = r
                    break
            if doosan and len(doosan) == len(heads):
                result[kind] = dict(zip(heads, doosan))
        except (SourceError, BudgetExceeded):
            raise
        except Exception:  # noqa: BLE001
            continue
    return result or None


# ---------------------------------------------------------------------------
# KBO 선수 등록 현황(1군 엔트리 등록·말소) — Register.aspx 포스트백
# ---------------------------------------------------------------------------
class KboRegister:
    """KBO '선수 등록 현황 > 구단별 등록 현황'에서 하루치 당일 등록/말소를 읽는다.

    페이지는 ASP.NET 포스트백(btnCalendarSelect)으로 날짜를 바꾸므로,
    첫 GET으로 뷰스테이트를 받고 이후 POST 응답의 뷰스테이트를 이어 쓴다.
    (날짜 선택 최소값이 2010-03-06 이라 2010년 이후 시즌만 조회 가능)
    """

    URL = KBO_BASE + "/Player/Register.aspx"
    PRE = "ctl00$ctl00$ctl00$cphContents$cphContents$cphContents$"

    def __init__(self, polite: Polite, team: str = "OB"):
        self.polite = polite
        self.team = team
        self.sess = CookieSession(polite)
        self.view = None

    def _get_page(self) -> str:
        return self.sess.get(self.URL)

    def _post_page(self, fields: dict) -> str:
        return self.sess.post(self.URL, fields, referer=self.URL)

    def _load_view(self, page: str):
        vs = re.search(r'<input[^>]*name="__VIEWSTATE"[^>]*value="([^"]*)"', page)
        if not vs:
            raise SourceError("KBO 등록 현황 페이지 뷰스테이트를 찾지 못했어요")
        self.view = {
            "__EVENTTARGET": self.PRE + "btnCalendarSelect",
            "__EVENTARGUMENT": "",
            "__VIEWSTATE": html.unescape(vs.group(1)),
            "__VIEWSTATEGENERATOR": html.unescape((re.search(r'name="__VIEWSTATEGENERATOR"[^>]*value="([^"]*)"', page) or [None, ""])[1]),
            "__EVENTVALIDATION": html.unescape((re.search(r'name="__EVENTVALIDATION"[^>]*value="([^"]*)"', page) or [None, ""])[1]),
            self.PRE + "hfSearchTeam": self.team,
            self.PRE + "hfSearchDate": "",
        }

    def fetch_day(self, iso_date: str):
        """iso_date('YYYY-MM-DD') 하루의 [{date,type('in'/'out'),player,playerId}] 반환."""
        if self.view is None:
            self._load_view(self._get_page())
        fields = dict(self.view)
        fields[self.PRE + "hfSearchDate"] = iso_date.replace("-", "")
        fields[self.PRE + "hfSearchTeam"] = self.team
        page = self._post_page(fields)
        if "__VIEWSTATE" in page:
            try:
                self._load_view(page)
            except SourceError:
                pass
        tables = re.findall(r'<table class="tNData"[^>]*>(.*?)</table>', page, re.S)
        if len(tables) < 2:
            return []
        out = []
        for idx, typ in ((len(tables) - 2, "in"), (len(tables) - 1, "out")):
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tables[idx], re.S):
                cells = [clean_text(c) for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, re.S)]
                if len(cells) < 2 or cells[1] in ("선수명", ""):
                    continue
                if "없습니다" in " ".join(cells):
                    continue
                pid_m = re.search(r"playerId=(\d+)", tr)
                out.append({"date": iso_date, "type": typ, "player": cells[1],
                            "playerId": pid_m.group(1) if pid_m else ""})
        return out


def merge_entries_doc(doc: dict, new_events: list, season: int, checked_dates=None, today: str | None = None):
    """entries-{연도}.json 문서에 새 이벤트를 합치고 byDate/byPlayer/counts/range 를 다시 계산한다."""
    ev = list(doc.get("events") or [])
    seen = {(e["date"], e["type"], e["player"]) for e in ev}
    added = 0
    for e in new_events:
        key = (e["date"], e["type"], e["player"])
        if key in seen or not e.get("player"):
            continue
        seen.add(key)
        ev.append({"date": e["date"], "type": e["type"], "player": e["player"], "playerId": e.get("playerId", "")})
        added += 1
    ev.sort(key=lambda e: (e["date"], 0 if e["type"] == "in" else 1, e["player"]))
    by_date, by_player = {}, {}
    for e in ev:
        by_date.setdefault(e["date"], []).append({"type": e["type"], "player": e["player"], "playerId": e.get("playerId", "")})
        by_player.setdefault(e["player"], []).append({"date": e["date"], "type": e["type"]})
    out = dict(doc)
    out.setdefault("season", season)
    out.setdefault("team", "두산 베어스")
    out.setdefault("source", {"label": "KBO 공식 기록실 — 선수 등록 현황 (일자별 등·말소 현황)",
                              "url": KBO_BASE + "/Player/Register.aspx"})
    out["events"] = ev
    out["byDate"] = by_date
    out["byPlayer"] = by_player
    out["counts"] = {"events": len(ev), "in": sum(1 for e in ev if e["type"] == "in"),
                     "out": sum(1 for e in ev if e["type"] == "out"), "dates": len(by_date),
                     "players": len(by_player)}
    rng = dict(out.get("range") or {})
    dates = sorted(by_date)
    if dates:
        rng["from"] = min(rng.get("from") or dates[0], dates[0])
        rng["to"] = max(rng.get("to") or dates[-1], dates[-1])
    rng["datesWithEvents"] = len(by_date)
    if checked_dates:
        rng["daysChecked"] = int(rng.get("daysChecked") or 0) + int(checked_dates)
    if today:
        rng["lastChecked"] = today
    out["range"] = rng
    if today:
        out["updated"] = today
    return out, added


# ---------------------------------------------------------------------------
# YouTube 공개 검색 · oEmbed 검증
# ---------------------------------------------------------------------------
def yt_search(polite: Polite, query: str, maxn: int = 12):
    url = "https://www.youtube.com/results?search_query=" + urllib.parse.quote(query) + "&hl=ko&gl=KR"
    html_txt = polite.get_text(url, timeout=25)
    m = re.search(r"var ytInitialData = (\{.*?\});</script>", html_txt)
    if not m:
        raise SourceError("YouTube 검색 페이지에서 ytInitialData 를 찾지 못했어요(차단 가능)")
    data = json.loads(m.group(1))
    out, seen = [], set()

    def walk(o):
        if isinstance(o, dict):
            if "videoRenderer" in o:
                v = o["videoRenderer"]
                vid = v.get("videoId")
                if vid and vid not in seen:
                    seen.add(vid)
                    title = "".join(r.get("text", "") for r in (v.get("title") or {}).get("runs") or [])
                    ch = ""
                    try:
                        ch = v["ownerText"]["runs"][0]["text"]
                    except Exception:  # noqa: BLE001
                        pass
                    out.append({"id": vid, "title": title, "ch": ch,
                                "pub": (v.get("publishedTimeText") or {}).get("simpleText", "")})
            for val in o.values():
                walk(val)
        elif isinstance(o, list):
            for x in o:
                walk(x)

    walk(data)
    return out[:maxn]


def yt_oembed(polite: Polite, video_id: str):
    url = ("https://www.youtube.com/oembed?format=json&url="
           + urllib.parse.quote("https://www.youtube.com/watch?v=" + video_id, safe=""))
    try:
        txt = polite.get_text(url, timeout=20)
        d = json.loads(txt)
        return {"title": d.get("title") or "", "author": d.get("author_name") or "",
                "thumbnail": d.get("thumbnail_url") or ""}
    except Exception:  # noqa: BLE001
        return None


def _title_has_date(title: str, month: int, day: int) -> bool:
    m, d = int(month), int(day)
    pats = [
        r"%d월\s*0?%d일" % (m, d),
        r"(?<!\d)0?%d\.\s*0?%d(?!\d)" % (m, d),
        r"(?<!\d)0?%d/\s*0?%d(?!\d)" % (m, d),
    ]
    return any(re.search(p, title) for p in pats)


def pick_highlight_video(polite: Polite, m: int, d: int, opp: str, opp_full: str, result: str,
                         year: int, log=print):
    """경기 하이라이트 검색: 승리=BEARS TV H/L, 패배·무=KBO 공식 하이라이트. oEmbed 로 제목·채널 검증."""
    queries = [
        "%d %d월 %d일 두산 %s 하이라이트" % (year, m, d, opp),
        "%d년 %d월 %d일 %s vs 두산 정규시즌 H/L 베어스티비" % (year, m, d, opp),
        "KBO %d.%d 두산베어스 %s 야구 하이라이트 %d" % (m, d, opp_full, year),
    ]
    for q in queries:
        try:
            results = yt_search(polite, q, maxn=14)
        except (SourceError, BudgetExceeded):
            raise
        except Exception as e:  # noqa: BLE001
            log("    YouTube 검색 실패: %s" % e)
            continue
        for r in results:
            ch = (r.get("ch") or "").strip()
            title = r.get("title") or ""
            if not _title_has_date(title, m, d):
                continue
            if result == "승":
                if ch != "BEARS TV" or "H/L" not in title or "두산" not in title:
                    continue
                role = "공식 하이라이트"
            else:
                if ch != "KBO" or not ("하이라이트" in title or "HIGHLIGHT" in title.upper()):
                    continue
                if "두산" not in title:
                    continue
                role = "공식 하이라이트"
            oe = yt_oembed(polite, r["id"])
            if not oe or oe["author"].strip() != ch:
                continue
            return {"id": r["id"], "title": oe["title"] or title, "channel": ch, "role": role}
    return None


def pick_fancam_video(polite: Polite, m: int, d: int, opp: str, year: int, log=print):
    """승리 경기 잠실직캠(또는 원정직캠) 검색 → BEARS TV oEmbed 검증."""
    queries = [
        "두산 베어스 잠실직캠 %02d.%02d" % (m, d),
        "두산 베어스 직캠 %d월 %d일 %d" % (m, d, year),
    ]
    for q in queries:
        try:
            results = yt_search(polite, q, maxn=14)
        except (SourceError, BudgetExceeded):
            raise
        except Exception as e:  # noqa: BLE001
            log("    YouTube 직캠 검색 실패: %s" % e)
            continue
        for r in results:
            ch = (r.get("ch") or "").strip()
            title = r.get("title") or ""
            if ch != "BEARS TV":
                continue
            if "H/L" in title or not _title_has_date(title, m, d):
                continue
            if not any(k in title for k in ("직캠", "덕아웃캠", "주형캠", "영현캠", "승민캠", "꼬꼬캠", "재훈캠")):
                continue
            oe = yt_oembed(polite, r["id"])
            if not oe or oe["author"].strip() != "BEARS TV":
                continue
            role = "잠실직캠" if "잠실직캠" in title else ("원정직캠" if "원정직캠" in title else "직캠")
            return {"id": r["id"], "title": oe["title"] or title, "channel": "BEARS TV", "role": role}
    return None


# ---------------------------------------------------------------------------
# 공개 RSS
# ---------------------------------------------------------------------------
def parse_pubdate(s: str):
    try:
        d = email.utils.parsedate_to_datetime((s or "").strip())
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
        return d.astimezone(KST)
    except Exception:  # noqa: BLE001
        return None


def rss_items(polite: Polite, url: str):
    """RSS 2.0/Atom(YouTube) 을 dict 리스트로. 항목: title, link, pub(kst dt), description, source, id."""
    xml = polite.get_text(url, timeout=25)
    out = []
    for m in re.finditer(r"<item>(.*?)</item>", xml, re.S):
        it = m.group(1)

        def tag(name):
            mm = re.search(r"<%s[^>]*>(.*?)</%s>" % (name, name), it, re.S)
            if not mm:
                return ""
            v = mm.group(1).strip()
            if v.startswith("<![CDATA[") and v.endswith("]]>"):
                v = v[9:-3]
            return html.unescape(v).strip()

        title = tag("title")
        link = tag("link")
        desc = tag("description")
        src_m = re.search(r'<source[^>]*url="([^"]*)"[^>]*>(.*?)</source>', it)
        source = html.unescape(src_m.group(2)).strip() if src_m else ""
        if not source:
            sm = re.search(r"<source[^>]*>(.*?)</source>", it, re.S)
            source = clean_text(sm.group(1)) if sm else ""
        pub = parse_pubdate(tag("pubDate"))
        guid = tag("guid")
        out.append({"title": title, "link": link, "description": desc, "source": source,
                    "pub": pub, "guid": guid})
    return out


def youtube_rss_items(polite: Polite, url: str = BEARS_TV_RSS):
    """YouTube 채널 RSS → [{id, title, published(dt KST), description, author, is_shorts}]"""
    xml = polite.get_text(url, timeout=25)
    out = []
    for m in re.finditer(r"<entry>(.*?)</entry>", xml, re.S):
        e = m.group(1)

        def g(pat, flags=re.S):
            mm = re.search(pat, e, flags)
            return mm.group(1) if mm else ""

        vid = g(r"<yt:videoId>(.*?)</yt:videoId>")
        if not vid:
            continue
        title = html.unescape(g(r"<title>(.*?)</title>")).strip()
        pub = parse_pubdate(g(r"<published>(.*?)</published>"))
        desc = html.unescape(g(r"<media:description>(.*?)</media:description>").replace("<![CDATA[", "").replace("]]>", ""))
        author = html.unescape(g(r"<author>\s*<name>(.*?)</name>")).strip()
        link = g(r'<link rel="alternate" href="([^"]+)"')
        out.append({"id": vid, "title": title, "published": pub, "description": desc,
                    "author": author, "is_shorts": "/shorts/" in link})
    return out


def daum_bears_vod(polite: Polite):
    """Daum BEARS TV 채널 최근 VOD 목록 → 제목 정규화 키→{clipId,dateTime,duration,title}."""
    try:
        raw = polite.request(DAUM_BEARS_VOD, headers={"Referer": "https://v.daum.net/channel/553041/vod",
                                                      "Accept": "application/json"}, timeout=25)[1]
        d = json.loads(raw.decode("utf-8", "ignore"))
        c = d["frames"][0]["contents"]["channelClipLinkRecent"]
        out = {}
        for it in c.get("list") or []:
            cl = it.get("clip") or {}
            title = cl.get("title") or ""
            if not title:
                continue
            out[_norm_title_key(title)] = {
                "clipId": it.get("clipId") or cl.get("id") or "",
                "dateTime": cl.get("createTime") or "",
                "duration": cl.get("duration"),
                "title": title,
            }
        return out
    except Exception:  # noqa: BLE001
        return {}


def _norm_title_key(s: str) -> str:
    s = unicodedata_nfc(s or "")
    return re.sub(r"[\s\u200b\u200d\ufe0f]+", "", s).lower()


def unicodedata_nfc(s: str) -> str:
    import unicodedata
    return unicodedata.normalize("NFC", s or "")


# ---------------------------------------------------------------------------
# 뉴스 분류 · 같은 사건 중복 걸러내기
# ---------------------------------------------------------------------------
_NEWS_RULES = [
    ("injury", ("부상", "엔트리", "말소", "등록", "수술", "재활", "시즌아웃", "시즌 아웃", "이탈", "복귀", "휴식")),
    ("contract", ("FA", "계약", "영입", "이적", "트레이드", "재계약", "외인", "외국인", "방출", "보상선수",
                  "옵트아웃", "포스팅", "연봉", "사인", "잔류", "협상")),
    ("record", ("골든글러브", "수상", "MVP", "신인왕", "타이틀", "기록", "올스타", "홈런왕", "다승",
                "탈삼진왕", "페어플레이", "역대")),
    ("manager", ("감독", "코치", "코칭스태프", "수석")) ,
    ("event", ("캠프", "스프링캠프", "마무리", "팬 페스티벌", "팬페스티벌", "행사", "시구", "이벤트", "연습경기",
               "시범경기", "베어스데이", "곰들의 모임", "팬미팅", "팬 사인회", "봉사")),
    ("official", ("구단", "공식", "오피셜", "발표", "KBO", "대표팀", "국가대표", "WBC", "APBC", "일정",
                  "리그", "승진", "취임")),
]

_NEWS_BLOCKLIST = ("두산에너빌리티", "두산건설", "두산밥캣", "두산로보틱스", "두산퓨얼셀", "두산중공업",
                   "두산매거진", "두산골프", "두산베어스골프")

# '베어스'만 들어 있는 제목이 다른 종목(미식축구 등) 기사로 새지 않도록 거르는 야구 문맥 단어
_BASEBALL_HINTS = ("야구", "프로야구", "KBO", "FA", "포수", "투수", "타자", "외야수", "내야수", "홈런", "타선",
                   "마운드", "잠실", "구단", "감독", "선수", "시즌", "계약", "영입", "트레이드", "타율", "이닝")

# 후보 정렬 우선순위용 — 공식 발표·계약·트레이드·연합뉴스 기사를 반응·후속 기사보다 먼저 받기 위한 단어
_NEWS_OFFICIAL_KEYS = ("오피셜", "공식발표", "공식 발표", "공식", "영입", "계약", "트레이드", "사인 앤", "사인앤",
                       "재계약", "방출", "이적", "승진", "선임", "취임", "발표")
_NEWS_REACTION_KEYS = ("작별", "손편지", "자필", "응원", "근황", "화제", "반응", "감동", "축하", "생일",
                       "결혼", "열애", "SNS", "인사말")
# 같은 인물을 다룬 반응·후속 기사끼리 묶을 때 쓰는 토큰(story_signature 결과와 같은 모양).
# '인사' 같은 흔한 낱말은 뺀다 — "박동원의 다짐"처럼 '인사 드렸으면'이 들어간 인터뷰까지 작별 기사로 묶이지 않도록.
_REACTION_TOKENS = {"작별", "손편지", "자필", "자필편지"}
# 영입·계약·트레이드 기사인지 가리는 제목 단어(같은 인물 이름 + 이 단어가 양쪽에 있으면 같은 계약 사건으로 본다)
_SIGNING_HINTS = ("영입", "트레이드", "사인", "이적", "재계약", "방출", "FA 계약", "계약")
# '인물 이름'으로 세지 않는 일반 토큰
_GENERIC_STORY_TOKENS = {"앤드", "사인", "트레이드", "영입", "이적", "오피셜", "공식발표", "최대", "전격", "두산행",
                         "잠실", "포수", "외야수", "투수", "타자", "시즌", "선수", "감독", "코치"}


def _has_signing_hint(title: str) -> bool:
    t = title or ""
    return any(k in t for k in _SIGNING_HINTS)


def classify_news(title: str) -> str:
    t = title or ""
    for cat, keys in _NEWS_RULES:
        if any(k in t for k in keys):
            return cat
    return "player"


def is_doosan_baseball_title(title: str) -> bool:
    t = title or ""
    if any(k in t for k in _NEWS_BLOCKLIST):
        return False
    return ("두산" in t) or ("베어스" in t)


def is_doosan_news_title(title: str) -> bool:
    """두산 베어스 야구 기사 제목인지. '두산' 없이 '베어스'만 있으면 야구 문맥 단어까지 있어야 통과."""
    t = title or ""
    if not is_doosan_baseball_title(t):
        return False
    if "두산" in t:
        return True
    return any(k in t for k in _BASEBALL_HINTS)


def _title_without_brackets(title: str) -> str:
    t = re.sub(r"\[[^\]]*\]|【[^】]*】|「[^」]*」", " ", title or "")
    return re.sub(r"\s+", " ", t).strip()


def news_priority(title: str, outlet: str = "") -> int:
    """뉴스 후보 정렬 우선순위(작을수록 먼저).

    0 = 연합뉴스의 공식 발표·계약·트레이드 기사(대표 보도)
    1 = 그 밖의 공식 발표·계약·트레이드 기사, 연합뉴스
    2 = 일반 기사
    3 = 작별 인사·손편지·응원·근황 같은 반응·후속 기사
    대괄호 머리말([오피셜], [공식발표] 등)은 떼고 본다.
    """
    t = _title_without_brackets(title)
    if any(k in t for k in _NEWS_REACTION_KEYS):
        return 3
    official = any(k in t for k in _NEWS_OFFICIAL_KEYS)
    wire = "연합뉴스" in (outlet or "")
    if official and wire:
        return 0
    if official or wire:
        return 1
    return 2


_SUF = ["입니다", "이에요", "예요", "이다", "이었다", "이며", "이고", "이지만", "이라는", "이란",
        "에서는", "에서도", "으로는", "으로도", "까지는", "부터는", "하고는", "보다는", "에게",
        "에서", "으로", "까지", "부터", "처럼", "보다", "하고", "이며", "이고",
        "은", "는", "이", "가", "을", "를", "에", "의", "도", "과", "와", "로", "만", "랑", "며", "고"]
_STOP_WORDS = {
    "두산", "베어스", "프로야구", "야구", "리그", "선수", "구단", "경기", "시즌", "계약", "인터뷰", "오피셜",
    "공식", "발표", "뉴스", "사진", "영상", "기자", "단독", "종합", "속보", "포토", "결과", "승리", "패배",
    "이유", "진심", "현장", "전문", "대박", "충격", "선언", "소식", "진짜", "오늘", "내년", "올해", "지난",
    "이번", "모두", "다시", "정말", "너무", "위해", "통해", "관련", "대한", "것으로", "것은", "하며", "하고",
    "한다", "있다", "없다", "이다", "된다", "는데", "지만", "면서", "부터", "까지", "에서", "으로", "로는",
    "에는", "에도", "이란", "라는", "아닌", "같은", "다른", "모든", "어떤", "그런", "이런", "저런", "하나",
    "때문", "경우", "정도", "이상", "이하", "초반", "후반", "마지막", "최고", "최초", "역대", "역시", "또는",
    "등", "것", "수", "때", "줄", "등의", "등은", "무슨", "어느", "여전히", "마침내", "드디어", "결국",
}


def _stem_word(w: str) -> str:
    w = w.strip('.,!?"\'\u201c\u201d\u2018\u2019()[]{}<>\u00b7\u2026~')
    changed = True
    while changed:
        changed = False
        for suf in _SUF:
            if len(w) > len(suf) + 1 and w.endswith(suf):
                w = w[:-len(suf)]
                changed = True
                break
    return w


def story_signature(title: str):
    """제목에서 조사·흔한 단어를 걷어낸 핵심 토큰(인물·숫자·고유어) 집합."""
    t = unicodedata_nfc(title or "")
    # '사인&트레이드' / '사인 앤 트레이드' / '사인앤드트레이드' 같은 표기 차이를 같은 토큰으로 맞춘다.
    t = re.sub(r"사인\s*앤?\s*드?\s*트레이드", "사인 앤드 트레이드", t.replace("&", " "))
    t = re.sub(r"[\[\](){}<>\u201c\u201d\"\'\u2018\u2019\u00b7\u2026,.!?~\u2014\u2013\-:;|/\u2192\u2191\u2193]+", " ", t)
    out = set()
    for w in t.split():
        st = _stem_word(w)
        st = re.sub(r"(억|만|천)원$", r"\1", st)  # 금액 표기 통일: 50억원 → 50억
        if len(st) < 2 or st in _STOP_WORDS:
            continue
        if re.fullmatch(r"[A-Za-z]+", w) or re.fullmatch(r"\d+", w):
            continue
        out.add(st)
    return out


def same_story(a: str, b: str) -> bool:
    """두 기사 제목이 같은 사건을 다루는지 판단한다.

    예전에는 핵심 토큰이 하나만 겹쳐도(또는 토큰이 다른 제목 안에 부분 문자열로 들어 있어도)
    같은 사건으로 묶어, '박동원'만 공통인 반응 기사("작별 인사")가 공식 계약 기사
    ("FA 박동원 4년 최대 50억원 계약")를 밀어내는 일이 있었다.
    이제는 인물·금액·연차·사건 단어가 충분히 겹칠 때만 같은 사건으로 본다.
    """
    sa, sb = story_signature(a), story_signature(b)
    if not sa or not sb:
        return False
    inter = sa & sb
    if not inter:
        return False
    # 숫자(4년·50억)나 일반어(최대·포수)만 겹치면 같은 사건으로 보지 않는다.
    # 예: "정수빈과 4년 최대 44억원 계약"이 "박동원과 4년 최대 50억원 계약"에 묶이지 않도록.
    strong = [w for w in inter if w not in _GENERIC_STORY_TOKENS and not re.match(r"^\d", w)]
    if not strong:
        return False
    small = min(len(sa), len(sb))
    if len(inter) >= 3 and len(inter) / small >= 0.34:
        return True
    if len(inter) >= 2 and len(inter) / small >= 0.5:
        return True
    # 작별 인사·손편지 같은 반응·후속 기사끼리 같은 인물을 다루면 한 소재로 묶는다.
    if (sa & _REACTION_TOKENS) and (sb & _REACTION_TOKENS) and (inter - _REACTION_TOKENS):
        return True
    # 같은 인물 이름 + 양쪽 다 영입·계약·트레이드 기사면(제목이 짧아 공통 토큰이 적어도) 같은 계약 사건으로 본다.
    # 예: "프로야구 FA 배정대, kt 떠나 사인 앤드 트레이드로 두산행" ↔ "두산, KT에 김기연·천현재 내주고 외야수 배정대 영입"
    if not ((sa & _REACTION_TOKENS) or (sb & _REACTION_TOKENS)):
        names = [w for w in strong if w not in _REACTION_TOKENS]
        if names and _has_signing_hint(a) and _has_signing_hint(b):
            return True
    return False


# ---------------------------------------------------------------------------
# 공식 발표 → 🏛️ 이벤트(events-{연도}.json) 자동 동기화
# ---------------------------------------------------------------------------
# step_news 가 새로 받은 기사 가운데 "구단·KBO 공식 발표로 확정된" FA 계약·트레이드·
# 상무·대표팀 소식만 골라 data/events-{연도}.json 의 events 에 자동으로 추가한다.
# 협상·검토·전망·설 같은 미확정 기사나 인터뷰·반응 기사는 이벤트로 넣지 않는다.
EVENT_FA_KEYS = ("FA", "계약", "영입", "재계약")
EVENT_FA_CONFIRM = ("계약", "영입", "체결", "확정", "두산행")
EVENT_TRADE_KEYS = ("트레이드", "사인 앤드 트레이드", "사인&트레이드")
# 트레이드 확정 표현 — "트레이드로 두산행", "…보내고 …품었다"처럼 실제 이동이 확인된 제목만.
EVENT_TRADE_CONFIRM = ("영입", "체결", "확정", "두산행", "합의", "성사", "승계", "단행",
                       "트레이드로", "품었다", "보냈다", "받았다", "이적")
EVENT_SANGMU_KEYS = ("상무",)
EVENT_SANGMU_ACTIONS = ("합격", "입대", "전역", "제대")
EVENT_NATIONAL_KEYS = ("대표팀", "WBC", "아시안게임", "APBC", "프리미어12")
EVENT_NATIONAL_ACTIONS = ("명단", "발표", "발탁", "소집", "합류", "불참", "교체")
# 하나라도 제목에 있으면 이벤트로 넣지 않는 미확정·부정 표현
EVENT_UNCERTAIN_KEYS = ("미계약", "협상", "검토", "관심", "유력", "추진", "결렬", "불발", "철수",
                        "전망", "예상", "논의", "가능성", "물망", "접촉", "타진", "고심", "저울질",
                        "루머", "제안", "요청", "의사")
# 인터뷰·반응·후속 기사 — 제목에 계약·영입이 섞여 있어도 공식 발표가 아니다.
EVENT_REACTION_KEYS = ("작별", "손편지", "자필", "응원", "근황", "화제", "반응", "감동", "축하", "생일",
                       "결혼", "열애", "인터뷰", "고백", "심경", "소감", "다짐", "각오", "일문일답", "인사")
# '설'은 '이적설·트레이드설'처럼 낱말 끝에 붙을 때만 미확정 표현으로 본다(설재민 같은 이름은 통과).
_EVENT_SEOL_RE = re.compile(r"[가-힣A-Za-z0-9]설(?:이|은|을|도|에|과|와|로|만|의)?(?:\s|[^가-힣]|$)")
_EVENT_TITLE_TAG_RE = re.compile(r"^\s*(?:\[[^\]]{1,16}\]|【[^】]{1,16}】)\s*")
_EVENT_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# 보도 날짜가 하루 정도 어긋날 수 있어 선수+분류 중복 판정은 앞뒤 1일까지 같은 사건으로 본다.
EVENT_DEDUPE_DATE_WINDOW_DAYS = 1


def _event_has_uncertain(title: str) -> bool:
    t = title or ""
    if any(k in t for k in EVENT_UNCERTAIN_KEYS):
        return True
    return bool(_EVENT_SEOL_RE.search(t))


def clean_event_title(title: str) -> str:
    """뉴스 제목에서 [오피셜]·[공식발표] 같은 머리말 대괄호를 떼고 공백을 정리한다."""
    t = re.sub(r"\s+", " ", unicodedata_nfc(title or "")).strip()
    while True:
        m = _EVENT_TITLE_TAG_RE.match(t)
        if not m:
            break
        t = t[m.end():].strip()
    return t


def classify_event_milestone(title: str):
    """공식 발표로 확정된 마일스톤인지 판별한다.

    반환: {"cat": "fa"|"sangmu"|"national", "kind": "fa"|"trade"|"sangmu"|"national"} 또는 None.
    events-2026.json 의 categories 에는 트레이드 칸이 따로 없어 FA(fa)로 매핑한다.
    """
    t = re.sub(r"\s+", " ", _title_without_brackets(unicodedata_nfc(title or ""))).strip()
    if not t:
        return None
    if any(k in t for k in EVENT_REACTION_KEYS):
        return None
    if _event_has_uncertain(t):
        return None
    if any(k in t for k in EVENT_TRADE_KEYS) and any(k in t for k in EVENT_TRADE_CONFIRM):
        return {"cat": "fa", "kind": "trade"}
    if any(k in t for k in EVENT_FA_KEYS) and any(k in t for k in EVENT_FA_CONFIRM):
        return {"cat": "fa", "kind": "fa"}
    if any(k in t for k in EVENT_SANGMU_KEYS) and any(k in t for k in EVENT_SANGMU_ACTIONS):
        return {"cat": "sangmu", "kind": "sangmu"}
    if any(k in t for k in EVENT_NATIONAL_KEYS) and any(k in t for k in EVENT_NATIONAL_ACTIONS):
        return {"cat": "national", "kind": "national"}
    return None


def load_known_player_names(root: str):
    """이벤트 중복 판정에 쓸 선수 이름 사전 — 저장소 안 데이터만 읽는다(외부 요청 0)."""
    names = set()

    def add(s):
        if isinstance(s, str):
            s = unicodedata_nfc(s).strip()
            if 2 <= len(s) <= 6 and not s.isdigit():
                names.add(s)

    try:
        roster = read_json(os.path.join(root, "data", "doosan-roster-2026.json"))
        for row in (roster.get("pitchers") or []) + (roster.get("batters") or []):
            if row:
                add(row[0])
    except Exception:  # noqa: BLE001
        pass
    try:
        players = read_json(os.path.join(root, "data", "players-2026.json")).get("players") or []
        for p in players:
            if isinstance(p, dict):
                add(p.get("name"))
    except Exception:  # noqa: BLE001
        pass
    try:
        bvp = read_json(os.path.join(root, "data", "bvp-2026.json"))

        def walk(x):
            if isinstance(x, dict):
                for k, v in x.items():
                    if k in ("name", "player", "pitcher", "batter") and isinstance(v, str):
                        add(v)
                    elif isinstance(v, (dict, list)):
                        walk(v)
            elif isinstance(x, list):
                for y in x:
                    walk(y)

        walk(bvp)
    except Exception:  # noqa: BLE001
        pass
    return names


def _event_norm_title(title: str) -> str:
    t = unicodedata_nfc(title or "")
    t = re.sub(r"\[[^\]]*\]|【[^】]*】|「[^」]*」", " ", t)
    return re.sub(r"[^0-9A-Za-z가-힣]+", "", t).lower()


def _event_player_names(title: str, known_names) -> set:
    if not known_names:
        return set()
    t = unicodedata_nfc(title or "")
    return {nm for nm in known_names if nm and nm in t}


def _days_between(a: str, b: str):
    try:
        return abs((dt.date.fromisoformat(a[:10]) - dt.date.fromisoformat(b[:10])).days)
    except Exception:  # noqa: BLE001
        return None


def event_dedupe_keys(event: dict, known_names=None) -> set:
    """이벤트 하나의 중복 방지 키 — URL · 정규화 제목 · (날짜, 분류, 선수)."""
    keys = set()
    url = (event.get("source") or "").strip()
    if url:
        keys.add(("url", url))
    nt = _event_norm_title(event.get("title") or "")
    if nt:
        keys.add(("title", nt))
    iso = (event.get("iso") or "")[:10]
    cat = event.get("cat") or ""
    for nm in _event_player_names(event.get("title") or "", known_names):
        keys.add(("player", iso, cat, nm))
    return keys


def is_duplicate_event(candidate: dict, events: list, known_names=None) -> bool:
    """이미 같은 마일스톤이 events 에 들어 있는지 판단한다.

    기준: ① 같은 URL ② 정규화 제목 일치 ③ 가까운 날짜(±1일)의 같은 분류 + 같은 사건 제목
    ④ 가까운 날짜(±1일)·같은 분류·같은 선수.
    """
    c_url = (candidate.get("source") or "").strip()
    c_title = candidate.get("title") or ""
    c_nt = _event_norm_title(c_title)
    c_iso = (candidate.get("iso") or "")[:10]
    c_cat = candidate.get("cat") or ""
    c_names = _event_player_names(c_title, known_names)
    for ev in events or []:
        if c_url and (ev.get("source") or "").strip() == c_url:
            return True
        if c_nt and _event_norm_title(ev.get("title") or "") == c_nt:
            return True
        days = _days_between(c_iso, ev.get("iso") or "")
        if days is not None and days <= EVENT_DEDUPE_DATE_WINDOW_DAYS and (ev.get("cat") or "") == c_cat:
            if c_names and (_event_player_names(ev.get("title") or "", known_names) & c_names):
                return True
            if same_story(c_title, ev.get("title") or ""):
                return True
    return False


def event_milestone_from_news(item: dict):
    """뉴스 항목 하나 → events-YYYY.json 이벤트 dict (확정 마일스톤이 아니면 None)."""
    title = clean_event_title(item.get("title") or "")
    cls = classify_event_milestone(title)
    if not cls:
        return None
    iso = (item.get("date") or "")[:10]
    if not _EVENT_DATE_RE.match(iso):
        return None
    url = (item.get("url") or "").strip()
    if not url:
        return None
    summary = (item.get("summary") or "").strip()
    outlet = (item.get("outlet") or "").strip()
    if (not summary) or ("한 줄 요약 미정리" in summary) or ("자동 수집 기사" in summary):
        summary = "%s 보도로 확인된 공식 발표." % (outlet or "언론")
    return {
        "iso": iso,
        "cat": cls["cat"],
        "title": title,
        "desc": summary,
        "source": url,
        "sourceLabel": ((outlet + " ") if outlet else "") + iso,
    }


def write_events_json(path: str, doc: dict) -> None:
    """events-YYYY.json 을 기존 형식(한 줄에 이벤트 하나 · 들여쓰기 1칸)으로 저장한다."""
    def dumps(o):
        return json.dumps(o, ensure_ascii=False)

    keys = [k for k in ("year", "updated", "note", "categories", "events") if k in doc]
    keys += [k for k in doc.keys() if k not in keys]
    lines = ["{"]
    for i, k in enumerate(keys):
        comma = "," if i < len(keys) - 1 else ""
        v = doc[k]
        if k in ("categories", "events") and isinstance(v, list):
            lines.append(' "%s": [' % k)
            for j, item in enumerate(v):
                lines.append("  " + dumps(item) + ("," if j < len(v) - 1 else ""))
            lines.append(" ]" + comma)
        else:
            lines.append(' "%s": %s%s' % (k, dumps(v), comma))
    lines.append("}")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    os.replace(tmp, path)

