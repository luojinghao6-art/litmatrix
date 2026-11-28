/* 新交互验收：卡片列表 + 详情面板 + 对比 + 导出 + 表格视图（一次性脚本） */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = process.env.TEST_URL ?? 'http://localhost:4399/';
const OUT = path.resolve('scripts/shots/redo');
fs.mkdirSync(OUT, { recursive: true });
const dl = path.resolve('scripts/shots/redo/downloads');
fs.mkdirSync(dl, { recursive: true });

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
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
const http404: string[] = [];
page.on('response', (r) => r.status() === 404 && http404.push(r.url()));

await page.setViewport({ width: 1440, height: 900 });
await page.goto(URL, { waitUntil: 'networkidle0' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle0' });

/* ---------- 1. 桌面：工具栏、卡片、无横向溢出 ---------- */
const desk = await page.evaluate(() => {
  const bar = document.querySelector('main > div') as HTMLElement;
  const tops = [...bar.children].map((el) => Math.round(el.getBoundingClientRect().top));
  return {
    toolbarTopSpread: Math.max(...tops) - Math.min(...tops),
    cards: document.querySelectorAll('main article').length,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  };
});
// items-center 下不同高度控件的 top 本身会差几像素，>20px 才说明换行
check('1440 工具栏单行', desk.toolbarTopSpread <= 20, `top 差 ${desk.toolbarTopSpread}px`);
check('1440 卡片 8 篇', desk.cards === 8, `${desk.cards}`);
check('1440 无横向滚动', desk.overflow <= 0, `overflow ${desk.overflow}`);

const cardStyle = await page.evaluate(() => {
  const a = document.querySelector('main article')!;
  const h = a.querySelector('h3')!;
  const g = getComputedStyle(h);
  const ps = [...a.querySelectorAll('p')].map((p) => {
    const s = getComputedStyle(p);
    return { text: p.textContent?.slice(0, 20), size: s.fontSize, weight: s.fontWeight, clamp: s.webkitLineClamp };
  });
  return { titleSize: g.fontSize, titleWeight: g.fontWeight, titleClamp: g.webkitLineClamp, ps };
});
check('标题 15px/600/2 行截断', cardStyle.titleSize === '15px' && cardStyle.titleWeight === '600' && cardStyle.titleClamp === '2', JSON.stringify(cardStyle));
check('卡片显示 年份·作者 / 指标粗体 / 局限', cardStyle.ps.length >= 3, JSON.stringify(cardStyle.ps.map((p) => p.size + '/' + p.weight)));

/* ---------- 2. 桌面详情面板 + 编辑保存 ---------- */
await page.click('main article');
await new Promise((r) => setTimeout(r, 250));
const detail = await page.evaluate(() => {
  const aside = document.querySelector('aside[role="dialog"]') as HTMLElement;
  if (!aside) return null;
  const r = aside.getBoundingClientRect();
  const labels = [...aside.querySelectorAll('span')].map((s) => s.textContent).filter((t) => t && ['题目', '年份', '作者', '研究问题', '方法', '数据集', '指标与结果', '主要结论', '局限'].includes(t));
  return { width: r.width, right: Math.round(window.innerWidth - r.right), labels };
});
check('桌面详情 480px 右侧滑出', !!detail && detail.width === 480 && detail.right === 0, JSON.stringify(detail));
check('详情 9 个字段齐全', detail?.labels.length === 9, detail?.labels.join(','));

// 编辑指标字段
const metricBtn = await page.$('aside[role="dialog"] button[aria-label^="指标与结果"]');
await metricBtn!.click();
await new Promise((r) => setTimeout(r, 150));
const hasFocusRing = await page.evaluate(() => {
  const ta = document.querySelector('aside[role="dialog"] textarea[aria-label="指标与结果"]') as HTMLElement;
  return ta ? getComputedStyle(ta).borderWidth : '';
});
check('编辑态 2px 主色边框', hasFocusRing === '2px', `border ${hasFocusRing}`);
await page.evaluate(() => {
  const ta = document.querySelector('aside[role="dialog"] textarea[aria-label="指标与结果"]') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(ta, 'QA 编辑测试 123');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.blur();
});
await new Promise((r) => setTimeout(r, 150));
const savedTxt = await page.evaluate(() => document.querySelector('aside[role="dialog"] [aria-live="polite"]')?.textContent);
check('失焦保存并提示「已保存」', savedTxt === '已保存', savedTxt ?? 'none');

// 刷新后持久化（localStorage）
await page.reload({ waitUntil: 'networkidle0' });
const persisted = await page.evaluate(() => {
  const raw = localStorage.getItem(localStorage.key(0)!) ?? '';
  return (localStorage.getItem('litmatrix.papers.v1') ?? raw).includes('QA 编辑测试 123');
});
check('localStorage 持久化', persisted);

/* ---------- 3. Esc 关闭详情 ---------- */
await page.click('main article');
await new Promise((r) => setTimeout(r, 200));
await page.keyboard.press('Escape');
await new Promise((r) => setTimeout(r, 200));
const closed = await page.evaluate(() => !document.querySelector('aside[role="dialog"]'));
check('Esc 关闭详情', closed);

/* ---------- 4. 添加：无题名也入库并打开详情 ---------- */
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  btns.find((b) => b.textContent?.includes('添加论文'))!.click();
});
await page.waitForSelector('div[role="dialog"] textarea[aria-label="摘要"]', { timeout: 5000 });
await page.type('div[role="dialog"] textarea[aria-label="摘要"]', 'We study this.\nIt is good.\nWe test it.');
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('div[role="dialog"] button')] as HTMLButtonElement[];
  btns.find((b) => b.textContent?.trim() === '录入矩阵')!.click();
});
await new Promise((r) => setTimeout(r, 700));
const addRes = await page.evaluate(() => ({
  dialogGone: !document.querySelector('div[role="dialog"][aria-labelledby]'),
  detailOpen: !!document.querySelector('aside[role="dialog"]'),
  title: document.querySelector('aside[role="dialog"] h2')?.textContent ?? '',
  cards: document.querySelectorAll('main article').length,
}));
check('无题名入库后自动打开详情', addRes.dialogGone && addRes.detailOpen && addRes.title.includes('未命名'), JSON.stringify(addRes));
check('新卡片置顶（9 篇）', addRes.cards === 9, `${addRes.cards}`);

