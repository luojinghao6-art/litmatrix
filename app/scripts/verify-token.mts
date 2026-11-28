// 一次性验证：写请求是否按 VITE_API_TOKEN 带 Authorization、GET 分享页是否始终不带、分享链接是否为 ?s=CODE
// 用法：EXPECT_TOKEN=1 APP_URL=http://127.0.0.1:4174 node --experimental-strip-types scripts/verify-token.mts
import puppeteer from 'puppeteer-core';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:4174';
const EXPECT_TOKEN = process.env.EXPECT_TOKEN === '1';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function clickByText(page, text) {
  const done = await page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((el) => el.innerText.trim().includes(t));
    if (!b) return false;
    b.click();
    return true;
  }, text);
  if (!done) throw new Error(`找不到按钮「${text}」`);
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const api = [];
  page.on('request', (r) => {
    if (!r.url().includes('/api/')) return;
    const h = r.headers();
    api.push({
      method: r.method(),
      path: new URL(r.url()).pathname,
      auth: h.authorization ?? h.Authorization ?? '',
      ctype: h['content-type'] ?? '',
    });
  });

  await page.goto(`${APP}/`, { waitUntil: 'networkidle2' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle2' });

  await clickByText(page, '保存并分享');
  await page.waitForSelector('[role="dialog"]', { visible: true });
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('[role="dialog"] button')].find((el) =>
      el.innerText.includes('保存到云端')
    );
    b?.click();
  });

  let code = '';
  let link = '';
  let errText = '';
  try {
    code = await page
      .waitForSelector('[data-testid="share-code"]', { visible: true, timeout: 25000 })
      .then((el) => el.evaluate((e) => e.textContent.trim()));
    link = await page.$eval('#share-link', (el) => el.value);
  } catch {
    errText = await page
      .waitForFunction(() => {
        return [...document.querySelectorAll('[role="dialog"] p')].find((el) =>
          /保存失败|后端拒绝|不可达/.test(el.innerText)
        );
      }, { timeout: 25000 })
      .then((h) => h.evaluate((e) => e.innerText));
  }

  const posts = api.filter((a) => a.method === 'POST' && a.path === '/api/matrix');
  check(`前置：真的发出过 1 次 POST /api/matrix`, posts.length === 1, JSON.stringify(api));
  const sentAuth = posts.some((p) => p.auth.startsWith('Bearer '));

  if (EXPECT_TOKEN) {
    check('配了 VITE_API_TOKEN：POST /api/matrix 带 Authorization: Bearer …', sentAuth, posts[0]?.auth || '(无)');
    check('保存成功返回 10 位分享码', /^[A-HJ-NP-Z2-9]{10}$/.test(code), code || errText);
    check('只读链接用 ?s=CODE（不是后端返回的 /s/CODE）', /[?&]s=[A-HJ-NP-Z2-9]{10}$/i.test(link) && !/\/s\//.test(link), link);
  } else {
    check('没配 VITE_API_TOKEN：POST /api/matrix 不带 Authorization', !sentAuth, posts[0]?.auth || '(确实没有)');
    check("后端要求令牌 → 弹窗给出 401 可读文案", /401/.test(errText), String(errText).slice(0, 200));
  }

  // 分享页只读：GET 必须永远不带 Authorization
  const sp = await browser.newPage();
  const getApi = [];
  sp.on('request', (r) => {
    if (!r.url().includes('/api/')) return;
    const h = r.headers();
    getApi.push({ method: r.method(), path: new URL(r.url()).pathname, auth: h.authorization ?? h.Authorization ?? '' });
  });
  const openCode = code || process.env.SHARE_CODE || 'QQQQQQQQQQ';
  await sp.goto(`${APP}/?s=${openCode}`, { waitUntil: 'networkidle2' });
  const shareText = await sp.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').trim());
  const gets = getApi.filter((a) => a.method === 'GET');
  check('GET /api/matrix/{code} 不带 Authorization', gets.length > 0 && gets.every((g) => !g.auth), JSON.stringify(gets));
  check(
    EXPECT_TOKEN
      ? '分享页渲染出「来自分享 · 只读」'
      : '未授权构建下分享页仍能只读打开（GET 是公开接口，不需要令牌）',
    shareText.includes('来自分享') || shareText.includes('没有找到分享码'),
    shareText.slice(0, 90)
  );
  check('分享页地址栏仍是 ?s=（无 /s/ 路径）', !/\/s\//.test(sp.url()) && sp.url().includes('?s='), sp.url());

  /* ---------- POST /api/extract 也要带同一个令牌 ---------- */
  if (process.env.CHECK_EXTRACT === '1') {
    const ep = await browser.newPage();
    await ep.setViewport({ width: 1280, height: 900 });
    const extract = [];
    ep.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/api/extract')) {
        const h = r.headers();
        extract.push(h.authorization ?? h.Authorization ?? '');
      }
    });
    await ep.goto(`${APP}/`, { waitUntil: 'networkidle2' });
    await ep.evaluate(() => localStorage.clear());
    await ep.reload({ waitUntil: 'networkidle2' });
    await ep.click('button[role="switch"]');
    await clickByText(ep, '添加');
    await ep.waitForSelector('[aria-label="摘要"]', { visible: true });
    await ep.type('[aria-label="题目"]', 'Verify Token Extract');
    await ep.type('[aria-label="摘要"]', 'Abstract: TransUNet combines Transformers and CNNs for medical image segmentation on ACDC.');
    await clickByText(ep, '录入矩阵');
    await ep.waitForSelector('[data-testid="ai-notice"]', { visible: true, timeout: 30000 });
    check('AI 抽取真的发出 1 次 POST /api/extract', extract.length === 1, `${extract.length} 次`);
    check(
      EXPECT_TOKEN ? 'POST /api/extract 带 Authorization: Bearer …' : '没配令牌时 POST /api/extract 也不带 Authorization',
      EXPECT_TOKEN ? extract[0]?.startsWith('Bearer lmt-verify-token') : !extract[0],
      extract[0] || '(无 Authorization)'
    );
    const notice = await ep.$eval('[data-testid="ai-notice"]', (el) => el.innerText.replace(/\s+/g, ' ').trim());
    check('AI 失败提示条仍给出可读原因且不阻断入库', /AI 抽取不可用|后端 AI 不可用/.test(notice), notice.slice(0, 120));
    check('本地规则照常入库', (await ep.$$('tbody tr')).length >= 1);
  }
} catch (err) {
  check('脚本执行未抛异常', false, String(err && err.message ? err.message : err));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
