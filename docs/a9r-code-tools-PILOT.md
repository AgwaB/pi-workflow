# Code-tools v2: 실제 07h 파일럿 — 부모 실행 절차

표: `code-pilot-07h-01` (table sha `ae43c591818b…`) · 07h(tornado 6.5.5 결함 후보) · `claude-sonnet-5-5` effort **high** · **S0**(solver 하나) · **2회 반복** · **B30**(도구 30회, 모델 턴 최대 31). 작업 폴더 `~/goal-code-pilot-01`(git 커밋됨). 유료 경로는 **이 바인딩 하나**만 연다: `@cortexkit/pi-anthropic-auth@2.6.0`(identity `89e3b46dea3e…`) / `claude-sonnet-5-5`, qualification `docs/qualification/QUALIFICATION-20261202.json`(sha `7f7fefc4f189…`). 다른 pin·identity·모델·qualification, 오프라인 fixture 바인딩은 정의 파싱·캠페인 시작·Goal 실행 경로·native factory(phase A/B)에서 계속 거절한다. qualification은 low/256 토큰에서 측정됐고 high effort·thinking 서명 재전송은 이 파일럿에서 처음 실측된다.

## 모델 입력(07h-claude-v1과 같은 구성)

- 첫 메시지: `PWF-ACTOR: solver\n\nTask packet (JSON):\n` + canonical packet. `task`·`answerSchema` 텍스트는 07h-claude-v1 B30 packet(`runtime/inputs/packet-B30.json`)과 바이트 동일, system prompt도 동일(`Complete the supplied task and return the requested JSON.`). `toolContract`만 이 sandbox의 실제 한도를 적는다: 명령당 20초, 모델에게 보이는 결과 JSON ≤6 KiB, 명령 ≤8 KiB(07h-claude-v1은 90초·stdout 20 KiB).
- `/src` = 07h 후보 트리 90파일(읽기 전용). upstream TLS key/cert 2개는 열지 않고 제외(기존 방식).
- 도구는 `sandbox_exec(command)` 하나. 시행(역할)마다 고정 이미지 컨테이너 하나: `--network none`, `--read-only`, `/tmp` 64 MiB, UID 65534, CPU 1, 512 MiB, PID 128, `--pull never`.
- high effort의 서명된 thinking 블록은 provider에 그대로 재전송하지만 증거에는 digest placeholder로만 저장한다(바이트 상한도 placeholder 형식 기준).

## 비용(`COST-ESTIMATE.json`; 청구서·결제 상한 아님)

- 기대값 **$5.70**(2회): 시행당 $2.28 = 07h-claude-v1 B30 실측 후보 평균(Claude Code CLI, Sonnet 5.5 xhigh, 3시행) + Goal 오케스트레이션 a9r 실측 $0.3806/run ×1.5. effort·전송 경로가 다르므로 참고치.
- 최악값 **$197.68**(2회, 런당 $98.84): 요청 상한 근거 — 31 턴 × (524,288 입력 토큰 × $4/MTok + 64,000 출력 토큰 × $10/MTok) + Goal 작업 (80−31) 요청 × 3 × $0.09515. 단가는 SDK 카탈로그(입력은 max(2×input, cacheWrite, cacheRead)).
- 권장 stop line `$30`: 정산 비용이 이를 넘으면 다음 run을 시작하지 않는다(실행 중 run의 상한은 아님).

## (i) 사전 점검 — 무모델·무네트워크

```sh
cd /Users/toby/pi/piwf-a9r-codetools
npm run test:build
bash tools/pilot/goal-pi-codetools.sh --check
```

세 단계가 모두 `[v]`이고 마지막 줄이 `Offline check passed (...goal-code-pilot-01)`여야 한다.
1. 파일럿 표 재유도: 07h 입력 pin → 모든 파일 바이트 비교, 캠페인 admission(qualified binding), 동의 미리보기 일치.
2. qualification 문서 검증과 사본 일치, 설치된 sign-in 확장 pin identity = qualification identity(자격증명 파일은 읽지 않음), 이 checkout의 `src/extension.ts`, CT Pi host/child cli, Docker 소켓.
3. pinned converter의 도구 surface + 고정 Docker 리허설(`--network none`, 자기 nonce 컨테이너만 정리, provider 요청 없음).

## (ii) 파일럿 Pi 실행 → 캠페인 명령 → 동의 확인 → Run

```sh
bash tools/pilot/goal-pi-codetools.sh
```

같은 점검을 다시 통과하면 `~/goal-code-pilot-01`에서 CT Pi host를 exclusive launch로 띄운다(`--no-extensions -e <pinned sign-in entry> -e <checkout>/src/extension.ts`, 자식 pi는 CT bundle, `PI_CODING_AGENT_DIR=~/.pi/agent`). Pi 안에서:

```text
/workflow goal campaign SHARD-PLAN.json --stop-line 30
```

