#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""베어스 로그 — 매일 오전 9시(KST) 무료 증분 자동 업데이트.

GitHub Actions(.github/workflows/daily_update.yml)에서 하루 1회 실행한다.
피클·제미나이 호출 0회, 유료 API 0회. 외부 요청은 전부 1.15초+랜덤 순차 간격.

하는 일(바뀐 것만 증분 수집)
  1) 새 두산 뉴스/인터뷰  → data/news-{연도}.json 맨 위에 추가(중복 URL·같은 사건 제외)
     · 새 기사 중 공식 발표로 확정된 FA 계약·트레이드·상무·대표팀 소식은
       data/events-{연도}.json (🏛️ 이벤트)에도 자동 추가(중복 URL·제목·선수+분류 제외)
       (+ 2026년이면 data/games.json·assets/data.js events2026 동기화)
  2) 새 BEARS TV 영상     → YouTube 공식 채널 RSS(+Daum VOD 보조)
        · 하이라이트(H/L)는 경기 하이라이트로, 잠실직캠 등은 그 경기 직캠으로 연결
        · 그 외 콘텐츠는 업로드 날짜 + 확정 라벨 규칙 + 설명란 챕터 파싱 →
          research/bears_tv_content_{연도}.json (+ 2026년이면 data/games.json·assets/data.js content2026)
  3) 새 1군 엔트리 등록·말소 → KBO 공식 '선수 등록 현황' 최근 7일 → data/entries-{시즌연도}.json
  4) 시즌 중(3~10월) 새로 끝난 두산 경기 → KBO 공식 박스스코어·라인스코어 + 자동 태그 + 데이터 요약 →
     data/games.json·assets/data.js (2026 시즌 인라인 데이터)

바뀐 항목이 없으면 아무 파일도 쓰지 않고 exit 0 (불필요한 커밋 0).
외부 요청 실패·차단 시 그 단계만 건너뛰고 나머지는 정상 완료한다.

테스트:  python3 scripts/daily_update.py --dry-run          # 쓰기 없이 최대 3요청만
        python3 scripts/daily_update.py --dry-run --max-requests 8 --skip games
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import bears_common as BC  # noqa: E402
import bears_content as CT  # noqa: E402

TV_NOTE = ("BEARS TV {y}년 업로드 영상 중 공식 경기 하이라이트·잠실직캠을 제외한 비하인드/예능/캠프/시구/인터뷰 등. "
           "공개일시는 YouTube 공식 채널 RSS(+다음 BEARS TV 채널 VOD 목록 보조)에서 확인. "
           "캘린더 배치는 업로드 날짜에 하며, 표기 라벨은 제목 규칙(두런두런 EP.00 · [대괄호] · [베어스티브] 제외/| 뒤 문구)으로 추출.")
LABEL_RULE = "1) 두런두런→두런두런 EP.00 2) [대괄호] 단어([베어스티비] 제외) 3) [베어스티비]는 | 뒤 문구(없으면 제거) 4) 그 외 제목 자체"

NEWS_NOTE = ("{y}년 구단 소식·인터뷰 영구 누적 파일. 최신 날짜가 맨 위(최신순). "
             "daily_update.py 가 공개 RSS(연합뉴스 스포츠·Google 뉴스)에서 새 두산 기사를 자동 추가합니다.")
SUMMARY_PENDING = "자동 수집 기사 · 한 줄 요약 미정리(원문에서 확인하세요)"


def log(msg):
    print(msg, flush=True)


# ---------------------------------------------------------------------------
# 1) 뉴스
# ---------------------------------------------------------------------------
def _strip_yonhap_prefix(desc: str) -> str:
    s = re.sub(r"\s+", " ", desc or "").strip()
    s = re.sub(r"^\([^)]*\)\s*[^=]{0,20}=\s*", "", s)
    return s[:160]


