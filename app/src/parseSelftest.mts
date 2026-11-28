/**
 * 自测脚本（Node，不参与浏览器构建）：直接调用真实 parsePdfFile 验证 title/year/authors。
 * 运行：node src/parseSelftest.mts [pdf 路径]
 * Node 下 pdf.js 主入口会提示改用 legacy 版，但文本抽取可用；浏览器端走 ./pdfWorker 配置的 worker。
 */
import fs from 'node:fs';
import { extractPdf, parsePdfFile } from './parsePdf.ts';

const pdfPath = process.argv[2] ?? 'D:/claude/_tianchi/eval/arxiv.pdf';
const buf = fs.readFileSync(pdfPath);
const fakeFile = {
  name: pdfPath.split(/[\\/]/).pop() ?? 'paper.pdf',
  size: buf.length,
  arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
};

const payload = await extractPdf(fakeFile);
console.log('=== 首页自上而下的前 10 行（字号）===');
for (const l of payload.sizeLines.slice(0, 10)) {
  console.log(`${String(l.size).padStart(6)}pt | y=${l.y.toFixed(0).padStart(4)} | ${l.text.slice(0, 66)}`);
}

const paper = await parsePdfFile(fakeFile);
console.log('\n=== parsePdfFile 抽取结果 ===');
console.log('title  :', JSON.stringify(paper.title));
console.log('year   :', JSON.stringify(paper.year));
console.log('authors:', JSON.stringify(paper.authors));
console.log('dataset:', JSON.stringify(paper.dataset));
console.log('note   :', paper.extractNote);
