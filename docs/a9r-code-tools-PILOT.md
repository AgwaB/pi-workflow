# Code-tools v2 pilot 준비 — 유료/Pi 실행 차단

이 변경은 오프라인 준비만 한다. `--check` 성공은 설치된 **serializer 및 로컬 Docker 실측**을 뜻하며, 유료 동의나 provider qualification을 뜻하지 않는다. 원래 v2 admission/native/campaign 거부 경로는 변경하지 않았다.

## 확인한 전송 경로와 차단 사유

- 기존 `parallel-im-smoke/RESULT.md`의 유료 frame provenance는 `@cortexkit/pi-anthropic-auth@2.6.0`이다. v1 소스 경로는 `goal-execution-native-factory.ts`의 pinned extension binding → `goal-execution-extension-paid-lane.ts` → `goal-execution-extension-wire.ts` → 등록된 provider의 `streamSimple`이다. Stock `goal-execution-sdk-transport.ts`가 아니다. v1 Goal 요청 facade의 unsent re-issue는 outbound 관측 0, 사전 실패, 미취소 조건에서만 예약을 새로 잡는다. 이 관측은 전송을 **차단**하지 않는다.
- 설치된 extension의 public source를 확인했다. v1 stream-call ceiling은 물리 요청 상한이 아니다. 해당 버전은 송신 뒤 401 회전 재시도, relay fallback/recovery 등을 구현하고, `onPayload`는 signing, thread framing, gzip보다 앞에 있다. `maxRetries: 0`만으로 이 경로를 제한할 수 없다. 보내기 전에 1회 전송을 강제하고 실제 바이트와 upstream 영수증을 독립 확인하는 host port가 없으므로 `--paid-confirm`은 항상 실패한다. 운영 disclosure와 signed/redacted thinking replay 또한 미검증이다.
- qualification fixture는 고정 `claude-sonnet-5-5 low`, 3 모델 턴/2 도구 슬롯, 턴당 최대 출력 256 토큰, 합성 body/terminal 각 4096 B, 합성 입력 예산 8192 토큰(4096 B framing 여유 포함)이다. 바이트 예산은 live tokenizer 증명이 아니다. 3회 모두 한도 사용 시 **가정상** $0.601344 (입력 $24/MTok, 출력 $15/MTok); 청구/결제 보장 아님. 실행 가능한 paid 요청 수는 0이다. 실제 로그인, live stream, credential state, 실제 응답은 사용하지 않는다.
- 변환 전송 미리보기는 현 설치본의 public `dist/convert.js`를 사용한다. 고정 public source hash 및 OS 네트워크/쓰기 차단을 사용한다. 고정 bytes fixture는 synthetic unsigned body이며, actual OAuth payload가 아니다. fake transport 사용량·영수증만 대조했다. 마지막 턴의 도구 무선언 replay가 live API에서 허용되는지는 확인하지 않았다.

## 07h와 준비된 표

07h는 보안 취약점의 재현도 포함하므로 자율 실행 파일럿으로 구성하지 않았고 기존 repro를 재실행하지 않았다. 오프라인 review bridge는 독립적으로 검증된 v2 evidence의 최종 answer에서, 읽기 전용 경로 참조로 고정 07h formatter와 validator만 적용한다. 출력은 validity/count/digest이며 repro 실행은 0이다. `scoring.py`, Docker execution scorer, defect cards를 구동하지 않는다. 기존 수치와의 재채점 비교는 없었다.

`~/goal-code-pilot-01`의 `REQUESTED-TABLE.json`은 07h · Sonnet 5.5 high · S0 · 2회 · B30의 실행 불가 명세다. 동일한 슬롯 기하의 산술 과제가 `SYNTHETIC-SHARD-PLAN.json`에서 실제 v2 compiler로 두 shard로 생성된다(각 도구 30회, 모델 턴 최대 31회, Goal 예비 16회). `DEFINITION-PREVIEW.json`은 미리보기이며 Goal 실행 정의가 아니다. 가격과 비용 가정은 `PRICES.json`, `COST-ESTIMATE.json`, 동의 문구는 `CONSENT-PREVIEW.md`에 있다. 실제 비용, 승인, 순위 데이터가 아니다.

## 부모가 할 순서 (오프라인만)

1. 커밋과 미리보기를 검토한다. 기존 작업 폴더가 있으면 `--create`를 다시 실행하지 않는다. `npm run test:build` 후 `node tools/pilot/prepare-goal-codetools.mjs --verify`로 동일성 확인.
2. `node tools/release/qualify-code-tools-binding.mjs`로 3회 합성 요청의 바이트/해시를 확인한다. JSON을 파일로 보관하려면 stdout을 작업 폴더 아래로 redirection한다. 실제 provider 요청은 0이다.
3. `tools/pilot/goal-pi-codetools.sh --check`로 고정 public pin, 산술 계획, Docker Unix socket 및 로컬 이미지, broker의 `--pull never`/`--network none` 경로를 확인한다. 필요한 것은 고정 Node와 설치된 Docker Desktop 이미지이며 자동 다운로드하지 않는다. Docker 리허설은 고정 `echo`와 Python `print(1)`만 사용하고 자기 nonce만 정리한다.
4. Pi 또는 유료 qualification을 시작하지 않는다. 향후 무해한 과제에서만 물리 전송 사전 차단/영수증, 실제 replay와 프레이밍 한도, disclosure, 별도 동의가 입증되면 재검토한다. 이 문서는 유료 실행 절차나 승인이 아니다.
