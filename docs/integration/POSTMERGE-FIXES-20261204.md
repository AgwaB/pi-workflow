# Goal 통합 후 품질 마무리 (2026-12-04)

통합 기준 `7203763`. 배포나 유료 실행 없이 분리 worktree에서 수정하고 오프라인으로 검증했다. 이전 결과와 리뷰는 [통합 기록](A9R-INTEGRATION-20261204.md)에 남긴다.

| 항목 | 원인과 수정 | 회귀 검사 |
|---|---|---|
| HX F2 / HZ | 두 테스트는 합성 pin 트리에 없는 `@earendil-works/pi-ai`가 전체 조회 경로에서도 없다고 가정했다. 실제 `TMPDIR=/private/tmp`에는 상위 `/private/tmp/node_modules` symlink가 있었고, fixture 밖의 SDK 패키지가 첫 Node 조회 후보가 됐다. 패키지 자체가 일반 디렉터리라도 전체 후보 경로가 canonical 경로와 달라 제품은 의도대로 거절한다. 현재 의존성에는 subagent 0.8.4와 pi-ai 1.1.0이 설치되어 있으나, 오류는 두 테스트의 임시 디렉터리 상위 조회에서 발생한다. worktree의 `node_modules` symlink나 SDK 설치 버전이 원인은 아니다. 상위 조회에 SDK가 없는 임시 디렉터리를 선택하도록 fixture만 수정했다. 이 환경에서는 `/var/tmp`가 사용된다. | 수정 전 지정 환경에서 둘 다 `dependency @earendil-works/pi-ai is a symlink`로 실패. 수정 후 두 파일 11/11 통과. SDK peer fallback, 일반 peer 누락 거절, hoisted transitive hash/재검증, dependency symlink 거절은 그대로 검사한다. |
| R5-02 / R6-02 | `/workflow goal run`으로 저장 정의를 실행하면 기존 기록에는 `/workflow run …`이 캡처된다. 고정 `/workflow goal` 해시만 인정하던 분류는 다른 캠페인의 손상만으로 독립 Goal을 거절했다. 기록된 launch 명령 아티팩트의 경로·모드·바이트·해시를 검증하고 종류만 내부에서 사용한다. 정확한 shard ID 및 기존 출처 증거의 거절 우선순위는 유지한다. | `goal-iu-campaign-runtime.test.mjs`: `{}` consent 손상과 변조 명령, exact ID와 구 소속, 같은 ID의 독립 resume까지 검사한다. |
| R6-01 | 관측 `refreshRun`이 임시 lease 해제 후 자기 heartbeat를 남겼다. 이후 관측은 실제 감독자가 없어도 이를 살아 있는 감독으로 취급했다. 관측 lease의 heartbeat에 출처를 표시하여 해제 후 자기 heartbeat는 무시하되, 이전 실제 감독 heartbeat와 현재 watcher/lease/작업 프로세스는 인정한다. | `goal-jb-campaign-host-wait.test.mjs`: 시계 오프셋 없이 watcher와 lease를 제거하고, observer의 현재 PID heartbeat가 있어도 shard가 UNKNOWN 정산되는지 검사한다. |
| A9R2-02 | 정상 완료 뒤 경합으로 게시된 stop-intent를 캠페인이 실제 정리 대기와 구별하지 못했다. 엔진에서 새 run lease 아래 실행 및 확인 가능한 하위 실행의 terminal 상태를 확인한 경우만 intent를 해소한다. 실행 중이거나 원래 정리 lease가 바쁘거나 하위 실행 정리가 확인되지 않으면 계속 기다린다. | `goal-late-stop-intent.test.mjs`: intent의 링크 직전 완료를 삽입하고, 정리 lease가 있을 때에는 보존하고 해제 후에는 intent를 해소하는지 검사한다. 실제 running 상태에서는 lease가 없어도 intent를 보존한다. |
| A9R2-03 | CT 설정을 기준으로 합성 검사를 함께 건너뛰고, FileAuth 파서 import에도 fixture 조회가 수반됐다. HB-3과 합성 EN-F5를 일반 테스트로 실행하고, CT fixture가 필요한 EN-F5 컴파일 검증만 분리했다. FileAuth fixture 조회는 파서 import가 아닌 실제 qualification 진입 시 수행한다. | 두 CT 모드에서 HB-3, 합성 EN-F5 handoff·크기 제한, FileAuth 인자 거절을 실행한다. |

## 검증

`TMPDIR=/private/tmp`, 기본 umask `0022`, 지정 A9R/KI 비교 빌드(읽기 전용)를 사용했다. 실제 홈이 아닌 격리된 테스트 홈에서 검사했다. 검증한 코드 HEAD는 `40f5b18`이며, 다음 커밋은 문서만 갱신한다.

| 검사 | 결과 |
|---|---|
| `npm run check:scripts && npm run check:release-workflow && npm run check:public-surface && npm run typecheck && npm run build && npm run test:build` | 순서대로 모두 종료 0 |
| `node --test --test-concurrency=2 test/unit/*.test.mjs` (CT 설정 있음) | 4,852 통과 / 0 실패 / 21 skip |
| 같은 전체 유닛 명령 (CT 설정 없음) | 4,733 통과 / 0 실패 / 140 skip |
| `npm run e2e` | 12 통과 / 0 실패 (`no-external-actions` 통과) |

CT 설정 없음 실행에서도 HB-3, 합성 EN-F5, FileAuth 인자 검사가 통과했다. CT fixture가 필요한 EN-F5 컴파일 검사는 이 모드에서만 건너뛰었다. 임시 이동한 로컬 설정은 원위치에 복원했다.
