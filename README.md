# Offline PDF Tool

인터넷이 차단된 PC에서 대용량 스캔 PDF를 압축·분할·병합하는 브라우저 도구입니다. 런타임에 CDN을 쓰지 않고, 입력 파일을 서버에 전송하지 않습니다.

## 폐쇄망에서 사용

GitHub Releases의 **pdf_tool.html** 하나만 내려받아 대상 PC의 Chrome 또는 Edge에서 엽니다. ‘오프라인 엔진 내장됨’ 표시를 확인하세요. 파일 하나에 화면·스타일·로직·PDF 엔진·워커가 포함되어 있습니다. 브라우저/기관 정책이 출력 폴더 선택을 제한하면 일반 다운로드를 사용하세요. 압축 시 페이지를 래스터 이미지로 다시 만들므로 OCR 텍스트나 서식이 중요한 문서는 원본을 보존하세요. 1-bit Flate 압축은 무손실이지만 컬러를 1-bit로 바꾸는 과정은 무손실이 아닙니다.

## 개발과 릴리스

- 화면: **src/index.html**
- 앱과 인코더 워커 로직: **src/app.js**
- 스타일: **src/styles.css**
- 로컬 PDF 엔진, 라이선스 및 검증 해시: **src/vendor/**

Node.js 20 이상에서 **npm test**를 실행하면 추가 npm 설치 없이 문법 검사, 단일 HTML 빌드 및 구조·무결성 검사가 실행됩니다. **npm run build**만 실행해도 **dist/pdf_tool.html**이 만들어집니다.

분리 소스 개발 및 브라우저 패키저 확인:

    python -m http.server 8000 --bind 127.0.0.1 --directory src

http://127.0.0.1:8000 에서 상단 ‘폐쇄망용 단일 HTML 생성’ 버튼으로도 같은 소스와 엔진을 합칠 수 있습니다. file://로 직접 열 때는 분리 소스 대신 배포본을 사용하세요.

v1.0.0과 같은 버전 태그를 GitHub로 푸시하면 Actions가 빌드와 검사를 실행하고 해당 Release에 **pdf_tool.html**을 첨부합니다. 일반 커밋에서는 빌드 검사만 합니다. 기존 태그의 파일은 덮어쓰지 않습니다.

선택 브라우저 검사:

    npm install --no-save --package-lock=false playwright
    npx playwright install chromium
    npm run build
    node tests/browser-smoke.mjs

이미 설치된 Chromium을 쓰려면 CHROMIUM_BIN에 실행 파일을 지정하세요. 검사는 합성 PDF만 사용합니다. 실제 700~1,000MB 문서와 Windows Chrome/Edge는 별도 인수 테스트 대상입니다.

## 의존성

원본과 호환되는 PDF.js 3.11.174 및 PDF-Lib 1.17.1을 로컬 포함합니다. PDF.js는 모든 문서 로드에서 isEvalSupported: false로 [GHSA-wgrm-67xf-hhpq](https://github.com/mozilla/pdf.js/security/advisories/GHSA-wgrm-67xf-hhpq)의 공식 우회책을 적용합니다. 이는 최신 버전으로의 업그레이드나 모든 PDF 보안 위험의 해소를 의미하지 않습니다.
