# 과제1 나를 소개하는 페이지

## 페이지를 보는 모든 사람에게 나를 알리기 위함.

## 공개하는 정보 범위
* 공개할 정보

 1. 이름
 2. 경험
3. 자격증

* 공개하지 않을 정보 (개인정보 유출때문)
1. 집 주소
2. 이메일 주소
3. 전화번호

## 과제 8 · 패스키로 여는 비공개 영역

- 공개 결과물: [자기소개 페이지](https://t08-aboutme-passkeys.shapedmount64.chatgpt.site/)
- 소스: [과제 8 브랜치](https://github.com/jcg-luck07/T01-aboutme/tree/codex/task-08-passkeys)
- 제출 문서: [인증 구현 설명서](docs/authentication.md)

### 로컬 실행

Node.js 22.13 이상에서 `npm ci`와 `npm start`를 실행하고 `http://localhost:3000`을 엽니다.
로컬 SQLite DB는 `.data/`에 저장됩니다. `npm run build`는 공개 배포용 Worker를 만듭니다.
공개 배포는 Cloudflare D1 바인딩 `DB`와 `drizzle/` 마이그레이션을 사용합니다.

### 검증

Windows에 설치된 Chrome을 사용해 `npm test`로 브라우저에서 검증할 수 있습니다.
다른 Chrome 또는 Chromium을 사용할 때는 `BROWSER_PATH`에 실행 파일 경로를 설정합니다.
자동 검증은 임시 SQLite DB와 브라우저 가상 보안 키를 사용합니다. 실제 기기에서 등록할 경우 두 번째 패스키는 첫 패스키가 저장 또는 동기화되지 않은 인증기에 등록합니다.
