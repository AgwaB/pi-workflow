# A9R 통합 — 2026-12-04

## 범위와 이력

- 기준 스냅샷 `1a235f0` 위에 재생한 병렬 캠페인 엔진 38개 커밋(`587e7fa`): LF fork/할당, KS·KI 사전 시작/중단 복구, engine TODO r1–r6. 캠페인 shard는 캠페인 명령으로만 진행한다.
- 코드 도구 47개 커밋(`6ad932c`)을 `50916b6`에서 병합: 07h Docker 도구 lane, 모델별 qualification, 승인 표, 유료 프레임 정산, 리뷰와 채점 자료. 실제 Docker/모델/유료 실행은 하지 않았다.
- `de50bda`에서 `main`의 `20815ec`을 병합: `6854bb7` 일반 Goal 선택적 승인 및 번들 엔진 `0.8.4`. `main` 포인터는 그대로 유지했다.
- `d6444c7`: 기존 공개 표면 검사를 통과하도록 로컬 경로 표기를 정리하고 07h 도구를 허용된 `tools/release/`에 배치했다. 승인 표는 동일한 물리 경로를 SHA-256으로 고정한다. 기존 평문 경로 포맷도 검증 가능하나 둘을 함께 허용하지 않는다. 표 파일의 바이트 해시는 바뀌므로 기존 consent는 조용히 승계하지 않는다. 07h 분석 입력은 `CODE_TOOLS_07H_ROOT`로 지정할 수 있으며 읽기만 한다. `4a305ae`에서 교차 회귀 검증 및 동의 문구를 정리했다.

## 충돌 해결

| 파일/블록 | 해결 근거 |
|---|---|
| `src/extension.ts` 1: pause/cancel | pause는 다음 승인만 막고 진행 중인 shard는 완료하도록 둔다. cancel은 계획/상태를 다시 읽기 전에 지속적으로 기록하고, 이미 알려진 Goal의 stop intent를 호스트 정리 전 요청한다. release 보류, 승인된 starting 및 읽기 실패 안내를 보존했다. |
| `src/extension.ts` 2: 인자 | `continue --workers`, `--stop-line`, `resume`을 유지했다. `cancel` 분기는 detached v2 정산 전용이며 plan drift 시에도 기존 cancel이 유지된다. |
| `src/extension.ts` 3: 관찰/비용 | 과거 launch ID를 liveness로 쓰지 않는다. v1의 fork 종속 상한·재시도 증거를 유지했고, v2는 관측 Goal 비용과 이미 알려진 lane 비용을 합친 뒤 원장에서만 whole-shard UNKNOWN 상한을 적용한다. |
| `src/extension.ts` 4: wait | R6의 비용 추정이 없는 계획에 임의 deadline을 추가하지 않는다. 기존 v1 watchdog 및 v2 job deadline을 유지하고, v2 watchdog은 알려진 비용 증거를 잃지 않는다. |
| `src/extension.ts` 5: 다음 명령 | detached v2 cancel은 관찰·정산만 하고 반환한다. fork Run/Cancel 및 각 worker의 별도 resume Run을 보존했다. |
| `src/goal-campaign.ts` 1–2: import | LF/KS의 파일/증거 도구와 v2의 qualification·승인·manifest 도구를 모두 유지했다. |
| `src/goal-campaign.ts` 3: `stopWith` | partition tamper의 table verdict와 v2 `cleanup-unconfirmed`를 같이 지원한다. |
| `src/goal-campaign.ts` 4: step lock | v2 qualified shard 검사와 병렬 엔진 mutation lease를 같이 적용한다. v2는 ID 검증/정산까지 writer lease를 보유하고 cancel은 별도 control lease로 들어온다. |
| `src/goal-campaign.ts` 5–6: observe | cancelled v2의 open row를 binding 재평가나 resume보다 먼저 관찰한다. 기존 partition settlement 복구/예약 및 infra-restart를 유지한다. |
| `src/goal-campaign.ts` 7–8: launch/wait 실패 | ID는 post-start 검증보다 먼저 ledger/journal에 붙인다. 정산은 기존 journal fence와 동일한 단일 함수로 완료한다. v2의 UNKNOWN은 `max(관측 합계, sealed whole-shard bound)`이며 중복 합산하지 않는다. |
| `src/goal-campaign.ts` 9: control | 후속 캠페인 및 restart-release fence는 control lease 안에서 확인한다. v2 cancel marker는 durable write 후 starting signal을 취소하고, ledger는 그 뒤에 보고용으로만 읽는다. |
| `src/goal-campaign.ts` 10: publish | v2 승인 표/물리 경로와 재유도한 계획 확인을 continuation reservation 및 publication fence 앞/안에서 유지했다. |
| `src/goal-campaign.ts` 11: helper | LF fork와 continuation publication/retirement를 유지하고, plan 없이 동작하는 cancel helper를 별도로 붙였다. |
| `src/goal-campaign.ts` 12: shard 동의 | prestart void, 정확한 run ID, 시도 번호, control lease 및 일회용 MAC 정본에 v2의 pin/manifest·직전/직후 control 검증을 결합했다. |
| `src/goal-draft.ts` 1: imports | 실행 권한 스키마 및 일반 Goal 승인 설정을 함께 유지했다. 대화에서 지정된 sealed plan은 캠페인 명령으로 안내한다. |

