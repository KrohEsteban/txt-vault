# txt-vault

A single-page, offline text vault. It opens an `age`-encrypted file in the
browser and shows the plaintext read-only. The page runs from `file://`, makes no
network requests, and keeps the decrypted text out of storage and out of the
console.

It is for people who keep a free-form password or notes file encrypted at rest
with `age` and want to read it without installing a desktop application or
uploading it to a service.

This repository currently implements the read-only viewer and its crypto core.
Editing, folder discovery and saving are the next tasks; see `doc/`.

## Prerequisites

- **To use the page:** a current Chromium or Edge. Verified on Chromium
  149.0.7827.114. Chromium treats `file://` as a secure context, so
  `crypto.subtle` is available. Nothing else is required: no server, no install,
  no build step, no npm.
- **To run the checks:** Node.js 20 or newer, `make`, `git`, and either
  `sha256sum` or `shasum`. CI uses the Node preinstalled on the runner.

## Quickstart

Open `index.html` directly from the filesystem in Chromium or Edge:

```sh
chromium file://$PWD/index.html
```

Or build the self-contained single-file version and open that:

```sh
make dist
chromium file://$PWD/dist/txt-vault.html
```

`dist/txt-vault.html` inlines the stylesheet, the three scripts and the
third-party licence notice. The multi-file layout remains the source of truth;
the build is a deterministic concatenation, not a bundler.

## Usage

1. Choose an `.age` file with the file picker.
2. Type its passphrase.
3. Press **Decrypt** and read the plaintext in the read-only panel.

A wrong passphrase reports "Could not decrypt this file: wrong passphrase or
damaged ciphertext." A file that is not an armored age file reports the expected
armour marker. Nothing is written to disk, `localStorage`, `sessionStorage`,
IndexedDB, or the console; the plaintext reaches the page only through
`textContent` on a `<pre>` element, never through a `<textarea>` or `innerHTML`.

The page cannot discover files in a folder on `file://`: `fetch()` of a sibling
file is blocked in Chromium, and folder discovery with `showDirectoryPicker()`
belongs to a later task. This task reads the one file chosen in the picker.

## Semantics

- It reads `age` v1 passphrase-encrypted files in the ASCII armor format
  (`-----BEGIN AGE ENCRYPTED FILE-----`).
- `src/age.js` is a thin wrapper over the vendored library. Encryption uses
  scrypt with `log_n=18` (about 2.7 seconds on the reference Raspberry Pi).
- Decryption accepts scrypt work factors 10 through 20, the range the library
  supports. Above 20 the page reports the supported maximum instead of failing
  silently.
- No cryptography, scrypt or age framing is implemented in this repository's own
  code; the wrapper calls the vendored `age` library.

## Repository layout

```text
index.html                 page shell, CSP, script tags
src/app.js                 file picker and read path, no globals
src/age.js                 encrypt/decrypt wrapper, exposes txtVaultAge
src/app.css                external stylesheet for the multi-file page
vendor/age-0.3.1.min.js    vendored age classic-script bundle
vendor/CHECKSUMS           GNU sha256sum -c line for the bundle
vendor/LICENSE.age-0.3.1   BSD-3-Clause notice, SPDX id on line 1
tests/age.test.js          unit tests against the real bundle in node:vm
tests/fixtures/            age CLI 1.2.1 fixture and its provenance
scripts/build-dist.mjs     deterministic single-file builder
.github/workflows/ci.yml   make check and make dist on push and pull request
doc/                       task and approved plan for each change
```

## Threat model

The design protects the ciphertext at rest and keeps the plaintext off disk and
off the network:

- The page runs locally from `file://` and its Content Security Policy has
  `default-src 'self'` and `connect-src 'none'`; nothing loads from a CDN.
- The decrypted text exists only in the browser tab's memory and the read-only
  output element. It is never put in browser storage, the clipboard, a form
  control, a log or a request.
- The vendored bundle is pinned byte-for-byte in `vendor/CHECKSUMS` and is
  re-verified by `make check`.

It explicitly **does not** protect against:

- a compromised machine or operating system, including keyloggers and malware;
- browser extensions, DevTools, or anyone with access to the running browser;
- a compromised or tampered vendored bundle (verify `vendor/CHECKSUMS` and the
  SHA-256 below before trusting a copy);
- shoulder-surfing, printers, screenshots, or the clipboard outside this page;
- the browser retaining the decrypted text in memory after the page is closed or
  the tab is discarded;
- a weak or reused passphrase, or a passphrase disclosed to someone else;
- a hostile `.age` file exploiting a bug outside the library's cryptographic
  contract.

