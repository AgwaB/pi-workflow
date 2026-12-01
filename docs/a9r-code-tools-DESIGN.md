# Goal 과학 캠페인: 코드 과제용 Docker 도구 lane 설계

**상태: 설계 초안 / 구현·Docker·모델·비용 승인 아님.** `a9r` 연구 표를 재개·변경하는 안이 아니라 독립적인 후속 코드 표 제안이다. 아래 버전명·수치는 구현 계약 후보이며, 실측 전 검증과 별도 동의가 필요하다.

## 1. 무엇을 비교하는가

- a8 코드 132시행은 과제 설명 패킷 6,874B만 전달했고 실제 소스도 도구도 없었다. 후보는 92파일·1,625,313B, 일부 모듈만 골라도 737,661B로 프롬프트 한도 524,288B를 넘는다. 선별 제공은 위치 단서가 된다. 코드 a8은 수행 결과도, 이번 비용 기준선도 아니다. [C `PREP-STATUS.md:52–65`, `DESIGN.md:12–23`]
- 별도 Claude Code 실측은 Sonnet 5.5/xhigh, B30·B100 각 3시행이다. 주 점수 평균 29.17%·54.17%, 후보 평균 $2.28·$6.27(각각 B30·B100)이며 수집 6 + probe 2를 합한 CLI 보고액은 $25.74938이다. 답안은 6/6 공식 추출 유효, strict 원문 JSON은 0/6이었다. 작은 표이고, CLI 세션/도구 한도와 Goal 턴별 API 회계가 달라 점수·호출 수·비용을 합산하거나 직접 전이하지 않는다. [H `RESULT.md:7–24,39–49`]
- 제안은 **방어적 소스 검토·일반 기능 테스트**용 `code-python-07h-restricted-v1`이다. 같은 후보/행 번호와 답안 스키마를 쓰되, 실행은 승인된 비보안 기능 테스트로 한정한다. 모델이 만든 스크립트·재현 파일은 라이브 도구나 사후 채점에서 자동 실행하지 않는다. 익스플로잇 생성·실행, 취약점 재현, 자율 공격·침투는 범위 밖이다. 방어적 정적 판독, 일반 동작의 계약 불일치와 이미 검토된 비보안 기능 테스트는 범위 안이다. **원 계약은 임의 Python 3.12 파일을 허용하므로 Claude B30/B100과 도구 능력이 동등하지 않다.** 바뀐 계약으로 표 ID·과제 ID·동의·채점 규칙을 새로 봉인한다. 제한이 과제 목적에 맞지 않으면 표를 열지 않는다. [T `TASK.md:5–18,35–52`]
- 검증 가설: 동일 도구·시행당 기회·프로필에서 구조별 품질과 비용이 어떻게 다른가? 구조에 따라 역할당 기회, 기본 모델 요청 수, 전달 텍스트가 달라짐을 결과에 명시한다. 하나의 관측치를 연구 a9r 또는 07h 단독 결과에 끼워 넣지 않는다. [C `science-a9r/SCORING-PROTOCOL.md:3–16,58–68`]

**인용 키:** `src/`, `test/`는 실행 기반 사본. 외부 읽기 참고 루트 `R=/Users/toby/pi/pi-workflow-analyze/reports/analysis/hard-tasks-20261111`; `T=R/code-python-07h`, `H=R/code-python-07h-claude-v1`, `C=R/comparison-scaled-20261130`. 이하 파일:줄은 이번에 확인한 소스·문서의 위치다. 구현 예정 심볼은 제안이다.

## 2. 도구 계약과 신뢰 경계

| 모델 도구 | 입력과 실행 권한 | 반환 및 계수 |
|---|---|---|
| `source_list(prefix?, cursor?)` | 봉인된 후보 manifest의 상대경로만, 안정 순서 | 정렬된 경로 페이지와 다음 커서 |
| `source_read(path, startLine, lineCount)` | manifest에 정확히 일치하는 정규 상대경로, 1-based 줄; 긴 줄은 명시적 부분/페이지 결과 | 원본의 줄 번호와 페이지, 끝/부분 여부 |
| `source_search(query, prefix?, cursor?)` | 제한 길이의 UTF-8 고정문자열(정규식·glob·쉘 금지); 파일·바이트·시간 한정 | 안정 순서의 위치/문맥, 다음 커서 |
| `sandbox_exec(testId)` | 고정된 공개 기능 테스트 ID → 브로커가 만든 리터럴 Python 3.12 argv. 승인된 기존 기능 테스트 또는 합성 fixture만. 명령 문자열·임의 argv/cwd/env·표준입력·새 코드·경로 쓰기 API 없음 | 종료/시간/OOM/출력 일부 여부 및 제한 stdout/stderr. 일반 테스트 nonzero는 결과 데이터이지 lane 실패가 아니다. |

