# txt-vault

A single-page, offline text vault. It opens a folder of `age`-encrypted text
files, decrypts one into a plain-text editor, and saves it back encrypted. The
page runs from `file://`, makes no network requests, and keeps the decrypted text
out of storage and out of the console.

It is for people who keep a free-form password or notes file encrypted at rest
with `age` and want to edit it without installing a desktop application or
uploading it to a service.

This repository implements the editor, the crypto core, the folder write path and
the safety layer around them — the unsaved-changes guard, Lock, the degradation
notice for browsers without the folder picker, and a headless browser smoke test.
See `doc/` for the task and its approved plan.

## Prerequisites

- **To use the page:** a current Chromium or Edge. Verified on Chromium
  149.0.7827.114. Chromium treats `file://` as a secure context, so
  `crypto.subtle` is available. There is no server, no installation and no npm.
- **To get the bundle:** `make vendor` downloads the pinned `age` bundle once
  (network on the first build only) and verifies it against `vendor/CHECKSUMS`;
  afterwards the page works fully offline. Docker with Compose v2 is the
  alternative; see [Container](#container).
- **To run the checks:** Node.js 20 or newer, `make`, `git`, and either
  `sha256sum` or `shasum`, plus `curl` or `wget` for the first `make vendor`.
  CI uses the Node preinstalled on the runner. A runner whose Node is 22 or
  newer and that has Chromium also runs the headless smoke test; without a
  browser, or below Node.js 22, that test reports itself skipped and the gate
  stays green.

## Quickstart

Fetch and verify the pinned bundle once, then open `index.html` directly from the
filesystem in Chromium or Edge:

```sh
make vendor
chromium file://$PWD/index.html
```

Or build the self-contained single-file version, which needs the same bundle, and
open that:

```sh
make dist
chromium file://$PWD/dist/txt-vault.html
```

`make vendor` is idempotent: a copy that matches `vendor/CHECKSUMS` is left
untouched, a missing or corrupted one is downloaded again and only moved into
place after the hash matches. `make check` and `make dist` depend on it, so on a
fresh clone either one fetches the bundle by itself. `make help` lists the host
and container paths.

`dist/txt-vault.html` inlines the stylesheet, the five scripts and the
third-party licence notice. The multi-file layout remains the source of truth;
the build is a deterministic concatenation, not a bundler.

### Windows and Linux

On Linux, run `make vendor` once and open the page from the checkout or with
`xdg-open`:

```sh
make vendor
chromium file://$PWD/index.html
xdg-open dist/txt-vault.html
```

On Windows, use the built page: download `txt-vault.html` from a release and open
it with `Start-Process txt-vault.html`, or build it with
`docker compose -f .docker/compose.yaml run --rm cli make dist` (Docker Desktop)
and open `dist\txt-vault.html`. `make` itself needs a POSIX shell, so use Docker
Desktop or WSL for it. Verify a download with
`Get-FileHash -Algorithm SHA256 .\txt-vault.html` or
`certutil -hashfile txt-vault.html SHA256`.

The headless smoke test is not part of the documented Windows workflow: it needs
node and a browser that the shell launching `node` can execute. If you run it
anyway, set `CHROMIUM_BIN` to the full path of `msedge.exe` (inside WSL the
`/mnt/c/…` form), not the bare command name; `make` passes the variable through
to the test.

## Download the built page

Two builds are downloadable. A release asset is permanent and needs no account;
the CI artifact is a convenience for one specific run.

**From a release (no login, no clone, no Node).** `txt-vault.html` and its
checksum are attached to every published release:

```sh
curl -fLO https://github.com/KrohEsteban/txt-vault/releases/latest/download/txt-vault.html
curl -fLO https://github.com/KrohEsteban/txt-vault/releases/latest/download/txt-vault.html.sha256
sha256sum -c txt-vault.html.sha256   # txt-vault.html: OK
```

On macOS use `shasum -a 256 -c txt-vault.html.sha256`. A tagged URL pins one
exact build, for example
`https://github.com/KrohEsteban/txt-vault/releases/download/v0.0.1/txt-vault.html`.

The first release is `v0.0.1`, so both `/releases/latest/download/` URLs return
`404` until it is published. Until then the run artifact is the only download.

**From a CI run (login required).** Every `CI` run uploads the same build as the
artifact `txt-vault`, downloadable from the run's page or with
`gh run download <run-id> -n txt-vault`. GitHub requires a login for artifacts,
and they expire after the default 90 days (the repository can change that
setting). A release asset does not expire; it lives as long as its release.

Opening either file needs only Chromium or Edge. Publishing a release stays the
operator's step: `.github/workflows/release.yml` only attaches the page and its
checksum to a release that already exists.

## Usage

1. Press **Open folder** and choose the folder that holds your `*.age` files.
   The first choice asks for read-write access.
2. The listing shows the folder's `*.age` files sorted by name. The `hist/`
   subdirectory is the revision store and never appears in the listing.
3. Type the passphrase and choose a file. The decrypted text opens in the
   editor, the passphrase field is cleared, and the passphrase stays in this
   tab's memory for the rest of the session.
4. Edit the text. **Ctrl/Cmd+S** or **Save** encrypts the whole editor and writes
   it back; the indicator shows **Saved** or **Unsaved changes**. As long as the
   editor holds unsaved changes, leaving or closing the page raises the browser's
   own leave confirmation; the warning disappears as soon as a save sets the text
   back to **Saved**.
5. **Lock** clears the editor, the passphrase field and the captured passphrase,
   puts the cursor back in the passphrase field, and does not touch the file.
   Typing the passphrase again opens a file as usual.
6. Switching to another file, **Create**, **Lock** and a single-file decrypt of a
   dirty editor ask **Discard unsaved changes?** first. Declining leaves the
   editor text, the open file and the chosen folder exactly as they were.

The browser stores the folder handle in IndexedDB, under the database
`txt-vault`, object store `handles`, key `last-folder`. On the next visit
**Reopen last folder** is shown; it calls `requestPermission()` and reports a
refused or ungranted permission instead of silently opening a read-only folder.
If storage is unavailable the page says so and the folder still works for the
current session.

**New file name** plus **Create** encrypts the empty string and creates the file
through the same save path. Reusing an existing name backs it up first.

A wrong passphrase reports "Could not decrypt this file: wrong passphrase or
damaged ciphertext." A file that is not an armored age file reports the expected
armour marker. The fallback single-file picker below the folder section still
reads one file and shows it in a read-only panel; it never enables the editor, so
Ctrl/Cmd+S cannot write to the last folder file after a fallback decrypt. A dirty
editor is never silently replaced either: that decrypt asks **Discard unsaved
changes?** before it closes the editor.

Nothing decrypted is written to disk, `localStorage`, `sessionStorage`, or the
console. The plaintext reaches the page only through `textContent` on the editor,
a `<pre>` element, never through a `<textarea>` or `innerHTML`.

## Semantics

- It reads and writes `age` v1 passphrase-encrypted files in the ASCII armor
  format (`-----BEGIN AGE ENCRYPTED FILE-----`).
- `src/age.js` is a thin wrapper over the vendored library. Encryption uses
  scrypt with `log_n=18` (about 2.7 seconds on the reference Raspberry Pi).
- Decryption accepts scrypt work factors 10 through 20, the range the library
  supports. Above 20 the page reports the supported maximum instead of failing
  silently.
- No cryptography, scrypt or age framing is implemented in this repository's own
  code; the wrapper calls the vendored `age` library.
- Saving encrypts in memory first, then writes the armored ciphertext through
  `getFileHandle(name)` → `createWritable()` → `write()` → `close()`. `close()`
  is the commit point, so an interrupted save leaves the previous file intact.
- Before every overwrite, the current ciphertext is copied byte for byte to
  `hist/<UTC timestamp>.age` in the same folder. Same-millisecond collisions get
  a zero-padded `~001`, `~002`, … suffix that still sorts after the base name.
  The newest 20 app revisions are kept; older ones are removed. Files in `hist/`
  that do not match the app's revision name are never read, trimmed or removed.
- The revision copy is the previous ciphertext, not a re-encryption.
- A save aborts with the original file untouched if the history write or the
  history trim fails.

The folder handle contains no plaintext. The history copies contain only
ciphertext. `createWritable()` may stage the ciphertext in a temporary swap file
before `close()` replaces the original; the page never writes plaintext to a
writable.

The passphrase is captured in a module variable after a successful decrypt or
create and cleared from the input. Opening another file or creating a new one
uses the typed value first and the captured value when the field is empty. Lock
clears both.

## Repository layout

```text
index.html                 page shell, CSP, script tags
src/app.js                 folder listing, editor, save and lock; exposes txtVaultApp
src/age.js                 encrypt/decrypt wrapper, exposes txtVaultAge
src/vault-files.js         folder handle operations and the history write, exposes txtVaultFiles
src/vault-store.js         the one IndexedDB use, exposes txtVaultStore
src/app.css                external stylesheet for the multi-file page
vendor/*.min.js            downloaded by make vendor, git-ignored, never committed
vendor/CHECKSUMS           GNU sha256sum -c line, the 83-byte pin for the bundle
vendor/LICENSE.age-0.3.1   BSD-3-Clause notice, SPDX id on line 1
tests/age.test.js          unit tests against the real bundle in node:vm
tests/vault-files.test.js  folder, save, history and permission cases with fake handles
tests/vault-store.test.js  IndexedDB store cases with a fake IndexedDB
tests/browser-smoke.test.js  headless Chromium smoke scenario over CDP
tests/support/             the fake IndexedDB and the CDP driver for the tests
tests/support/cdp-browser.js  launch, dialogs, console errors and requests over CDP
tests/support/browser-fake-folder.js  directory handle injected into the page
tests/fixtures/            age CLI 1.2.1 fixture and its provenance
scripts/build-dist.mjs     deterministic single-file builder
.docker/cli/Dockerfile     check-only toolchain image, bundle fetched at build time
.docker/compose.yaml       one cli service, used through docker compose run --rm
.github/workflows/ci.yml   select the browser, vendor, check, dist and the artifact upload on push/PR
.github/workflows/release.yml  attaches the page and checksum to a release
.github/actions/select-browser/action.yml  browser selection shared by both workflows
doc/                       task and approved plan for each change
```

## Threat model

The design protects the ciphertext at rest and keeps the plaintext off disk and
off the network:

- The page runs locally from `file://` and its Content Security Policy has
  `default-src 'self'` and `connect-src 'none'`; nothing loads from a CDN.
- The decrypted text exists only in the browser tab's memory, the editor's
  `textContent` and the fallback read-only `<pre>` panel. It is never put in
  browser storage, the clipboard, a form control, a log or a request.
- The folder handle in IndexedDB and the `hist/` copies contain no plaintext.
  Encryption happens in memory before any file handle is touched, so the
  temporary swap file that `createWritable()` may stage a write in holds
  ciphertext, never plaintext; a design that wrote plaintext first would leak it
  through that swap file.
- Lock clears the editor and the passphrase fields, but browser memory is not
  scrubbed and a page reload is the reliable way to discard it.
- The vendored bundle is pinned byte-for-byte in `vendor/CHECKSUMS` and is
  re-verified by `make check`.

It explicitly **does not** protect against:

- a compromised machine or operating system, including keyloggers and malware;
- browser extensions, DevTools, or anyone with access to the running browser;
- a compromised or tampered vendored bundle (verify `vendor/CHECKSUMS` and the
  SHA-256 below before trusting a copy);
- shoulder-surfing, printers, screenshots, or the clipboard outside this page;
- the browser retaining the decrypted text in memory after the page is closed,
  the tab is discarded, or Lock is pressed;
- a weak or reused passphrase, or a passphrase disclosed to someone else;
- a hostile `.age` file exploiting a bug outside the library's cryptographic
  contract;
- two tabs editing the same folder: there is no portable lock in the File System
  Access API, so their history writes, trims and target writes can interleave.

There is no service worker and no cache, so a reload starts from the source file
again.

## Browser support

Chromium and Edge only. Firefox and Safari are untested and unsupported. The page
needs `crypto.subtle` and a secure context; Chromium provides both on `file://`.
The folder flow needs `showDirectoryPicker()` and the File System Access API, and
it uses IndexedDB for the remembered folder handle. Chromium on `file://` was
measured to provide these.

Without `showDirectoryPicker()` the page does not fail silently: it disables
**Open folder**, **Create** and the new-file name field, and states in the folder
section that it cannot choose a folder, create files or save to one, while the
single-file picker still opens and reads one file. Saves stay impossible there,
because writing needs a folder handle the page cannot obtain.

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
  comment lines). It names the file without a path prefix, so the same line
  verifies both the repository copy and the image copy; `make lint-vendor`
  changes into the bundle's directory and re-verifies it on every check.