`src/goal-workflow-runtime.ts` 자동 병합도 확인했다. code-tools route는 qualified live host 및 캠페인 confirm만 허용하고, 정확한 reference/native/oracle pin을 승인 전 관찰, capture, host lifetime, verifier에서 재확인한다. r4 기존 원본 호스트·중단·재개 admission과 root ID 확인을 우회하지 않는다.

## 일반 승인과 유료 Run

- `confirmGoalPreview`는 ordinary optional 설정에서 요약만 보여 주되, paid execution이 자신이나 캡처된 하위 Goal에 있으면 반드시 TUI의 정확한 `Run` 선택을 받는다. `paidApproval: "required"` 스키마와 기존 native paid admission도 유지했다. 일반 Yes, 화면 부재, Cancel 또는 닫기는 유료 승인이 아니다. paid Goal의 개별 in-place resume도 Run을 요구한다. 복구가 새 Goal을 만들면 새 preview를 통과한다.
- `workflowGoalCampaignCommand`의 신규/continue/fork와 `confirmGoalCampaignResume`은 optional 설정을 보지 않는다. v2 owner approval 문서는 별도 선행 자격일 뿐 Run을 대체하지 않는다. 다시 연 v2 store는 in-memory Run consent 없이는 start/resume을 호출할 수 없다. cancel 분기가 실행하는 step은 정산만 한다.
- 회귀: `goal-id-consent-single-decision`(paid, 자식 paid, 일반 resume Cancel), `goal-iu-campaign-runtime`(optional 상태의 신규 캠페인 Cancel), `goal-code-tools-live`(v2 Run/resume 화면 및 닫기, reopen 단독 시작 거절), `goal-draft`(일반 optional 대조), `goal-ih-consent-layout`(required 모드에서 Change 유지).

## 의존성과 검증

