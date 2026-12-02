# 코드 도구 v2: 내구 증거·오프라인 채점 연결 계약

이 문서는 `goal-paid-tools-v1` 전용이다. 기존 v1의 `$paid`, `persistWorkflowGoalPaidAnswerTexts`, `goal-paid-text-v1` 및 연구 집계는 변경하지 않는다. 새 모듈은 모델, Docker, 예약, 재시도, 실제 채점 프로세스를 자체 실행하지 않는다. 아래 호출은 승인·현재성·정산 검증을 대체하지 않는다.

## 1. Host custody와 API

```ts
// src/goal-paid-tool-evidence.ts
goalPaidToolScope(plan: ScienceCodeToolsPlan, custody: GoalPaidToolCustody): GoalPaidToolScope
goalPaidToolRequestId(scope: GoalPaidToolScope, frame: number, turn: number): string
goalPaidToolBlob(bytes: Uint8Array): { ref: GoalPaidToolBlob, data: Uint8Array }
createGoalPaidToolEvidence(path: string, scope: GoalPaidToolScope): GoalPaidToolWriter
writer.append(event: GoalPaidToolEvent, blobs?: readonly GoalPaidToolBlobInput[]): string // event SHA-256
writer.seal(outcome: GoalPaidToolOutcome): GoalPaidToolSeal
writer.close(): void
verifyGoalPaidToolEvidence(path: string, scope: GoalPaidToolScope, expectedSeal?: string): GoalPaidToolVerification
```

- 엔진은 승인·release 검증 후, 최초 효과 전에 run/attempt 전용 새 디렉터리를 할당한다. `path`는 **아직 존재하지 않는** 정규 절대 경로, 바로 위는 같은 uid 소유의 기존 `0700` 엔진 전용 디렉터리다. 신뢰할 수 없는 코드/컨테이너/사용자에게 그 경로나 쓰기 권한을 전달하지 않는다. 상위 경로는 신뢰된 호스트 custody 아래에 둔다. Node에는 `openat`/`renameat`이 없으므로 이 구현은 같은 uid의 악의적 동시 writer 또는 공격자 제어 상위 디렉터리와 공유할 수 없다. 동일 uid여도 다른 생산자는 이 경로를 변경하면 안 된다.
- `plan`은 reader/writer 모두 **독립적으로 검증한** `science-request-plan-v2` shard 계획이다. projection은 v2 역할과 봉인 한도를 재검사하지만 계획의 출처를 인증하지 않는다. `custody`는 run, attempt, generation, operation, capture/consent/profile/image/tool schema/context codec digest와 retention이다. digest는 소문자 64자리 hex(`sha256:` 접두사 제거). `contextFormatSha256`에는 요청 직렬화와 응답/도구 결과 framing 검증 코드 및 버전을 묶는다. request ID는 scope digest + 0-based frame/turn으로 결정되며 **기존 paid transport가 실제로 예약한 바로 그 ID**여야 한다.
- retention: `schema: 'goal-paid-tools-v1'`, `policySha256`(독자 ACL/백업/폐기 정책에 대한 해시), `expiresAtMs`, `maxStoreBytes`(64 KiB~64 MiB의 명목 파일 내용 한도). 상한은 34 모델 턴, 30 도구 슬롯, 최대 132 이벤트, 단일 blob 512 KiB, 메타 32 KiB, 승인된 context/assistant/result/text 한도와 브로커의 stdout 20 KiB/stderr 4 KiB를 적용한다. filesystem 블록 및 백업 할당량은 별도다. 엔진/운영자가 공간·보존 기간·접근 통제·폐기를 집행한다(모듈이 자동 삭제하거나 보존 기간을 연장하지 않음).
- `append`/`seal`은 **동기** filesystem 연산: payload는 digest 이름, 이벤트는 seq 이름, 파일은 `0600`, 영수증·payload 바이트는 전용 디렉터리 안에만 둔다. `.pending`을 독점 생성해 fsync하고, 정식 이름으로 rename 후 디렉터리 fsync 및 다시 읽어 검증한다. `seal`은 기존 접두 전체를 재검사한 뒤 동결한다. 새 blob만 `{ref,data}`로 공급한다(이미 저장된 digest는 참조만 가능, 한 호출당 같은 digest 한 번). 문자열의 strict UTF-8 직렬화나 바이트 prefix는 호스트에서 구성한다. 정규 metadata는 엄격하게 제한한다. 같은 디렉터리를 writer로 다시 여는 API는 없다.

## 2. 단계 4 멀티턴 순서