// 关闭详情，恢复样例，保证后续断言稳定
await page.keyboard.press('Escape');
await new Promise((r) => setTimeout(r, 150));
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  btns.find((b) => b.textContent?.includes('恢复样例数据'))!.click();
});
await new Promise((r) => setTimeout(r, 200));
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  btns.find((b) => b.textContent?.trim() === '恢复样例')!.click();
});
await new Promise((r) => setTimeout(r, 300));

/* ---------- 5. 勾选 2 篇 → 对比 ---------- */
await page.evaluate(() => {
  const boxes = [...document.querySelectorAll('main article input[type="checkbox"]')] as HTMLInputElement[];
  boxes[0].click();
  boxes[1].click();
});
await new Promise((r) => setTimeout(r, 200));
const pill = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('并排对比'));
  return b?.textContent ?? '';
});
check('底部出现「已选 2 篇 · 并排对比」', pill.includes('已选 2 篇'), pill.trim());
await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('并排对比')) as HTMLButtonElement;
  b.click();
});
await new Promise((r) => setTimeout(r, 300));
const cmp = await page.evaluate(() => {
  const t = document.querySelector('table');
  if (!t) return null;
  const ths = [...t.querySelectorAll('thead th')];
  return { cols: ths.length, rows: t.querySelectorAll('tbody tr').length, csv: [...document.querySelectorAll('button')].some((b) => b.textContent?.includes('导出对比表')) };
});
check('对比视图 2 列 + 字段行 + 导出按钮', !!cmp && cmp.cols === 3 && cmp.rows === 8 && cmp.csv, JSON.stringify(cmp));

// 对比导出 CSV
const cdp = await page.createCDPSession();
await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('导出对比表')) as HTMLButtonElement;
  b.click();
});
await new Promise((r) => setTimeout(r, 800));
check('对比表 CSV 已下载', fs.readdirSync(dl).some((f) => f.endsWith('.csv')), fs.readdirSync(dl).join(','));
await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('返回')) as HTMLButtonElement;
  b.click();
});
await new Promise((r) => setTimeout(r, 200));

/* ---------- 6. 导出下拉 3 种格式 ---------- */
for (const [fmt, ext] of [['CSV', '.csv'], ['Markdown', '.md'], ['BibTeX', '.bib']] as const) {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('导出 ▾')) as HTMLButtonElement;
    b.click();
  });
  await page.waitForSelector('div[role="menu"]', { timeout: 2000 });
  await page.evaluate((label) => {
    const b = [...document.querySelectorAll('div[role="menu"] button')].find((x) => x.textContent?.trim() === label) as HTMLButtonElement;
    b.click();
  }, fmt);
  await new Promise((r) => setTimeout(r, 600));
  const files = fs.readdirSync(dl).filter((f) => f.endsWith(ext));
  check(`导出 ${fmt}`, files.length > 0 && fs.statSync(path.join(dl, files[0])).size > 50, files.join(','));
}