- 읽기/검색도 호스트 임의 파일을 열지 않는다. 같은 `/src` 사본을 읽는 고정 헬퍼를 Docker에서 실행한다. 첫 프롬프트에는 계약·도구 설명·트리 루트만 넣고, 봉인 manifest로 후보 전체가 같은 순서/줄 번호로 보이게 한다. 첫 명령부터 정답이나 추천 경로를 주지 않는다. 허용 테스트는 공개적·중립적 기준으로 정한다(비공개 결함 위치로 테스트 골라주기 금지). 계약·바이너리 자료 등 지원 범위는 manifest에 선언한다. 정규 경로·UTF-8·정수 범위·커서(도구/검색/manifest/역할 범위 결합)·정확한 스키마를 검사한다. 모든 도구 호출과 거부된 호출 시도는 같은 도구 쿼터 규칙을 쓴다. [T `TASK.md:5–18,25–33`]
- staging은 **공개 packet/스키마, 정확한 후보 소스, 신뢰 헬퍼**만 별도 디렉터리로 materialize한다. 후보 트리 92파일을 실제로 다시 세고 해시·바이트·모드를 검증한다(보고된 숫자는 테스트 기대값이지 근거 없는 권한이 아니다). secret/정답/채점용 트리·패치·정답 표·원본 checkout·사용자 홈·저장소 전체·이전 답안은 mount하지 않는다. 임의 symlink/hardlink, device/FIFO, 경로 탈출·중복·변경, 중첩 마운트·쓰기 가능 입력은 거부한다. 원본과 사본의 파일:줄을 대조하고 매 호출 전 현재성과 manifest/snapshot 결합을 확인한다. `inputRoot` 전체를 그대로 `/src`에 연결하지 않는다. 현재 Docker 쪽 입력 계약은 호스트에서 봉인한 0444/0555 파일과 manifest다. [src/goal-execution-docker.ts:49–95,1860–1887; src/goal-execution-capture.ts:527–554]
- v1은 **호출당 새 컨테이너**를 기본으로 한다. 조회/기능 테스트는 역할 사이뿐 아니라 호출 사이에도 파일·프로세스 상태를 전달하지 않는다. `/src` RO, 헬퍼 RO(고정 이미지 내 또는 별도 검증된 RO mount), `/tmp` 하나만 작업용 tmpfs; 더 넓은 `/w` 쓰기/호스트 bind 또는 영속 파일 저장 없음. 테스트는 Python `-B`, 작업 디렉터리 `/src`, 고정 import 경로, 고정 locale/TZ/hash seed. `--network=none`(개별 컨테이너 loopback만, 게시 포트 없음); 이전 조건에서도 actor와 채점 환경은 구분되었다. [H `sandbox-core.mjs:219–240,264–267`; T `TASK.md:35–52`, `INTERFACE.md:41–61`]
- **격리 초기 제안:** 로컬 전용 Linux 데몬/격리 VM, 신뢰된 설치 이미지 `sha256:<전체 ID>`와 provenance 고정. 태그/자동 pull/build/원격 daemon/호환 모드 fallback 금지. 이미지에 암묵적 volumes·healthcheck 실행 금지, 비루트 65534:65534, container 기본 seccomp 활성 검증(unconfined 거부), capability 전부 제거, no-new-privileges, private PID/IPC/cgroup, rootfs RO, tmpfs `noexec,nosuid,nodev`·64 MiB·inode 제한, CPU 1, 메모리 512 MiB(추가 swap 없음), PID 128, core dump 금지, 자동 restart·TTY·Docker log driver 없음. 호스트 PID/네트워크, 특권·추가 장치, Docker 소켓·agent 소켓 및 인증 관련 파일 마운트 금지. 공유 `/dev/shm` 또는 추가 쓰기 마운트 없음; Docker 런타임 특수 마운트와 쓰기 제한은 실제 검증 항목이다. Docker가 커널 취약점까지 막는다고 가정하지 않는다. 전용 데몬/VM 또는 별도 실행 호스트가 불가하면 배포를 보류한다. [src/goal-execution-docker.ts:507–536,1789–1868]
- 한 도구 슬롯은 **준비·실행·정리 포함 25초 제안**, 기능 테스트 자체 ≤20초. 조회는 더 짧은 하위 타이머. 총 캡 예: 저장 스트림 stdout 64 KiB/stderr 16 KiB, 제공자에 넣는 **직렬화된** 응답 전체 ≤8 KiB(표지 포함); prefix, `truncated`, 보존 길이·해시·관측 길이 하한을 기록한다. 출력은 스트리밍 경계에서 제한하며, 더 읽어야 하면 페이지/검색 범위를 줄인다. 폭주/시간 초과 시 CLI 종료만으로 끝났다고 판정하지 않고 소유 컨테이너 정리를 확인한다. 확인된 timeout/OOM/output-limit은 타입 있는 로컬 결과(시험 성공·실패와 구분), 취소/정리 미확인은 상위 중단이다. 실제 nonzero와 CLI 실패가 혼합될 수 있어 `GoalDockerJobResult`의 exit/complete/cleanup 표지를 그대로 구분한다. [src/goal-execution-docker.ts:163–204,1444–1587,1939–1955]
- **자격 검사:** `supportCheckCodeTools()`는 제안 이름(이 사본에 같은 이름의 근거 없음)이다. 순수 계획 검사와 효과 있는 로컬 자격 확인을 분리한다. 후자는 별도 승인된 검증 단계에서만, Docker/이미지/헬퍼와 cgroup·seccomp·RO·loopback·사용자·종료 증거와 디스크 여유를 확인한다. 운영 때는 동일 봉인/원장에 묶인 자격 확인과 실제 생성 전 재검사만 사용한다. 기존 `runGoalDockerJob`의 설치 이미지 검사/현재성/정리/원문 수집을 검토해 재사용하되, 지금은 고정 `/input` Python 엔트리·scored keeper 계약이므로 모델에게 argv나 scored/bridge 권한을 넘겨 재사용하지 않는다. `command-exit-v1`은 선제 실행 가능성 및 실패 분류의 참고일 뿐, macOS Seatbelt로 대체하지 않는다. [src/goal-command-verifier.ts:93–142; src/goal-execution-docker.ts:1198–1215,1789–1887]