def step_news(root, polite, year, today, days, dry, max_new, log=log):
    path = os.path.join(root, "data", "news-%d.json" % year)
    if os.path.exists(path):
        doc = BC.read_json(path)
    else:
        doc = {"year": year, "updated": today.isoformat(), "count": 0,
               "note": NEWS_NOTE.format(y=year), "categories": BC.NEWS_CATEGORIES, "news": []}
    news = list(doc.get("news") or [])
    existing_urls = {n.get("url") for n in news}
    recent_titles = [n.get("title", "") for n in news if (n.get("date") or "") >= "%04d-01-01" % year]
    cutoff = today - BC.dt.timedelta(days=days)

    cands = []
    errors = []
    # (a) 연합뉴스 스포츠 RSS — 원문 URL + 요약(리드문) 제공
    try:
        for it in BC.rss_items(polite, BC.YONHAP_SPORTS_RSS):
            pub = it.get("pub")
            if not pub or pub.date() < cutoff:
                continue
            title = it["title"]
            if not BC.is_doosan_news_title(title):
                continue
            cands.append({"date": pub.date().isoformat(), "title": title.strip(), "outlet": "연합뉴스",
                          "summary": _strip_yonhap_prefix(it.get("description", "")) or SUMMARY_PENDING,
                          "url": it["link"], "pub": pub})
    except BC.BudgetExceeded:
        raise
    except BC.SourceError as e:
        errors.append("연합뉴스 RSS 실패: %s" % e)
    except Exception as e:  # noqa: BLE001
        errors.append("연합뉴스 RSS 처리 오류: %s" % e)

    # (b) Google 뉴스 RSS 검색 — 주제별 쿼리 여러 개(FA·계약·트레이드 / 인터뷰 / 외국인·캠프·퓨처스 / 베어스+야구 등)
    #     쿼리 하나가 실패해도 나머지 쿼리는 계속 돈다.
    for query in BC.GOOGLE_NEWS_QUERIES:
        try:
            for it in BC.rss_items(polite, BC.google_news_url(query, days)):
                pub = it.get("pub")
                if not pub or pub.date() < cutoff:
                    continue
                raw_title = it["title"]
                outlet = it.get("source") or ""
                title = raw_title
                if " - " in raw_title:
                    t2, o2 = raw_title.rsplit(" - ", 1)
                    if not outlet:
                        outlet = o2.strip()
                    title = t2.strip()
                if not BC.is_doosan_news_title(title):
                    continue
                cands.append({"date": pub.date().isoformat(), "title": title, "outlet": outlet.strip() or "Google 뉴스",
                              "summary": SUMMARY_PENDING, "url": it["link"], "pub": pub})
        except BC.BudgetExceeded:
            raise
        except BC.SourceError as e:
            errors.append("Google 뉴스 RSS 실패(%s): %s" % (query[:24], e))
        except Exception as e:  # noqa: BLE001
            errors.append("Google 뉴스 RSS 처리 오류(%s): %s" % (query[:24], e))

    # 중복 URL 제외 → 우선순위(공식·계약·트레이드·연합뉴스 → 일반 → 반응·후속) → 최신순
    # → 같은 사건(제목 핵심 토큰 겹침) 제외 → 한 번에 추가할 상한
    seen_urls = set(existing_urls)
    cands.sort(key=lambda c: c["pub"], reverse=True)
    cands.sort(key=lambda c: BC.news_priority(c["title"], c["outlet"]))  # stable: 같은 우선순위 안은 최신순 유지
    accepted = []
    for c in cands:
        if not c["url"] or c["url"] in seen_urls:
            continue
        if any(BC.same_story(c["title"], t) for t in recent_titles):
            continue
        if any(BC.same_story(c["title"], a["title"]) for a in accepted):
            continue
        if len(accepted) >= max_new:
            break
        seen_urls.add(c["url"])
        c["cat"] = BC.classify_news(c["title"])
        accepted.append(c)

    if errors:
        log("  ! " + " / ".join(errors))
    if not accepted:
        log("  변경 없음 (새 기사 0건)")
        return False, doc, news, errors

    new_items = [{"date": c["date"], "cat": c["cat"], "outlet": c["outlet"], "title": c["title"],
                  "summary": c["summary"], "url": c["url"]} for c in accepted]
    merged = new_items + news
    merged.sort(key=lambda n: n.get("date") or "", reverse=True)  # 최신 날짜가 맨 위(최신순)
    new_doc = dict(doc)
    new_doc["updated"] = today.isoformat()
    new_doc["news"] = merged
    new_doc["count"] = len(merged)
    log("  새 기사 %d건: %s" % (len(new_items), ", ".join("%s[%s]" % (c["title"][:24], c["cat"]) for c in new_items)))
    return True, new_doc, new_items, errors


