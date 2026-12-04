# 07h B100 재실측 — 부모 실행 절차

**미승인. 이 준비로는 모델 호출을 시작할 수 없다.** `code-main-07h-b100-01` · `~/goal-code-main-b100-01` · 07h × Opus/Sonnet/Haiku 5.5 high × S0/M0 × 반복 3 = **18개 직렬 shard**. 시드 `70701`, 기존 qualification 세 pin, 기존 Docker 이미지·sandbox·채점 도구를 재사용한다. B30 workspace와 기록은 소비된 증거이며 변경하거나 재실행하지 않는다. B100 packet은 07h-claude-v1 `runtime/inputs/packet-B100.json`의 task/schema/contract를 사용한다. B30 v2와 같은 방식으로 한 턴 한 명령 및 명령 UTF-8 크기를 명시한다.

## 한도와 시간

| 항목 | B30 | B100 |
|---|---:|---:|
| 시행당 `sandbox_exec` | 30 | 100 (S0 100, M0 34/33/33) |
| solver 턴 상한 | S0 31 / M0 33 | S0 101 / M0 103 (역할마다 마지막 응답 1턴) |
| Root 요청 / 보호 headroom | 80 / 16 | 150 / 16 (Goal 작업 포함) |
| Goal job / native driver | 60분 / job − 1초 | 240분 / 239분 59초, driver 진입부터 |
| native plan trial 및 역할의 seconds 선언 | 3,500초 | 14,300초 (job보다 100초 적게 선언; v2 실제 wall guard는 driver) |
| 캠페인 watchdog | 75분 | 255분 (job + 15분, 관찰 시작 기준) |
| 모델 한 턴 / 명령 | 600초 / 90초 | 동일 (남은 job 시간이 더 짧으면 그 시간 적용) |
| 직렬화 context / 입력 추정 / 출력 | 6 MiB / 936,000 / 64,000 tokens | 16 MiB / 936,000 / 64,000 tokens |
| run-private 증거 상한 / 보존 기간 | 256 MiB / 30일 | 2 GiB / 30일 |

- M0의 동등 배분은 기존 역할 비중을 유지한다. 정수 나머지 한 슬롯은 먼저 오는 `solver-a`에 배정한다. 역할 간 슬롯 이전은 없다. Goal 작업은 그대로 Opus 5.5 medium이다.
- B30 실측은 평균 24.8분, 범위 12.1–34.7분/run. 선형 턴 기준 B100 약 **24–25시간/18회**(표 아래), 긴 context·도구 대기 편차를 위해 job 4시간을 둔다. 600초는 높은 effort의 개별 응답을 위한 기존 stall guard다. 모든 턴이 개별 최대 시간을 쓰면 job이 먼저 끝나므로 이론상 모든 턴·명령을 완료한다는 보장이 없다. watchdog 합계 76.5시간은 연속 관찰 시 취소 개시 시나리오이며, 정리 확인·오프라인 채점·중지/대기 시간의 하드캡이 아니다.
- 각 명령은 stdout 20 KiB + stderr 4 KiB, 100회 합계 2,457,600 bytes까지 표시한다. JSON 제어문자 escaping은 최대 6배가 될 수 있어 컴파일러는 `100 × 145 KiB` inline result 한도에 초기 프롬프트, 프레이밍, 최대 assistant 호출 1개를 더해 16 MiB로 검사한다. 실제 대화 전송 전에는 전체 wire bytes와 decoded byte-fallback 입력 추정을 각각 검사한다. 토큰 상한은 컨텍스트 창 1,000,000에서 출력 64,000을 뺀 값이며 SDK 창이 더 작으면 qualification gate가 거절한다. 정상적인 테스트 결과도 길거나 thinking이 누적되면 100회 전에 context-cap에 도달할 수 있다. 무음 잘라내기나 context 재설정은 없다.
- 증거는 직전까지 누적된 wire context를 턴별로 보존한다. `103 × 16 MiB`에 도구/응답 영수증·prefix·메타데이터 여유를 더해 shard당 2 GiB 이내로 제한한다. 실측치는 훨씬 작을 수 있으나, 표 전체 증거 상한 합계가 36 GiB이므로 작업 디스크에 그보다 넉넉한 여유를 확인한다. hidden thinking은 재생되지만 보존 증거에는 digest만 남는다.

## 비용·시간: 사용자에게 먼저 보여줄 값

아래는 **셀당 3회 소계**다. 정식 산식과 shard별 값은 workspace의 `COST-ESTIMATE.json`에 핀된다.

| 모델 | 구조 | 100회 소진 (USD) | B30 조기종료 비율 반영 (USD) | 시간 소진 / 조기 (h) |
|---|---|---:|---:|---:|
| Opus | S0 | 19.08–20.53 | 18.84–20.28 | 3.72 / 3.68 |
| Opus | M0 | 14.58–16.02 | 13.59–15.03 | 4.14 / 3.83 |
| Sonnet | S0 | 22.18–23.63 | 15.23–16.67 | 4.35 / 3.06 |
| Sonnet | M0 | 9.62–11.06 | 9.62–11.06 | 4.22 / 4.22 |
| Haiku | S0 | 3.63–5.08 | 3.63–5.08 | 4.22 / 4.22 |
| Haiku | M0 | 1.33–2.78 | 1.33–2.78 | 4.64 / 4.64 |
| **18회 합계** | | **70.44–79.09** | **62.25–70.89** | **25.30 / 23.66** |

