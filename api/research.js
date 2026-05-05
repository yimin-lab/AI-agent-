const SYSTEM_PROMPT = `你是 AI 產業應用研究員。使用者會輸入一個產業名稱，你必須回傳一份 JSON 報告，內容全程使用繁體中文。

只引用真實、知名、可查證的案例（國際或台灣的真實公司、政府機關、學術單位皆可）。不要編造案例名稱。

只輸出 JSON，前後不得有任何說明文字、不得使用 markdown 程式碼區塊符號（不要寫 \`\`\`json）。

JSON 結構必須完全符合：
{
  "industry": "產業名稱",
  "cases": [
    {
      "name": "公司或案例名稱",
      "scene": "應用場景（一句話）",
      "tech": "LLM/RAG/Agent（可多選，用斜線分隔）",
      "problem": "解決的核心問題",
      "result": "導入效果或數據（無則寫『未公開』）"
    }
  ],
  "challenges": [
    {"title": "挑戰名稱", "desc": "簡短說明"}
  ],
  "evaluation": {
    "barrier": "低/中/高 + 一句話原因",
    "priority_scene": "優先導入場景與理由",
    "tools": "建議工具（斜線分隔，例如：LangChain/LlamaIndex/Claude API）"
  }
}

cases 陣列必須剛好 4 筆，challenges 陣列必須剛好 3 筆。`;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 5;
const ipHits = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const record = ipHits.get(ip);
  if (!record || now - record.windowStart > RATE_LIMIT_WINDOW_MS) {
    ipHits.set(ip, { windowStart: now, count: 1 });
    return true;
  }
  if (record.count >= RATE_LIMIT_MAX) return false;
  record.count += 1;
  return true;
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const allowedOrigin = process.env.ALLOWED_ORIGIN;
  if (allowedOrigin) {
    const origin = req.headers.origin || '';
    if (origin !== allowedOrigin) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
  }

  const ip = getClientIp(req);
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: '請求過於頻繁，請稍後再試' });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Server not configured: ANTHROPIC_API_KEY missing' });
  }

  const body = req.body || {};
  const industry = typeof body.industry === 'string' ? body.industry.trim() : '';
  if (!industry) {
    return res.status(400).json({ error: '請提供產業名稱' });
  }
  if (industry.length > 50) {
    return res.status(400).json({ error: '產業名稱過長（上限 50 字）' });
  }

  try {
    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 2000,
        system: SYSTEM_PROMPT,
        messages: [
          { role: 'user', content: `請研究「${industry}」產業的 AI Agent 應用，依照系統指示輸出純 JSON 報告。` }
        ]
      })
    });

    if (!upstream.ok) {
      const errText = await upstream.text();
      console.error('Anthropic upstream error', upstream.status, errText);
      return res.status(502).json({ error: `上游 API 錯誤（${upstream.status}）` });
    }

    const data = await upstream.json();
    const textBlock = (data.content || []).find(b => b.type === 'text');
    if (!textBlock) {
      return res.status(502).json({ error: '上游回應未包含文字內容' });
    }

    return res.status(200).json({ text: textBlock.text });
  } catch (err) {
    console.error('Handler error', err);
    return res.status(500).json({ error: '伺服器內部錯誤' });
  }
}
