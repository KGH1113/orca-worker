/** The dependency rule: inner layers never import outer ones. */
import { expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const SRC = path.join(ROOT, "src");

/** Layer → layers it may import besides itself. */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  shared: [],
  domain: ["shared"],
  application: ["domain", "shared"],
  infrastructure: ["application", "domain", "shared"],
  interfaces: ["application", "domain", "shared"],
  bootstrap: ["infrastructure", "interfaces", "application", "domain", "shared"],
  cli: ["bootstrap", "infrastructure", "interfaces", "application", "domain", "shared"],
  "main.ts": ["cli"],
};
/** Modules without side effects that the inner layers may use. */
const PURE_MODULES = new Set(["node:crypto", "node:net"]);
const INNER = new Set(["shared", "domain", "application"]);

/** Static, type-only, side-effect and dynamic imports as well as re-exports. */
const IMPORT = /(?:\bfrom |^import |\bimport\()"([^"]+)"/gm;

function importsOf(file: string): string[] {
  const source = fs.readFileSync(file, "utf8");
  return [...source.matchAll(IMPORT)].map((match) => match[1] as string);
}

const files = [...new Bun.Glob("**/*.ts").scanSync(SRC)];

test("every file only imports layers it may depend on", () => {
  expect(files.length).toBeGreaterThan(50);
  const violations: string[] = [];
  for (const file of files) {
    const layer = file.split("/")[0] ?? "";
    const allowed = ALLOWED[layer];
    if (!allowed) violations.push(`${file}: not in a known layer`);
    for (const specifier of importsOf(path.join(SRC, file))) {
      if (!specifier.startsWith(".")) {
        if (INNER.has(layer) && !PURE_MODULES.has(specifier)) {
          violations.push(`${file} → ${specifier}`);
        }
        continue;
      }
      const target = path.relative(SRC, path.resolve(SRC, path.dirname(file), specifier));
      const targetLayer = target.split("/")[0] ?? "";
      if (targetLayer !== layer && !allowed?.includes(targetLayer)) {
        violations.push(`${file} → ${target}`);
      }
    }
  }
  expect(violations).toEqual([]);
});

test("the inner layers use no Bun or process API", () => {
  const offenders = files.filter((file) => {
    if (!INNER.has(file.split("/")[0] ?? "")) return false;
    const source = fs.readFileSync(path.join(SRC, file), "utf8");
    const code = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
    return /\b(?:Bun|process)\./.test(code);
  });
  expect(offenders).toEqual([]);
});

test("the browser code takes only the dashboard contract from the server", () => {
  const web = path.join(ROOT, "web");
  const outside = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(web)].flatMap((file) =>
    importsOf(path.join(web, file))
      .filter((specifier) => specifier.startsWith("."))
      .map((specifier) => path.relative(ROOT, path.resolve(web, path.dirname(file), specifier)))
      .filter((target) => target.startsWith("src/")),
  );
  expect([...new Set(outside)]).toEqual(["src/interfaces/dashboard/contract.ts"]);
});