- The bundle is downloaded by `make vendor`; the page never fetches it and git
  never stores it. Git keeps the 83-byte checksum instead of the 98 KB binary.
  History from before this change still contains the old blob, because purging it
  would need a destructive rewrite that is out of scope here.
- `AGE_BUNDLE` overrides where the bundle is read from (default
  `vendor/age-0.3.1.min.js`); `make vendor`, `make dist`, the tests and
  `lint-vendor` all honour it. The file name must stay `age-0.3.1.min.js`, since
  `vendor/CHECKSUMS` names it without a path.
- The bundle is a classic script that publishes `age`; it contains no
  WebAssembly, no `fetch()`, no `XMLHttpRequest`, and no module syntax. The
  self-containment checks are part of `make check` and fail if a re-download
  changes that.

Nothing may load from a CDN at runtime: the page works from `file://`, offline,
with no third-party request.

## Checks

```sh
make vendor  # download and verify the pinned age bundle (network on first run)
make check   # tests, file hygiene, offline/privacy/secret scans, vendor and licence
make smoke   # headless browser smoke test only (skips without a browser)
make dist    # writes dist/txt-vault.html
```

`check` and `dist` depend on `vendor`, so a single command on a fresh clone
fetches the bundle when it is missing.

`make check` runs:

- `test`: `node --test` over `tests/*.test.js`, including the age CLI 1.2.1
  fixture, the tampered-ciphertext case, the scrypt work-factor bound, the save
  and history cases against fake handles, and the IndexedDB store cases against a
  fake factory; the target refuses to run below Node 20.