- `package-lock.json`은 `20815ec`과 동일하다. `package.json`의 의존성/번들 설정은 main의 `^0.8.4`와 동일하다. 차이는 A9R SDK worker asset manifest에 필요한 `build`, `test:build`, packed `tsconfig.json`뿐이다. main의 일반 `tsc` 명령으로 되돌리면 provenance manifest와 packed 재검증 입력이 사라진다. 실설치 `@agwab/pi-subagent` 버전 `0.8.4`. 현재 worktree의 무추적/ignore된 `node_modules` 링크만 사용했다.
- `TMPDIR=/private/tmp`, 기본 umask `0022`, 분리한 HOME/Pi/XDG, offline npm, 사용자 지정 read-only A9R/KI 이전 빌드와 07h fixture로 실행했다. 모델·유료 호출, 설치, 외부 네트워크, 배포, 프로세스 목록 조회는 하지 않았다.
- `npm run test:build`: 성공. `npm run validate`: 세 사전 검사, typecheck 및 build 성공; 단위 4,773개 중 **4,708 통과 / 54 실패 / 11 skip**. 54개 실패 이름은 `587e7fa`의 별도 archive baseline에서 같은 환경으로 모두 재현했다(38개 관련 파일, 128 통과 / 54 실패). 설치된 CT SDK layout/config 등 로컬 전제 및 SDK peer symlink 실패다. 첫 통합의 4개 추가 실패(일반 approval 변경, source 연결, v1 캠페인 consent golden)는 수정했고 남은 integration-only 실패는 없다. skip은 기존 비활성 JL 7개, 미구성 실제 CT SDK 2개, `3c343dc` historical fixture 없음 2개다. A9R/KI 요청 fixture 및 07h offline 회귀는 실행됐다.
- 초기 `check:public-surface` 실패 25건의 기준 비교: main 통과, parallel 5건, code-tools 20건. checker는 변경하지 않고 경로/도구 배치를 수정해 통과했다. v1 golden 원본은 code-tools 단독 archive에서 20/20 통과를 확인했다.
- `npm run e2e`: **12 통과 / 0 실패**, packed consumer와 bundled 엔진 포함, 외부 작업 시도 0. 첫 시도는 소스 수정 후 갱신되지 않은 `dist`로 packed bytes가 불일치했고, 최종 소스로 `validate` build 후 동일 E2E가 통과했다.

## 통합 검토 r1 후속 수정

- **A9R-01:** v2는 정확한 캠페인 consent를 확인한 뒤 control lease 안에서 취소 표식을 내구적으로 기록하고 starting 신호를 중단한다. 승계·저널·원장 조회는 그 뒤다. 판독 실패 시 취소 표식은 유지하고 가능한 실행 ID만 보고한다. 확인된 승계·fork는 별개 취소 대상으로 안내하며, v1의 승계 및 restart-release 규칙은 유지한다.
- **A9R-02:** 재연결 관측 watchdog은 정확한 Goal ID의 stop-intent를 원본 호스트 확인보다 먼저 기록한다. 쓰기 실패, 살아 있는 Goal, 정리 중인 stop-intent는 열린 행으로 남긴다. 중단이 확인된 뒤 기존 v2 whole-shard 규칙으로 UNKNOWN을 한 번만 정산한다. v1의 비용 추정 없는 계획에는 새 deadline을 추가하지 않았다.
- **A9R-03:** 이전 리뷰 JSON의 증거 링크는 당시 checkout의 저장소 내 경로·줄 번호를 보존하고 홈 경로만 `$HOME`으로 마스킹한다. 현재 07h 도구는 `tools/release/`에 있다. 통합 r1 검토 JSON에도 같은 홈 경로 마스킹을 적용했다.
- **테스트 환경:** CT SDK 및 그 경로 설정에 의존하는 테스트만 설정이 없는 경우 `initial SDK lane not configured`로 skip한다. 설정이 있는 경우와 잘못된 설정의 실패 동작은 유지하고, 독립 테스트는 계속 실행한다.

### r1 후속 검증

