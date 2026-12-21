#!/usr/bin/env node
// Baixa o código-fonte de um deployment da Vercel (feito pela CLI) para uma pasta local.
//
// Uso:
//   VERCEL_TOKEN=xxxx node scripts/recover-deployment-source.mjs [pasta-destino]
//
// Crie o token em https://vercel.com/account/tokens (pode apagar depois).

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DEPLOYMENT_ID = process.env.DEPLOYMENT_ID || 'dpl_DjHQ814Pj4EufxHnV7JmXFauHsHo';
const TEAM_ID = process.env.VERCEL_TEAM_ID || 'team_00BQ2QPoj0m4jpPOoVGMGvVC';
const TOKEN = process.env.VERCEL_TOKEN;
const OUT_DIR = path.resolve(process.argv[2] || 'producao-vercel');

const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.json', '.css', '.html', '.md', '.prisma',
  '.sh', '.svg', '.webmanifest', '.txt', '.example', '.yml', '.yaml',
]);

if (!TOKEN) {
  console.error('Defina VERCEL_TOKEN. Crie em https://vercel.com/account/tokens');
  process.exit(1);
}

async function api(url) {
  const response = await fetch(`https://api.vercel.com${url}${url.includes('?') ? '&' : '?'}teamId=${TEAM_ID}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText} em ${url}: ${await response.text()}`);
  }
  return response;
}

function collectFiles(nodes, prefix = '') {
  const files = [];
  for (const node of nodes || []) {
    const current = prefix ? `${prefix}/${node.name}` : node.name;
    if (node.type === 'directory') files.push(...collectFiles(node.children, current));
    else if (node.type === 'file') files.push({ path: current, uid: node.uid });
  }
  return files;
}

async function download(uid) {
  const response = await api(`/v8/deployments/${DEPLOYMENT_ID}/files/${uid}`);
  const type = response.headers.get('content-type') || '';
  const buffer = Buffer.from(await response.arrayBuffer());
  if (type.includes('application/json')) {
    try {
      const parsed = JSON.parse(buffer.toString('utf8'));
      if (parsed && typeof parsed.data === 'string') return Buffer.from(parsed.data, 'base64');
    } catch {
      // arquivo .json comum: devolve como está
    }
  }
  return buffer;
}

const tree = await (await api(`/v6/deployments/${DEPLOYMENT_ID}/files`)).json();
const files = collectFiles(tree)
  .filter((file) => file.path.startsWith('src/'))
  .map((file) => ({ ...file, rel: file.path.slice(4) }))
  // Build gerado e banco local não precisam ser recuperados.
  .filter((file) => !file.rel.startsWith('public/app/') && !file.rel.endsWith('.db'));

console.log(`Baixando ${files.length} arquivos para ${OUT_DIR} ...`);
let done = 0;
for (const file of files) {
  let content = await download(file.uid);
  if (TEXT_EXT.has(path.extname(file.rel).toLowerCase())) {
    content = Buffer.from(content.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
  }
  const target = path.join(OUT_DIR, file.rel);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  done += 1;
  if (done % 20 === 0) console.log(`  ${done}/${files.length}`);
}
console.log(`Pronto: ${done} arquivos em ${OUT_DIR}`);