There is no service worker and no cache, so a reload starts from the source file
again. The passphrase lives only in the password input for the current tab.

## Browser support

Chromium and Edge only. Firefox and Safari are untested and unsupported. The page
needs `crypto.subtle` and a secure context; Chromium provides both on `file://`.
The next tasks' folder picker requires `showDirectoryPicker()`, which is also
Chromium-only.

## Vendored library

- File: `vendor/age-0.3.1.min.js`
- Source: `https://github.com/FiloSottile/typage/releases/download/v0.3.1/age-0.3.1.min.js`
- Licence: BSD-3-Clause, copyright 2023 The age Authors; the retained notice is
  in `vendor/LICENSE.age-0.3.1` with `SPDX-License-Identifier: BSD-3-Clause` on
  its first line.
- Size: 98,093 bytes.
- SHA-256:
  `112306e7bc83bf28f47e45f632c5989c0ea979cdc7d0e5c71823b3eae7f086ae`
- `vendor/CHECKSUMS` is a single GNU `sha256sum -c` line for that file (no
  comment lines); `make lint-vendor` re-verifies it on every check.
- The bundle is a classic script that publishes `age`; it contains no
  WebAssembly, no `fetch()`, no `XMLHttpRequest`, and no module syntax. The
  self-containment checks are part of `make check` and fail if a re-download
  changes that.

Nothing may load from a CDN at runtime. The vendor file is committed, not
fetched.

## Checks

```sh
make check   # tests, file hygiene, offline/privacy/secret scans, vendor and licence
make dist    # writes dist/txt-vault.html
```

`make check` runs:

- `test`: `node --test` over `tests/*.test.js`, including the age CLI 1.2.1
  fixture, the tampered-ciphertext case and the scrypt work-factor bound; the
  target refuses to run below Node 20.
- `lint-file-hygiene`: final newline, LF, trailing whitespace, file names and
  executable bits over every tracked and untracked-but-not-ignored path.
- `lint-offline`: no `http(s)://`, `fetch(`, `XMLHttpRequest`, `WebSocket`,
  `navigator.sendBeacon` or `import(` in the page and `src/`, plus the vendored
  bundle's self-containment patterns.
- `lint-privacy`: no `console.`, browser storage, `innerHTML`, `document.write`
  or `<textarea` in the page and `src/`.
- `lint-secrets`: anchored age/private-key/token/AWS-key patterns and tracked
  `.env*` files, except `.env.dist`.
- `lint-vendor`: `sha256sum -c vendor/CHECKSUMS`, with a `shasum -a 256 -c`
  fallback.
- `lint-licenses`: `LICENSE` exists, names MIT and the 2026 holder.

The secret scan **excludes `vendor/age-0.3.1.min.js`**: the bundle necessarily
contains age key material and base64 literals, so scanning it produces false
positives without security value. Its integrity is enforced byte-for-byte by
`vendor/CHECKSUMS` through `lint-vendor` instead.

These checks are deliberately not included, because each needs a toolchain (a
Docker image or an npm package) this project does not have: `lint-markdown`,
`lint-yaml`, `lint-actions`, `spellcheck`, `lint-js`, `lint-dockerfile`,
`lint-image`, `lint-dependencies`, and `lint-secrets-history`.

There is no coverage threshold. The unit under test is a small wrapper around a
98 KB vendored bundle; any denominator would be dominated by the vendor file (or
by an arbitrary exclusion of it), so the number would measure noise. That
decision becomes meaningful when the page logic grows in the later tasks.

The committed fixture is the armored file `tests/fixtures/cli-1.2.1.age`, made by
the real `age` CLI 1.2.1 from `tests/fixtures/plain.txt`. Its passphrase,
`txt-vault-fixture-passphrase`, is public on purpose: it protects a throwaway
test vector, not real data. `tests/fixtures/README.md` records the exact commands
and provenance.

CI (`.github/workflows/ci.yml`) runs `make check` and then `make dist` on pushes
to `main` and on pull requests.

## Recovery with the age CLI

The file is a standard age passphrase file; any age CLI can decrypt it without
this page:

```sh
age -d -o plain.txt secret.age
```

The command prompts for the passphrase. The expanded recovery workflow, including
the folder layout this repository expects, is part of the next task.

## Licence

MIT. See `LICENSE`. The vendored `age` bundle keeps its own BSD-3-Clause notice
in `vendor/LICENSE.age-0.3.1` and in `dist/txt-vault.html`.

## Documentation

`doc/tasks/` holds the task for each change and `doc/plans/` holds its approved
plan.