# ---------------------------------------------------------------------------
# 1-b) 공식 발표 → 🏛️ 이벤트(events-{연도}.json) 자동 동기화
# ---------------------------------------------------------------------------
def step_events_sync(root, year, new_items, today, dry, log=log):
    """step_news 가 새로 받은 기사 중 확정 마일스톤(FA·트레이드·상무·대표팀)을
    data/events-{year}.json 의 events 에 자동으로 추가한다.

    같은 마일스톤이 다시 들어오지 않도록 URL · 정규화 제목 · 날짜+분류+선수로 거른다.
    루머·인터뷰·반응·전망 기사는 BC.event_milestone_from_news() 가 None 을 돌려준다.
    """
    path = os.path.join(root, "data", "events-%d.json" % year)
    if not os.path.exists(path):
        log("  건너뜀 — data/events-%d.json 없음" % year)
        return False, None, []
    doc = BC.read_json(path)
    events = list(doc.get("events") or [])
    known_names = BC.load_known_player_names(root)
    added = []
    for item in new_items or []:
        ev = BC.event_milestone_from_news(item)
        if not ev:
            continue
        if BC.is_duplicate_event(ev, events + added, known_names):
            log("  · 이미 등록된 이벤트 — 건너뜀: %s" % ev["title"][:50])
            continue
        added.append(ev)
    if not added:
        log("  변경 없음 (새 공식 이벤트 0건)")
        return False, None, []
    merged = sorted(events + added, key=lambda e: (e.get("iso") or ""))
    new_doc = dict(doc)
    new_doc["events"] = merged
    new_doc["updated"] = today.isoformat()
    for ev in added:
        log("  + 이벤트 [%s] %s %s" % (ev["cat"], ev["iso"], ev["title"][:60]))
    if not dry:
        BC.write_events_json(path, new_doc)
    return True, new_doc, added


# ---------------------------------------------------------------------------
# 2) BEARS TV 영상
# ---------------------------------------------------------------------------
def _date_from_title(title: str, year: int):
    m = re.search(r"(\d{1,2})월\s*(\d{1,2})일", title or "")
    if m:
        return int(m.group(1)), int(m.group(2))
    m = re.search(r"(?<!\d)(\d{1,2})\.\s*(\d{1,2})(?!\d)", title or "")
    if m:
        return int(m.group(1)), int(m.group(2))
    return None


def _find_game_by_month_day(games, month, day):
    mmdd = "%02d.%02d" % (month, day)
    for g in games:
        if g.get("mmdd") == mmdd:
            return g
    return None