1. `mayStart`/현재 grant, 남은 Root/turn/tool 예산과 기한, 실제 context/토큰 상한, 비밀 미포함 여부를 확인한다. `model-intent { frame, role, turn, requestId, context, toolsEnabled }`를 성공적으로 append한 **이후**에만 기존 transport를 한 번 호출한다. fsync 동안 취소/시간 경과가 가능하므로 물리 dispatch 전에 guard를 다시 확인한다. 이 모듈 전후로 새 ledger 예약을 추가하지 않는다.
2. 알려진 정산이면 `model-end { disposition: 'known', receipt, contextSha256, usage, stopReason, output }`를 append한다. `receipt`는 기존 원장/transport 영수증의 **고정된 비밀 없는 바이트**다. 원래 영수증에 금지 필드가 있으면 승인된 projection의 버전과 원본 결합을 엔진에 봉인하고 scoring에 같은 projection을 공급한다(더미 영수증 금지). `usage`는 `input/output/cacheRead/cacheWrite` 확정 정수. `output`은 비어 있지 않은 종결 `text`, 정확히 한 `tool-call`의 허용 assistant/arguments 바이트, `format-failure`, 또는 `provider-refusal`. `format-failure.response`에는 안전한 assistant 응답(복수 도구 목록 등)의 정확한 전체/제한 prefix와 `observedBytesAtLeast`, `truncated`, `complete`를 담고, 원문 보관 불가 시 null; 정상 종결로 간주하지 않는다. `output-cap`이어도 원장에 확정된 사용량은 실제 값 그대로 보존한다. 알려진 사용량과 receipt 기록 실패는 모델 UNKNOWN으로 다시 쓰지 않는다.
3. 유효한 단일 tool-call일 때만 `tool-intent`를 append한다. `slot`은 역할 내 0-based이며 해당 model `turn`과 같다. `callId`/`arguments`는 직전 터미널과 동일, `command`는 브로커에 전달할 정확한 UTF-8 문자열 또는 검증 거부 시 null, `nonce`는 호스트 브로커의 역할 식별자. 단계 3 `openRole`은 in-memory nonce/role allocation만 만든다. 실제 준비/실행은 **intent 이후**, grant·현행성을 재확인하고 한 번만 시행한다. runner가 실행을 시작하지 않았음이 확실하면 `tool-end/not-dispatched`. 유효한 envelope의 잘못된 인자를 고정 `tool-denied`로 돌려줄 때는 `rejected/invalid-command`; `closed`, `role-busy`, `slot-limit`은 정상 거부 응답으로 치환하지 말고 실제 계약 위반 분류로 중지한다. `sandbox_exec` 명령은 이 모듈에서 파싱·실행하지 않는다.
4. `tool-end/ran`에 `exit/timeout/timeout-or-kill/output-limit/oom` 중 관측값, 시간을 기록한다. `exitCode`는 증명된 `exit`만; 신호를 모르면 null(137을 OOM으로 추정하지 않음). stream은 브로커의 `prefix` 바이트와 `observedBytesAtLeast`, `truncated` 및 `complete`(`sha256`이 있는 완전한 stream만)로 작성한다. prefix digest로 전체 스트림을 주장하지 않는다. `result`는 모델에 넣을 **동일한 callId가 포함된 정확한 직렬화 바이트**(미제공이면 null)다. `tool-end`가 commit되기 전에는 그것을 transcript에 넣거나 다음 모델 intent를 쓸 수 없다. 이후 모델 intent가 없거나 미전송 종결이면 그 결과가 provider에 전달되었다고 집계하지 않는다. timeout 등 non-exit 결과 이후 모델을 한 번 더 부른다면 먼저 확인된 `role-cleanup`을 commit하고 `toolsEnabled: false`로 발행한다.
5. 역할 nonce에 대한 브로커 `close()` proof는 `role-cleanup { frame, role, nonce, containerId, disposition }`로 append한다. `containerId`를 확인 못한 경우 null; `confirmed`와 `uncertain`을 구별한다. nonce가 intent에 기록된 역할은 확인된 cleanup 없이 다음 역할로 가지 않고 complete seal도 불가하다. 브로커 역할이 처음부터 사용되지 않았다면 cleanup 이벤트는 없다. 역할 전환 시 앞 역할의 terminal text만 handoff, 새 역할의 transcript는 빈 history로 시작한다. 모델이 정상적으로 일찍 제출할 수 있으며 할당량 마지막 턴은 tools를 노출하지 않는다.
6. terminal·정리 확정 후 seal하고 `finally`에서 writer를 닫는다. 엔진 settlement에 **독립적으로** seal digest와 final role/frame/turn/requestId/size/SHA를 보관하고, 따로 정산한 ordered receipt projection과 브로커 cleanup proof를 custody에 보관한다. 검증 대상 journal 하나에서 이 포인터나 projection을 재생성하여 대조하면 안 된다. 일반 로그/진행 UI에는 원문, raw path 링크, SDK 오류/임의 문자열 없이 상태·닫힌 원인·카운터·크기·해시만 노출한다.