- `lint-file-hygiene`: final newline, LF, trailing whitespace, file names and
  executable bits over every tracked and untracked-but-not-ignored path.
- `lint-offline`: no `http(s)://`, `fetch(`, `XMLHttpRequest`, `WebSocket`,
  `navigator.sendBeacon` or `import(` in the page and `src/`, plus the vendored
  bundle's self-containment patterns.
- `lint-privacy`: no `console.`, `localStorage`, `sessionStorage`, `innerHTML`,
  `document.write` or `<textarea` in the page and `src/`. The one `indexedDB`
  call in `src/vault-store.js` must carry the `lint-privacy-allow: indexedDB`
  marker, and the target requires exactly one such marker so a second, unmarked
  storage use cannot hide in that file.
- `lint-secrets`: anchored age/private-key/token/AWS-key patterns and tracked
  `.env*` files, except `.env.dist`.
- `lint-vendor`: changes into the bundle's directory and runs
  `sha256sum -c vendor/CHECKSUMS` with a `shasum -a 256 -c` fallback, so the
  bare-name line verifies the bundle in any location. It never downloads; a
  missing bundle is an error telling you to run `make vendor`.
- `lint-licenses`: `LICENSE` exists, names MIT and the 2026 holder.

The secret scan no longer sees the bundle: `vendor/*.min.js` is not in the
worktree. Its integrity is pinned byte-for-byte by `vendor/CHECKSUMS` through
`lint-vendor`, and `lint-offline` still checks the downloaded copy for network
capable code.