def step_content(root, polite, year, today, dry, log=log):
    tv_path = os.path.join(root, "research", "bears_tv_content_%d.json" % year)
    if os.path.exists(tv_path):
        tv = BC.read_json(tv_path)
    else:
        tv = {"year": year, "updated": today.isoformat(), "count": 0, "note": TV_NOTE.format(y=year),
              "labelRule": LABEL_RULE, "items": []}
    items = list(tv.get("items") or [])
    content_ids = {it.get("id") for it in items}

    payload_changes = {}
    games = []
    gp = os.path.join(root, "data", "games.json")
    if year == 2026 and os.path.exists(gp):
        games = BC.read_json(gp).get("games") or []
    video_ids = set()
    for g in games:
        v = g.get("videos") or {}
        if v.get("highlight") and v["highlight"].get("id"):
            video_ids.add(v["highlight"]["id"])
        for key in ("fancam", "extra"):
            for x in v.get(key) or []:
                if x.get("id"):
                    video_ids.add(x["id"])
    known = content_ids | video_ids

    rss = BC.youtube_rss_items(polite, BC.BEARS_TV_RSS)
    new_entries = [r for r in rss if not r.get("is_shorts") and r.get("id") not in known]
    # YouTube RSS 의 Shorts 는 link 가 /shorts/ 로 오므로 위에서 걸러진다.
    if not new_entries:
        log("  변경 없음 (새 BEARS TV 영상 0편)")
        return False, None, payload_changes

    # 하이라이트·직캠은 제목의 날짜만 쓰므로 Daum 조회는 콘텐츠 영상이 있을 때만 한다.
    need_daum = any((not CT.is_highlight_title(r["title"])) and (not CT.is_fancam_title(r["title"])) for r in new_entries)
    daum = BC.daum_bears_vod(polite) if need_daum else {}  # 실패해도 {} 반환
    new_entries.sort(key=lambda r: r.get("published") or BC.kst_now())

    content_added, game_changed = [], False
    for r in new_entries:
        if r["id"] in known:
            continue
        title = BC.unicodedata_nfc(r["title"]).strip()
        desc = BC.unicodedata_nfc(r.get("description") or "")
        dm = daum.get(BC._norm_title_key(title))
        if dm and dm.get("dateTime"):
            date_time = dm["dateTime"]
            duration = dm.get("duration")
            clip_id = dm.get("clipId") or ""
        else:
            pub = r.get("published") or BC.kst_now()
            date_time = pub.astimezone(BC.KST).strftime("%Y-%m-%d %H:%M:%S")
            duration = None
            clip_id = ""
        iso = date_time[:10]
        year_of_video = int(iso[:4]) if iso[:4].isdigit() else year

        if year_of_video != year:
            log("  · 다른 연도 영상(%s)은 이 파일에서 건너뜀: %s" % (iso, title[:40]))
            continue

        if CT.is_highlight_title(title) and not CT.is_fancam_title(title):
            dmd = _date_from_title(title, year)
            g = _find_game_by_month_day(games, *dmd) if dmd else None
            if g is not None and not (g.get("videos") or {}).get("highlight"):
                g.setdefault("videos", {"highlight": None, "fancam": [], "extra": []})
                g["videos"]["highlight"] = {"id": r["id"], "title": title, "channel": "BEARS TV", "role": "공식 하이라이트"}
                game_changed = True
                log("  + 경기 하이라이트 연결: %s %s" % (g["iso"], title[:44]))
            known.add(r["id"])
            continue
        if CT.is_fancam_title(title):
            dmd = _date_from_title(title, year)
            g = _find_game_by_month_day(games, *dmd) if dmd else None
            if g is not None:
                g.setdefault("videos", {"highlight": None, "fancam": [], "extra": []})
                fancams = g["videos"].setdefault("fancam", [])
                if r["id"] not in {x.get("id") for x in fancams}:
                    role = "잠실직캠" if "잠실직캠" in title else ("원정직캠" if "원정직캠" in title else "직캠")
                    fancams.append({"id": r["id"], "title": title, "channel": "BEARS TV", "role": role})
                    game_changed = True
                    log("  + 경기 직캠 연결: %s %s" % (g["iso"], title[:44]))
            known.add(r["id"])
            continue

        chapters = CT.parse_chapters(desc)
        item = {
            "id": r["id"], "clipId": clip_id, "iso": iso, "dateTime": date_time, "title": title,
            "label": CT.content_label(title), "duration": duration,
            "thumbnail": "https://i.ytimg.com/vi/%s/hqdefault.jpg" % r["id"], "author": "BEARS TV",
            "url": "https://www.youtube.com/watch?v=%s" % r["id"], "chapters": chapters,
            "descSummary": "" if chapters else CT.desc_summary(desc), "hasChapters": bool(chapters),
        }
        content_added.append(item)
        known.add(r["id"])

    changed_files = False
    if content_added:
        items = content_added + items
        items.sort(key=lambda x: (x.get("iso") or "", x.get("dateTime") or ""), reverse=True)
        tv = dict(tv)
        tv["items"] = items
        tv["count"] = len(items)
        tv["updated"] = today.isoformat()
        tv["note"] = TV_NOTE.format(y=year)
        tv["labelRule"] = tv.get("labelRule") or LABEL_RULE
        log("  새 BEARS TV 콘텐츠 %d편: %s" % (len(content_added), ", ".join("%s(%s)" % (c["label"][:18], c["iso"]) for c in content_added)))
        changed_files = True
        if not dry:
            BC.write_json(tv_path, tv)
        if year == 2026:
            payload_changes["content2026"] = {"year": 2026, "updated": tv["updated"], "count": len(items),
                                              "labelRule": tv.get("labelRule"), "note": tv["note"], "items": items}
    if game_changed and year == 2026:
        payload_changes["games"] = games
        cal_path = os.path.join(root, "data", "schedule.json")
        # 캘린더는 게임 videos 변경과 무관하므로 games 만 갱신한다.
        _ = cal_path
    if changed_files or payload_changes:
        return True, tv, payload_changes
    log("  변경 없음 (새로 반영할 BEARS TV 영상 없음 — 하이라이트·직캠 제외 %d편은 경기 미매칭/이미 수록)" % len(new_entries))
    return False, None, payload_changes


