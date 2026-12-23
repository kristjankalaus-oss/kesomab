import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!existsSync(envPath)) return;
  const lines = readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile();

const PORT = Number(process.env.PORT || 3457);
const HOST = process.env.HOST || '127.0.0.1';
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = path.join(__dirname, 'data', 'products.json');
const REPORTS_FILE = path.join(__dirname, 'data', 'reports.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
};

const CATEGORIES = [
  'Piimatooted',
  'Maiustused ja šokolaad',
  'Joogid ja vesi',
  'Leib ja pagaritooted',
  'Lihatooted',
  'Snäkid ja krõpsud',
  'Jäätis',
  'Hoidised ja kastmed',
  'Kohv',
  'Muu',
];

async function readJsonFile(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJsonFile(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1_000_000) throw new Error('Päring on liiga suur.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf-8');
  return text ? JSON.parse(text) : {};
}

async function fetchOpenFoodFactsByBarcode(barcode) {
  const clean = barcode.replace(/\D/g, '');
  if (clean.length < 8) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${clean}.json`, {
      signal: controller.signal,
      headers: { 'User-Agent': 'KesOmab/1.0 (+civic-tech)' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.status !== 1 || !data.product) return null;
    return {
      name: data.product.product_name || data.product.product_name_et || '',
      brand: data.product.brands || '',
      countries: data.product.countries || '',
      categories: data.product.categories || '',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function lookupWithGemini(query, offInfo, apiKey) {
  const offContext = offInfo
    ? `\nOpen Food Facts triipkoodi info: Nimi="${offInfo.name}", Bränd="${offInfo.brand}", Kategooria="${offInfo.categories}", Riigid="${offInfo.countries}".`
    : '';

  const prompt = `Sa oled neutraalne, faktipõhine Eesti tarbijainfo uurija. Kasutaja küsib toote või brändi omanikustruktuuri kohta: "${query}".${offContext}

REEGLID:
- Ole 100% faktipõhine ja neutraalne. Ära mõtle fakte välja; kui sa pole kindel, ütle ausalt.
- Erista selgelt kahte asja: (1) kes on lõplik omanik / emaettevõte / kas börsifirma suurte varahaldusfondidega (nt Vanguard, BlackRock jt), (2) kas toodet toodetakse Eestis või välismaal.
- Vali kategooria TÄPSELT selle nimekirja hulgast: ${CATEGORIES.join(', ')}.
- Vasta AINULT kehtiva JSON objektiga (ilma markdowni koodiblokkideta):
{
  "name": "Toote või brändi selge nimetus eesti keeles",
  "brand": "Brändi nimi",
  "website": "Brändi ametlik domeen ilma https://-ta (nt paulig.ee või pringles.com)",
  "category": "Üks ülalolevatest kategooriatest",
  "ownershipType": "estonian" | "foreign_corp" | "asset_managers",
  "ownerCountry": "Omaniku päritoluriik, nt Eesti, Norra, Soome, USA, Šveits",
  "producedInEstonia": true | false,
  "productionNote": "Ühe lausega, kus toodetakse",
  "parentCompany": "Lõplik emaettevõte või kontsern",
  "ownershipChain": [
    { "level": "Bränd", "name": "...", "country": "..." },
    { "level": "Tootja / Eesti ettevõte", "name": "...", "country": "..." },
    { "level": "Emaettevõte", "name": "...", "country": "..." }
  ],
  "source": "Avalik allikas (nt Äriregister, börsiteated, ettevõtte koduleht)",
  "summary": "2 lausega neutraalne kokkuvõte toote omandisuhetest"
}`;

  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.15,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API viga (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) throw new Error('Gemini API ei tagastanud vastust.');

  const parsed = JSON.parse(raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim());
  const validType = ['estonian', 'foreign_corp', 'asset_managers'].includes(parsed.ownershipType)
    ? parsed.ownershipType
    : 'foreign_corp';

  return {
    id: `prod-${Date.now()}`,
    name: parsed.name || query,
    brand: parsed.brand || query,
    website: String(parsed.website || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim(),
    category: CATEGORIES.includes(parsed.category) ? parsed.category : 'Muu',
    ownershipType: validType,
    ownerCountry: parsed.ownerCountry || 'Täpsustamisel',
    producedInEstonia: Boolean(parsed.producedInEstonia),
    productionNote: parsed.productionNote || '',
    parentCompany: parsed.parentCompany || parsed.brand || query,
    ownershipChain: Array.isArray(parsed.ownershipChain) ? parsed.ownershipChain : [],
    source: parsed.source || 'AI-põhine päring (kontrolli Äriregistrist)',
    checkedAt: new Date().toISOString().slice(0, 10),
    isSample: false,
    analyzedWith: `Gemini AI (${model})`,
    summary: parsed.summary || '',
  };
}

async function bulkGenerateWithGemini(topic, category, count, existingBrands, apiKey) {
  const safeCount = Math.min(10, Math.max(2, Number(count) || 5));
  const prompt = `Sa oled neutraalne, faktipõhine Eesti poeriiuli ja tarbijainfo uurija.
Genereeri ${safeCount} TUNTUD ja PÄRIS Eestis müüdavat toodet/brändi järgmisel teemal: "${topic || category}".
Kategooria fookus: ${category === 'all' ? 'vabalt sobivad kategooriad' : category}.

VÄGA OLULISED REEGLID:
1. ÄRA KORDA neid juba olemasolevaid brände: ${existingBrands.join(', ')}.
2. Lisa võimalusel tasakaalustatult nii 100% Eesti omanikega kohalikke tootjaid ("estonian") kui ka väliskontserne ("foreign_corp") ja suuri börsifirmasid ("asset_managers").
3. Ole 100% faktipõhine — lisa ainult brände, mille omanikustruktuuris oled kindel.
4. Vali iga toote "category" TÄPSELT sellest loetelust: ${CATEGORIES.join(', ')}.
5. Vasta AINULT kehtiva JSON massiiviga (ilma markdowni koodiblokkideta), kus iga element on kujul:
[
  {
    "name": "Toote/brändi selge nimetus eesti keeles",
    "brand": "Brändi nimi",
    "website": "Brändi ametlik domeen ilma https://-ta (nt paulig.ee)",
    "category": "Kategooria loetelust",
    "ownershipType": "estonian" | "foreign_corp" | "asset_managers",
    "ownerCountry": "Omaniku päritoluriik",
    "producedInEstonia": true | false,
    "productionNote": "Ühe lausega, kus toodetakse",
    "parentCompany": "Lõplik emaettevõte",
    "ownershipChain": [
      { "level": "Bränd", "name": "...", "country": "..." },
      { "level": "Emaettevõte", "name": "...", "country": "..." }
    ],
    "source": "Avalik allikas (nt Äriregister, ettevõtte koduleht)",
    "summary": "1-2 lausega neutraalne kokkuvõte"
  }
]`;

  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API viga (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) throw new Error('Gemini API ei tagastanud vastust.');

  const parsedList = JSON.parse(raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim());
  if (!Array.isArray(parsedList)) throw new Error('Gemini vastus ei olnud loend.');

  const existingSet = new Set(existingBrands.map((b) => b.toLowerCase()));
  const created = [];
  const now = Date.now();

  parsedList.forEach((p, idx) => {
    const brand = String(p.brand || '').trim();
    if (!brand || existingSet.has(brand.toLowerCase())) return;
    existingSet.add(brand.toLowerCase());
    const validType = ['estonian', 'foreign_corp', 'asset_managers'].includes(p.ownershipType)
      ? p.ownershipType
      : 'foreign_corp';
    created.push({
      id: `prod-${now}-${idx}`,
      name: String(p.name || brand).trim(),
      brand,
      website: String(p.website || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim(),
      category: CATEGORIES.includes(p.category) ? p.category : 'Muu',
      ownershipType: validType,
      ownerCountry: String(p.ownerCountry || 'Täpsustamisel').trim(),
      producedInEstonia: Boolean(p.producedInEstonia),
      productionNote: String(p.productionNote || '').trim(),
      parentCompany: String(p.parentCompany || brand).trim(),
      ownershipChain: Array.isArray(p.ownershipChain) ? p.ownershipChain : [],
      source: String(p.source || 'AI-põhine päring (kontrolli Äriregistrist)').trim(),
      checkedAt: new Date().toISOString().slice(0, 10),
      isSample: false,
      analyzedWith: `Gemini AI (${model})`,
      summary: String(p.summary || '').trim(),
    });
  });

  return created;
}

async function serveStatic(reqPath, res) {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const fullPath = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, SECURITY_HEADERS);
    res.end('Keelatud');
    return;
  }

  try {
    const content = await fs.readFile(fullPath);
    const ext = path.extname(fullPath);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  } catch {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Lehte ei leitud');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  try {
    if (url.pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        hasServerGeminiKey: Boolean(process.env.GEMINI_API_KEY),
        requiresAdminToken: Boolean(ADMIN_TOKEN),
      });
    }

    if (url.pathname === '/api/products' && req.method === 'GET') {
      const products = await readJsonFile(DATA_FILE, []);
      return sendJson(res, 200, { products, categories: CATEGORIES });
    }

    if (url.pathname === '/api/lookup' && req.method === 'POST') {
      const body = await readBody(req);
      const query = String(body.query || '').trim();
      const apiKey = String(body.apiKey || process.env.GEMINI_API_KEY || '').trim();

      if (query.length < 2) {
        return sendJson(res, 400, { error: 'Palun sisesta toote, brändi nimi või triipkood.' });
      }

      // 1. Check if already in local DB
      const products = await readJsonFile(DATA_FILE, []);
      const qLower = query.toLowerCase();
      const existing = products.find(
        (p) =>
          p.name.toLowerCase().includes(qLower) ||
          p.brand.toLowerCase().includes(qLower) ||
          p.parentCompany.toLowerCase().includes(qLower)
      );
      if (existing && !body.forceAi) {
        return sendJson(res, 200, { product: existing, source: 'database' });
      }

      // 2. If looks like a barcode, try Open Food Facts first
      let offInfo = null;
      const digitsOnly = query.replace(/\s/g, '');
      const isBarcode = /^\d{8,14}$/.test(digitsOnly);
      if (isBarcode) {
        offInfo = await fetchOpenFoodFactsByBarcode(digitsOnly);
        if (offInfo) {
          const offBrand = (offInfo.brand || '').toLowerCase();
          const offName = (offInfo.name || '').toLowerCase();
          const matchedExisting = products.find((p) => {
            const b = p.brand.toLowerCase();
            return (offBrand && (offBrand.includes(b) || b.includes(offBrand))) || (offName && offName.includes(b));
          });
          if (matchedExisting && !body.forceAi) {
            return sendJson(res, 200, {
              product: matchedExisting,
              source: 'barcode_db',
              scannedName: offInfo.name || offInfo.brand,
              barcode: digitsOnly,
            });
          }
        }
      }

      if (!apiKey) {
        if (offInfo) {
          return sendJson(res, 400, {
            error: `Triipkood tuvastati: „${offInfo.name || offInfo.brand}“ (${offInfo.brand || 'bränd teadmata'}), kuid seda brändi pole veel andmebaasis. Lisa Seadetes Gemini API võti, et omanik automaatselt kontrollida.`,
          });
        }
        return sendJson(res, 400, {
          error:
            'Toodet ei leitud kohalikust andmebaasist. Uute toodete automaatseks otsimiseks lisa Seadetes Gemini API võti (või lisa toode käsitsi).',
        });
      }

      const lookupTerm = offInfo?.brand || offInfo?.name || (isBarcode ? `Triipkood ${digitsOnly}` : query);
      const analyzed = await lookupWithGemini(lookupTerm, offInfo, apiKey);
      products.unshift(analyzed);
      await writeJsonFile(DATA_FILE, products);
      return sendJson(res, 201, {
        product: analyzed,
        source: 'gemini',
        scannedName: offInfo?.name || '',
        barcode: isBarcode ? digitsOnly : '',
      });
    }

    if (url.pathname === '/api/bulk-generate' && req.method === 'POST') {
      const body = await readBody(req);
      const topic = String(body.topic || '').trim();
      const category = String(body.category || 'all').trim();
      const count = Number(body.count || 5);
      const apiKey = String(body.apiKey || process.env.GEMINI_API_KEY || '').trim();

      if (!apiKey) {
        return sendJson(res, 400, {
          error: 'Automaatseks hulgi lisamiseks on vaja Gemini API võtit (lisa Seadetes ⚙ või serveri keskkonnamuutujana).',
        });
      }

      const products = await readJsonFile(DATA_FILE, []);
      const existingBrands = products.map((p) => p.brand);
      const added = await bulkGenerateWithGemini(topic, category, count, existingBrands, apiKey);

      if (added.length === 0) {
        return sendJson(res, 400, { error: 'Uusi unikaalseid tooteid ei lisandunud. Proovi täpsemat teemat.' });
      }

      const next = [...added, ...products];
      await writeJsonFile(DATA_FILE, next);
      return sendJson(res, 201, { added, count: added.length });
    }

    if (url.pathname === '/api/products' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const brand = String(body.brand || '').trim();
      const category = CATEGORIES.includes(body.category) ? body.category : 'Muu';
      const ownershipType = ['estonian', 'foreign_corp', 'asset_managers'].includes(body.ownershipType)
        ? body.ownershipType
        : 'estonian';

      if (name.length < 2 || brand.length < 2) {
        return sendJson(res, 400, { error: 'Toote ja brändi nimi on kohustuslikud.' });
      }

      const product = {
        id: `prod-${Date.now()}`,
        name,
        brand,
        category,
        ownershipType,
        ownerCountry: String(body.ownerCountry || (ownershipType === 'estonian' ? 'Eesti' : 'Välisriik')).trim(),
        producedInEstonia: Boolean(body.producedInEstonia),
        productionNote: String(body.productionNote || '').trim(),
        parentCompany: String(body.parentCompany || brand).trim(),
        ownershipChain: [
          { level: 'Bränd', name: brand, country: body.ownerCountry || 'Eesti' },
          { level: 'Omanik / emaettevõte', name: String(body.parentCompany || brand).trim(), country: body.ownerCountry || 'Eesti' },
        ],
        source: String(body.source || 'Kogukonna lisatud').trim(),
        checkedAt: new Date().toISOString().slice(0, 10),
        isSample: false,
        summary: String(body.summary || '').trim(),
      };

      const products = await readJsonFile(DATA_FILE, []);
      products.unshift(product);
      await writeJsonFile(DATA_FILE, products);
      return sendJson(res, 201, { product });
    }

    if (url.pathname === '/api/reports' && req.method === 'POST') {
      const body = await readBody(req);
      const message = String(body.message || '').trim();
      if (message.length < 8) {
        return sendJson(res, 400, { error: 'Palun kirjelda parandust vähemalt 8 tähemärgiga.' });
      }
      const reports = await readJsonFile(REPORTS_FILE, []);
      reports.unshift({
        id: `rep-${Date.now()}`,
        createdAt: new Date().toISOString(),
        productId: String(body.productId || ''),
        productName: String(body.productName || ''),
        message: message.slice(0, 1500),
        sourceUrl: String(body.sourceUrl || '').slice(0, 500),
      });
      await writeJsonFile(REPORTS_FILE, reports);
      return sendJson(res, 201, { ok: true });
    }

    if (url.pathname.startsWith('/api/products/') && req.method === 'DELETE') {
      if (ADMIN_TOKEN) {
        const provided = (req.headers['x-admin-token'] || '').toString().trim();
        if (provided !== ADMIN_TOKEN) {
          return sendJson(res, 403, { error: 'Kustutamiseks on vaja halduri luba.' });
        }
      }
      const id = decodeURIComponent(url.pathname.replace('/api/products/', ''));
      const products = await readJsonFile(DATA_FILE, []);
      const next = products.filter((p) => p.id !== id);
      if (next.length === products.length) {
        return sendJson(res, 404, { error: 'Toodet ei leitud.' });
      }
      await writeJsonFile(DATA_FILE, next);
      return sendJson(res, 200, { deleted: id });
    }

    return await serveStatic(url.pathname, res);
  } catch (err) {
    return sendJson(res, 500, { error: err.message || 'Serveri viga.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`KesOmab töötab aadressil http://${HOST}:${PORT}`);
});