The headless browser smoke test is `tests/browser-smoke.test.js`. It joins
`make check` through `make test`, and `make smoke` runs it alone. It launches
`/usr/bin/chromium` (override with `CHROMIUM_BIN`) headless and drives
`file://index.html` over the Chrome DevTools Protocol, asserting: no console
errors on load, `isSecureContext` and the CSP `default-src 'self'` /
`connect-src 'none'`, the vendored library and `txtVaultApp` being loaded, an
encrypt→decrypt round-trip through the page, listing and opening a folder
through an injected directory handle, the dirty indicator, every unsaved-changes
guard (create, lock, file switch, single-file decrypt and the folder seam),
Ctrl+S and button saves with their `hist/` revisions, Lock's focus, the degraded
page without `showDirectoryPicker()`, and that a `fetch()` to
`https://example.com/` is blocked by the CSP with no remote request reaching the
network.

It reports itself **skipped**, never passed, in three cases: no browser at
`CHROMIUM_BIN` (default `/usr/bin/chromium`), an `AGE_BUNDLE` that is not the file
the page loads, or a Node below 22 — the CDP driver uses the global `WebSocket`
that Node 22 added, while the page and the unit tests still need only Node.js
20 or newer. The page loads `vendor/age-0.3.1.min.js` relative to `index.html`,
so inside the `cli` image — no browser, and no downloaded bundle in the bind
mounted checkout — the smoke test always skips and `make check` there stays
green on the unit tests. A browser that is present but cannot start is a red
failure carrying its last stderr lines, never a skip.