# ---------------------------------------------------------------------------
# 3) 1군 엔트리 등록·말소 (최근 7일)
# ---------------------------------------------------------------------------
def step_entries(root, polite, today, dry, log=log):
    season_year = today.year if today.month >= 3 else today.year - 1
    path = os.path.join(root, "data", "entries-%d.json" % season_year)
    if os.path.exists(path):
        doc = BC.read_json(path)
    else:
        doc = {"season": season_year, "team": "두산 베어스", "updated": today.isoformat(),
               "source": {"label": "KBO 공식 기록실 — 선수 등록 현황 (일자별 등·말소 현황)",
                          "url": BC.KBO_BASE + "/Player/Register.aspx"},
               "note": "KBO 공식 홈페이지 '선수 등록 현황 > 구단별 등록 현황 > 두산'의 '당일 1군 등록된 선수 / 당일 1군 말소된 선수' 표를 daily_update.py 가 매일 최근 7일 범위로 확인해 누적합니다.",
               "range": {"from": None, "to": None, "daysChecked": 0, "datesWithEvents": 0},
               "events": [], "byDate": {}, "byPlayer": {}, "counts": {"events": 0, "in": 0, "out": 0, "dates": 0, "players": 0}}
    dates = [(today - BC.dt.timedelta(days=i)).isoformat() for i in range(6, -1, -1)]
    reg = BC.KboRegister(polite)
    events, errors = [], []
    for d in dates:
        try:
            events.extend(reg.fetch_day(d))
        except BC.BudgetExceeded:
            raise
        except BC.SourceError as e:
            errors.append(str(e))
            break
        except Exception as e:  # noqa: BLE001
            errors.append("%s: %s" % (d, e))
    if errors:
        log("  ! KBO 등록 현황 조회 일부 실패: %s" % " / ".join(errors[:2]))
    new_doc, added = BC.merge_entries_doc(doc, events, season_year, checked_dates=len(dates), today=today.isoformat())
    if added == 0:
        log("  변경 없음 (최근 7일 %s~%s 등록·말소 0건)" % (dates[0], dates[-1]))
        return False, None, []
    if not dry:
        BC.write_json(path, new_doc)
    log("  엔트리 새 이벤트 %d건: %s" % (added, ", ".join("%s %s %s" % (e["date"], "등록" if e["type"] == "in" else "말소", e["player"]) for e in events[:6])))
    return True, new_doc, events