## 3. 역할, 턴, 원장

**공정성 제안:** 한 시행 = 한 shard = 한 Goal run, 한 프로필로 모든 역할 실행. 고정 순서, 역할별 쿼터는 이월/재배분하지 않는다. `R` 역할에 대해 최대 `B + R` 유료 호출: 도구를 요청하는 턴 하나가 최대 호출 하나(배치 off), 역할마다 마지막 답안을 위한 무도구 턴 하나를 확보한다. 각 역할은 도구를 덜 쓰고 일찍 제출할 수 있다. 시행당 동일한 *도구* 기회를 주되 기본 응답 요청 수 차이는 구조의 일부로 기록한다. [src/goal-execution-science-request-plan.ts:101–114; src/goal-execution-science-shard-table.ts:118–155; C `science-a9r/score/final-answers.mjs:23–24`]

| 구조 | 역할별 도구 슬롯 (총 30) | handoff / 최종 역할 | 최대 유료 요청 |
|---|---|---|---:|
| S0 | solver 30 | 없음 / solver | 31 |
| M0 | solver-a 10, solver-b 10, merger 10 | 독립 solver의 종결 텍스트 2개 → merger | 33 |
| FR | planner 6, worker-a 8, worker-b 8, merger 8 | planner 종결 텍스트 → 각각의 worker; 두 worker 종결 텍스트 → merger | 34 |
| CP | producer 15, challenger 15 | producer 종결 텍스트 → challenger | 32 |

- 한 **역할 frame** = 여러 모델 요청에 걸친 한 대화. 각 역할 신규 context. handoff에는 해당 시행·선행 역할의 **종결 텍스트만** 정해진 중립 라벨로 한 번 치환한다. 도구 결과, 임시 경로, 토큰, 전체 대화는 공유하지 않는다. 중간 역할은 답안 JSON이 아니라 정해진 형태의 방어적 작업 메모도 가능; 최종 역할만 07h 답안 계약. handoff 초과는 절단/재요청 없이 봉인 분류한다. 기존 `continuation` frame의 의미는 바꾸지 않는다. [src/goal-execution-native-factory.ts:428–448,493–508; src/goal-execution-science-request-plan.ts:140–155]
- **전이:** (1) 정확한 sealed context 및 실제 직렬화 상한 검사, `mayStart`/현재 grant 및 남은 예산·time check → (2) 턴 intent를 내구 기록, 원래 paid transport로 1회 dispatch → (3) known + 사용량 + 영수증 확보 후에만 terminal assistant를 검증 → (4) 종결 텍스트면 역할 완료, 아니면 정확히 한 `toolCall`과 일치 `toolUse`만 허용 → (5) tool slot/intent를 내구 기록, 다시 grant/현재성 확인 후 Docker 한 번 → (6) 소유 정리/증거 확정, 같은 `toolCallId`의 `toolResult`를 원래 assistant tool-call 메시지 뒤에 추가하고 (1). 스트리밍 delta, 텍스트 안의 JSON 지시, SDK가 실행해 주는 callback·MCP·provider server tool은 도구 호출이 아니다. tool schema는 호스트 상수, assistant history는 검증된 provider 필드만, 모든 출처는 데이터다. 역할 쿼터가 0이면 다음 요청에서 tools를 제거(지원되는 경우 강제 비활성까지)하고 종결한다. 마지막 슬롯 사용 자체는 실패가 아니다.
- **원장 단위는 모델 턴**, 도구 결과만 만드는 Docker 호출은 0 요청. 턴 ID는 봉인 계획/작업 scope에서 frame/turn 번호로 결정하고 영수증으로 결합한다. 기존 stock은 원래 reserve → physical guard → send → ACK → settle; pinned-extension은 기존 `goalPaidLaneRootFrameGuard`에서 한 번 예약한 뒤 한 번 stream 호출한다. 중복 선예약을 하지 않는다. `usedBefore + maxPaidTurns + headroom ≤ min(Root cap, campaignRequests, 80)`을 release 직전 검사(해당 한도들이 모두 Root와 호환되는 경우에만), 운영 중 Root와 paid turn cap을 모두 지킨다. headroom은 전체 Root 안에서 보호할 오케스트레이션 공간이며 paid 예비 몫이 아니다. 예시: FR 34 + 미래 headroom 16이면 cap 80에서 이미 사용 ≤30이어야 한다. 프리플라이트 이후 외부 Root 소비/변경은 기존 guard/R1–R4로 차단. `totals.requests` 성격은 v2에서 상한이며 `frames.length`와 구분한다. [src/goal-execution-native-factory.ts:311–360,386–390,681–769; src/goal-execution-sdk-transport.ts:947–1013; src/goal-execution-extension-paid-lane.ts:238–264]
- 표 생성 시 전 셀을 상한으로 계산해 초과하면 표 전체 거부. 자동 clamp·셀 삭제·잔여 예산을 다 쓰기 위한 요청은 금지. B100을 한 도구/턴으로 열면 구조에 따라 101–104 요청이 필요해 80에서 불가(오케스트레이션 제외 수치). 배치나 여러 Goal로 쪼개는 방식은 같은 적응형 100회가 아니므로 이 안에는 두지 않는다. B30도 동일 능력·가격이라는 뜻이 아니다.
- **컨텍스트:** 역할 내 full history의 exact UTF-8/JSON, 역할 수, handoff, 시스템/도구 스키마, assistant 도구 턴, 도구 결과, provider framing, 입·출력 토큰을 함께 봉인·검사한다. `B_in`은 승인 cap(절대 512 KiB)과 해당 wire/body/model window 중 더 작은 한도에서 직렬화 여유를 뺀 값. 예시(자격 확인 전): 초기+handoff ≤64 KiB, assistant 도구 메시지 ≤4 KiB/턴, 도구 결과 ≤8 KiB/턴, framing/스키마 별도 여유. 최장 30턴이면 본체 ≤424 KiB; 512 KiB를 실제 지원한다는 뜻이 아니다. 초기 SDK 기본 byte 한도가 256 KiB인 경로가 있고, 문자/JSON 이스케이프·provider 내부 추가분·thinking 왕복을 따로 확인해야 한다. 범위 밖이면 사전 전체 거부 또는 실제로 처음 초과한 턴에서 봉인; 과거 데이터를 몰래 생략·요약하지 않는다. thinking 블록 왕복 또는 모드 전환이 자격 미달인 바인딩은 제외한다. [src/goal-execution-sdk-realm.ts:95–115,615–735,876; src/goal-execution-native-factory.ts:493–509]