These checks are deliberately not included, because each needs a toolchain (an
npm package, or another image) this project does not have: `lint-markdown`,
`lint-yaml`, `lint-actions`, `spellcheck`, `lint-js`, `lint-dockerfile`,
`lint-image`, `lint-dependencies`, and `lint-secrets-history`. A Dockerfile now
exists, but `lint-dockerfile` and `lint-image` stay unwired until the task that
adds what needs them.

There is no coverage threshold. The test surface is a small wrapper around a
98 KB vendored bundle plus two handle-oriented modules whose interesting paths
are filesystem errors and permission outcomes; a line percentage would be
dominated by the vendor file or by an arbitrary exclusion of it. The unit tests
pin the save, history, permission and storage cases instead; the headless smoke
test covers the DOM path.

The committed fixture is the armored file `tests/fixtures/cli-1.2.1.age`, made by
the real `age` CLI 1.2.1 from `tests/fixtures/plain.txt`. Its passphrase,
`txt-vault-fixture-passphrase`, is public on purpose: it protects a throwaway
test vector, not real data. `tests/fixtures/README.md` records the exact commands
and provenance.

CI (`.github/workflows/ci.yml`) runs `make vendor && make check && make dist` on
`ubuntu-latest`, with no container and no cache, on pushes to `main` and on pull
requests, then uploads `dist/txt-vault.html` as the artifact `txt-vault`. Before
`make vendor` it selects the browser through the composite action
`.github/actions/select-browser`, which exports `CHROMIUM_BIN` for the first
candidate it can execute; `/usr/bin/google-chrome` comes first because on
`ubuntu-latest` the chromium entries are the upstream Chromium snapshot the image
unpacks under `/usr/local/share/chromium`, whose zygote cannot initialise under
24.04's unprivileged-userns restriction and aborts before any DevTools endpoint,
while the image's deb-installed Google Chrome starts. A browser that is present
but cannot start is a red run, never a skip; when no candidate exists the action
writes nothing, the variable stays unset and the smoke test reports its skip. The
three build steps are separate so a failed download is its own red step with the
upstream URL and the expected hash in the log; `check` and `dist` remain
self-sufficient when run alone because of the `vendor` prerequisite.

`.github/workflows/release.yml` publishes nothing by itself: on a published
release it selects the browser through `.github/actions/select-browser`, the same
composite action the CI job uses, then rebuilds the tagged commit, writes
`dist/txt-vault.html.sha256` and attaches both files with
`gh release upload --clobber`. Tagging and publishing stay the operator's step.

## Container

The same gate runs in a pinned toolchain image, so a host with only Docker and
Compose v2 needs neither Node nor `make` nor `git`:

```sh
docker compose -f .docker/compose.yaml run --rm cli make check
docker compose -f .docker/compose.yaml run --rm cli make dist
```

The image fetches the pinned bundle at build time into `/opt/vendor`, outside the
`/workspace` bind mount, and points `AGE_BUNDLE` at it, so a fresh checkout needs
no copy and `make vendor` inside the container only re-verifies the image copy.
The `cli` service has `deploy.replicas: 0` and no tty: it is a one-shot
toolchain, not a running service. Its first build needs network for the download.
The image also ends with `USER 1000:1000`, so a bare
`docker run -v "$PWD:/workspace" -w /workspace txt-vault-cli make check` behaves
like `compose run` and writes host-owned files; no `-u` flag is needed.

## Recovery with the age CLI

Files are standard age passphrase files; any age CLI can decrypt them without
this page:

```sh
age -d -o plain.txt vault/notes.age
age -d -o older.txt vault/hist/2026-12-03T12-34-56-789Z.age
```

The command prompts for the passphrase. The expected layout is a folder with
`*.age` files at its top level and the app's revision copies under `hist/`; the
`hist/` copies are byte-for-byte ciphertext snapshots and decrypt with the
passphrase that was current when the save happened.

## Licence

MIT. See `LICENSE`. The vendored `age` bundle keeps its own BSD-3-Clause notice
in `vendor/LICENSE.age-0.3.1` and in `dist/txt-vault.html`.

## Documentation

`doc/tasks/` holds the task for each change and `doc/plans/` holds its approved
plan.
