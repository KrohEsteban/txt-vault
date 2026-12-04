import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCE_HTML = join(ROOT, "index.html");
const OUTPUT_DIR = join(ROOT, "dist");
const OUTPUT_HTML = join(OUTPUT_DIR, "txt-vault.html");
const BUNDLE_SOURCE = "vendor/age-0.3.1.min.js";
const BUNDLE_PATH = resolve(ROOT, process.env.AGE_BUNDLE || BUNDLE_SOURCE);

const BASE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";
const CSP_LINE = `<meta http-equiv="Content-Security-Policy" content="${BASE_CSP}">`;
const CSS_TAG = '<link rel="stylesheet" href="src/app.css">';
const SCRIPT_TAGS = [
  '<script src="vendor/age-0.3.1.min.js"></script>',
  '<script src="src/age.js"></script>',
  '<script src="src/vault-store.js"></script>',
  '<script src="src/vault-files.js"></script>',
  '<script src="src/app.js"></script>',
];
const SCRIPT_PATHS = [
  BUNDLE_SOURCE,
  "src/age.js",
  "src/vault-store.js",
  "src/vault-files.js",
  "src/app.js",
];
const LICENSE_BLOCK =
  '<footer><a href="vendor/LICENSE.age-0.3.1">Third-party licences</a></footer>';
const FAVICON_HREF = "data:,";

function fail(message) {
  throw new Error(message);
}

function read(relativePath) {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

function readBundle() {
  if (!existsSync(BUNDLE_PATH)) {
    fail(`missing age bundle at ${BUNDLE_PATH}; run make vendor`);
  }
  return readFileSync(BUNDLE_PATH, "utf8");
}

function replaceOnce(html, needle, replacement, label) {
  const first = html.indexOf(needle);
  if (first === -1) {
    fail(`missing expected ${label}: ${needle}`);
  }
  if (html.indexOf(needle, first + needle.length) !== -1) {
    fail(`duplicate ${label}: ${needle}`);
  }
  return html.slice(0, first) + replacement + html.slice(first + needle.length);
}

function hash(text) {
  return createHash("sha256").update(text, "utf8").digest("base64");
}

function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function inlineScript(body, label) {
  if (/<\/script/i.test(body)) {
    fail(`inlined script ${label} contains </script>`);
  }
  const text = `\n${body}\n`;
  return {
    text,
    html: `<script>${text}</script>`,
    hash: `'sha256-${hash(text)}'`,
  };
}

function build() {
  let html = read("index.html");

  if (!html.includes(CSP_LINE)) {
    fail("index.html does not contain the expected base Content-Security-Policy meta line");
  }

  const styleBody = read("src/app.css");
  if (/<\/style/i.test(styleBody)) {
    fail("inlined style contains </style>");
  }
  const styleText = `\n${styleBody}\n`;
  const styleHash = `'sha256-${hash(styleText)}'`;
  html = replaceOnce(
    html,
    CSS_TAG,
    `<style>${styleText}</style>`,
    "stylesheet link",
  );

  const scripts = SCRIPT_PATHS.map((path) => {
    const body = path === BUNDLE_SOURCE ? readBundle() : read(path);
    return { path, ...inlineScript(body, path) };
  });

  SCRIPT_TAGS.forEach((tag, index) => {
    html = replaceOnce(html, tag, scripts[index].html, `script tag ${scripts[index].path}`);
  });

  const licenseText = read("vendor/LICENSE.age-0.3.1");
  const licenseBlock =
    "<details><summary>Third-party licences</summary><pre>" +
    escapeHtml(licenseText) +
    "</pre></details>";
  html = replaceOnce(html, LICENSE_BLOCK, licenseBlock, "third-party licence footer");

  const scriptSources = scripts.map((script) => script.hash).join(" ");
  const distCsp = BASE_CSP.replace("script-src 'self'", `script-src ${scriptSources}`).replace(
    "style-src 'self'",
    `style-src ${styleHash}`,
  );
  html = replaceOnce(
    html,
    CSP_LINE,
    `<meta http-equiv="Content-Security-Policy" content="${distCsp}">`,
    "base Content-Security-Policy meta line",
  );

  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(OUTPUT_HTML, html, "utf8");

  const output = readFileSync(OUTPUT_HTML, "utf8");
  const referencePattern = /\b(?:src|href)="([^"]*)"/g;
  let match;
  while ((match = referencePattern.exec(output)) !== null) {
    if (!match[1].startsWith("data:")) {
      fail(`dist output still references a non-data resource: ${match[1]}`);
    }
  }
  if (!output.includes(FAVICON_HREF)) {
    fail("dist output lost the data: favicon");
  }

  const bytes = Buffer.byteLength(output, "utf8");
  process.stdout.write(`wrote dist/txt-vault.html (${bytes} bytes)\n`);
}

try {
  build();
} catch (error) {
  process.stderr.write(`error: ${error.message}\n`);
  process.exitCode = 1;
}
