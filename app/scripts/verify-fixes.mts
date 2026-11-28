// 一次性自查：骨架屏、上传文案、双击入库、跳过 AI / 关闭中断、分享保存中 Esc 守卫与幂等键复用、分享页 BibTeX
import puppeteer from 'puppeteer-core';

const APP = process.env.APP_URL ?? 'http://localhost:4177';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const results = [];
const check = (n, ok, d = '') => {
  results.push({ n, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function clickByText(page, text) {
  const ok = await page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((el) => el.innerText.trim().includes(t) && !el.disabled);
    if (!b) return false;
    b.click();
    return true;
  }, text);
  if (!ok) throw new Error(`找不到可点击按钮「${text}」`);
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu'],
});

let held = null; // 当前被挂起的请求
const heldPath = [];
const aborted = [];

try {
  /* ---------- 骨架屏：JS 关闭时仍能看到静态骨架 ---------- */
  const rawPage = await browser.newPage();
  const raw = await rawPage.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
  const html = await raw.text();
  check('index.html 里 #root 带纯静态骨架（b-load）', html.includes('id="boot"') && html.includes('正在加载界面'), '');
  await rawPage.close();
  const nojs = await browser.newPage();
  await nojs.setJavaScriptEnabled(false);
  await nojs.goto(`${APP}/`, { waitUntil: 'domcontentloaded' });
  const nojsText = await nojs.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').trim());
  check('禁用 JS 时显示骨架而不是白屏', nojsText.includes('正在加载界面') && nojsText.includes('LitMatrix'), nojsText.slice(0, 80));
  await nojs.close();

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const keys = [];
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname === '/api/extract' || u.pathname === '/api/matrix') {
      const origin = r.headers()['origin'] ?? '*';
      const cors = {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'content-type, idempotency-key, authorization',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Max-Age': '600',
      };
      if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors, body: '' });
      if (r.method() === 'POST') {
        if (u.pathname === '/api/matrix') keys.push(r.headers()['idempotency-key'] ?? '');
        held = r;
        heldPath.push(u.pathname);
        return; // 挂起，模拟慢请求，由测试决定放行或让页面 abort
      }
      // GET /api/matrix/{code}：给分享页一份固定数据
      return r.respond({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'ABCDEFGHJK',
          createdAt: Date.now(),
          views: 3,
          papers: [
            {
              id: 'p1',
              title: 'A Shared Paper',
              authors: 'Someone',
              year: '2024',
              method: 'Transformer',
              task: 'segmentation',
              dataset: 'ACDC',
              metrics: 'Dice 0.9',
              conclusion: 'works',
              limitation: 'small',
              sourceUrl: 'https://arxiv.org/abs/2301.00001',
            },
          ],
        }),
      });
    }
    r.continue();
  });
  page.on('requestfailed', (r) => {
    const u = new URL(r.url());
    if (u.pathname === '/api/extract') aborted.push(r.failure()?.errorText ?? 'failed');
  });

  await page.goto(`${APP}/`, { waitUntil: 'networkidle2' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle2' });
  check('React 挂载后骨架被替换', (await page.$('#boot')) === null);

  const openDialog = async () => {
    await clickByText(page, '添加');
    await page.waitForSelector('[role="dialog"]', { visible: true });
  };
  const rows = () => page.$$eval('tbody tr', (els) => els.length);

  /* ---------- 1) 上传区文案随 AI 开关变化 ---------- */
  await openDialog();
  const copyOff = await page.$eval('[role="dialog"]', (el) => el.innerText.replace(/\s+/g, ' '));
  check('AI 关闭：文案为「支持多选 · 本地解析（pdf.js）…不上传服务器」', copyOff.includes('不上传服务器') && !copyOff.includes('前 6 页'));
  await clickByText(page, '取消');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));

  await page.click('button[role="switch"]');
  await openDialog();
  const copyOn = await page.$eval('[role="dialog"]', (el) => el.innerText.replace(/\s+/g, ' '));
  check(
    'AI 开启：文案写明文本（前 6 页）会发送到后端、PDF 本身不上传',
    copyOn.includes('解析出的文本（前 6 页）会发送到后端') && copyOn.includes('PDF 文件本身不上传')
  );

  /* ---------- 4) 跳过 AI：本地入库 + 请求被真正 abort ---------- */
  const before = await rows();
  await page.type('[aria-label="题目"]', 'Skip AI Paper');
  await page.type('[aria-label="摘要"]', 'Abstract: we propose a method for segmentation on ACDC with Dice 0.91.');
  await clickByText(page, '录入矩阵');
  // 「跳过 AI，直接本地填」应出现
  const hasSkip = await page
    .waitForFunction(() => [...document.querySelectorAll('[role="dialog"] button')].some((b) => b.innerText.includes('跳过 AI')), {
      timeout: 8000,
    })
    .then(() => true)
    .catch(() => false);
  check('AI 在途时出现「跳过 AI，直接本地填」按钮', hasSkip);
  await clickByText(page, '跳过 AI，直接本地填');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: 5000 });
  check('点「跳过 AI」后用本地结果入库一行', (await rows()) === before + 1, `rows ${await rows()}`);
  await sleep(200);
  check('在途 /api/extract 被真正 abort', aborted.length >= 1, aborted.join(','));

  /* ---------- 2) 关闭弹窗中断：不入库 ---------- */
  const beforeClose = await rows();
  await openDialog();
  await page.type('[aria-label="题目"]', 'Closed While Pending');
  await page.type('[aria-label="摘要"]', 'Abstract: another abstract long enough to pass validation checks.');
  await clickByText(page, '录入矩阵');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.innerText.includes('跳过 AI')));
  await clickByText(page, '取消');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
  await sleep(400);
  check('解析/请求途中关闭弹窗，不会冒出新行', (await rows()) === beforeClose, `rows ${await rows()} vs ${beforeClose}`);

  /* ---------- 3) 双击「录入矩阵」只入一行 ---------- */
  const beforeDbl = await rows();
  await openDialog();
  await page.type('[aria-label="题目"]', 'Double Click Guard');
  await page.type('[aria-label="摘要"]', 'Abstract: double click should not insert two rows at all.');
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('[role="dialog"] button')].find((el) => el.innerText.includes('录入矩阵'));
    b.click();
    b.click();
  });
  // AI 开启中 → 会挂住；直接跳过 AI 完成
  await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"] button')].some((b) => b.innerText.includes('跳过 AI')));
  await clickByText(page, '跳过 AI，直接本地填');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: 5000 });
  check('双击「录入矩阵」只入库一行', (await rows()) === beforeDbl + 1, `rows ${await rows()}`);

  /* ---------- 6) 保存中 Esc 不关窗；幂等键同内容复用 ---------- */
  await clickByText(page, '保存并分享');
  await page.waitForSelector('[role="dialog"]', { visible: true });
  await clickByText(page, '保存到云端');
  await page.waitForFunction(() => /正在保存/.test(document.body.innerText), { timeout: 5000 });
  await page.keyboard.press('Escape');
  await sleep(300);
  const stillSaving = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    return !!d && /正在保存/.test(d.innerText);
  });
  check('保存中按 Esc 弹窗不关闭', stillSaving);
  await page.mouse.click(20, 20); // 遮罩
  await sleep(200);
  check('保存中点击遮罩弹窗不关闭', (await page.$('[role="dialog"]')) !== null);
  // 放行：返回 10 位码
  const origin = 'http://localhost:4177';
  held?.respond({
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ code: 'ABCDEFGHJK', url: '/s/ABCDEFGHJK' }),
  });
  held = null;
  const codeText = await page
    .waitForSelector('[data-testid="share-code"]', { visible: true, timeout: 10000 })
    .then((el) => el.evaluate((e) => e.textContent.trim()));
  const linkVal = await page.$eval('#share-link', (el) => el.value);
  check('放行后显示 10 位码', /^[A-HJ-NP-Z2-9]{10}$/.test(codeText), codeText);
  check('链接是 ?s=CODE', /[?&]s=ABCDEFGHJK$/.test(linkVal), linkVal);
  await clickByText(page, '完成');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));

  // 重开弹窗、同内容再存一次：幂等键必须与上次一致
  await clickByText(page, '保存并分享');
  await page.waitForSelector('[role="dialog"]', { visible: true });
  await clickByText(page, '保存到云端');
  await sleep(400);
  held?.respond({
    status: 200,
    headers: { 'Access-Control-Allow-Origin': origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: 'ABCDEFGHJK', url: '/s/ABCDEFGHJK' }),
  });
  held = null;
  check(
    '同内容重开弹窗复用同一个幂等键',
    keys.length >= 2 && keys[0] !== '' && keys[0] === keys[keys.length - 1],
    keys.join(' | ')
  );

  /* ---------- 8) 分享页 BibTeX 导出按钮 ---------- */
  const sp = await browser.newPage();
  await sp.setRequestInterception(true);
  sp.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/matrix/')) {
      return r.respond({
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'ABCDEFGHJK',
          createdAt: Date.now(),
          views: 3,
          papers: [{ id: 'p1', title: 'A Shared Paper', authors: 'Someone', year: '2024', sourceUrl: 'https://arxiv.org/abs/2301.00001' }],
        }),
      });
    }
    r.continue();
  });
  await sp.goto(`${APP}/?s=ABCDEFGHJK`, { waitUntil: 'networkidle2' });
  const spButtons = await sp.$$eval('button', (els) => els.map((b) => b.innerText.trim()));
  check('分享页有 CSV / Markdown / BibTeX 三个导出', ['导出 CSV', 'Markdown', 'BibTeX'].every((t) => spButtons.includes(t)), spButtons.join(','));
  const spText = await sp.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').trim());
  check('分享页仍是只读（无 textarea / 删除）', (await sp.$$('textarea')).length === 0 && !spText.includes('删除这篇'));
} catch (err) {
  check('脚本执行未抛异常', false, String(err && err.message ? err.message : err) + ' @' + heldPath.join(','));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
