// 本地联调自查：无头 Chrome 跑四个场景，验证分享页日期、AI 提示条、5 分钟冷却、保存并分享
// 用法：npm run build 后确保 4173（vite preview）与 8788（Go 后端）在跑，然后
//   node --experimental-strip-types scripts/verify-ui.mts
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const shot = (n) => fileURLToPath(new URL('./shots/' + n, import.meta.url));

const APP = process.env.APP_URL ?? 'http://localhost:4173';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// 分享码已从 6 位升到 10 位，库里的老码会被后端判 400，所以这里不设备份默认值：
// 先跑一次「保存并分享」拿到 10 位码，再 SHARE_CODE=XXXXXXXXXX node --experimental-strip-types scripts/verify-ui.mts
const SHARE_CODE = process.env.SHARE_CODE ?? '';
const ABSTRACT =
  'Abstract TransUNet combines Transformers and CNNs for medical image segmentation. ' +
  'The proposed approach is validated on the ACDC cardiac segmentation benchmark and the Multi-Atlas Labeling Beyond the Cranial Vault challenge, ' +
  'outperforming pure CNN baselines such as UNet and Attention UNet on Dice score.';

mkdirSync(new URL('./shots/', import.meta.url), { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function clickByText(page, text) {
  const done = await page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((el) => el.innerText.trim().includes(t));
    if (!b) return false;
    b.click();
    return true;
  }, text);
  if (!done) throw new Error(`找不到按钮「${text}」`);
}

async function waitFor(page, selector, timeout = 45000) {
  await page.waitForSelector(selector, { visible: true, timeout });
  return page.$eval(selector, (el) => el.innerText.replace(/\s+/g, ' ').trim());
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
});

