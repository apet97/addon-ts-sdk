const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { moduleSpecifiers } = require("../../scripts/javascript-runtime-inspection.mjs");

function declarationSpecifiers(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const specs = [];
  function visit(node) {
    const literal =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isImportTypeNode(node)
          ? node.argument.literal
          : undefined;
    if (literal && ts.isStringLiteral(literal)) {
      specs.push({ start: literal.getStart(source), end: literal.end, value: literal.text });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return specs;
}

function resolveSpecifier(file, spec) {
  const base = path.resolve(path.dirname(file), spec);
  const isFile = (name) => fs.statSync(name, { throwIfNoEntry: false })?.isFile();
  const suffixes = /\.[cm]?js$/.test(spec) ? [""] : ["", ".js", "/index.js"];
  for (const suffix of suffixes) {
    const target = base + suffix;
    if (
      isFile(target) ||
      (file.endsWith(".d.ts") && target.endsWith(".js") && isFile(target.slice(0, -3) + ".d.ts"))
    )
      return suffix === "/index.js" ? spec.replace(/\/$/, "") + suffix : spec + suffix;
  }
  throw new Error(`Unresolved relative module ${spec} in ${file}`);
}

function fixEsmExtensions(esmDir) {
  let changedFiles = 0;
  let changedSpecs = 0;
  for (const relative of fs.readdirSync(esmDir, { recursive: true })) {
    if (!/\.(js|d\.ts)$/.test(relative)) continue;
    const file = path.join(esmDir, relative);
    const source = fs.readFileSync(file, "utf8");
    const specs = file.endsWith(".d.ts")
      ? declarationSpecifiers(file, source)
      : moduleSpecifiers(source);
    let output = source;
    for (const { start, end, value } of specs.reverse()) {
      if (!/^(?:\.{1,2})(?:\/|$)/.test(value)) continue;
      const resolved = resolveSpecifier(file, value);
      if (resolved === value) continue;
      output = output.slice(0, start) + JSON.stringify(resolved) + output.slice(end);
      changedSpecs++;
    }
    if (output !== source) {
      fs.writeFileSync(file, output);
      changedFiles++;
    }
  }
  return { changedSpecs, changedFiles };
}

module.exports = { fixEsmExtensions };
if (require.main === module) {
  const { changedSpecs, changedFiles } = fixEsmExtensions(
    path.join(__dirname, "..", "dist", "esm"),
  );
  console.log(`Fixed ESM relative specifiers: ${changedSpecs} in ${changedFiles} files.`);
}