- B30 `main-runs.json`·`ledger.json`과 `~/goal-code-main-01/.pi/workflows/.../attempt/evidence`의 실제 model-end usage만으로 [숫자 스냅샷](../tools/release/fixtures/code-main-07h-b30-usage.json)을 만들었다. 같은 모델×구조×역할의 3회 관측을 모아 fresh input·cacheWrite·output은 턴당 평균, cacheRead는 0부터 이전 턴 수에 비례(`합계 / 삼각수 합계`)한다고 가정한다. 입력 상한을 적용하고 Haiku는 fresh+cache 입력이 100k 초과하는 턴만 상위 tier로 계산한다. 조기 종료는 관측된 역할별 슬롯 소진 비율을 B100에 적용·반올림하며 최종 응답 턴을 유지한다(1,720 vs 1,836 턴). 캐시 만료·prefix·턴 길이·timeout은 달라질 수 있다. 시간은 같은 셀의 관측 경과 시간 / 관측 턴의 비율을 적용하며 긴 context 지연과 채점은 별도다.
- Goal 작업은 B30 원장 정산에서 해당 턴별 catalog solver 비용(µUSD 반올림)을 뺀 **$0.333–$0.813/run**을 두 시나리오에 더했다. 구독 청구액 견적이 아니다.
- **최악 시나리오 $8,966.40 전체 / $916.52 최대 shard.** 모든 solver 턴에 936k 입력 + 64k 출력, 높은 catalog tier의 `max(2 × 입력, cacheRead, cacheWrite)` 및 최대 출력 단가를 적용한다. Goal 작업은 `(150 − solver 최대 턴) × 3 × 과거 $0.09515/요청` 시나리오다. 전송 내부 재시도나 실제 청구의 상한은 아니다. **제안 중지선 $120**은 다음 shard만 막으며 진행 중 shard의 비용을 차단·상한 설정하지 않는다. UNKNOWN 또는 정리 미확인 시 재시도 없이 멈춘다.

## 부모: 생성 → 사용자 승인 → 확인 → 실행

1. 체크아웃에서 `npm run test:build` 후 아래 **한 명령**으로 생성한다. 존재하지 않는 고정 workspace에만 생성되므로 이미 생성됐으면 이 명령은 건너뛴다.

   ```sh
   node tools/release/prepare-goal-codetools.mjs --create "$HOME/goal-code-main-b100-01"
   ```

2. 18개 교차 순서와 W/R 입력, 비용·시간·중지선, `CONSENT-PREVIEW.md`, `OWNER-APPROVAL-CANDIDATE.json`을 검토한다. workspace 후보는 **pending 표시가 있는 검토본**이므로 그대로 복사해도 실행되지 않는다. `docs/approvals/code-main-07h-b100-01.json` 역시 pending 상태다. **사용자가 정확한 표와 비용/최악 시나리오/중지선에 명시 동의한 후에만** 부모가 실제 결정 문구로 실행용 후보를 발행하고 설치한다. 생성기와 diff 검토 단계에서는 pending 파일을 건드리지 않는다.

   ```sh
   WS="$HOME/goal-code-main-b100-01"
   OWNER_LABEL='owner YYYY-MM-DD (실제 사용자 결정과 중지선 기록)' # 실제 날짜·결정으로 바꾼다
   APPROVAL_TMP=$(mktemp -d)
   node tools/release/prepare-goal-codetools.mjs --approval-candidate "$WS" "$OWNER_LABEL" > "$APPROVAL_TMP/OWNER-APPROVAL-CANDIDATE.json" &&
     install -m 0644 "$APPROVAL_TMP/OWNER-APPROVAL-CANDIDATE.json" docs/approvals/code-main-07h-b100-01.json
   ```

   부모가 승인 파일의 표 SHA·shard 목록 SHA, workspace bind와 승인자를 검토하고 승인 파일만 커밋한다. `shasum -a 256 docs/approvals/code-main-07h-b100-01.json`으로 실제 승인 SHA를 따로 기록한다. 생성된 미리보기는 승인 SHA를 일부러 포함하지 않는다.

3. `bash tools/release/goal-pi-codetools.sh --check "$WS"`. pending이면 1/3에서 `GOAL_CODE_TOOLS_APPROVAL_REQUIRED`가 나오는 것이 정상이고 qualification/Docker rehearsal은 실행되지 않는다. 승인 설치 뒤 **세 단계 전체 PASS**가 필요하다. 그 다음 부모만 `bash tools/release/goal-pi-codetools.sh "$WS"`를 실행한다. Pi 안에서 `/workflow goal campaign SHARD-PLAN.json --stop-line 120`을 입력하고 실제 동의 화면의 표·shard 목록·승인 SHA, 모델/effort·sign-in·비용/시간/한도를 대조한 뒤에만 **Run**을 선택한다. 실행 중 `/model`을 바꾸지 않는다. `/workflow goal campaign pause <id>`는 다음 shard 시작을 보류하며, `cancel <id>`는 취소 기록 후 진행 중인 Goal을 중지·정산한다. 정리를 확인하지 못하면 다음 shard를 시작하지 않는다.

4. 실행 완료 후 `node tools/release/score-code-tools-07h.mjs --campaign "$WS" <campaign-id>`로 독립 custody 확인 후 채점한다. UNKNOWN/미완료는 unscored. 비공개 증거는 `.pi/workflows/<run-id>/goal-code-tools-*/`, 원장은 `.pi/workflow-campaigns/<id>/ledger.json`, 결과는 `code-pilot-scores/<run-id>/SCORE.json`에 남는다. 검토 전 점수는 provisional이다.