try {
  /* ---------- 场景 1：分享页只读 + 创建时间（毫秒）渲染 ---------- */
  const sp = await browser.newPage();
  await sp.setViewport({ width: 1280, height: 900 });
  const shareApi = [];
  sp.on('request', (r) => {
    if (r.url().includes('/api/')) shareApi.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  await sp.goto(`${APP}/?s=${encodeURIComponent(SHARE_CODE)}`, { waitUntil: 'networkidle2' });
  check('场景1 前置 SHARE_CODE 是 10 位码', /^[A-HJ-NP-Z2-9]{10}$/.test(SHARE_CODE), SHARE_CODE || '(未设置)');
  check('场景1 分享链接走 ?s=（地址栏不含 /s/）', new URL(sp.url()).search.includes('s=') && !/\/s\//.test(sp.url()), sp.url());
  try {
    await sp.waitForFunction(() => /来自分享/.test(document.body.innerText), { timeout: 10000 });
  } catch {
    /* 交给下面的断言处理 */
  }
  const shareText = await sp.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').trim());
  const dateMatch = shareText.match(/(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/);
  check(
    '场景1a 分享页 ?s=CODE 创建时间渲染为 YYYY-MM-DD HH:mm',
    !!dateMatch && !/58862/.test(shareText),
    dateMatch ? dateMatch[1] : shareText.slice(0, 120)
  );
  check('场景1b 分享页显示「来自分享 · 只读」', shareText.includes('来自分享 · 只读'));
  check(
    '场景1c 分享页只读（无 textarea、无删除按钮）',
    (await sp.$$('textarea')).length === 0 && !(await sp.evaluate(() => document.body.innerText.includes('删除这篇')))
  );
  check('场景1d 分享页只请求 GET /api/matrix/*', shareApi.length === 1 && shareApi[0].startsWith('GET /api/matrix/'), shareApi.join(','));
  await sp.screenshot({ path: shot('01-share.png') });

  /* ---------- 场景 2/3/4：AI 开关 → 503 → 提示条 → 冷却 → 解除冷却 ---------- */
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const extractCalls = [];
  page.on('request', (r) => {
    // 只数真正的 POST：跨域会先有一次 OPTIONS 预检，同一个 URL
    if (r.method() === 'POST' && r.url().endsWith('/api/extract')) extractCalls.push(Date.now());
  });
  await page.goto(`${APP}/`, { waitUntil: 'networkidle2' });
  // 每次从零状态开始，避免历史 localStorage 干扰断言
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle2' });

  await page.click('button[role="switch"]');
  const sw = await page.$eval('button[role="switch"]', (el) => el.getAttribute('aria-checked'));
  check('场景2a「AI 增强抽取」开关可开启', sw === 'true', `aria-checked=${sw}`);

  await clickByText(page, '添加');
  await page.waitForSelector('[aria-label="摘要"]', { visible: true });
  await page.type('[aria-label="题目"]', 'TransUNet: Transformers Make Strong Encoders for Medical Image Segmentation');
  await page.type('[aria-label="摘要"]', ABSTRACT);
  const t0 = Date.now();
  await clickByText(page, '录入矩阵');
  const notice = await waitFor(page, '[data-testid="ai-notice"]');
  const firstMs = Date.now() - t0;
  check(
    '场景2b AI 失败后顶部出现可关闭提示条（统一文案）',
    notice.includes('AI 抽取不可用（未配置或请求失败），本次已用本地规则'),
    notice
  );
  check('场景2c 提示条标记 role=status / aria-live，且带「知道了」关闭按钮', await page.evaluate(() => {
    const el = document.querySelector('[data-testid="ai-notice"] [role="status"], [data-testid="ai-notice"] [aria-live]');
    return !!el && [...el.querySelectorAll('button')].some((b) => b.innerText.includes('知道了'));
  }));
  check('场景2d 真的发出过 1 次 POST /api/extract', extractCalls.length === 1, `共 ${extractCalls.length} 次`);
  const rowsInfo = await page.evaluate(() => ({
    rows: document.querySelectorAll('tbody tr').length,
    body: [...document.querySelectorAll('tbody input, tbody textarea')].map((e) => (e as HTMLInputElement).value).join(' | '),
  }));
  check('场景2e 本地规则照常入库（矩阵里出现这一行）', rowsInfo.rows >= 1, `tbody tr=${rowsInfo.rows}`);
  check(
    '场景2f 入库行的标题就是手动填写的题目',
    rowsInfo.body.includes('TransUNet: Transformers Make Strong Encoders'),
    rowsInfo.body.slice(0, 160)
  );
  await page.screenshot({ path: shot('02-ai-notice.png') });

  // 关闭提示条
  await clickByText(page, '知道了');
  await page.waitForFunction(() => !document.querySelector('[data-testid="ai-notice"]'), { timeout: 5000 });
  check('场景2g 提示条可手动关闭', true);

  // 同内容第二次：应命中 5 分钟冷却，不再发请求
  await clickByText(page, '添加');
  await page.waitForSelector('[aria-label="摘要"]', { visible: true });
  await page.type('[aria-label="题目"]', 'TransUNet 第二份（冷却期内）');
  await page.type('[aria-label="摘要"]', ABSTRACT);
  const t1 = Date.now();
  await clickByText(page, '录入矩阵');
  const notice2 = await waitFor(page, '[data-testid="ai-notice"]');
  const secondMs = Date.now() - t1;
  check(
    '场景3a 同一内容 5 分钟内不再重复请求 /api/extract',
    extractCalls.length === 1 && notice2.includes('分钟内不再重复请求'),
    `请求数=${extractCalls.length}｜${notice2}`
  );
  check(
    `场景3b 第二次比第一次快（${secondMs}ms vs ${firstMs}ms，不等超时）`,
    secondMs < firstMs + 300
  );

  // 解除冷却 → 第三次应该真的又发请求
  await clickByText(page, '解除冷却，立即重试');
  await page.waitForFunction(() => !document.querySelector('[data-testid="ai-notice"]'), { timeout: 5000 });
  await clickByText(page, '添加');
  await page.waitForSelector('[aria-label="摘要"]', { visible: true });
  await page.type('[aria-label="题目"]', 'TransUNet 第三份（已解除冷却）');
  await page.type('[aria-label="摘要"]', ABSTRACT);
  await clickByText(page, '录入矩阵');
  const notice3 = await waitFor(page, '[data-testid="ai-notice"]');
  check(
    '场景4a「解除冷却，立即重试」后重新发起请求',
    extractCalls.length === 2 && notice3.includes('AI 抽取不可用'),
    `请求数=${extractCalls.length}`
  );

  /* ---------- 场景 5：保存并分享 ---------- */
  await clickByText(page, '知道了');
  await clickByText(page, '保存并分享');
  await page.waitForSelector('[role="dialog"]', { visible: true });
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('[role="dialog"] button')].find((el) => el.innerText.includes('保存到云端'));
    b?.click();
  });
  const code = await waitFor(page, '[data-testid="share-code"]', 20000);
  check('场景5a 保存并分享返回 10 位分享码', /^[A-HJ-NP-Z2-9]{10}$/.test(code), code);
  const shareHref = await page.$eval('#share-link', (el) => (el as HTMLInputElement).value);
  check(
    '场景5b 只读链接是 ?s=CODE（不再用后端返回的 /s/CODE）',
    /[?&]s=/.test(shareHref) && !/\/s\//.test(shareHref),
    shareHref
  );
  await page.screenshot({ path: shot('05-share-dialog.png') });
} catch (err) {
  check('脚本执行未抛异常', false, String(err && err.message ? err.message : err));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
