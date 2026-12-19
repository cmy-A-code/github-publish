#!/usr/bin/env node
// publish-repo.mjs — publish a local directory to GitHub with the Git Data API
// (no local git required). Creates the repo on first run, then appends a commit
// containing every project file.
//
// Usage:
//   node publish-repo.mjs --dir "D:\path\to\project" --repo my-project \
//        [--desc "one line"] [--public] [--owner <owner>] [--branch main]
//
// Token: $env:GH_TOKEN, or a file path in $GITHUB_PUBLISH_TOKEN_FILE containing a ghp_* token.
// Owner: --owner, $GH_OWNER, or the authenticated user.
//
// Safety: refuses to publish files matching .env / secrets patterns, skips
// .git, node_modules, runtime, logs and files > 40 MB.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const getArg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const DIR = getArg('--dir', '');
const REPO = getArg('--repo', '');
const DESC = getArg('--desc', '');
let OWNER = getArg('--owner', process.env.GH_OWNER || '');
const BRANCH = getArg('--branch', 'main');
const PRIVATE = !args.includes('--public');
const TOKEN_FILE = process.env.GITHUB_PUBLISH_TOKEN_FILE || '';
const API = 'https://api.github.com';
const MAX_BYTES = 40 * 1024 * 1024;

if (!DIR || !REPO) { console.error('usage: node publish-repo.mjs --dir <dir> --repo <name> [--desc ..] [--public] [--owner ..]'); process.exit(2); }

function readToken() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  if (TOKEN_FILE && fs.existsSync(TOKEN_FILE)) {
    const m = fs.readFileSync(TOKEN_FILE, 'utf8').match(/(ghp_[A-Za-z0-9]{36,})/);
    if (m) return m[1];
  }
  return null;
}

const TOKEN = readToken();
if (!TOKEN) { console.error('no token: set GH_TOKEN or keep the token file in place'); process.exit(2); }

const headers = {
  Authorization: `token ${TOKEN}`,
  'User-Agent': 'dsh-publish-repo',
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
};

async function api(method, p, body) {
  const r = await fetch(API + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${String(text).slice(0, 300)}`);
  return json;
}

async function resolveOwner() {
  if (OWNER) return OWNER;
  const r = await fetch(API + '/user', { headers });
  const j = await r.json();
  if (!j.login) throw new Error('cannot resolve owner; pass --owner or set GH_OWNER');
  return j.login;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'runtime', 'bin', 'obj', '__pycache__', '.venv', 'venv']);
const SKIP_EXT = new Set(['.log', '.tmp', '.pid', '.dll', '.exe', '.pdb']);
const SECRET_PATTERNS = [
  /(^|[\\/])\.env(\.|$)/i,
  /secrets?\.[a-z0-9]+$/i,
  /\.pem$|\.key$|\.pfx$/i,
];

function collect(dir, rel = '') {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    const r = rel ? rel + '/' + ent.name : ent.name;
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name.toLowerCase())) continue;
      out.push(...collect(abs, r));
      continue;
    }
    if (!ent.isFile()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (SKIP_EXT.has(ext)) continue;
    if (SECRET_PATTERNS.some((p) => p.test(ent.name))) continue;
    const size = fs.statSync(abs).size;
    if (size > MAX_BYTES) { console.warn('skip (too large):', r, size); continue; }
    out.push({ rel: r, abs, size });
  }
  return out;
}

const readB64 = (f) => fs.readFileSync(f.abs).toString('base64');

const main = async () => {
  if (!OWNER) OWNER = await resolveOwner();
  const files = collect(DIR);
  if (!files.length) throw new Error('no files to publish in ' + DIR);
  console.log('files:', files.length, 'total', files.reduce((a, f) => a + f.size, 0), 'bytes');

  let repo;
  try {
    repo = await api('POST', '/user/repos', {
      name: REPO, description: DESC, private: PRIVATE, has_issues: true, has_wiki: false, auto_init: false,
    });
    console.log('created', repo.full_name, 'private=' + repo.private);
  } catch (e) {
    if (!/422/.test(e.message)) throw e;
    repo = await api('GET', `/repos/${OWNER}/${REPO}`);
    console.log('exists:', repo.full_name, 'private=' + repo.private);
  }

  // initialise empty repo with the first file (Contents API), otherwise reuse head
  let headSha = null;
  try {
    const first = files[0];
    const init = await api('PUT', `/repos/${OWNER}/${REPO}/contents/${first.rel}`, {
      message: 'Initial commit', content: readB64(first),
    });
    headSha = init.commit.sha;
    console.log('init commit', headSha);
  } catch (e) {
    if (!/422|409/.test(e.message)) throw e;
    const ref = await api('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
    headSha = ref.object.sha;
    console.log('reuse head', headSha);
  }

  const head = await api('GET', `/repos/${OWNER}/${REPO}/git/commits/${headSha}`);
  const tree = [];
  for (const f of files) {
    if (f.rel === files[0].rel && headSha) { /* already in the init commit */ }
    const blob = await api('POST', `/repos/${OWNER}/${REPO}/git/blobs`, { content: readB64(f), encoding: 'base64' });
    tree.push({ path: f.rel, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const treeRes = await api('POST', `/repos/${OWNER}/${REPO}/git/trees`, { base_tree: head.tree.sha, tree });
  const commit = await api('POST', `/repos/${OWNER}/${REPO}/git/commits`, {
    message: 'Publish ' + REPO, tree: treeRes.sha, parents: [headSha],
  });
  await api('PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, { sha: commit.sha });
  console.log(JSON.stringify({ ok: true, url: repo.html_url, commit: commit.sha, files: files.length, private: repo.private }));
};

main().catch((e) => { console.error('FATAL:', String(e).slice(0, 800)); process.exit(1); });
