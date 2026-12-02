# 과제 8 · 인증 구현 설명서

- 결과물 [공개 자기소개](https://t08-aboutme-passkeys.shapedmount64.chatgpt.site/)
- 소스 [과제 8 브랜치](https://github.com/jcg-luck07/T01-aboutme/tree/codex/task-08-passkeys)
- 비공개 메모와 검증용 계정 이름은 과제용으로 만든 가상의 자료입니다. 과제 1의 공개 소개는 원래 내용을 유지했습니다.

## ① 무엇으로 붙였나

WebAuthn 등록·로그인 검증에는 공식 프로토콜을 구현한 SimpleWebAuthn(`@simplewebauthn/browser`, `@simplewebauthn/server`) 라이브러리를 사용했습니다. 챌린지 저장·소비, 계정별 접근 제어, 세션과 패스키 관리는 앱에서 구현했습니다. 로컬은 SQLite, 공개 배포는 Cloudflare D1을 사용합니다.

## ② 왜 그걸 골랐나

WebAuthn 응답의 해석과 서명 검증은 라이브러리에 맡기고, 어떤 챌린지를 받아들일지와 누구에게 어떤 자료를 줄지는 코드와 SQL에서 확인할 수 있게 했습니다. DB에는 패스키의 공개키, 자격 증명 ID, 서명 카운터, 이름, 등록 일시를 둡니다. 개인키는 인증기에 남습니다. 로그인 뒤에는 `HttpOnly`, `SameSite=Strict` 세션 쿠키를 사용하고 HTTPS에서는 `Secure`도 적용합니다. DB에는 세션 값의 SHA-256 해시를 저장합니다.

## ③ 어디를 어떻게 고쳤나

| 흐름 | 소스와 처리 |
|---|---|
| 등록 | [`private/app.js`](../private/app.js)의 `ceremony()` → `POST /api/register/options`, `/verify` → [`lib/app.js`](../lib/app.js)의 `registerOptions()`, `register()`. 검증을 마치면 계정과 가상 메모 세 개를 만들고 공개키를 저장합니다. 추가 패스키는 기존 로그인 세션을 요구합니다. |
| 로그인 | `POST /api/login/options`, `/verify` → `sendOptions()`, `takeChallenge()`, `login()`. 5분 유효한 챌린지를 DB에서 한 번에 삭제하고, 등록된 공개키와 사이트 주소·사용자 확인 여부로 응답을 검증합니다. 성공하면 12시간짜리 세션을 발급합니다. |
| 로그아웃 | `POST /api/logout` → `route()`. DB의 세션을 삭제하고 쿠키를 만료시킵니다. |
| 비공개 조회 | `GET /api/private` 또는 `GET /api/accounts/{id}/private` → `currentUser()`, `requireUser()`, `route()`. 다른 계정의 주소는 `403`으로 거절하며 목록 SQL은 세션의 계정 ID로 제한합니다. |
| 패스키 목록·삭제 | `GET /api/passkeys`, `DELETE /api/passkeys/{id}` → `route()`. 삭제는 소유자만 가능하고 마지막 한 개는 보호합니다. 삭제된 패스키로 발급된 세션도 폐기합니다. |

## ④ 안 열리는 것을 확인한 기록

2026년 12월 2일 Chrome에서 로컬 서버와 공개 HTTPS 서버를 각각 검증했습니다. 두 환경 모두 아래 표와 같은 요청·응답 결과를 받았습니다. 새 브라우저 세션에서 공개 화면은 `200`으로 열렸고, GitHub 소스 URL도 인증 없는 HTTP 요청에서 `200`을 반환했습니다. 재현 코드는 [`test/passkeys.test.js`](../test/passkeys.test.js)에 있습니다. 검증용 패스키의 저장소는 Chrome DevTools의 **가상 USB 보안 키**입니다. A1·A2·B는 독립된 가상 인증기입니다. 실물 인증기는 이 실행에 사용하지 않았습니다.

| 검증 | 성공한 요청과 응답 | 거절된 요청과 응답 |
|---|---|---|
| 로그인 없이 조회 | 세션 A로 `GET /api/private` → `200`, 내 메모 3건 | 쿠키 없이 같은 요청 → `401`, `{"error":"패스키 로그인이 필요합니다."}` |
| 다른 계정 자료 | A와 B가 각각 `GET /api/private` → `200`, 서로 다른 메모 3건씩 | 세션 A로 `GET /api/accounts/{B}/private` 또는 세션 B로 `GET /api/accounts/{A}/private` → 각각 `403`, `{"error":"이 계정의 자료만 열 수 있습니다."}` |
| 일회용 챌린지 | 처음 `POST /api/login/verify` → `200`, `{"verified":true}` | 동일한 본문과 브라우저 흐름 쿠키로 재전송 → `400`, `{"error":"인증 요청이 만료되었거나 이미 사용되었습니다."}` |
| 패스키 삭제 | A1 삭제 후 A2로 `POST /api/login/verify` → `200`, `{"verified":true}` | 삭제한 A1로 새 챌린지에 서명해 같은 경로에 전송 → `401`, `{"error":"패스키를 확인하지 못했습니다. 등록된 패스키로 다시 시도하세요."}` |

- 계정 접근 차단 전후 A와 B 모두 메모 3건이 유지됩니다. 세션 A로 `GET /api/private?accountId={B}`를 보내도 `200`과 A의 원래 메모 3건이 돌아옵니다. `{A}`와 `{B}`는 테스트 계정 ID를 대신하는 표기입니다.
- 정상 서명은 `POST /api/login/verify`에서 `200`을 받았습니다. 같은 브라우저 흐름에서 서명 바이트를 바꿔 보낸 요청은 `401`을 받았습니다. 새 흐름에 이전 서명을 보낸 요청도 `401`을 받았습니다.
- `POST /api/logout` 후 예전 `Cookie: t08_session=[가림]`을 넣어 `GET /api/private`를 다시 요청하면 `401`을 받습니다.
- 마지막 패스키를 API로 직접 삭제하려는 요청은 `409`와 `{"error":"마지막 패스키는 삭제할 수 없습니다."}`를 받습니다.
- 로그인 전 HTML과 화면에는 메모가 없었습니다. 비공개 API의 응답 본문은 표 첫 행과 같습니다. 등록을 취소했을 때 화면에서 취소 안내가 나왔고 SQLite의 패스키 건수는 0건이었습니다.

### 실제 등록·로그인 값

서버에서 발급해 저장했던 서로 다른 챌린지입니다. 이 기록은 종료한 임시 검증용 DB에서 추출했습니다.

| 요청 | 챌린지 |
|---|---|
| `POST /api/register/options` · 취소 | `GvuqqYr99OIniu-8EV9j9hIoQgQmq5oJGoZMSHoweuU` |
| `POST /api/register/options` · A1 등록 | `o2VKnG6l--ByYV99CcRHeCFLNNhCuj1deWv2uWPftUo` |
| `POST /api/passkeys/options` · A2 등록 | `9fsCwLNCmOvl7ixf4ABS2qL0xZLJgWqqMMP458m1daI` |
| `POST /api/login/options` · 서명 실패 | `5mFXiv0eD2jE_aDHh-Qwxa_MY_tPpSXxH-p1skp_U88` |
| `POST /api/login/options` · 서명 성공 | `8va2u2o1KXv4hNN9eGlnT78C_5ZHNLeZGRnMvxQdpHE` |

공개 HTTPS 서버의 등록 챌린지도 A1 `AKJDIsg-CyZlYt5nzNVPe3ONfAztmahqxQ04QodODjY`와 A2 `NBPkE22DQmQnm_pcZoIHWkDul4BmHvNkLdSBrM33Xi8`이 서로 달랐습니다. 로그인에서는 서명 실패 요청 `kc_JMnan9KrdaPemRMXb4-qun6z05ZONrFM96bpWGaE`와 성공 요청 `aYlwQI5lk7tGyGP74ZEDgmOc-jK_1Nr9bgHSUz5QROc`이 서로 달랐습니다.

`POST /api/register/verify`가 실제 받은 A1 등록 요청의 필드입니다. 생략 표시는 값의 마스킹입니다.

```json
{
  "flow": "[가림]",
  "passkeyName": "가상 보안 키 A1",
  "credential": {
    "id": "[가림]",
    "rawId": "[가림]",
    "type": "public-key",
    "clientExtensionResults": {},
    "authenticatorAttachment": "cross-platform",
    "response": {
      "attestationObject": "[생략]",
      "clientDataJSON": "[생략]",
      "transports": ["usb"],
      "publicKeyAlgorithm": -7,
      "publicKey": "[생략]",
      "authenticatorData": "[생략]"
    }
  }
}
```

응답은 `201 {"registered":true}`였습니다. A1의 DB `passkeys.public_key`에는 `pAEBAycgBiFYICV24nqH7Xr2O7rusOPoQH4MtyjKtzbT6Q3TZyO9BpAP`가 저장됐습니다. 이 값은 COSE 공개키를 Base64URL로 표시한 것입니다. 로그인 서명 검증에 쓰이며, 브라우저 등록 요청에는 개인키 필드가 없습니다.

증거 화면 [로그인 전](evidence/01-로그인-전.png), [패스키 두 개](evidence/02-패스키-두-개.png), [삭제 후 남은 패스키로 로그인](evidence/03-삭제-후-로그인.png), [삭제한 패스키 거절](evidence/04-삭제한-패스키-거절.png).

## ⑤ AI와 나

- AI에게 맡긴 일 — 과제 지문을 바탕으로 코드, 브라우저 검증, 제출 문서 초안 작성을 맡겼습니다.
- 내가 직접 판단한 일 — 과제 1에서 만든 소개 페이지를 과제 8의 기반으로 삼고, 과제 8 구현과 GitHub 반영을 요청했습니다.
- AI 제안을 따르지 않은 일 — 이 작업에서 사용자가 채택하지 않았다고 밝힌 구현 제안은 없습니다. 제출 전 본인 판단을 반영할 수 있습니다.

## ⑥ 아직 못 막은 것

마지막 패스키를 서버 화면에서 지우는 것은 막지만, 등록한 모든 인증기를 잃거나 인증기에서 패스키를 전부 삭제하면 계정에 다시 들어갈 수 없습니다. 별도 계정 복구를 구현하지 않았습니다. 공개 가상 계정 생성 요청에는 사용자별 시도 횟수 제한도 없습니다.

## 짧은 확인 방법

1. **어디로 가나요** — 공개 결과물 주소를 새 시크릿 창에서 엽니다.
2. **세 단계 안에 무엇을 하나요** — 공개 소개를 확인하고, `비공개 영역 열기`를 누르고, 로그인 안내를 확인합니다.
3. **무엇이 보이면 통과인가요** — 소개 페이지는 바로 열리고, 비공개 영역에서는 가상 메모가 표시되기 전에 패스키 로그인 안내가 보입니다.
4. **안 될 때는 무엇이 보이나요** — 비공개 API를 로그인 없이 직접 열면 `401`과 `패스키 로그인이 필요합니다.`가 보입니다. 브라우저가 패스키를 지원하지 않거나 등록을 취소하면 화면에 이유가 표시됩니다.