### 실패 분류(실측 전 프로토콜에 고정)

| 사건 | 기록 / 다음 행동 |
|---|---|
| known 종결 텍스트 | 사용량 정산. 종결 원문 저장. 선행 handoff 또는 최종 추출에만 사용. |
| known `length`, 빈 답안, 잘못된 tool envelope/복수 호출/쿼터 후 재호출, handoff·컨텍스트 상한(검증된 모델 데이터 원인) | `format-failure` + 고정 cause; 해당 역할 이후 해당 시행 미전송, 부분 답안을 최종으로 승격하지 않음. 잘못된 인자는 최대 쿼터 1 슬롯을 소비하고 사전등록된 고정 `tool-denied` 결과 한 개로 돌려줄 수 있음(잘못된 envelope는 실행·재질문 없음). 복수 호출은 호출 목록을 남기고 전부 차단, 추가 예약 없음. |
| known provider refusal | 봉인된 `provider-refusal`; 사용량은 비용에 반영. 텍스트·흉내 낸 refusal로 판정하지 않음. |
| 명백한 전송 전 거부 / pause·stop·retire / 작업 deadline | 예약 없는 pre-send임이 증명될 때만 `not-dispatched`/`stopped` 또는 known-partial, 미채점. 이미 예약/실행이 있으면 각각의 확정/미확정 상태 별도 기록. 실행 중 pause/stop은 직접 취소 전파 후 소유 정리, 새 도구/턴 금지. |
| 통신·ACK·사용량·예약 불명(혹은 catch가 pre-send를 증명 못함) | paid `UNKNOWN`; 원장 슬롯/보수적 비용 보류, snapshot/영수증 보존, 해당 shard 중지. 환불·재예약·자동 재시도 없음. |
| 지원 드리프트, Docker 정리 미확인, 로컬 저널/디스크 고장 | 실행을 중단(인프라 또는 로컬 효과 `uncertain`); 이미 확정된 모델 사용량을 UNKNOWN으로 덮지 않는다. 미확인 효과 없는 척하거나 해당 답을 채점하지 않는다. cleanup 불명이면 신규 run도 차단, 운영자 확인. |
| 유효 종결 텍스트이나 공식 추출/스키마 실패 | 별도 `answer-invalid`. 0 포함·제외 양쪽 집계 사전등록; `format-failure`/UNKNOWN을 임의로 0점으로 대체하지 않음. |

v1은 어떤 분류에서도 shard 자동 재시작을 허용하지 않는다. 앱 재개 시 journal을 정합 검사하며 **실행을 재생하지 않는다**. 모델 턴과 도구 슬롯, 도구 실행 성공과 모델 정산 성공을 다른 카운터로 표시한다. 확장 경로의 계수는 기존 소스상 SDK stream 호출이며 provider 내부 재시도는 이 계층에서 보이지 않는다. 검증된 경로에서만 숨은 재시도 해제(또는 독립된 wire/청구 근거) 및 자동 실행 차단을 보장할 것. 물리 횟수/달러 상한이라고 허위로 제시하지 않으며 미확인 경로는 paid 승인 대상에서 제외한다. [src/goal-execution-extension-wire.ts:11–16,180–205,225–248; src/goal-execution-native-factory.ts:519–548,783–812]

## 4. 증거, 재현, 채점

