// 假 LLM 上游：只监听 /v1/chat/completions，打印收到的请求头，返回一段合法 JSON
// 用来在真实进程里证明「BASE_URL 拼接正确」+「LLM_EXTRA_HEADERS 真的带上了」
import { createServer } from 'node:http';

const body = JSON.stringify({
  choices: [
    {
      message: {
        role: 'assistant',
        content: JSON.stringify({
          fields: { year: '2021', method: 'Transformer + CNN 编码器-解码器', dataset: 'ACDC / BTCV', metrics: '', title: '', authors: '', researchQuestion: '', conclusion: '', limitations: '', abstract: '' },
          confidence: 0.82,
          evidence: { method: 'combines Transformers and CNNs', dataset: 'validated on the ACDC' },
        }),
      },
    },
  ],
});

const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    console.log(`[mock-llm] ${req.method} ${req.url}`);
    for (const [k, v] of Object.entries(req.headers)) console.log(`[mock-llm]   ${k}: ${v}`);
    if (!req.url.endsWith('/v1/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'wrong path: ' + req.url }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
});
server.listen(59999, '127.0.0.1', () => console.log('[mock-llm] listening on 127.0.0.1:59999'));
