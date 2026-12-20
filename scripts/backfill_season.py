#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""베어스 로그 — 지난 시즌 1년 치 수집(backfill) 스크립트 (무료 · 제미나이 0회).

GitHub Actions `workflow_dispatch` 에서 `year` 를 입력해 연도 1개씩 실행한다.

  python3 scripts/backfill_season.py --year 2025

수집 내용
  · KBO 공식 일정(정규시즌 두산 144경기 내외) — 1.15초+랜덤 순차, 429/403 백오프
  · KBO 공식 라인스코어(GetScoreBoard)·박스스코어(GetBoxScoreScroll) → 앱 box/line 스키마
  · 자동 태그(5대 분류 + 팬 감성 7종) + 박스스코어 기반 경기 요약(제미나이 0회)
  · YouTube 공개 검색 + oEmbed 검증 — 승리: BEARS TV H/L + 잠실직캠 / 패배·무: KBO 하이라이트
    (매칭되는 공식 영상이 없으면 빈 배열로 정직하게 둠)
  · KBO 공식 팀 기록(팀 타격·팀 투구) — 가능한 연도만, 없으면 건너뜀
  · KBO 선수 등록 현황(1군 엔트리 등록·말소) — 2010년 이후만 페이지 조회 가능, 없으면 건너뜀
  · 리그 전체 일정으로 두산 순위·승차 계산

출력
  · data/season-{year}.json  — assets/app.js 의 applySeasonDoc() 와 100% 호환
  · data/seasons.json        — 해당 연도 available: true 로 갱신(없으면 새 항목, 최신순 정렬)

재개(resume)
  · 기본으로 --resume 상태(이미 data/season-{year}.json 에 들어간 경기·영상·엔트리는 건너뜀).
  · 실행 중 매 경기마다 체크포인트 저장, --time-budget-min(기본 100분)을 넘으면 깔끔히 멈추고
    다음 실행에서 이어서 수집한다. 모두 끝나야 seasons.json 을 available: true 로 바꾼다.

테스트용 옵션: --dry-run  --limit N  --no-videos  --no-entries  --no-records  --max-requests N
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import bears_common as BC  # noqa: E402
import bears_content as CT  # noqa: E402

REGISTER_MIN_YEAR = 2010  # KBO 선수 등록 현황 날짜 선택 최소값 2010-03-06


def log(msg):
    print(msg, flush=True)


def kbo_game_url(iso, game_id):
    return ("%s/Schedule/GameCenter/Main.aspx?gameDate=%s&gameId=%s&section=REVIEW"
            % (BC.KBO_BASE, iso.replace("-", ""), game_id))


def save_checkpoint(root, doc):
    BC.write_json(os.path.join(root, "data", "season-%d.json" % doc["year"]), doc, indent=1)


def game_id_for(s):
    """iso-결과(+ 더블헤더면 -순번). 2026 데이터와 같은 'YYYY-MM-DD-win' 형식 유지."""
    mode = {"승": "win", "패": "loss", "무": "draw"}.get(s["result"], "cancel")
    if s.get("seq", 1) > 1:
        return "%s-%s-%d" % (s["iso"], mode, s["seq"])
    return "%s-%s" % (s["iso"], mode)


def existing_game_key(g):
    return g.get("id") or g.get("iso")


def update_seasons_index(root, year, doc, today):
    path = os.path.join(root, "data", "seasons.json")
    if os.path.exists(path):
        idx = BC.read_json(path)
    else:
        idx = {"updated": today, "defaultYear": year, "note": "베어스 로그 연도별 시즌 인덱스(v4).", "seasons": []}
    seasons = list(idx.get("seasons") or [])
    games_final = sum(1 for g in doc.get("games") or [] if not g.get("cancelled"))
    entry = next((s for s in seasons if int(s.get("year") or 0) == year), None)
    new_entry = {
        "year": year, "label": "%d 시즌" % year, "status": "active", "available": True,
        "loader": "data/season-%d.json" % year,
        "games": games_final, "calendarDays": len(doc.get("calendar") or []),
        "news": 0,
        "note": "KBO 공식 일정·기록실에서 backfill_season.py 로 자동 수집(%s)." % today,
    }
    if entry is None:
        seasons.append(new_entry)
    else:
        merged = dict(entry)
        merged.update(new_entry)
        seasons[seasons.index(entry)] = merged
    seasons.sort(key=lambda s: int(s.get("year") or 0), reverse=True)
    idx = dict(idx)
    idx["seasons"] = seasons
    idx["updated"] = today
    BC.write_json(path, idx, indent=1)