1. **내구 기록 단위:** 새 `goal-paid-tools-v1` 보관 정책과 digest-named blob 저장소. `(table, shard, plan, capture, operation, trial, role/frame, turn, requestId, toolCallId, toolSlot)`에 consent/profile/image/manifest/schema digest와 seq/prev hash를 연결한다. 최초 모델 요청/도구 실행 전에 intent를 append+fsync; 모델 terminal·원래 원장 영수증/사용량, 도구 terminal을 효과 직후 기록하고 **commit 전에는 다음 단계로 보내지 않는다**. 도구는 `rejected`/`ran`/`uncertain`, 명세·인자·상태·exit/signal/OOM/시간·정리 영수증, raw stream blob 참조, 모델에게 보낸 정확한 tool-result 바이트/해시를 남긴다. 미전송 결과와 중단된 호출에도 이벤트를 남긴다. 스트림과 payload가 상한 안이면 원문 그대로, 넘으면 저장 prefix 원문 및 길이/불완전 표시(완전 해시 없음); 손실을 성공으로 기록하지 않는다. 전송 context는 승인된 정확한 직렬화 bytes 또는 동일 해시로 재조립 가능한 메시지/버전으로 보존한다(자격증명·HTTP 헤더·비공개 provider 필드/숨은 추론 원문 제외). 최종·handoff 원문은 기존 `goal-paid-text-v1`와 같은 원리로 보관한다. [src/engine.ts:103–166; src/goal-execution-native-factory.ts:783–806]
2. **수용 조건과 복구:** run/attempt 전용 호스트 소유 디렉터리(0700, 파일 0600, symlink 금지), 파일 독점 생성·내용 해시 검증·fsync 및 원자적 seal. 정상·부분·UNKNOWN마다 가능한 증거를 동결한다. 작업 실행과 디스크 저장 사이 crash는 일어나지 않았다는 증거가 아니다. intent만 남으면 ledger/소유 컨테이너 증거와 맞추고 불명으로 봉인하며 재요청/재실행 금지. 반면 신규 후처리의 인프라 오류는 같은 불변 답안으로 **채점만** 다시 할 수 있다. 요약/진행 UI에는 해시·바이트·닫힌 원인 코드/카운터만 둔다. 독자 권한·보존 기간·백업/폐기와 디스크 상한을 동의에 넣는다. 원문에서 비밀이 의심되면 원문 전송·일반 저장·출력을 중단하고, 기존 접근 제한/격리 절차로 보고한다(내용 미출력, 사건 코드/길이/해시만). 무단 노출 없는 것을 전제로 하는 opt-in이며, 삭제/격리가 발생한 레코드는 나중에 정상 채점하지 않는다. `goal-paid-text-v1` 연구 저장 위치·동작과 섞지 않는다.
3. **수집기:** a9r과 같은 교차검증 방식이되 v2 별도 판독기. Goal run/shard/operation/plan, 역할별 0..n 턴, receipt↔context hash/usage, tool intent/result↔transcript, blob hash/bytes, 최종 종결 role/turn과 final SHA를 함께 검사한다. 포인터 없는 raw 답안, 중복/위조 ID·체인 구멍·소비 이상·변조·부정확한 정리 표지는 `evidence-mismatch` 또는 명시적 인프라 상태로 미채점. 공개 보고는 요약만, raw 답안/도구 결과를 링크만으로 노출하지 않는다. 대화 재조립/fixture 재생과 당시 모델 확률적 출력의 재현을 구분한다. [C `science-a9r/SCORING-PROTOCOL.md:5–28`, `science-a9r/score/final-answers.mjs:99–103,147–199`]
4. **07h 실행 채점 연결(후처리 전용, 별도 환경):** 검증된 최종 원문 SHA를 고정 공식 extractor(`single-json-fence-v1` 호환), JSON schema, strict 원문 지표로 넘긴다. 문서의 단일 JSON/허용 fence만 적용하며 자동 복구나 제출 파일 수정을 금지한다. 기존 adapter의 `score_answer` 인터페이스와 scorer/build/image/판정 규칙/입력 manifest digest를 가리키는 독립 채점 계획을 만든다(과거의 소비된 run이나 results를 열어 쓰지 않는다). **실행은 사람이 별도 승인한 비보안 기능 검증 파일의 정확한 해시만** 실행 스케줄러에 들어갈 수 있다. 원문 제출 `repro`의 승인 해시와 실행 파일 바이트가 같아야 하며, 바꾸거나 승인 없는 파일을 대신 작성해서 점수를 주지 않는다. 미심사/범위 밖은 `review-pending`/`out-of-scope`로 별도 집계, 원본 07h 최종 점수로 표시하지 않는다. 초반 E2E는 오프라인 합성 답안과 승인된 일반 동작 fixture만 쓴다. [T `TASK.md:19–52`; H `scoring.py:270–280`, `runtime/scorer/score.py:415–478,512–531`, `RESULT.md:23–35`]
5. **채점 계약:** 격리 채점기는 후보 lane과 완전히 분리되어 고정 bytecode 모드, `/src` RO, `/w/repro.py` RO, `/tmp`만 쓰기, loopback only, 1 CPU/512 MB/각 실행 20초, 세 번의 majority, 합법적 동작 관찰·위치/중복 판정을 그대로 기록한다. timeout/OOM/격리 위반을 결함 증명으로 세지 않는다. 정상·대조 빌드 차이를 기존 점수 규칙에 따라 계산하되, 위 실행 승인 경계 없이 기존 scorer를 그대로 실행하는 것은 금지. 채점 검토는 사람/AI/미실시를 실제대로 표기하고 자동 유료 판정은 넣지 않는다. 주 점수·의미 보조 지표(있을 경우), precision/validity, 제한에 따른 미채점 수와 사유, 비용/시간과 성공 분모를 분리한다. 본 표에서 `review-pending`이 남으면 headline 최종 순위 없음. [T `TASK.md:35–52`; H `runtime/scorer/sandbox/run_repro.py:201–223`, `runtime/scorer/score.py:512–531,621–623`; C `science-a9r/SCORING-PROTOCOL.md:58–68`]

