// index.html이 참조하는 외부 스크립트와 인라인 스크립트의 문법만 검사합니다. 코드는 실행하지 않습니다.
// 스타일시트 연결 파일이 실제로 존재하는지도 확인합니다.
// 사용법: node scripts/check-frontend.mjs [index.html 경로]
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { Script } from "node:vm";

const path = process.argv[2] ?? "index.html";
const html = readFileSync(path, "utf8");
const baseDir = dirname(path);

let failed = 0;
let checked = 0;

function checkCode(code, filename) {
  checked += 1;
  try {
    new Script(code, { filename });
    console.log(`${filename}: 문법 정상 (${code.length}자)`);
  } catch (err) {
    failed += 1;
    console.error(`${filename}: 문법 오류`);
    console.error(err.message);
  }
}

const srcRe = /<script[^>]*\bsrc\s*=\s*"([^"]+)"[^>]*>/gi;
let m;
while ((m = srcRe.exec(html)) !== null) {
  const src = m[1].split("?")[0];
  const file = join(baseDir, src);
  if (!existsSync(file)) {
    failed += 1;
    console.error(`${src}: 참조된 스크립트 파일이 없습니다.`);
    continue;
  }
  checkCode(readFileSync(file, "utf8"), src);
}

const inlineRe = /<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
let i = 0;
while ((m = inlineRe.exec(html)) !== null) {
  if (m[1].trim()) {
    i += 1;
    checkCode(m[1], `${path}#inline-script-${i}`);
  }
}

const cssRe = /<link[^>]*\bhref\s*=\s*"([^"]+\.css)(?:\?[^"]*)?"[^>]*>/gi;
let cssCount = 0;
while ((m = cssRe.exec(html)) !== null) {
  cssCount += 1;
  const file = join(baseDir, m[1]);
  if (!existsSync(file)) {
    failed += 1;
    console.error(`${m[1]}: 참조된 스타일시트 파일이 없습니다.`);
  } else {
    console.log(`${m[1]}: 스타일시트 존재 확인`);
  }
}

if (checked === 0) {
  console.error(`${path}: 검사할 스크립트가 없습니다.`);
  process.exit(1);
}
if (failed > 0) process.exit(1);
console.log(`${path}: 스크립트 ${checked}개 문법 검사와 스타일시트 ${cssCount}개 확인 통과`);

// Frontend syntax check entry point.