def main():
    ap = argparse.ArgumentParser(description="베어스 로그 지난 시즌 1년 치 자동 수집 (무료 · 제미나이 0회)")
    ap.add_argument("--year", type=int, required=True, help="수집할 시즌 연도 (예: 2025, 2001)")
    ap.add_argument("--dry-run", action="store_true", help="파일을 쓰지 않고 결과만 출력")
    ap.add_argument("--limit", type=int, default=0, help="이번 실행에서 처리할 최대 경기 수(테스트용, 0=전체)")
    ap.add_argument("--no-resume", action="store_true", help="기존 data/season-{연도}.json 을 무시하고 새로 수집")
    ap.add_argument("--no-videos", action="store_true", help="YouTube 하이라이트·직캠 검색 건너뜀")
    ap.add_argument("--no-entries", action="store_true", help="1군 엔트리(선수 등록 현황) 수집 건너뜀")
    ap.add_argument("--no-records", action="store_true", help="KBO 팀 기록 수집 건너뜀")
    ap.add_argument("--no-standings", action="store_true", help="리그 순위 계산 건너뜀")
    ap.add_argument("--max-requests", type=int, default=None, help="이번 실행의 최대 외부 요청 수(테스트용)")
    ap.add_argument("--time-budget-min", type=int, default=100, help="이번 실행의 시간 예산(분, 기본 100)")
    args = ap.parse_args()

    started = time.monotonic()
    year = args.year
    today = BC.kst_today()
    today_s = today.isoformat()
    if year < 2001 or year > today.year:
        log("연도는 2001 ~ %d 사이만 수집할 수 있어요 (입력: %s)" % (today.year, year))
        return 2
    deadline = started + args.time_budget_min * 60

    polite = BC.Polite(max_requests=args.max_requests)
    out_path = os.path.join(ROOT, "data", "season-%d.json" % year)
    log("== backfill_season year=%d dry-run=%s limit=%s max_requests=%s ==" % (year, args.dry_run, args.limit or "전체", args.max_requests))

    # ── 기존 체크포인트(있으면 재개) ─────────────────────────────
    doc = None
    if os.path.exists(out_path) and not args.no_resume and not args.dry_run:
        try:
            doc = BC.read_json(out_path)
            log("재개: 기존 %s 에서 경기 %d개를 발견" % (os.path.basename(out_path), len(doc.get("games") or [])))
        except Exception:  # noqa: BLE001
            doc = None
    if os.path.exists(out_path) and not args.no_resume and args.dry_run:
        try:
            doc = BC.read_json(out_path)
        except Exception:  # noqa: BLE001
            doc = None
    if not doc or int(doc.get("year") or 0) != year:
        doc = {
            "year": year, "label": "%d 시즌" % year, "generated": BC.kst_now().isoformat(timespec="seconds"),
            "updated": today_s, "complete": False,
            "source": {
                "schedule": "%s/Schedule/Schedule.aspx?seasonId=%d" % (BC.KBO_BASE, year),
                "gamecenter": BC.KBO_BASE + "/Schedule/GameCenter/Main.aspx",
                "records": BC.KBO_BASE + "/Record/Team/Hitter/Basic1.aspx",
                "register": BC.KBO_BASE + "/Player/Register.aspx",
                "youtube": "YouTube 공개 검색 + oEmbed 검증(BEARS TV / KBO 공식 채널)",
            },
            "notes": [
                "KBO 공식 일정·기록실(라인스코어·박스스코어)에서 기계적으로 수집한 시즌 문서입니다. 제미나이 등 LLM 호출 0회.",
                "경기 요약 문장은 박스스코어·라인스코어 수치만 조합했습니다(기사·인터뷰·댓글 미수집).",
                "공식 영상은 YouTube 공개 검색 결과를 oEmbed(제목·채널)로 검증한 것만 수록했고, 못 찾으면 빈 배열입니다.",
                "KBO 기록실의 개별 선수 기록·수비 기록 표는 자동 조회가 되지 않아 스킵하고 팀 기록만 수록했습니다.",
                "더블헤더가 있는 날짜는 경기 id에 '-2'가 붙고, 캘린더 칸에는 그날 마지막 경기를 대표로 표시합니다.",
            ],
            "season": {}, "calendar": [], "games": [],
            # 과거 시즌 화면에서 2026년 전용 목록(소식·콘텐츠·국제전·이벤트)이 섞이지 않도록 빈 배열로 덮어쓴다.
            "news": [], "content": {"items": []}, "international": {"games": []}, "events": [],
            "entries": None, "teamRecords": None, "progress": {},
        }
    doc["label"] = "%d 시즌" % year
    doc["updated"] = today_s
    games = [g for g in (doc.get("games") or [])]
    # 재개용 캐시: 게임 id(=iso-결과[-순번]) 기준
    games_by_id = {g["id"]: g for g in games if g.get("id")}
    errors = []

    try:
        # ── 1) KBO 공식 일정 ──────────────────────────────────
        log("[1/7] KBO 공식 일정 수집 (%d년)" % year)
        schedule = BC.fetch_kbo_schedule(polite, year)
        final_games = [s for s in schedule if s["state"] == "final"]
        cancelled = [s for s in schedule if s["state"] == "cancelled"]
        log("  두산 정규시즌 일정 %d경기 (종료 %d · 취소 %d · 예정/미편성 %d)" % (
            len(schedule), len(final_games), len(cancelled), len(schedule) - len(final_games) - len(cancelled)))
        if not schedule:
            log("  ! %d년 두산 일정을 찾지 못했어요. 연도를 확인하세요." % year)
            return 1
        _by_uid, ctx, series_fields = CT.build_season_context(schedule)

        # ── 2) 리그 순위(standings) ───────────────────────────
        standings = None
        if not args.no_standings:
            log("[2/7] 리그 전체 일정으로 두산 순위·승차 계산")
            try:
                standings = BC.fetch_league_standings(polite, year)
                if standings and standings.get("rank"):
                    log("  두산 %d위 (%.3f) · 1위 %s · 승차 %s" % (
                        standings["rank"], next(x["pct"] for x in standings["rows"] if x["team"] == "두산"),
                        standings["leader"]["team"], ("%.1f" % standings["gb"]) if standings["gb"] is not None else "-"))
            except BC.BudgetExceeded:
                raise
            except Exception as e:  # noqa: BLE001
                errors.append("순위 계산 실패: %s" % e)
                log("  ! 순위 계산 실패 — 순위는 '-'로 둡니다: %s" % e)
        doc["season"] = CT.build_season_summary(year, schedule, standings, today_s)
        if doc["season"].get("startMonth") is None:
            doc["season"]["startMonth"] = 3

        # ── 3) 경기별 박스스코어·라인스코어 → 경기 객체 ───────
        log("[3/7] 경기별 KBO 공식 라인스코어·박스스코어 + 자동 태그 + 데이터 요약")
        pitchers_date = CT.pitchers_by_date(games)
        processed_now = 0
        timed_out = False
        for idx_s, s in enumerate(schedule):
            iso = s["iso"]
            uid = s["uid"]
            gid = game_id_for(s)
            if s["state"] != "final":
                continue
            if gid in games_by_id:
                continue
            if args.limit and processed_now >= args.limit:
                log("  --limit %d 도달 — 여기까지" % args.limit)
                timed_out = True
                break
            if time.monotonic() > deadline:
                timed_out = True
                log("  시간 예산(%d분) 도달 — 체크포인트 저장 후 종료(다음 실행에서 --resume)" % args.time_budget_min)
                break
            if not s.get("game_id"):
                errors.append("%s gameId 없음 — 건너뜀" % iso)
                continue
            try:
                ds_home = (s["ha"] == "홈")
                line = BC.kbo_linescore(polite, year, s["game_id"], s["opp"], ds_is_home=ds_home)
                bx = BC.kbo_boxscore(polite, year, s["game_id"], ds_is_home=ds_home, opp_short=s["opp"])
            except BC.BudgetExceeded:
                raise
            except Exception as e:  # noqa: BLE001
                errors.append("%s 박스스코어 실패: %s" % (iso, e))
                log("  ! %s 박스스코어 실패 — 다음 실행에서 다시 시도: %s" % (iso, e))
                continue
            pitchers_date.setdefault(iso, set()).update(p["name"] for p in bx["box"]["pitchers"] if p.get("name"))
            c = CT.game_ctx_with_pitchers(ctx, pitchers_date, uid, iso)
            g_for_tag = {"date": s["date"], "short": s["opp"], "res": s["result"], "ha": s["ha"], "day": s["dow"],
                         "ds": s["ds"], "opp": s["opp_score"], "opener": (idx_s == 0)}
            try:
                tags, notes = CT.auto_tags(
                    iso, g_for_tag, CT.line_internal(line),
                    {"두산": {"bat": bx["box"]["batters"], "pit": bx["box"]["pitchers"]},
                     s["opp"]: {"bat": bx["opp_box"]["batters"], "pit": bx["opp_box"]["pitchers"]}},
                    {"homers": bx["homers"]}, c)
            except Exception as e:  # noqa: BLE001
                tags, notes = [s["result"], "홈(잠실)" if ds_home else "원정", "상대:%s" % s["opp"]], {}
                errors.append("%s 자동 태그 오류: %s" % (iso, e))
            nxt = next((x for x in schedule if x["iso"] > iso), None)
            content = CT.build_game_content(s, line, bx["box"], bx["opp_box"], bx["homers"], c, next_game=nxt)

            videos = {"highlight": None, "fancam": [], "extra": []}
            sources = [{"label": "KBO 공식 경기 기록(리뷰)", "url": kbo_game_url(iso, s["game_id"])}]
            if not args.no_videos:
                try:
                    hl = BC.pick_highlight_video(polite, s["month"], s["day"], s["opp"], s["oppFull"],
                                                 s["result"], year, log=log)
                    if hl:
                        videos["highlight"] = hl
                        sources.append({"label": "BEARS TV 공식 하이라이트" if s["result"] == "승" else "KBO 공식 하이라이트",
                                        "url": "https://www.youtube.com/watch?v=%s" % hl["id"]})
                    if s["result"] == "승":
                        fc = BC.pick_fancam_video(polite, s["month"], s["day"], s["opp"], year, log=log)
                        if fc:
                            videos["fancam"].append(fc)
                            sources.append({"label": "BEARS TV 잠실직캠", "url": "https://www.youtube.com/watch?v=%s" % fc["id"]})
                except BC.BudgetExceeded:
                    raise
                except Exception as e:  # noqa: BLE001
                    errors.append("%s 영상 검색 실패(빈 배열): %s" % (iso, e))

            game = CT.make_game_object(s, line, bx["box"], content, tags, notes, videos, sources,
                                       series_fields.get(uid, {}), game_id=gid)
            games_by_id[gid] = game
            processed_now += 1
            if processed_now % 10 == 1 or args.limit:
                log("  [%3d] %s %s %s-%s | 태그 %d | 하이라이트 %s | 직캠 %d" % (
                    len(games_by_id), gid, s["result"], s["ds"], s["opp_score"], len(tags),
                    "O" if videos["highlight"] else "-", len(videos["fancam"])))
            # 체크포인트(수집 중간 저장)
            if not args.dry_run and processed_now % 5 == 0:
                doc["games"] = sorted(games_by_id.values(), key=lambda g: (g["iso"], g["id"]))
                doc["calendar"] = build_calendar(schedule, games_by_id, series_fields)
                doc["complete"] = False
                save_checkpoint(ROOT, doc)

        # ── 4) 취소 경기 ──────────────────────────────────────
        for s in cancelled:
            cid = game_id_for(s)
            if cid not in games_by_id:
                games_by_id[cid] = CT.make_cancel_game(s, series_fields.get(s["uid"], {}),
                                                       schedule_url=doc["source"]["schedule"], game_id=cid)
        final_ids = {game_id_for(s) for s in final_games}
        missing_final = sorted(final_ids - set(games_by_id))
        complete = (len(missing_final) == 0) and not timed_out
        doc["games"] = sorted(games_by_id.values(), key=lambda g: (g["iso"], g["id"]))
        doc["calendar"] = build_calendar(schedule, games_by_id, series_fields)
        doc["complete"] = bool(complete)
        doc["progress"] = {"finalGames": len(final_games), "collected": len(final_ids & set(games_by_id)),
                           "missing": missing_final[:30], "cancelled": len(cancelled)}
        log("  경기 수집: %d / %d (이번 실행 +%d) · 취소 %d" % (
            len(final_ids & set(games_by_id)), len(final_games), processed_now, len(cancelled)))

        # ── 5) KBO 팀 기록 ────────────────────────────────────
        if not args.no_records and (doc.get("teamRecords") is None):
            log("[4/7] KBO 공식 팀 기록(팀 타격·팀 투구)")
            try:
                rec = BC.kbo_team_records(polite, year)
                if rec:
                    rec["note"] = ("KBO 공식 기록실 '팀 기록'의 팀 타격·팀 투구 합계만 수록했습니다. "
                                   "선수별 개인 기록과 수비 기록 표는 ASP.NET 팀 필터 부분 포스트백으로만 조회돼 자동 수집에서 제외(스킵)했습니다.")
                    doc["teamRecords"] = rec
                    log("  팀 기록 수집: %s" % ", ".join(k for k in rec.keys() if k != "note"))
                else:
                    log("  팀 기록 없음/미지원 — 건너뜀")
                    doc["teamRecords"] = {"skipped": True, "note": "%d 시즌 팀 기록 표를 읽지 못해 건너뜀" % year}
            except BC.BudgetExceeded:
                raise
            except Exception as e:  # noqa: BLE001
                errors.append("팀 기록 실패: %s" % e)
                log("  ! 팀 기록 실패 — 건너뜀: %s" % e)

        # ── 6) 1군 엔트리(선수 등록 현황) ─────────────────────
        if not args.no_entries and not timed_out:
            log("[5/7] KBO 선수 등록 현황(1군 엔트리 등록·말소)")
            if year < REGISTER_MIN_YEAR:
                log("  %d년은 KBO 등록 현황 페이지 조회 범위(2010년 이후) 밖이라 건너뜀" % year)
                doc["entries"] = {"skipped": True, "note": "KBO 선수 등록 현황 페이지가 2010년 이후만 조회 가능해 건너뜀"}
            else:
                doc["entries"] = collect_entries(polite, doc, schedule, games_by_id, year, deadline, args, errors)

        # ── 7) seasons.json 갱신 ──────────────────────────────
        log("[6/7] 저장")
        if not args.dry_run:
            save_checkpoint(ROOT, doc)
            if doc["complete"]:
                update_seasons_index(ROOT, year, doc, today_s)
                log("  data/seasons.json → %d 시즌 available: true (최신순 정렬)" % year)
            else:
                log("  아직 미완료(남은 경기 %d) — data/seasons.json 은 건드리지 않음(다음 실행에서 이어서)" % len(missing_final))
        else:
            log("  --dry-run: 파일을 쓰지 않았어요")

    except BC.BudgetExceeded as e:
        log("  요청 예산 소진: %s — 체크포인트 저장 후 종료" % e)
        doc["games"] = sorted(games_by_id.values(), key=lambda g: (g["iso"], g["id"]))
        doc["complete"] = False
        if not args.dry_run:
            try:
                save_checkpoint(ROOT, doc)
            except Exception:  # noqa: BLE001
                pass
    except Exception as e:  # noqa: BLE001
        errors.append("치명적 오류: %s" % e)
        traceback.print_exc()
        if not args.dry_run and games_by_id:
            try:
                doc["games"] = sorted(games_by_id.values(), key=lambda g: (g["iso"], g["id"]))
                doc["complete"] = False
                save_checkpoint(ROOT, doc)
            except Exception:  # noqa: BLE001
                pass

    elapsed = time.monotonic() - started
    log("[7/7] 요약 리포트")
    log("  · 연도: %d | 경기 %d개 저장 | complete=%s" % (year, len(doc.get("games") or []), doc.get("complete")))
    log("  · 외부 요청 %d회 · %.1f초 소요" % (polite.count, elapsed))
    if errors:
        log("  · 오류/건너뜀 %d건:" % len(errors))
        for e in errors[:20]:
            log("      - %s" % e)
        if len(errors) > 20:
            log("      … 외 %d건" % (len(errors) - 20))
    else:
        log("  · 오류 없음")
    return 0