# ---------------------------------------------------------------------------
# 4) 시즌 중(3~10월) 새로 끝난 경기
# ---------------------------------------------------------------------------
def step_games(root, polite, year, today, dry, log=log):
    if year != 2026:
        log("  건너뜀 — 인라인 2026 시즌 외 연도는 backfill_season.py 로 수집합니다")
        return False, None, None
    if today.month < 3 or today.month > 10:
        log("  건너뜀 — 비시즌(%d월)" % today.month)
        return False, None, None
    gp = os.path.join(root, "data", "games.json")
    payload = BC.read_json(gp)
    games = payload.get("games") or []
    calendar = payload.get("calendar") or []
    have_per_iso = {}
    for g in games:
        if g.get("cancelled"):
            have_per_iso[g.get("iso")] = max(have_per_iso.get(g.get("iso"), 0), 1)
        else:
            have_per_iso[g.get("iso")] = have_per_iso.get(g.get("iso"), 0) + 1
    months = ["%02d" % m for m in range(3, today.month + 1)]
    sched = BC.fetch_kbo_schedule(polite, year, months=months)
    _by_uid, ctx, fields = CT.build_season_context(sched)

    def gid_of(s):
        mode = {"승": "win", "패": "loss", "무": "draw"}.get(s["result"], "cancel")
        return "%s-%s%s" % (s["iso"], mode, ("-%d" % s["seq"]) if s.get("seq", 1) > 1 else "")

    missing = [s for s in sched
               if s["state"] == "final" and have_per_iso.get(s["iso"], 0) < s.get("seq", 1)
               and s["iso"] <= today.isoformat()]
    if not missing:
        log("  변경 없음 (새로 끝난 두산 경기 0경기)")
        return False, None, None
    pitchers_date = CT.pitchers_by_date(games)
    changed = False
    for s in missing:
        if not s.get("game_id"):
            log("  ! %s gameId 없음 — 건너뜀" % s["iso"])
            continue
        try:
            line = BC.kbo_linescore(polite, year, s["game_id"], s["opp"], ds_is_home=(s["ha"] == "홈"))
            bx = BC.kbo_boxscore(polite, year, s["game_id"], ds_is_home=(s["ha"] == "홈"), opp_short=s["opp"])
        except (BC.SourceError, BC.BudgetExceeded) as e:
            log("  ! %s 박스스코어 수집 실패 — 이 경기는 다음 실행에서 다시 시도: %s" % (s["iso"], e))
            continue
        pitchers_date.setdefault(s["iso"], set()).update(p["name"] for p in bx["box"]["pitchers"] if p.get("name"))
        c = CT.game_ctx_with_pitchers(ctx, pitchers_date, s["uid"], s["iso"])
        g_for_tag = {"date": s["date"], "short": s["opp"], "res": s["result"], "ha": s["ha"], "day": s["dow"],
                     "ds": s["ds"], "opp": s["opp_score"],
                     "opener": (s["uid"] == sched[0]["uid"] if sched else False)}
        tags, notes = CT.auto_tags(s["iso"], g_for_tag, CT.line_internal(line),
                                   {"두산": {"bat": bx["box"]["batters"], "pit": bx["box"]["pitchers"]},
                                    s["opp"]: {"bat": bx["opp_box"]["batters"], "pit": bx["opp_box"]["pitchers"]}},
                                   {"homers": bx["homers"]}, c)
        nxt = next((x for x in sched if x["uid"] != s["uid"] and (x["iso"], x.get("seq", 1)) > (s["iso"], s.get("seq", 1))), None)
        content = CT.build_game_content(s, line, bx["box"], bx["opp_box"], bx["homers"], c, next_game=nxt)
        mm, dd = s["month"], s["day"]
        videos = {"highlight": None, "fancam": [], "extra": []}
        sources = [{"label": "KBO 공식 경기 기록(리뷰)",
                    "url": "%s/Schedule/GameCenter/Main.aspx?gameDate=%s&gameId=%s&section=REVIEW" % (BC.KBO_BASE, s["iso"].replace("-", ""), s["game_id"])}]
        try:
            hl = BC.pick_highlight_video(polite, mm, dd, s["opp"], s["oppFull"], s["result"], year, log=log)
            if hl:
                videos["highlight"] = hl
                sources.append({"label": "BEARS TV 공식 하이라이트" if s["result"] == "승" else "KBO 공식 하이라이트",
                                "url": "https://www.youtube.com/watch?v=%s" % hl["id"]})
            if s["result"] == "승":
                fc = BC.pick_fancam_video(polite, mm, dd, s["opp"], year, log=log)
                if fc:
                    videos["fancam"].append(fc)
                    sources.append({"label": "BEARS TV 잠실직캠", "url": "https://www.youtube.com/watch?v=%s" % fc["id"]})
        except BC.BudgetExceeded:
            raise
        except Exception as e:  # noqa: BLE001
            log("  ! %s 영상 검색 실패(빈 배열로 둠): %s" % (s["iso"], e))
        game = CT.make_game_object(s, line, bx["box"], content, tags, notes, videos, sources,
                                   fields.get(s["uid"], {}), game_id=gid_of(s))
        games.append(game)
        cal_entry = CT.make_calendar_entry(s, game["id"], fields.get(s["uid"], {}))
        replaced = False
        for i, ce in enumerate(calendar):
            if ce.get("iso") == s["iso"]:
                calendar[i] = cal_entry
                replaced = True
                break
        if not replaced:
            calendar.append(cal_entry)
        changed = True
        log("  + 새 경기 %s %s %s-%s (태그 %d개)" % (game["id"], s["result"], s["ds"], s["opp_score"], len(game["tags"])))
    if not changed:
        return False, None, None
    games.sort(key=lambda x: (x.get("iso") or "", x.get("id") or ""))
    calendar.sort(key=lambda x: x.get("iso") or "")
    return True, {"games": games, "calendar": calendar}, None