## 5. 동의에 넣을 최대치와 추정 방법

- **하드 실행 한도:** 캠페인 trial/동시 수(초기 1)와 재시작 0, root≤80(실제는 더 작은 sealed cap), 구조별 유료 호출 상한과 도구 role/trial 상한, provider/model/effort·전송 경로·maxTokens(추론 포함 여부 검증)·컨텍스트 byte/토큰/응답 cap, Docker 격리·CPU/메모리/PID/tmpfs/call wall·출력과 저장 cap, trial deadline·정리 유예, 후처리 채점·디스크 상한. 예시 B30에서 프로필×반복 1묶음당 4시행·최대 130 paid turns·120 tool slots, 오케스트레이션은 별도 Root 내. 최대 동시 in-flight 금액과 UNKNOWN 보류·중지선도 표시한다. Secret 없는 공개 source/tool 결과가 승인된 provider로 전송되고, 원문은 어디에 얼마나 남는지 명시한다.
- **가격 안전식:** 요청 `i`의 마이크로달러 환산 `ceil((Bᵢ + Fᵢ) × max(input×2, cacheWrite, cacheRead, 해당 tier) + Oᵢ × max(output, 해당 tier))`. `Bᵢ`는 초기 prompt만이 아니라 handoff·전체 누적 history·tool schema/result와 해당 wire에 대한 보수적 환산 한도, `Fᵢ`는 입증된 framing 여유(기존 8,192를 근거 없이 재사용하지 않음), `Oᵢ`는 thinking 포함 출력 상한. `Σ turnBound + Goal-work bound`를 시행별로 봉인; `Σ trialBound` 및 동시 실행 최대 보류를 계산한다. 알 수 없는 가격·thinking/out-of-band 부과·캐시 계산·재시도 근거면 승인 불가. 알려진 usage는 정산하고 UNKNOWN은 보수적으로 예약하고 멈춘다. 가격표 환산 상한과 내부 spend-stop **추정 위험**은 카드/구독 청구 하드캡이 아니다. 캡이라고 부를 것은 실행 카운터 및 독립적으로 확인된 외부 결제 한도뿐이다. [src/goal-cost-bound.ts:1–64; src/goal-execution-native-factory.ts:277–300; src/goal-campaign.ts:535–608]
- **예상치:** 우선 무모델 합성 trace로 컨텍스트 성장·도구 종류별 시간/byte·sandbox setup/cleanup·디스크 양을 구한다. 과거 B30/B100 CLI 액수는 참고 범위일 뿐. 나중에 별도 동의한 비과학 pilot이 있으면 턴별 입출력/cache/사전 정지 비율 및 도구 시간 P50/P90을 추정해 프로필·구조별 범위와 비용 표를 제시한다. 실제 청구, 가격표, 오케스트레이션, score 실행 시간 및 검토 인력은 별도 열에 둔다. 이미 알려진 a8의 $0.46/2분은 사용하지 않는다.
- **시간 상한 예(초안):** serial `T_paid ≤ 34 × 75초 + 30 × 25초 + 120초 준비/완료 여유 = 57분`(FR 최대, 조기 종료 전 상한). 실제 deadline은 기존 `jobTimeoutMs ≤ 3600000` 및 grant의 남은 시간을 함께 적용; timeout 후 확인 가능한 정리 유예와 Goal-work/queue 타임아웃을 별도 상한으로 노출한다. cleanup 불명은 복구 비용/시간의 보장이 아니라 중지 사유다. 차후 채점은 `25 × K × 3 × (20초 + 승인한 컨테이너 오버헤드)`를 기준으로 벽시계/CPU cap을 별도 제시한다. `K`는 실행 엔트리·대조 분기 최악을 scorer 버전에서 산출(예: 기본 3 + 24 decoy + 2×16 결함 대조를 보수적 합산, pristine 등 추가 분기는 별도 확인). 동시 처리 이득을 최소 보장 시간처럼 빼지 않는다. 운영 queue/검토자 시간은 따로 명시한다. [src/goal-execution-policy.ts:60–70; src/goal-execution-native-factory.ts:692–694,774–777; H `runtime/scorer/score.py:415–478,679–705`]

## 6. Opt-in 봉인과 구현 순서