def build_calendar(schedule, games_by_id, series_fields):
    """하루 1칸짜리 캘린더. 더블헤더 날짜는 그날 마지막으로 끝난 경기(없으면 취소 경기)를 대표로 싣는다."""
    by_day = {}
    for s in schedule:
        if s["state"] not in ("final", "cancelled"):
            continue
        by_day.setdefault(s["iso"], []).append(s)
    cal = []
    for iso in sorted(by_day):
        s_list = by_day[iso]
        fin = [x for x in s_list if x["state"] == "final"]
        pick = fin[-1] if fin else s_list[-1]
        g = games_by_id.get(game_id_for(pick))
        entry = CT.make_calendar_entry(pick, g["id"] if g else None, series_fields.get(pick["uid"], {}))
        if len(s_list) > 1:
            entry["doubleheader"] = True
            entry["gameIds"] = [game_id_for(x) for x in s_list if game_id_for(x) in games_by_id]
        cal.append(entry)
    return cal


def collect_entries(polite, doc, schedule, games_by_id, year, deadline, args, errors):
    """KBO 선수 등록 현황을 개막~마지막 경기 날짜까지 하루씩 조회(이어하기 지원)."""
    existing = doc.get("entries") if isinstance(doc.get("entries"), dict) else None
    if existing and existing.get("skipped"):
        existing = None
    dates = sorted({s["iso"] for s in schedule if s["state"] in ("final", "cancelled")})
    if not dates:
        return {"skipped": True, "note": "경기 날짜가 없어 건너뜀"}
    first, last = dates[0], dates[-1]
    day = dt.date.fromisoformat(first)
    end = dt.date.fromisoformat(last)
    all_days = []
    while day <= end:
        all_days.append(day.isoformat())
        day += dt.timedelta(days=1)

    reg = BC.KboRegister(polite)
    if existing and existing.get("checkedThrough"):
        start_from = existing["checkedThrough"]
        ev = list(existing.get("events") or [])
        todo = [d for d in all_days if d > start_from]
        log("  재개: %s 이후 %d일 이어서 조회(이미 수집 %d건)" % (start_from, len(todo), len(ev)))
    else:
        ev, todo = [], all_days
        log("  %s ~ %s 총 %d일 조회 예정 (1.15초+랜덤 순차)" % (first, last, len(todo)))

    seed = {"season": year, "team": "두산 베어스",
            "source": {"label": "KBO 공식 기록실 — 선수 등록 현황 (일자별 등·말소 현황)",
                       "url": BC.KBO_BASE + "/Player/Register.aspx"},
            "note": "KBO 공식 홈페이지 '선수 등록 현황 > 구단별 등록 현황 > 두산'의 '당일 1군 등록된 선수 / 당일 1군 말소된 선수' 표를 backfill_season.py 가 하루씩 조회해 옮겼습니다. 실제 등록·말소가 있던 날짜만 이벤트로 수록했습니다. 개막일의 초기 1군 엔트리 구성은 KBO가 '당일 등록' 이벤트로 표시하지 않아 포함되지 않습니다.",
            "events": ev, "checkedThrough": existing.get("checkedThrough") if existing else None}
    done = 0
    try:
        for d in todo:
            if time.monotonic() > deadline:
                log("  시간 예산 도달 — 엔트리는 %s 까지 수집(다음 실행에서 이어서)" % (seed.get("checkedThrough") or "-"))
                break
            try:
                day_ev = reg.fetch_day(d)
            except BC.BudgetExceeded:
                raise
            except BC.SourceError as e:
                errors.append("엔트리 %s 실패: %s" % (d, e))
                break
            ev.extend(day_ev)
            seed["checkedThrough"] = d
            done += 1
            if done % 20 == 0:
                log("    … %s 까지 %d일 조회 (이벤트 %d건)" % (d, done, len(ev)))
    except Exception as e:  # noqa: BLE001
        errors.append("엔트리 수집 중단(%s): %s" % (d, e))
        log("  ! 엔트리 수집 중단: %s" % e)

    merged, added = BC.merge_entries_doc(seed, ev, year, checked_dates=0, today=None)
    merged["checkedThrough"] = seed.get("checkedThrough")
    log("  엔트리: %d일 조회 · 이벤트 %d건(등록 %d · 말소 %d · %d일)" % (
        done + (len(all_days) - len(todo)), merged["counts"]["events"], merged["counts"]["in"],
        merged["counts"]["out"], merged["counts"]["dates"]))
    return merged


if __name__ == "__main__":
    sys.exit(main())
