# 07h code-tools v2 — 구조별 1회 시험 (부모 전용)

`code-smoke-07h-01`, `/Users/toby/goal-code-smoke-01`. 독립 checkout에서만 실행한다. 이 표는 Sonnet 5.5 **high**, 07h/B30, **M0 → S0 → FR → CP** 각 1회(총 4회), serial이다. 재시도·분할·UNKNOWN 후 계속 없음. 01–06 파일럿 폴더는 소비된 기록이다. 재실행하지 않는다. 본실측에는 별도 승인이 필요하다.

- 표 SHA-256 `14064278333dec65e2835ddf595dc689ed3b48e665179453b6d72386eb8f9cae`
- shard 목록 SHA-256 `a8e9bb6ca46c6940e42af655bfe26bb32bde9cdb1350a67b49f200e83726ce0c`
- `docs/approvals/code-smoke-07h-01.json`이 위 해시, 절대 작업 폴더, 구조, 모델, effort, 반복/실행 수 및 Root 80을 고정한다. 각 shard 정의·native plan·oracle 등은 목록 해시에 포함된다. 일반 Goal 동의만으로는 v2를 열 수 없다. 캠페인의 일회용 shard 동의가 해당 Root 및 native release에 필요하다. 승인 파일만으로 실행되지 않는다.

## 사전 점검 / 실행

```sh
cd /Users/toby/pi/piwf-a9r-codetools
npm run test:build
bash tools/pilot/goal-pi-codetools.sh --check "$HOME/goal-code-smoke-01"
```

`Offline check passed`가 나와야 한다. 이 검사는 표와 미리보기를 바이트 단위로 재유도하고 승인·pre-consent W/R 관측·pinned converter·로컬 Docker를 확인한다. 후보 90파일은 **R**(읽기 전용), W는 여섯 파일의 kit뿐이다. 모델 또는 자격증명 요청 없음. Docker는 네트워크를 끄고 자기 nonce 컨테이너만 지운다.

부모가 위 조건을 읽고 진행할 때에만:

```sh
bash tools/pilot/goal-pi-codetools.sh "$HOME/goal-code-smoke-01"
```

Pi 안에서 `/workflow goal campaign SHARD-PLAN.json --stop-line 30` → **실제 동의 화면을 읽고**, `CONSENT-PREVIEW.md`의 표·샤드·한도·바인딩과 비교한다. 일치할 때만 **Run** 선택. Goal 작업은 고정 Opus 5.5 medium이며 세션 pin/sign-in은 실화면에 표시된다. 캠페인 동안 모델을 바꾸지 않는다. 기대 비용은 파일럿 06의 Sonnet $0.70–0.93/31턴을 구조별 턴에 비례 적용하고 Goal $0.34/run을 더한 **$4.295484–$5.26**; 운영 기대 범위는 **$5–15**. 상한 시나리오 **$624.1555** (run 최대 **$162.1867**): 턴당 936,000 입력 × $4/MTok + 64,000 출력 × $10/MTok, Goal 몫은 남은 Root 슬롯 × 3 × 과거 $0.09515/요청. Goal 몫은 측정 기반 시나리오이며 청구 상한이 아니다. `$30` 역시 **다음** shard 시작만 막는다. 확장 내부 물리 재전송은 SDK 호출 계수에 포함되지 않는다.

- `… campaign pause <id>`: 현재 shard는 마치고 다음 시작 보류. `… campaign cancel <id>`: 시작 중 launch와 Root 전송을 막고, 그 사이에 받은 run ID도 중단한다.
- 정리 미확인은 테이블에 durable fence로 남는다. 같은 표로 추가 Goal 작업을 시작하지 않는다. 정리 확인/원인 조사 후 부모에게 보고하고 표를 재사용하지 않는다. UNKNOWN은 확인된 총액과 봉인된 shard 전체 추정액 중 큰 값으로 한 번 정산한다.

## 도구·컨텍스트와 차이

- 원 07h B30 packet의 `task`/`answerSchema` 동일; `toolContract`는 한 턴 한 호출과 **65,536 UTF-8 bytes/명령**만 명시 추가. **90초/명령**, stdout **20 KiB**, stderr **4 KiB**, 각 prefix를 모델 결과에 별도로 내보내고 넘친 스트림에는 marker를 붙인다. 예전 6 KiB JSON 잘림을 사용하지 않는다. 07h MCP의 이중 JSON 이스케이프를 피하려고 평문 결과로 전달한다. 16 MiB raw flood backstop 유지. 치명적 timeout/kill 시 해당 역할의 컨테이너를 정리하고 도구를 닫아 남은 슬롯을 쓰지 않는다.
- 슬롯 **115초** = 명령 90초 + CLI 5초 + 준비/검증 여유 20초; 별도 소유 정리. 모델 턴 최대 **600초**, native driver 전체 약 **60분**, 캠페인 watchdog **75분**. 전체 시간 제한이 먼저 도달할 수 있으며 각 턴/슬롯의 최대치를 동시에 보장하지 않는다.
- 직렬화 context **6 MiB** / 결과 envelope **145 KiB**: stdout+stderr 24 KiB × 최악 JSON escape 6 + 1 KiB metadata. 30개 결과 wire 모두 + 초기 144 KiB(두 handoff 최대 64 KiB/edge 포함) + 프레이밍 16 KiB + 400 KiB assistant 호출 하나를 예약해도 6 MiB 미만이다. 별도 aggregate 제한은 실제 전체 이력에 적용한다. 보존 최대 256 MiB/run, 30일, 자동 삭제 없음.
- 설치된 Pi SDK의 Anthropic 카탈로그는 Sonnet 5.5 window **1,000,000 tokens**를 선언한다. **936,000 입력 + 64,000 출력**. 30개 최대 정상 UTF-8 스트림은 737,280 bytes다. 디코딩된 텍스트의 UTF-8 byte-fallback 추정·구조화 인자·프레이밍·확장된 signed thinking까지 송신 전에 검사하고, 최종 converter body도 검사한다. tokenizer 실측은 아니다. 30개 최대 출력 *및* 30개 최대 명령/생각을 한 문맥에 보장하지 않는다. 문맥 초과 시 자르거나 재전송하지 않는다.

## 채점과 결과

```sh
node tools/release/score-code-tools-07h.mjs --campaign "$HOME/goal-code-smoke-01" <campaign-id>
```

기존 07h bridge와 채점 기준은 그대로다. 부모가 scorer의 로컬 pin과 출력 경로를 확인한 뒤 실행한다. 미완료/UNKNOWN은 unscored, 새 답의 사람 skim/extras 판정은 pending이다. 원장은 `.pi/workflow-campaigns/<campaign-id>/ledger.json`, run 증거는 `.pi/workflows/<run-id>/goal-code-tools-*/`, 점수는 `code-pilot-scores/<run-id>/SCORE.json` (모두 smoke 작업 폴더 상대). 오프라인 테스트의 가짜 lane/Docker는 네 구조 모두 30개 결과와 handoff·증거→bridge 수집·형식 경로를 검증한다. 실제 high 모델, 청구, 채점 Docker 및 발견 성능은 이번 오프라인 준비에서 측정하지 않았다.
