# 베어스 로그 무료 자동 업데이트 (GitHub Actions · 피클/제미나이 0회)

이 폴더의 스크립트 4개는 GitHub Actions 위에서 **파이썬 표준 라이브러리만으로** 도는 무료 수집기입니다.
유료 API·로그인·제미나이(LLM) 호출이 없고, 외부 요청은 모두 `1.15초 + 랜덤` 순차 간격으로 보냅니다.
HTTP 429/403 이 오면 20~35초 백오프 후 재시도하고, 그래도 실패하면 그 단계만 건너뛰고 정상 종료합니다.

| 파일 | 역할 |
| --- | --- |
| `scripts/bears_common.py` | 공통 도구 — 순차 요청(`Polite`), KBO 일정·라인스코어·박스스코어·팀 기록·선수 등록 현황, YouTube 검색/oEmbed, 공개 RSS, `data/games.json`·`assets/data.js` 동기화 |
| `scripts/bears_content.py` | 자동 태그 엔진(5대 분류 + 팬 감성 7종), 박스스코어 기반 경기 요약, BEARS TV 라벨 규칙·챕터 파싱 |
| `scripts/daily_update.py` | 매일 증분 업데이트 |
| `scripts/backfill_season.py` | 지난 시즌 1년 치 수집 (`--year YYYY`) |

## 1) 매일 자동 업데이트 — `.github/workflows/daily_update.yml`

매일 09:00 KST(`cron: '0 0 * * *'`, UTC 기준)에 `python scripts/daily_update.py` 가 돕니다.

1. **뉴스** — 연합뉴스 스포츠 RSS + Google 뉴스 RSS(두산 베어스)를 *주제별 쿼리 여러 개*로 훑어
   ("두산 베어스", FA·계약·영입·트레이드, 인터뷰, 외국인·캠프·퓨처스, `베어스`+야구, 그리고
   스포츠동아 강산·스포츠조선 이종서·엑스포츠뉴스 김근한 기자 쿼리) 최근 3일 새 기사를 찾습니다.
   공식 발표·계약·트레이드·연합뉴스 기사를 반응·후속 기사(작별 인사·손편지 등)보다 먼저 받고,
   중복 URL과 같은 사건(제목 핵심 토큰 겹침 — 숫자·포수 같은 일반어만 겹치면 다른 사건)을 거른 뒤
   한 번에 최대 18건까지 날짜 최신순으로 `data/news-2026.json` 에 넣습니다
   (`--days` 기본 3, `--max-new` 기본 18).
2. **BEARS TV 영상** — 유튜브 공식 채널 RSS(+다음 BEARS TV VOD 목록 보조)로 새 영상을 찾습니다.
   - `H/L` 은 경기 하이라이트로, `잠실직캠` 등은 그 경기 직캠으로 연결
   - 그 외 콘텐츠는 업로드 날짜 기준으로 `research/bears_tv_content_2026.json` 에 추가
     (라벨 규칙: 두런두런 → `두런두런 EP.00` / `[대괄호]` 단어 / `[베어스티비]` 는 `|` 뒤 문구 / 그 외 제목)
3. **1군 엔트리** — KBO 공식 '선수 등록 현황'에서 최근 7일의 등록·말소를 `data/entries-2026.json` 에 누적
4. **새로 끝난 경기(3~10월)** — KBO 공식 라인스코어·박스스코어로 새 경기를 채우고 자동 태그·데이터 요약을 붙여
   `data/games.json`·`assets/data.js` 에 반영

바뀐 항목이 없으면 아무 파일도 쓰지 않고 exit 0 → 워크플로의 `git diff --staged --quiet` 검사에서 커밋이 생기지 않습니다.
직접 확인할 때:

```bash
python3 scripts/daily_update.py --dry-run            # 쓰기 없이 최대 3요청만
python3 scripts/daily_update.py --dry-run --max-requests 12 --skip games
```

## 2) 지난 시즌 수집 — `.github/workflows/backfill_season.yml`

Actions 탭 ▸ **베어스 로그 — 지난 시즌 수집 (backfill season)** ▸ *Run workflow* ▸ `year` 입력(예: `2025`) → 실행.

- KBO 공식 일정(두산 정규시즌) → 라인스코어·박스스코어 → 자동 태그(5+7종) → 박스스코어 기반 경기 요약
- YouTube 공개 검색 + oEmbed 검증으로 승리 = BEARS TV H/L·잠실직캠, 패배·무 = KBO 공식 하이라이트 매칭(없으면 빈 배열)
- KBO 공식 팀 기록(팀 타격·팀 투구), 1군 엔트리(2010년 이후만 조회 가능), 리그 전체 일정으로 두산 순위·승차 계산
- 출력: `data/season-{연도}.json` → `assets/app.js` 의 `loadSeason()`·`applySeasonDoc()` 스키마와 동일
- 모두 끝나면 `data/seasons.json` 의 해당 연도를 `available: true` 로 바꾸고 최신순 정렬합니다.
- 중간에 멈춰도 **매 5경기 체크포인트 저장** → 다시 실행하면 이미 받은 경기·영상은 건너뜁니다(`--resume` 기본).
  `--time-budget-min 100` 을 넘으면 스스로 멈추고, 워크플로의 커밋 단계(`if: always()`)가 진행분을 저장합니다.

```bash
python3 scripts/backfill_season.py --year 2025                       # 전체 수집(약 20~30분)
python3 scripts/backfill_season.py --year 2025 --limit 2 --no-entries --no-videos --no-records  # 가볍게 맛보기
python3 scripts/backfill_season.py --help
```

## 참고

- 이 스크립트들은 `.github/workflows/` 를 건드리지 않습니다. 워크플로 YAML 2개는 저장소의 `workflows-for-user/` 폴더에 둔
  그대로를 GitHub 웹에서 `.github/workflows/` 에 만들어 주세요.
- 개인 토큰·비밀값은 쓰지 않습니다(워크플로의 기본 `GITHUB_TOKEN` 의 `contents: write` 만 사용).
- 더블헤더가 있는 날짜는 경기 id 에 `-2` 가 붙고, 캘린더 칸에는 그날 마지막 경기를 대표로 표시합니다.
- KBO 기록실의 개별 선수 기록·수비 기록 표는 팀 필터 부분 포스트백으로만 조회돼 자동 수집에서는 스킵하고 팀 기록만 수록합니다.
