// README 스크린샷 생성기.
//
// 웹뷰는 확장이 보내는 단일 `{type:'state', …}` 메시지로만 그려지므로
// (extension.js 의 render(), media/main.js 의 message 핸들러 참고),
// VSCode 없이 브라우저에서 실제 UI 코드를 그대로 띄울 수 있다.
// docs/harness.html 이 테마 변수를 채우고 샘플 세션을 주입한다.
//
//   npm i -D playwright && npx playwright install chromium
//   node docs/shoot.js
//
// 이미 있는 Chrome/Chromium 을 쓰려면 CHROME_PATH 로 지정한다.
//
// 결과: docs/images/sidebar.png, docs/images/context-menu.png

const path = require('path');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, 'images');
const HARNESS = 'file://' + path.join(__dirname, 'harness.html');

(async () => {
  const browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}
  );
  const page = await browser.newPage({
    viewport: { width: 340, height: 640 },
    deviceScaleFactor: 2,
  });

  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push('console: ' + m.text());
  });

  await page.goto(HARNESS, { waitUntil: 'load' });
  await page.waitForSelector('#tree .row.session', { timeout: 5000 });
  await page.waitForTimeout(300); // 이모지 폰트

  // 1) 기본 사이드바 — 콘텐츠 높이에 맞춰 자른다
  const contentH = await page.evaluate(() => {
    const rows = document.querySelectorAll('#tree .row');
    return Math.ceil(rows[rows.length - 1].getBoundingClientRect().bottom) + 10;
  });
  await page.setViewportSize({ width: 340, height: contentH });
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(OUT, 'sidebar.png') });

  // 2) 우클릭 메뉴 — 커서 위치에 뜨는 것, 색상/이모지 인라인 선택
  await page.setViewportSize({ width: 340, height: 640 });
  await page.waitForTimeout(120);
  const rows = await page.$$('#tree .row.session');
  const box = await (rows[2] || rows[0]).boundingBox();
  await page.mouse.click(box.x + box.width * 0.55, box.y + box.height / 2, { button: 'right' });
  await page.waitForSelector('#ctx:not(.hidden)', { timeout: 3000 });
  await page.waitForTimeout(200);
  const menuH = await page.evaluate(
    () => Math.ceil(document.getElementById('ctx').getBoundingClientRect().bottom) + 10
  );
  await page.setViewportSize({ width: 340, height: menuH });
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(OUT, 'context-menu.png') });

  await browser.close();

  if (errs.length) {
    console.error('페이지 오류:');
    errs.forEach((e) => console.error('  ' + e));
    process.exit(1);
  }
  console.log('docs/images/sidebar.png, docs/images/context-menu.png 생성 완료');
})();