# ---------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description="베어스 로그 매일 증분 자동 업데이트 (무료 · 제미나이 0회)")
    ap.add_argument("--dry-run", action="store_true", help="파일을 쓰지 않고 결과만 확인(기본 최대 3요청)")
    ap.add_argument("--year", type=int, default=None, help="기준 연도(기본: 현재 연도 KST)")
    ap.add_argument("--days", type=int, default=3, help="뉴스 수집 기간(최근 N일, 기본 3 — 오후·주말 기사 누락 방지)")
    ap.add_argument("--max-new", type=int, default=18, help="한 번에 추가할 최대 뉴스 건수(기본 18)")
    ap.add_argument("--max-requests", type=int, default=None, help="이번 실행의 최대 외부 요청 수")
    ap.add_argument("--skip", default="", help="건너뛸 단계(콤마): news,events,content,entries,games")
    args = ap.parse_args()

    today = BC.kst_today()
    year = args.year or today.year
    skip = {x.strip() for x in args.skip.split(",") if x.strip()}
    max_req = args.max_requests
    if args.dry_run and max_req is None:
        max_req = 3
    polite = BC.Polite(max_requests=max_req)
    log("== 베어스 로그 daily_update %s (KST %s) | year=%d dry-run=%s max_requests=%s ==" % (
        "DRY-RUN" if args.dry_run else "RUN", today.isoformat(), year, args.dry_run, max_req))

    payload_changes = {}
    did_change = False
    summary = []

    # 1) 뉴스
    if "news" not in skip:
        log("[1/4] 뉴스")
        try:
            ch, new_doc, new_items, errs = step_news(ROOT, polite, year, today, args.days, args.dry_run, args.max_new)
            if ch:
                did_change = True
                if not args.dry_run:
                    BC.write_json(os.path.join(ROOT, "data", "news-%d.json" % year), new_doc)
                if year == 2026:
                    payload_changes["news"] = new_doc["news"]
                    ny = dict(BC.read_json(os.path.join(ROOT, "data", "games.json")).get("newsYears") or {})
                    ny[str(year)] = {"count": new_doc.get("count", len(new_doc["news"])), "updated": new_doc.get("updated"),
                                     "file": "data/news-%d.json" % year}
                    payload_changes["newsYears"] = ny
                summary.append("뉴스 +%d" % len(new_items))
                # 1-b) 공식 발표 → 🏛️ 이벤트 자동 동기화 (새로 받은 기사에서만 추출)
                if "events" not in skip:
                    try:
                        ev_ch, ev_doc, ev_added = step_events_sync(ROOT, year, new_items, today, args.dry_run)
                        if ev_ch:
                            did_change = True
                            if year == 2026:
                                payload_changes["events2026"] = ev_doc
                            summary.append("이벤트 +%d" % len(ev_added))
                    except Exception as e:  # noqa: BLE001
                        log("  ! 이벤트 동기화 오류 — 건너뜀: %s" % e)
                        traceback.print_exc()
        except BC.BudgetExceeded as e:
            log("  건너뜀 (%s)" % e)
        except Exception as e:  # noqa: BLE001
            log("  ! 뉴스 단계 오류 — 건너뜀: %s" % e)
            traceback.print_exc()

    # 2) BEARS TV
    if "content" not in skip:
        log("[2/4] BEARS TV 영상")
        try:
            ch, tv, pchanges = step_content(ROOT, polite, year, today, args.dry_run)
            if ch:
                did_change = True
                payload_changes.update(pchanges)
                n_add = len((tv or {}).get("items") or []) if tv else 0
                summary.append("BEARS TV 갱신")
        except BC.BudgetExceeded as e:
            log("  건너뜀 (%s)" % e)
        except Exception as e:  # noqa: BLE001
            log("  ! BEARS TV 단계 오류 — 건너뜀: %s" % e)
            traceback.print_exc()

    # 3) 엔트리
    if "entries" not in skip:
        log("[3/4] 1군 엔트리 (최근 7일)")
        try:
            ch, doc, events = step_entries(ROOT, polite, today, args.dry_run)
            if ch:
                did_change = True
                summary.append("엔트리 +%d" % len(events))
        except BC.BudgetExceeded as e:
            log("  건너뜀 (%s)" % e)
        except Exception as e:  # noqa: BLE001
            log("  ! 엔트리 단계 오류 — 건너뜀: %s" % e)
            traceback.print_exc()

    # 4) 경기
    if "games" not in skip:
        log("[4/4] 새로 끝난 경기 (시즌 중 3~10월)")
        try:
            ch, gchanges, _ = step_games(ROOT, polite, year, today, args.dry_run)
            if ch and gchanges:
                did_change = True
                payload_changes.update(gchanges)
                summary.append("경기 갱신")
        except BC.BudgetExceeded as e:
            log("  건너뜀 (%s)" % e)
        except Exception as e:  # noqa: BLE001
            log("  ! 경기 단계 오류 — 건너뜀: %s" % e)
            traceback.print_exc()

    if payload_changes:
        ch = BC.update_payload_files(ROOT, payload_changes, dry=args.dry_run)
        if ch and not did_change:
            did_change = True

    log("요청 %d회 사용%s" % (polite.count, (" (예산 %s)" % max_req if max_req is not None else "")))
    if did_change:
        log("== %s: %s ==" % ("변경 예정(쓰기 안 함)" if args.dry_run else "업데이트 완료", ", ".join(summary)))
    else:
        log("== 변경 없음 ==")
    return 0


if __name__ == "__main__":
    sys.exit(main())