- `npm run check:scripts`, `check:release-workflow`, `check:public-surface`, `typecheck`, `build`, `test:build`를 지정한 순서로 실행해 모두 통과했다.
- 07h 읽기 전용 fixture를 사용한 `CANCEL-DRIFT`, `A9R-01`, `A9R-02` 오프라인 회귀 3개가 모두 통과했다. 과거 리뷰 JSON 9개가 홈 마스킹 외에는 `d6444c7` 이전 바이트와 일치함을 확인했다.
- `node --test --test-concurrency=2 test/unit/*.test.mjs`는 `TMPDIR=/private/tmp`, umask `0022`, 지정된 A9R/KI 이전 빌드 및 07h fixture를 사용했다. **SDK 설정 없음: 4,737 통과 / 2 실패 / 130 skip**(CT 의존 121개). **SDK 설정 있음: 4,858 통과 / 2 실패 / 9 skip.** CT 의존 테스트 121개는 모두 실행되어 통과했다. 마지막 skip 보완 후에도 설정을 복원하여 해당 native boundary 파일 6개 모두 통과를 확인했다. 두 전체 실행의 실패는 기존 HX F2 및 HZ 검사뿐이다. 이후 [post-merge 재현](POSTMERGE-FIXES-20261204.md)에서 작업 트리가 아닌 임시 디렉터리 상위의 `node_modules` symlink가 원인임을 확인해 fixture를 교정했다. 임시 이동했던 SDK 설정은 원위치에 복원했다.
- `npm run e2e`: **12 통과 / 0 실패**. E2E의 금지된 외부 작업 이벤트는 0이었다.

## 남은 위험과 미해결

- [엔진 TODO](../lf-review/ENGINE-TODO-OPEN.md)의 R5-02/R6-02와 R6-01은 [post-merge fixes](POSTMERGE-FIXES-20261204.md)에서 해소했다.
- [Pilot disposition](../review/pilot-gate-r1-DISPOSITION.md) / [Main-prep disposition](../review/mainprep-r3-DISPOSITION.md): S1/S2/S3/S5/CANCEL-DRIFT/CONSENT에 대응하는 코드·offline 회귀는 유지했다. S4(transport 내부 재전송은 stream-call 한도와 별도), S6/CTX(서명 thinking/context 및 중단), COST(가정치이며 stop line은 다음 shard에만 적용), 구형 custody 포맷 재채점 불가 및 과거 pilot 승인 범위를 그대로 남긴다. 현재 문서는 새 유료 실행 또는 승인을 부여하지 않는다.
- 패키지의 기본 표면은 main처럼 승인/qualification 문서를 포함하지 않는다. v2 live 확인은 신뢰된 checkout과 해당 환경의 qualification 필요 조건을 만족하지 못하면 차단된다. 실제 호스트, Docker 및 provider qualification은 이번 통합에서 재실행하지 않았다.

## Integration review r2 and parent fix (2026-12-04)

Review r2 (fix-scoped, read-only sol high ultrafast, $0.09) — BLOCKED. A9R-01, A9R-02 and A9R-03 are resolved.

- **A9R2-01** (major spend-risk), introduced by the r1 fix: `checkObservedLiveRun` swallowed v2 read failures for every run. A live run with no watchdog state could therefore be settled UNKNOWN on the next failed observation and drop out of cancellation.
  - **Parent fix:** only a run whose watchdog already holds the stop-intent (`v2DeadlineStops`) may ride over a read failure. Otherwise the failure propagates as in r1: the runner stops with the row open and the ID cancellable.
  - A source regression test is in `goal-code-tools-live.test.mjs`.
- **A9R2-02** (minor halt-only), resolved [post-merge](POSTMERGE-FIXES-20261204.md). The engine acknowledges a late stop-intent on a settled terminal run under its lease, without taking over active cleanup.
- **A9R2-03** (minor), resolved [post-merge](POSTMERGE-FIXES-20261204.md). HB-3, synthetic EN-F5, and the FileAuth argument checks now run without the local CT SDK config.

Owner direction: keep review rounds to a minimum, so no further round followed this one-line restoring fix.

Parent verification:

| check | result |
|---|---|
| check:scripts, check:release-workflow, check:public-surface, typecheck, build, test:build | all exit 0 |
| related campaign / code-tools / store tests, with config | 600 / 579 pass / 0 fail / 21 skip |
| full unit at 029864e, without config | 4869 / 4725 pass / 2 fail / 142 skip |
| full unit at 029864e, with config | 4869 / 4846 pass / 2 fail / 21 skip |

The 2 failures in both historical full runs are the HX F2 and HZ checks, now addressed by isolating the fixtures from ambient temporary-directory package resolution.