**Context/비밀:** 컨텍스트 blob은 승인된 **정확한** provider-facing context 직렬화 바이트(HTTP headers, auth, 비공개 provider 필드, 저장이 금지된 숨은 추론 제외)다. 실제 wire가 재조립 불가능하거나 codec/checker로 byte-level 일치를 증명할 수 없으면 그 바인딩은 열지 않는다. 외부 scorer `checkContext`가 독립 봉인 plan의 초기 프롬프트, 정해진 handoff 바이트, 현재 역할의 assistant→result 쌍, `toolsEnabled`를 사용해 검증한다. `checkTool`은 assistant/arguments→command/result 프레이밍을 정확 재검증한다. **비밀 차단은 원문 수신/전송/저장 경계의 호스트 책임**이다. 의심 원문은 저장·전송·출력하지 말고 내용 없이 호스트 사고 절차에 알린다. 비밀 격리·삭제된 레코드는 채점하지 않는다.

## 3. 실패/확장 중단

| 사건 | 처리 |
|---|---|
| 전송 전 거부가 확실함 | intent가 있으면 `model-end/not-dispatched` → 가능한 정리 → `not-dispatched` seal. intent를 쓰기도 전에 요청을 막았으면 `stopped` seal. |
| 비용/ACK/전송 불명 | `model-end/unknown`과 무비밀 영수증(있으면), 소유 정리의 관측 결과, `unknown` seal. Root 보류·정산은 기존 transport에서만. |
| tool 실패/정리 불명, 또는 현재 writer에서 unresolved intent를 동결하는 경우 | 가능한 정리 후 `uncertain` seal. `pendingEffect`에 model/tool terminal 또는 role cleanup 결손을 남긴다. `uncertain`은 모델을 미사용이나 환불 가능으로 바꾸지 않는다. 이미 model UNKNOWN이 확정된 경우 seal은 `unknown`, 정리 결손은 `pendingEffect`. |
| known format 실패/거부 | 명시한 closed cause/stopReason으로 terminal을 쓰고 정리 후 해당 상태 seal. 추출/스키마 실패는 후처리의 `answer-invalid`이지 여기서 `format-failure`가 아님. |
| write/fsync/검증 실패 | writer가 poison된다. **어떤 append/seal 재시도도 하지 않는다.** 즉시 후속 효과 중지, 가능한 기존 소유 객체 정리/정산은 계속, 엔진에서 local evidence uncertainty를 별도로 남긴다. 다음 시작에서 검증만 한다. |
| 미봉인 접두 | `verify`의 `pending`은 효과 부재 증명이 아니다. `.pending`과 미게시 이벤트의 일부 blob은 독립 seal pointer가 없을 때 접두로 취급 가능. 독립 seal pointer를 받았는데 누락/불일치하면 `mismatch`. 같은 attempt를 열어 자료를 고치거나 모델/도구를 재생하지 않는다; 운영자 reconciliation을 기존 paid ledger 및 소유 proof에서 실시. |

SHA 체인은 내용 무결성이지 서명이 아니다. 마지막 이벤트/미봉인 디렉터리의 삭제와 미기록 crash는 suffix 증거 없이 구별할 수 없다. 점수에는 독립 seal pointer, 원장과 일치하는 usage/receipt/response, 정확한 context 및 cleanup proof가 모두 필요하다.

## 4. 오프라인 07h 연결 (별도 custody, 가짜 모델 전용 runner 연결)

