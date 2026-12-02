# Code-tools v2: 고정 전송 qualification 운영 절차

유료 경로는 **두 개의 고정 무해 명령만 실행하는 연결 검증**에 한정한다. 일반 Goal Code-tools 캠페인의 admission, native 실행, Pi 런처는 여전히 거부한다. qualification JSON은 관측 기록이지 캠페인 승인 파일이 아니다.

## 실행 순서

1. 이 checkout에서 `npm run test:build` 후 기본 dry-run을 실행한다. 인증 확장을 실행하지 않으며, 공개 converter만 macOS `sandbox-exec`의 네트워크·쓰기 차단 안에서 불러온다. 합성 fixture의 3개 unsigned body와 fake transport 왕복을 검증한다. `qualified: false`, `paidRequests: 0`이 정상이다.

   ```sh
   node tools/release/qualify-code-tools-binding.mjs > .tmp/code-tools-binding-dry.json
   ```

2. **승인받은 담당자만** 같은 checkout의 Node v24.22.2로 아래 명령을 실행한다. 로컬 Docker Desktop이 실행 중이어야 하며 CLI `/opt/homebrew/bin/docker`, Unix 소켓 `~/.docker/run/docker.sock`, 고정 이미지가 필요하다. 이미지 pull이나 로그인 설치는 하지 않는다. 사전에 `--check`를 실행해 Docker를 확인해도 된다. `PI_CODING_AGENT_DIR`, `PI_AGENT_DIR`는 설정하지 않거나 기본 `~/.pi/agent`와 같아야 한다. 운영자가 이미 연결해 둔 CortexKit Native 로그인을 사용한다. 인증 파일을 이 도구로 전달하거나 열거나 출력하지 않는다. 외부 preload(`NODE_OPTIONS` 등)나 제3자 확장을 주입하지 않는다.

   ```sh
   (umask 077; node tools/release/qualify-code-tools-binding.mjs --paid-confirm \
     > .tmp/code-tools-binding-qualification.json)
   ```

   Pi CLI를 띄우거나 프롬프트를 제출하지 않는다. checkout의 Pi SDK `DefaultResourceLoader`가 ambient discovery 없이 인증 확장 `@cortexkit/pi-anthropic-auth@2.6.0`의 고정 entry와 빈 qualification anchor만 명시적으로 로드한다. SDK 레지스트리에는 로컬 모델 설정 overlay나 Pi 자격증명 저장을 연결하지 않는다. 실제 인증은 pin 확장에 맡기고, 등록된 provider의 `streamSimple`을 v1 `goal-execution-extension-wire.ts`로 호출한다. Stock fallback은 없다.

   고정 `claude-sonnet-5-5 low`, 최대 3 stream calls, 턴당 출력 최대 256 토큰이다. `sandbox_exec`는 `echo probe-one`, `python -c 'print(1)'` 두 상수만 각각 한 번 실행한다. 마지막 턴은 이전 `tool_use`/`tool_result` 쌍을 보존하되 도구 선언 및 선택을 넣지 않는다. 출력 JSON은 단계, provider provenance, 응답과 replay의 구조, usage, v1 wire receipt, v4 outbound 관측 및 고정 Docker 결과를 담는다. 원본 provider body, 응답 텍스트, thinking 및 SDK 에러 문자열은 저장하지 않는다. 성공은 `status: "qualified"`, `streamCalls: 3`, 도구 성공 두 건, `cleanup: "confirmed"`이다. 실패하면 추가 모델 턴이나 `unsent` 재발급 없이 멈춘다. 결과만으로 자동 재실행하지 않는다.

   **동의 문구:** “Counted once per SDK stream call; provider-internal retries are not visible at this level.” 401 회전 재시도와 relay fallback은 v1과 동일하게 확장 내부 동작이다. 3회 상한은 물리 전송 상한이 아니다. `sentCount`는 v4가 보는 outbound 시도 이벤트 수이며 여러 채널이 동일한 전송을 관측할 수도 있다. 사전 실패이고 관측 0이며 취소되지 않은 경우에만 `unsent`로 분류한다. 청구 확정 영수증은 아니다. 합성 입력/출력 상한 가정으로 계산한 $0.601344는 예시이며 live token·과금 상한이 아니다.

3. `bash tools/pilot/goal-pi-codetools.sh --check`는 오프라인 합성 산술 표 및 같은 고정 이미지 Docker 리허설만 검증한다. 네트워크 없음, 읽기 전용 루트와 입력, 비루트, 자원 제한이며 자기 nonce 컨테이너만 정리한다. `--check` 성공은 provider qualification이나 유료 동의가 아니다.
4. 실제 07h 과제와 결함 재현 워크플로는 이 파일럿에 포함하지 않았다. `~/goal-code-pilot-01`은 기존 합성 표 그대로이며 Pi 캠페인 동의 또는 Run 단계가 없다. `COST-ESTIMATE.json`의 값은 합성 표 가정치다.
5. 기존 `tools/release/review-code-tools-07h.mjs`는 독립적으로 검증된 증거의 최종 답을 고정 formatter/validator로 **형식만** 확인한다. 결함 재현 실행, 기존 점수 재채점 또는 점수 비교를 하지 않는다.
