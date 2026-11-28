import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

// 浏览器端 worker 副作用单独成模块：parsePdf.ts 因此可被 Node 自测脚本直接导入
pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
