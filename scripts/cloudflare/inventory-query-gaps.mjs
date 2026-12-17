#!/usr/bin/env node
// node scripts/cloudflare/inventory-query-gaps.mjs
// Static triage only. Does not follow helpers or detect silent empty/zero fallbacks.
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";

const directory = new URL("../../src/app/queries/", import.meta.url);
const pending = "This action is being migrated to Cloudflare.";
const gaps = [];

function inspect(source, name, body) {
  let guard;
  let cloudflareCall = false;
  function visit(node) {
    if (ts.isStringLiteralLike(node) && node.text === pending) guard = node;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.expression.getText(source) === "cloudflareApi") {
        cloudflareCall = true;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(body);
  if (guard && !cloudflareCall) {
    const { line } = source.getLineAndCharacterOfPosition(guard.getStart(source));
    gaps.push({ file: source.fileName, line: line + 1, name });
  }
}

for (const file of readdirSync(directory).filter(f => f.endsWith(".ts")).sort()) {
  const text = readFileSync(new URL(file, directory), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      inspect(source, statement.name.text, statement.body);
    } else if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
          inspect(source, name.getText(source), initializer.body);
        }
      }
    }
  }
}

for (const { file, line, name } of gaps) console.log(`src/app/queries/${file}:${line}\t${name}`);
console.log(`${gaps.length} candidates in ${new Set(gaps.map(g => g.file)).size} files with a migration guard and no direct cloudflareApi call.`);