/* ---------- 7. 表格视图：sticky 标题列 / 年份不换行 / 单元格 ≤120（1024 宽才需要横滚） ---------- */
await page.setViewport({ width: 1024, height: 900 });
await new Promise((r) => setTimeout(r, 200));
await page.evaluate(() => {
  const b = [...document.querySelectorAll('button[aria-pressed]')].find((x) => x.textContent === '表格') as HTMLButtonElement;
  b.click();
});
await new Promise((r) => setTimeout(r, 300));
const table = await page.evaluate(() => {
  const t = document.querySelector('main table') as HTMLTableElement;
  const ths = [...t.querySelectorAll('thead th')];
  const titleTh = ths[1];
  const sticky = getComputedStyle(titleTh).position + '@' + getComputedStyle(titleTh).left;
  const yearTh = ths.find((th) => th.textContent?.includes('年份')) as HTMLElement;
  const yearTd = t.querySelector('tbody tr td:nth-child(' + (ths.indexOf(yearTh) + 1) + ')') as HTMLElement;
  const cell = t.querySelector('tbody textarea') as HTMLElement;
  return {
    sticky,
    yearNowrap: getComputedStyle(yearTh).whiteSpace,
    yearMinW: yearTh.getBoundingClientRect().width,
    yearTdNowrap: yearTd ? getComputedStyle(yearTd).whiteSpace : '',
    cellH: cell?.getBoundingClientRect().height ?? 0,
    scrolls: t.parentElement!.scrollWidth > t.parentElement!.clientWidth,
  };
});
check('表格标题列 sticky 且避开勾选列', table.sticky === 'sticky@40px', table.sticky);
check('年份列 nowrap 且 ≥76px', table.yearNowrap === 'nowrap' && table.yearMinW >= 76, `${table.yearNowrap} ${Math.round(table.yearMinW)}px`);
check('单元格高度上限 120', table.cellH > 0 && table.cellH <= 121, `${Math.round(table.cellH)}px`);
check('1024 宽表格可横向滚动', table.scrolls, String(table.scrolls));
await page.screenshot({ path: path.join(OUT, 'desktop-table.png') });

/* ---------- 8. 手机 390px ---------- */
await page.setViewport({ width: 390, height: 844 });
await page.reload({ waitUntil: 'networkidle0' });
await new Promise((r) => setTimeout(r, 300));
const mob = await page.evaluate(() => {
  const arts = [...document.querySelectorAll('main article')];
  const tops = arts.slice(0, 3).map((a) => Math.round(a.getBoundingClientRect().top));
  return {
    singleCol: new Set(tops).size === 3,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    toggleHidden: ![...document.querySelectorAll('button[aria-pressed]')].some((b) => b.getBoundingClientRect().width > 0),
  };
});
check('手机单列卡片', mob.singleCol, JSON.stringify(mob));
check('手机无横向溢出', mob.overflow <= 0, `overflow ${mob.overflow}`);
check('手机隐藏卡片/表格切换', mob.toggleHidden);
await page.click('main article');
await new Promise((r) => setTimeout(r, 250));
const mobDetail = await page.evaluate(() => {
  const aside = document.querySelector('aside[role="dialog"]') as HTMLElement;
  const r = aside.getBoundingClientRect();
  return { w: r.width, h: r.height, back: !!aside.querySelector('button[aria-label="返回列表"]') };
});
check('手机详情全屏 + ← 返回', mobDetail.w === 390 && mobDetail.h === 844 && mobDetail.back, JSON.stringify(mobDetail));
await page.screenshot({ path: path.join(OUT, 'mobile-detail.png') });
await page.evaluate(() => (document.querySelector('aside button[aria-label="返回列表"]') as HTMLButtonElement).click());
await new Promise((r) => setTimeout(r, 200));
await page.screenshot({ path: path.join(OUT, 'mobile-cards.png') });

const real404 = http404.filter((u) => !u.endsWith('/favicon.ico'));
check('无 JS 错误', errors.filter((e) => !e.includes('Failed to load resource')).length === 0, errors.slice(0, 3).join(' | '));
check('无 404 资源（favicon 除外）', real404.length === 0, real404.join(','));

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