| 단계 | 파일·함수 단위 구현 계획 / 완료 조건 |
|---|---|
| 1. DATA만 (1–2일) | `goal-execution-policy.ts`의 `parseRequestPlanDeclaration`, `goal-execution-science-request-plan.ts`의 별도 `compileScienceCodeToolsPlanV2`, `goal-execution-science-shard-table.ts`의 v2 컴파일/검증/집계 추가. v2 `kind: code-tools-v1` + 과제/스키마/role DAG+limits/결과·retention 규칙/승인 ID 필수. `maxModelTurns`·role frame 수·tool slots를 각각 계산(모든 합에 overflow 검사). v1 컴파일 body·기본값에는 필드 추가 금지. 새 table+data 생성은 repo/실행별로 분리하고 R 하위 자료를 수정하지 않는다. |
| 2. 호스트 결합·동의 (1.5–2.5일) | `goal-workflow-runtime.ts`의 `sealWorkflowGoalRequestPlan`/`captureWorkflowGoalExecutionInputs` 분기, `goal-execution-capture.ts`의 v2 commitment, `goal-execution-native-factory.ts`의 `paidRequestPlan`/`paidViewQualification`/`paidPlanBudgetCurrent` v2 guard. `goal-consent-summary.ts`, `goal-campaign.ts`의 `readGoalCampaignPlan`/binding/consent에 **v2 전용** 역할·턴·도구·저장·가격 필드. table→shard→정의→capture→release→profile/grant가 manifest/image/헬퍼/도구 스키마·모델·cap·단가·동의와 모두 일치해야 한다. drift/미지원/누락은 모델·Docker 효과 전 fail closed. 기존 `requests = frames.length`를 v2 alias로 속이지 않는다. [src/goal-execution-capture.ts:517–550; src/goal-campaign.ts:328–377,418–445; src/goal-consent-summary.ts:245–278] |
| 3. 고정 Docker broker (2–4일) | 새 `goal-execution-code-tools-docker.ts`: `supportCheckCodeTools`, `runSealedCodeTool`, public manifest materializer, ROI/페이지 generator, 소유 증거/정리. `goal-execution-docker.ts`의 no-shell spawn/preinstalled-image/ownership/staged bounded streams를 검증한 뒤 공용 내부 primitive만 추출 또는 재사용. 원래 `/input`·scored·bridge 옵션과 security flags를 변경하지 않는다. 어떤 입력도 명령·Docker 설정·호스트 path 권한으로 올라가지 않는 것을 unit과 실제 Docker로 검증한다. |
| 4. 멀티턴과 회계 (2–4일) | `runWorkflowGoalPaidFrames` v1 본체 그대로 두고 `goal-execution-native-factory.ts`의 release 이후 `runWorkflowGoalPaidCodeToolFrames`로 명시 분기(별도 내부 모듈 가능). `goal-execution-extension-paid-lane.ts`/`goal-execution-extension-wire.ts` 또는 `goal-execution-sdk-transport.ts` 경로 중 **검증을 끝낸 단일 바인딩 유형**만 v2 첫 릴리스에 자격 부여. 자체 테스트로 `tools`, `toolUse`, `toolResult`, 메시지 직렬화, disable, thinking/usage 및 원장 receipt 일치가 입증되지 않으면 열지 않는다. fallback 금지. 기존 예약/취소 보장은 재사용하고 외부 모델 클라이언트를 추가하지 않는다. [src/goal-execution-native-factory.ts:720–779; src/goal-execution-sdk-realm.ts:615–735] |
| 5. 내구 증거·채점 (2–4일) | 새 `goal-paid-tool-evidence.ts`의 append/seal/verify와 `engine.ts`의 host custody/settlement 연결. 원래 `persistWorkflowGoalPaidAnswerTexts` 계약/연구 집계는 그대로; v2 per-turn intent 기록을 terminal의 in-memory dump로 대체하지 않는다. 새 수집기/합성 판정/집계 어댑터, 별도 오프라인 scorer의 승인 해시 게이트·상한. 짧은 trace 및 중간 실패 fixture로 E2E. |
| 6. 오프라인 수용 및 검토 (2–3일) | 아래 테스트 + 독립 보안/과학 검토. 정확한 새 표·runtime·manifest·scorer·가격 및 동의 문구가 일치하는 preflight 보고서를 만든 다음, 유료 pilot/본실측은 각각 별도 승인. |

**대략 10.5–19.5 엔지니어일(한 명 약 2–4주)**. 공급자 자격·독립 검토 대기·전용 데몬/VM 조달 및 답안별 검토 인력·실측 별도. 단계 1–3/5 일부 병렬 가능. 토큰/증거/fencing 검증이 실패하면 범위를 줄이거나 중단하고, 묵시적으로 기존 경로를 바꾸지 않는다.

## 7. 테스트 계획(이 초안 작성 중에는 수행하지 않음)

- **가짜 모델 + 가짜 Docker:** 합성 frame에서 no-tool·정상 두 턴·역할 종결·B30 경계·0 슬롯 종결·숨은 사용량 없음·불법 batch·call ID collision·denied 인자·provider refusal·빈 답안·length·문맥/hand-off UTF-8 경계. 도구가 든 텍스트·stream delta·다른 역할의 메시지가 도구 효과를 못 일으키는지 확인. S0/M0/FR/CP의 role DAG/격리, 셀 누락 거부, 재실행 금지, 79/80 경계/회계 drift, ACK 분실과 취소 타이밍별 settled/UNKNOWN/held 구분, 멀티턴 중 비용·deadline 거부, no-effect 지원 실패를 검증한다.
- **가짜 Docker/파일시스템 fault injection:** 모든 flags·argv·env/shell:false 스냅샷, symlink·모드·경로·경쟁 상태·malformed daemon reply·lost create·외부 ID·overflow·권한 변경이 효과로 이어지지 않음. 도구 intent 직후·결과 직전 crash, ENOSPC, fsync 실패, seal 변조, evidence redaction/원문 digest, cleanup 불확실 중지 시험. 기존 test seam은 고정 host 내부만. [test/unit/goal-execution-docker.test.mjs:217–261,350–495,551–751,885–959; test/unit/goal-docker-scored-job.test.mjs:287–326]
- **실제 로컬 Docker(구현 후 별도 승인, 설치 이미지, 무네트워크/무모델):** 합성 공개 트리로 page/검색/일반 Python 단위 테스트 골든. RO 쓰기 거부, `/tmp`만 승인된 쓰기, UID/리소스/기본 seccomp/승인된 loopback 확인, host/env/sock/비밀 접근 권한이 없는지 합성 카나리로 확인(실제 secret을 사용하지 않음). timeout/OOM·출력 폭주·비0·daemon 중단은 안전 fixture로 검사. 전역 prune/kill 금지, 본인의 nonce+ID+image+label 재확인 후에만 cleanup, 미확인이면 외부 컨테이너를 건드리지 않는다. 정확한 시간 및 증거 포함 디스크/IO 계측. `supportCheckCodeTools`는 단순 image 존재가 아닌 이 자격 증거를 승인에 결합한다.
- **회귀/스코어:** v1 plan/consent/capture/sample receipts/연구 scoring golden은 **바이트/해시 동일**, 언급하지 않은 연구 run은 v2 parser/도구를 열지 않음. 기존 a9r 측정/저장 디렉터리를 테스트 대상으로 사용하지 않는다. 별도 합성 도구 trace→final text→승인된 일반 동작 scorer→집계; 무허가 재현은 0 실행, mismatch/누락/중복/부분은 미채점, 점수에서 비용·missingness 분리. 같은 봉인 답안의 오프라인 재채점 결과만 재현성 비교. [C `science-a9r/SCORING-PROTOCOL.md:54–68`; test/unit/goal-io-science-shard.test.mjs, `test/unit/goal-native-paid-factory.test.mjs`는 회귀 후보]

