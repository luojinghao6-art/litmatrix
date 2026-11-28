/* 工单11 验收：样例卡三枚徽标 + 详情「人工整理样例」 + 手机不自适应溢出 */
import puppeteer from 'puppeteer-core';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = process.env.TEST_URL ?? 'http://localhost:4399/';

const results: { name: string; ok: boolean; info?: string }[] = [];
const check = (name: string, ok: boolean, info = '') => {
  results.push({ name, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`);
};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--lang=zh-CN'],
});
const page = await browser.newPage();
const errors: string[] = [];
page.on('console', (m) => m.type() === 'error' && !m.location().url.includes('favicon') && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
page.on('response', (r) => r.status() >= 400 && !r.url().includes('favicon') && errors.push(`${r.status()} ${r.url()}`));

await page.setViewport({ width: 1440, height: 900 });
await page.goto(URL, { waitUntil: 'networkidle0' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle0' });

const firstCard = await page.evaluate(() => {
  const a = document.querySelector('main article')!;
  const pills = [...a.querySelectorAll('div.mt-2 > span')].map((s) => s.textContent?.trim());
  return { title: a.querySelector('h3')?.textContent?.trim(), pills };
});
check(
  '首张卡三枚徽标',
  firstCard.pills.length === 3 && firstCard.pills[0] === '内置样例' && firstCard.pills[1] === '字段完整' && firstCard.pills[2] === '可核对原文',
  JSON.stringify(firstCard)
);

await page.click('main article');
await new Promise((r) => setTimeout(r, 300));
const mode = await page.evaluate(() => {
  const aside = document.querySelector('aside[role="dialog"]') as HTMLElement;
  if (!aside) return null;
  const row = [...aside.querySelectorAll('div')].find(
    (d) => d.children.length === 2 && d.children[0]?.textContent?.trim() === '抽取方式'
  );
  return row ? row.textContent!.replace('抽取方式', '').trim() : null;
});
check('详情抽取方式=人工整理样例', mode === '人工整理样例', String(mode));

await page.setViewport({ width: 390, height: 844 });
await new Promise((r) => setTimeout(r, 250));
const mobile = await page.evaluate(() => ({
  overflow: document.documentElement.scrollWidth - window.innerWidth,
}));
check('390 无横向溢出', mobile.overflow <= 0, `overflow ${mobile.overflow}`);
check('无控制台报错', errors.length === 0, errors.slice(0, 3).join(' | '));

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
await browser.close();
process.exit(passed === results.length ? 0 : 1);