Pi 세션의 현재 모델이 캠페인 `pin`(launch facts)으로 봉인되므로 캠페인 동안 `/model`을 바꾸지 않는다(바꾸면 다음 run 확인이 drift로 거절된다). 동의 화면에서 확인할 것(`~/goal-code-pilot-01/CONSENT-PREVIEW.md`와 같은 내용 + 실제 pin/sign-in):
- 제목 `Run this code-tools campaign (paid, qualified binding)`, `Table code-pilot-07h-01; 2 serial trials; 80 Root requests per trial`.
- `Estimated worst case $197.677524 … up to $98.838762 per run`, Stop line `$30.00`.
- `code-python-07h / S0 / anthropic/claude-sonnet-5-5 (high), deadline 3600000 ms`, `solver 30/31`, 턴당 600초, 슬롯당 25초.
- `Paid binding: @cortexkit/pi-anthropic-auth@2.6.0 (identity 89e3b46dea3e) claude-sonnet-5-5, qualified by 7f7fefc4f189`.
- 맞으면 **Run**. 다르면 Cancel.

진행 중 중지: `/workflow goal campaign pause <campaign-id>`(다음 run 시작 안 함) 또는 `cancel <campaign-id>`. UNKNOWN·정리 미확인은 자동 재시도 없이 캠페인을 멈춘다. 각 run의 Goal 오케스트레이션(Opus 5.5 medium)이 oracle만 읽고 끝내면 유료 단계가 시작된다.

## (iii) 끝난 뒤 채점 — 무모델, 로컬 고정 Docker

```sh
cd /Users/toby/pi/piwf-a9r-codetools
node tools/release/score-code-tools-07h.mjs --campaign ~/goal-code-pilot-01 <campaign-id>
# 또는 한 run만: node tools/release/score-code-tools-07h.mjs --run ~/goal-code-pilot-01 <goal-run-id>
```

- run custody의 `custody.json`과 `SHARD-PLAN.json`에서 plan을 독립 재컴파일하고, Root 측 scope 지문·영수증·정리 증명·live codec(정확한 컨텍스트 재직렬화)으로 증거를 검증한 뒤 최종 답만 꺼낸다. 미완료·UNKNOWN·불일치는 `unscored`.
- 채점은 07h-claude-v1 `runtime/`의 기존 코드를 해시 고정으로 그대로 호출한다: `answer_format.extract_final_text` + `run.validate_answer`(형식·strict JSON) → `scoring.stage_build/preflight/score_answer` → `scorer/score.py`(seeded, 결함 16·decoy 24, pyc 트리, 3회 다수결, early stop, 20초) → `sandbox/run_repro.py`의 고정 Docker(`--network none --read-only --cap-drop ALL`, 비루트, 1 CPU/512 MB/128 PID). 작업 디렉터리는 checkout `.tmp/score-07h-*`(종료 후 삭제), Docker CLI 설정은 빈 private 디렉터리.
- 새 답은 skim/extras/judge 판정 파일이 없으므로 07h 규칙대로 `pending`(provisional) 사유가 붙는다. 주 점수 확정은 기존 프로토콜의 검토 판정을 거친다.
- 검증: `node tools/release/score-code-tools-07h.mjs --rescore-07h c07hc1-B30-sonnet-xhigh-r1`은 기존 답(`final.txt`)을 같은 bridge로 재채점해 `parent-review-3`과 비교한다. 2026-12-02 실행: 25개 지표·credited 목록·docker runs 194 모두 일치, primary 0.25(=기록값), 81초, 남은 컨테이너 0.

## (iv) 결과 위치

- 캠페인 원장: `~/goal-code-pilot-01/.pi/workflow-campaigns/<campaign-id>/ledger.json`(run별 `goalRunId`, 상태, 정산 비용).
- run 증거(0700/0600): `~/goal-code-pilot-01/.pi/workflows/<goal-run-id>/goal-code-tools-<operation>/` — `custody.json`, `attempt/evidence/`(goal-paid-tools-v1 저널·blob, thinking은 digest만), `attempt/root/`(예약·영수증·최종 포인터), `docker/`(스테이징). 보존 30일, 자동 삭제 없음.
- Goal `$paid` 요약: run의 `tasks/*/goal-paid/*.json`(lane ledger usage → 캠페인 비용).
- 채점 결과: `~/goal-code-pilot-01/code-pilot-scores/<goal-run-id>/SCORE.json`(create-only; 답 원문·repro 원문은 쓰지 않음).

## 한계

- 첫 실측: high effort thinking 서명 재전송, 31턴 컨텍스트 성장, 턴 600초 상한은 qualification(low, 3턴)에서 검증되지 않았다. 실패는 format-failure/UNKNOWN으로 봉인되고 재시도하지 않는다.
- 07h-claude-v1과 도구 한도가 다르다(명령 20초, 결과 6 KiB, 512 KiB 컨텍스트 상한). 동등 비교가 아닌 파일럿이다.
- 숨은 thinking 바이트는 바이트 상한에서 제외되고 입력 토큰 사용량으로만 사후 검사된다.
- 비용 수치는 카탈로그 추정이며 OAuth 구독 청구·하드캡이 아니다. `sentCount`·stream-call 계수는 물리 전송 상한이 아니다.