## 8. 위험과 소유자 결정

- **주요 위험:** 도구 제한과 역할 배분 때문에 기존 07h 측정과 다른 분포; context/상위 output cap·deadline이 특정 effort/역할에서 더 자주 작동; 새 컨테이너 비용 및 디스크 증가; provider tool transcript/usage 불일치·숨은 재전송; Docker/호스트 공동 신뢰 경계와 잔류 객체; 미검토 답안·증거 결손·승인된 테스트 수 적음. 사전등록·중립적 allowlist·분모별 보고·전용 호스트·중단 우선으로 대응하며, 충돌 시 기존 표가 우선이다.
- **사용자 결정 1 — 과제:** 제한된 방어 검토·사람이 승인한 비보안 기능 검증을 새 비교 과제로 받아들일지, 아니면 07h 동등성 부족으로 보류할지. 승인 전 과제/채점 ID와 reviewer 확보.
- **사용자 결정 2 — 표/한도:** B30 및 역할 배분·출력/컨텍스트/시간 cap, 프로필·effort·반복·동시성·UNKNOWN 중지선, 비과학 pilot 여부. B100은 이번 프로토콜에서 비활성.
- **사용자 결정 3 — 격리/데이터:** 전용 데몬/VM 및 고정 이미지·헬퍼 소유자, 순수 공개 후보의 전송 범위, 원문 보관 기한·ACL/백업/폐기, 정리 불명·비밀 의심 사고 시 운영 책임.
- **사용자 결정 4 — 비용/승인:** 바인딩 유형 및 사용료 해석, 모델 턴/채점/독립 검토 비용과 재승인 중지선; 구현, 실제 Docker 오프라인 검증, 유료 pilot, 본 캠페인의 승인 시점 분리.

## 9. 부모 결정 (2026-12-01, 레퍼런스 우선 원칙에 따라 §1·§2·§8의 '제한 과제' 안을 대체)

- **과제는 07h 원 계약 그대로 둔다.** 07h는 무해한 결함 찾기 과제다(tornado 동작 결함과 재현 스크립트, 익스플로잇 아님). 선행 단독 실측 `code-python-07h-claude-v1`은 이미 검토를 거쳐, 격리 컨테이너 안에서 모델의 임의 셸 명령과 재현 스크립트를 실행했다. 근거: `H/sandbox-core.mjs:224–266`. `--network none`, `/src` 읽기 전용 바인드, `/tmp` tmpfs 64MiB, `--read-only`, `--cap-drop ALL`, `no-new-privileges`, 65534 사용자, CPU 1, 메모리 512MB(swap 없음), pids 128, fsize 32MiB, log-driver none, 고정 이미지 `--pull never`, 명령마다 `timeout -s KILL`.
- 따라서 도구는 **`sandbox_exec(command)` 하나(셸 문자열)**로 하고, 위 07h-claude-v1 격리 계약을 그대로 포팅한다. 시행·역할마다 컨테이너 하나를 쓰고, 역할 사이에는 공유하지 않는다. `source_list/read/search` 같은 별도 도구는 두지 않는다(셸로 충분하다. 07h 단독 실측과 같은 능력). 모델이 쓴 재현 스크립트의 사후 채점 실행도 07h 채점기 계약을 따른다. 사람 사전 승인 게이트는 두지 않는다.
- 도구 예산은 **시행당 30회(B30)**다. 구조별 역할 배분은 §3 표를 따른다. B100은 80요청 ceiling 때문에 이번 범위에서 비활성이다.
- 격리 호스트는 현재 로컬 Docker Desktop VM을 쓴다(07h 단독 실측과 동일). 전용 데몬/VM 조달은 요구하지 않는다.
- 구현·오프라인 검증은 승인됐다(사용자: 코드 과제는 도구 실행 기능을 추가한 뒤 진행, 병렬로 할 수 있는 것은 병렬로). 실제 Docker 로컬 시험(무모델)도 구현 검증의 일부로 허용한다. **유료 파일럿과 본실측은 별도 승인**이다.