오프라인 host는 새 `attemptPath` 아래 `evidence/`와 `root/`를 분리한다. `root/`는 기존 Goal Root 카운터를 사용하는 오프라인 예약, 원본 고정 영수증, 브로커 정리 관측 및 독립 seal/final 포인터를 보관한다. `readOfflineCodeToolsPointer`는 독립 검증한 scope와 이 Root 기록에서만 포인터를 구성한다. `offlineCodeToolsCodec`은 고정 합성 wire를 재생성하여 비교한다(모델이나 명령 재실행 없음). `collectGoalCodeToolsAnswer`까지 연결되어 있다. **2026-12-02 갱신:** 라이브 바인딩은 같은 Root adapter(`root/`)와 `custody.json`, `liveCodeToolsCodec`(thinking은 digest placeholder로 재직렬화)을 쓰며, `tools/release/score-code-tools-07h.mjs`가 독립 재컴파일한 plan으로 증거를 검증한 뒤 07h-claude-v1의 해시 고정 채점 코드(형식 검증 + `scoring.score_answer` 결함 재현 실행)를 고정 Docker에서 호출한다. §9 부모 결정에 따라 사람 사전 승인 해시 게이트는 이 bridge에 두지 않는다(아래 `scoreGoalCodeToolsAnswer`의 approvals 골격은 사용하지 않음).

```ts
// src/goal-code-tools-scoring.ts
collectGoalCodeToolsAnswer(pointer: GoalCodeToolsEvidencePointer, codec: GoalCodeToolsTranscriptCheck): GoalCodeToolsCollection
goalCodeToolsScoringPlanSha256(plan: GoalCodeToolsScoringPlan): string
scoreGoalCodeToolsAnswer(pointer, codec, scoringPlan, expectedScoringPlanSha256, bridge): Promise<GoalCodeToolsScore>
summarizeGoalCodeToolsScores(rows: readonly GoalCodeToolsScore[]): /* summary only */ unknown
```

- `pointer`는 §2의 엔진 settlement에서 읽는다. `codec`은 승인 바인딩의 고정 구현이고 scope의 digest와 일치해야 한다. 단순히 blob의 자체 SHA 일치를 검사하는 stub이 아니다. 검증 불일치/누락은 점수 없음. 유효한 비완료 seal도 원래 상태를 유지하고 미채점.
- 새 scoring plan은 **독립적으로 승인·고정**하고 digest를 호출자에게 공급한다. 동일 계획에서 범위를 수정해 digest를 다시 계산한 다음 자동 승인하면 안 된다. final SHA 및 plan/manifest/schema를 묶고 scorer bridge/빌드/이미지/규칙 digest를 고정한다. `approvals`는 final SHA에 묶인 정렬된 정확한 UTF-8 `repro` digest 목록이다. 단계 5의 명시적 **후처리 승인 해시 게이트**만 적용하며 07h 과제/라이브 역할의 새 제약을 만드는 것이 아니다. 범위 밖/미승인은 각각 `out-of-scope`/`review-pending`으로 분리되며, 그 답안 전체를 실행 채점 경로에 보내지 않는다. 이를 무조건 실행하는 원본 07h 점수로 표시하지 않는다.
- 기존 참조 루트는 `/Users/toby/pi/pi-workflow-analyze/reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1/` (`code-python-06h-claude-v1/scoring.py`는 계보 참조). 승인 bridge는 `answer_format.py:extract_final_text`/`run.py:validate_answer`를 호출해 공식 추출과 strict 원문 판정을 수행한다. `scoring.py:score_answer` → `runtime/scorer/score.py:run`을 재사용해 동일한 defect-card/control/위치/중복/majority 판정을 수행한다. 답안 수정/복구, 모델 판정, 과거 run/results/캐시 쓰기, score 코드 복제 금지. 원본 `scoring.py:main`을 실행하는 연결이 아니다. 고정 `resultSha256` 아래 별도 보관된 07h 판정 원문만 권한 있는 오프라인 검토자가 읽고, 보고는 ratio(0..1)·카운터·미채점 사유/분모만 표시한다.
- 별도 bridge를 자격 검증하기 전에는 **운영 호출 금지**. `score_answer(..., run_votes=...)`로 승인된 제한 실행기만 연결한다. 실제 `run_votes` 직전과 각 개별 실행 예약 시에도 전달할 `repro` 원본 바이트의 SHA와 RO로 staging해 마운트하는 **동일** 바이트, 고정 이미지/트리, 승인 digest를 검사한다. 모델 제출물/경로는 실행기 권한이 아니다. 격리/권한 및 concurrency=1, majority 3, ≤20초/회, 총 실행·벽시계/취소/정리 및 전체 후처리 quota를 실행기/호스트가 강제해야 한다. 사전 상한 계산에는 해당 build의 정상/대조·decoy·pristine 등의 모든 분기를 포함한다. 시간 초과/OOM/격리 실패는 결함 증명으로 세지 않는다. TS adapter는 상한을 admission에서 검증하고 넘기는 골격일 뿐 OS launch/wall cap을 대신하지 않는다. 테스트 bridge는 가짜이고 프로세스를 생성하지 않는다.
