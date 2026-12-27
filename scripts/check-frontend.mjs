// index.html 안의 인라인 스크립트 문법만 검사합니다. 코드는 실행하지 않습니다.
// 사용법: node scripts/check-frontend.mjs [index.html 경로]
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const path = process.argv[2] ?? "index.html";
const html = readFileSync(path, "utf8");

// src 속성이 있는 외부 스크립트는 제외하고 인라인 스크립트만 추출합니다.
const blocks = [];
const re = /<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
let m;
while ((m = re.exec(html)) !== null) {
  if (m[1].trim()) blocks.push(m[1]);
}

if (blocks.length === 0) {
  console.error(`${path}: 검사할 인라인 스크립트가 없습니다.`);
  process.exit(1);
}

let failed = 0;
blocks.forEach((code, i) => {
  try {
    // 컴파일만 수행합니다. 실행하지 않으므로 부작용이 없습니다.
    new Script(code, { filename: `${path}#inline-script-${i + 1}` });
    console.log(`inline script ${i + 1}: 문법 정상 (${code.length}자)`);
  } catch (err) {
    failed += 1;
    console.error(`inline script ${i + 1}: 문법 오류`);
    console.error(err.message);
  }
});

if (failed > 0) process.exit(1);
console.log(`${path}: 인라인 스크립트 ${blocks.length}개 문법 검사 통과`);
