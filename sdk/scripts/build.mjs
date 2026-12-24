import fs from 'node:fs';
import path from 'node:path';
import module from 'node:module';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcPath = path.join(rootDir, 'src', 'agent-guard.ts');
const distDir = path.join(rootDir, 'dist');
const outPath = path.join(distDir, 'agent-guard.js');

const MAX_GZIP_BYTES = 8192;

function isIdentChar(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 || // _
    c === 36    // $
  );
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'void',
  'delete',
  'throw',
  'new',
  'case',
  'yield',
  'await',
  'else'
]);

/**
 * Lexer-aware JavaScript minifier that strips comments and redundant whitespace
 * while preserving string literals, template literals, and regex literals intact.
 */
function minifyJs(code) {
  const tokens = [];
  let i = 0;
  const n = code.length;
  let prevSignificant = '';

  const canStartRegex = () => {
    if (!prevSignificant) return true;
    if (REGEX_PRECEDING_KEYWORDS.has(prevSignificant)) return true;
    const lastCh = prevSignificant[prevSignificant.length - 1];
    return '([{:;,!&|?+-*~^%<>='.includes(lastCh);
  };

  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];

    // Whitespace / newlines
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      let hasNewline = ch === '\n' || ch === '\r';
      i++;
      while (i < n && (code[i] === ' ' || code[i] === '\t' || code[i] === '\r' || code[i] === '\n')) {
        if (code[i] === '\n' || code[i] === '\r') hasNewline = true;
        i++;
      }
      tokens.push({ type: 'ws', value: hasNewline ? '\n' : ' ' });
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && code[i] !== '\n') i++;
      continue;
    }

    // Multi-line comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    // Single or double quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let start = i++;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      const val = code.slice(start, i);
      tokens.push({ type: 'lit', value: val });
      prevSignificant = quote;
      continue;
    }

    // Template literal (handles nested ${...} blocks)
    if (ch === '`') {
      const start = i++;
      let braceDepth = 0;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (braceDepth === 0 && code[i] === '$' && code[i + 1] === '{') {
          braceDepth = 1;
          i += 2;
          continue;
        }
        if (braceDepth > 0) {
          if (code[i] === '{') braceDepth++;
          else if (code[i] === '}') braceDepth--;
          i++;
          continue;
        }
        if (code[i] === '`') {
          i++;
          break;
        }
        i++;
      }
      const val = code.slice(start, i);
      tokens.push({ type: 'lit', value: val });
      prevSignificant = '`';
      continue;
    }

    // Regex literal
    if (ch === '/' && next !== '/' && next !== '*' && canStartRegex()) {
      const start = i++;
      let inClass = false;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === '[') inClass = true;
        else if (code[i] === ']') inClass = false;
        else if (code[i] === '/' && !inClass) {
          i++;
          while (i < n && /[a-z]/i.test(code[i])) i++;
          break;
        }
        i++;
      }
      const val = code.slice(start, i);
      tokens.push({ type: 'lit', value: val });
      prevSignificant = '/';
      continue;
    }

    // Identifier or number
    if (isIdentChar(ch)) {
      const start = i++;
      while (i < n && isIdentChar(code[i])) i++;
      const val = code.slice(start, i);
      tokens.push({ type: 'id', value: val });
      prevSignificant = val;
      continue;
    }

    // Punctuation / operator char
    tokens.push({ type: 'punct', value: ch });
    prevSignificant = ch;
    i++;
  }

  let out = '';
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    if (tok.type !== 'ws') {
      out += tok.value;
      continue;
    }
    const prev = out[out.length - 1] || '';
    let nextTok = null;
    for (let j = idx + 1; j < tokens.length; j++) {
      if (tokens[j].type !== 'ws') {
        nextTok = tokens[j];
        break;
      }
    }
    if (!prev || !nextTok) continue;
    const nextCh = nextTok.value[0];
    if (isIdentChar(prev) && isIdentChar(nextCh)) {
      out += ' ';
    } else if ((prev === '+' && nextCh === '+') || (prev === '-' && nextCh === '-')) {
      out += ' ';
    }
  }
  return out.trim();
}

const tsSource = fs.readFileSync(srcPath, 'utf8');

if (typeof module.stripTypeScriptTypes !== 'function') {
  throw new Error('Node 22.7+ with module.stripTypeScriptTypes is required to build @agendetect/sdk');
}

const strippedJs = module.stripTypeScriptTypes(tsSource, { mode: 'strip' });
// Remove any residual empty `export {};` that TS module stripping might emit
const browserSafeJs = strippedJs.replace(/^\s*export\s*\{\s*\}\s*;?\s*$/gm, '');
const minified = '/* AgenDetect SDK v1.0.0 */' + minifyJs(browserSafeJs) + '\n';

// Validate that the compiled bundle parses cleanly as a standard browser <script>
new vm.Script(minified, { filename: 'agent-guard.js' });

fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(outPath, minified, 'utf8');

const rawBytes = Buffer.byteLength(minified, 'utf8');
const gzipBytes = zlib.gzipSync(Buffer.from(minified, 'utf8'), { level: 9 }).byteLength;

if (gzipBytes >= MAX_GZIP_BYTES) {
  throw new Error(`dist/agent-guard.js gzipped size (${gzipBytes} B) exceeds 8192 B budget!`);
}

console.log(
  `[agendetect/sdk] Built dist/agent-guard.js — raw: ${rawBytes} B, gzipped: ${gzipBytes} B (< ${MAX_GZIP_BYTES} B limit)`
);
