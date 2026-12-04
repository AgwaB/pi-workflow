# 07h code-tools — 본실측 A안 (부모 전용)

`code-main-07h-01` · `~/goal-code-main-01` · 07h / B30 · Claude Opus 5.5, Sonnet 5.5, Haiku 5.5 **high** × S0/M0 × 3 = **18회**. 기존 시드 `70701`로 교차 순서를 생성하며 한 번에 한 shard만 시작한다. Goal 작업은 Opus 5.5 **medium**, shard당 Root는 Goal 작업 포함 80요청, native solver는 S0 31턴/M0 33턴이다. 원 도구 조건: 명령당 90초/65,536 UTF‑8 bytes, stdout 20 KiB / stderr 4 KiB 독립 prefix, 역할별 로컬 격리 컨테이너, B30. 과거 pilot·smoke 표는 소비됐으며 이번 절차에서 다시 시작하거나 변경하지 않는다.

## 1. 부모: Opus/Haiku qualification 실행, 검토 및 커밋

지금은 두 문서가 없어 표 생성과 `--check`가 거절된다. Sonnet은 기존 `docs/qualification/QUALIFICATION-20261202.json` (`7f7fefc4f189…`) 그대로다. 아래는 **부모가** 승인과 로컬 pin을 확인하고 실행한다. 3 SDK stream calls / 무해한 고정 명령 두 개 / low / 최대 출력 256인 같은 probe다. 각 모델의 qualify는 유료이며 자동 재시도하지 않는다. `--model …`만 쓰면 무전송 dry-run이다.

```sh
cd $HOME/pi/piwf-a9r-codetools
npm run test:build
node tools/release/qualify-code-tools-binding.mjs --model claude-opus-5-5 --paid-confirm --date 20261203
node tools/release/qualify-code-tools-binding.mjs --model claude-haiku-5-5 --paid-confirm --date 20261203
```

같은 고정 sign-in(`@cortexkit/pi-anthropic-auth@2.6.0`, identity `89e3b46dea3e…`)으로 성공할 때에만 `docs/qualification/QUALIFICATION-<model>-<date>.json`을 새로 쓴다. `qualified`·3번 known·올바른 모델/identity·tool-result pair·정리 confirmed를 검토한다. `shasum -a 256`으로 각 **파일 바이트**의 해시를 계산하고 `src/goal-code-tools-qualification-pins.ts`의 모델별 항목에 상대 경로와 정확한 SHA-256을 추가한다. 문서 파일과 그 두 pin을 함께 커밋하고 `npm run test:build`를 다시 수행한다. 디렉터리에 문서를 놓는 것만으로는 gate가 열리지 않는다. 실패하거나 UNKNOWN이면 원인 조사 없이 재호출하지 않는다.

## 2. 표 생성(no model) 및 정확한 승인 기록 설치

```sh
node tools/release/prepare-goal-codetools.mjs --create "$HOME/goal-code-main-01"
```

존재하지 않는 고정 workspace에만 생성된다. `SHARD-PLAN.json`, `COST-ESTIMATE.json`, `PRICES.json`, `CONSENT-PREVIEW.md`와 `OWNER-APPROVAL-CANDIDATE.json`을 검토한다. 기존 `docs/approvals/code-main-07h-01.json`은 owner 결정의 **실행 불가** pending 기록이다. qualification digest가 묶인 실제 표를 대조한 뒤, 부모가 정확한 승인 바이트를 설치하고 커밋한다:

```sh
cp "$HOME/goal-code-main-01/OWNER-APPROVAL-CANDIDATE.json" docs/approvals/code-main-07h-01.json
git add docs/approvals/code-main-07h-01.json
git commit -m 'Seal the owner-approved 07h main table'
```

생성과 승인 기록은 Run 동의를 대신하지 않는다. 동의 화면은 설치된 승인 파일의 SHA-256을 보여준다. 승인 기록의 shard-list hash는 정의·native plan·oracle·보조 verifier 입력의 경로/해시 및 비용 시나리오 파일을 포함한다. native와 verifier는 각각 사용할 캡처 바이트를 다시 대조한다.

- **기대 시나리오 $28.58–$32.00 / 계획 범위 $30–$50.** Smoke의 Sonnet high S0/M0 턴별 입력·출력·cache read/write 사용량을 모델별 SDK 카탈로그로 다시 계산하고 Goal 실측 범위 $0.56–$0.75/run을 더한다. Haiku는 턴의 합산 입력 100k 초과 tier를 적용한다. 같은 토큰·캐시 분포를 가정하므로 청구 예상 보장이 아니다.
- **최악 시나리오 $2,982.24 전체 / $302.76 최대 shard.** 모델은 모든 허용 턴에서 936k 입력 + 64k 출력, 높은 tier의 `max(2 × 입력, cacheWrite, cacheRead)` 및 높을 수 있는 출력 단가를 적용한다(Haiku 높은 tier 포함). Goal 몫은 남은 Root 슬롯 × 3 × 과거 $0.09515/요청이다. 전송 내부 재시도 및 청구 자체의 상한이 아니다. **$60은 다음 shard를 막는 정산선**이며 이미 진행 중인 shard를 자르지 않는다.

## 3. `--check` 후 Pi 실행, 실화면 대조, Run

```sh
bash tools/release/goal-pi-codetools.sh --check "$HOME/goal-code-main-01"
# 'Offline check passed' 이후 부모만:
bash tools/release/goal-pi-codetools.sh "$HOME/goal-code-main-01"
```

`--check`는 실제 qualification 사본/로컬 pin, 승인 바이트, 18개 W/R 관측과 세 모델의 converter·로컬 Docker 리허설을 확인한다(네트워크·모델 없음). Pi에서 `/workflow goal campaign SHARD-PLAN.json --stop-line 60`을 입력한다. `CONSENT-PREVIEW.md`와 같은 본문에서 표·shard 목록·승인 SHA, 모델/effort, pin/sign-in, 비용 시나리오·한도, 중지선이 맞을 때만 **Run**을 선택한다. 미리보기의 session pin/launch facts는 자리표시다. 실행 중 `/model`을 바꾸지 않는다. 캠페인/하네스 재시도 없음과 전송 내부 재시도 미계수는 별개다. 개별 최대 출력·명령과 누적 thinking이 한 context에 모두 들어간다는 보장은 없다.

- `/workflow goal campaign pause <id>`: 진행 중 shard는 둘 수 있으나 다음 시작 보류.
- `/workflow goal campaign cancel <id>`: 우선 durable 취소 기록 후 진행 중인 Goal 중지/정산. 표나 상태가 사라졌으면 표식은 먼저 남고, 분리된 행 정산에는 핀과 기록 복구가 필요할 수 있다. UNKNOWN 또는 정리 미확인 시 다음 shard를 열지 않는다.

## 4. 채점과 결과

```sh
node tools/release/score-code-tools-07h.mjs --campaign "$HOME/goal-code-main-01" <campaign-id>
```

기존 로컬 scoring bridge가 custody를 독립 재검증하고 07h 기준으로 채점한다. 결과: `.pi/workflow-campaigns/<campaign-id>/ledger.json`, `.pi/workflows/<goal-run-id>/goal-code-tools-*/` 및 `code-pilot-scores/<goal-run-id>/SCORE.json`(workspace 상대). 미완료/UNKNOWN은 unscored. 새 답의 human skim/extras 판정 전 점수는 provisional이다. 테스트 전용 qualification은 격리 복제본에서만 사용하며 실제 gate의 Opus/Haiku pin을 열지 않는다.
