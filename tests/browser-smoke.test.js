"use strict";

// End-to-end smoke test: a headless Chromium loads the multi-file page over
// file://, and the assertions drive the real DOM and the real vendored age
// bundle over the Chrome DevTools Protocol. The browser is optional: without it
// (or without the page's bundle, or on node below 22) the whole test reports as
// skipped, never as passed.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");

const { launchChromium, connect, attachPage } = require("./support/cdp-browser.js");
const { installFakeFolder } = require("./support/browser-fake-folder.js");

const ROOT = dirname(__dirname);
const CHROMIUM_BIN = process.env.CHROMIUM_BIN || "/usr/bin/chromium";
const PAGE_BUNDLE = join(ROOT, "vendor", "age-0.3.1.min.js");
const INDEX_URL = pathToFileURL(join(ROOT, "index.html")).href;
const PAGE_TIMEOUT_MS = 300000;

const PASSPHRASE = "txt-vault-smoke-passphrase";
const DISCARD_MESSAGE = "Discard unsaved changes?";
const NO_PASSPHRASE_MESSAGE = "Type the passphrase first.";
const SAMPLE_TEXT = "Smoke sample: h\u00e9llo, w\u00f6rld.\nSecond line, \u00fcn\u00efcode.\n";
const TEXT_A = "Alpha file: first line.\nSecond line of alpha.\n";
const TEXT_B = "Beta file: only one line.\n";
const TEXT_OTHER = "Other file in the other folder.\n";
const TEXT_A_EDITED = "Alpha after the Ctrl+S save.\nSecond line stays.\n";
const TEXT_A_SECOND = "Alpha after the button save.\n";

function skipReason() {
  if (!existsSync(CHROMIUM_BIN)) {
    return "headless chromium not found at " + CHROMIUM_BIN + "; set CHROMIUM_BIN";
  }
  const configured = process.env.AGE_BUNDLE;
  if (configured) {
    const resolved = resolve(ROOT, configured);
    if (resolved !== PAGE_BUNDLE) {
      return (
        "AGE_BUNDLE=" +
        configured +
        " is not the file the page loads (vendor/age-0.3.1.min.js); " +
        "the smoke test is skipped"
      );
    }
  }
  if (!existsSync(PAGE_BUNDLE)) {
    return (
      "the page loads vendor/age-0.3.1.min.js relative to index.html; " +
      "run make vendor in the worktree"
    );
  }
  if (typeof WebSocket !== "function") {
    return (
      "node " +
      process.version +
      " has no global WebSocket; the CDP driver needs node >= 22"
    );
  }
  return undefined;
}

function delay(ms) {
  return new Promise(function (resolveDelay) {
    setTimeout(resolveDelay, ms);
  });
}

function injectionExpression() {
  return [
    "(async function () {",
    "  const factory = (" + installFakeFolder.toString() + ");",
    "  const passphrase = " + JSON.stringify(PASSPHRASE) + ";",
    "  async function ciphertext(text) {",
    "    const armored = await txtVaultAge.encrypt(text, passphrase);",
    "    return Array.from(new TextEncoder().encode(armored));",
    "  }",
    "  const vault = factory({",
    "    name: 'vault',",
    "    files: {",
    "      'a.age': await ciphertext(" + JSON.stringify(TEXT_A) + "),",
    "      'b.age': await ciphertext(" + JSON.stringify(TEXT_B) + "),",
    "    },",
    "  });",
    "  const other = factory({",
    "    name: 'other',",
    "    files: { 'z.age': await ciphertext(" + JSON.stringify(TEXT_OTHER) + ") },",
    "  });",
    "  window.__txtVaultSmoke = {",
    "    folder: vault.handle,",
    "    otherFolder: other.handle,",
    "    snapshot: vault.snapshot,",
    "    otherSnapshot: other.snapshot,",
    "  };",
    "  return true;",
    "})()",
  ].join("\n");
}

function fileButtonClick(name) {
  return (
    "Array.from(document.querySelectorAll('#file-list button'))" +
    ".find(function (button) { return button.textContent === " +
    JSON.stringify(name) +
    "; }).click()"
  );
}

function setEditorExpression(value) {
  return [
    "(function () {",
    "  const editor = document.getElementById('editor');",
    "  editor.textContent = " + JSON.stringify(value) + ";",
    "  editor.dispatchEvent(new Event('input', { bubbles: true }));",
    "})()",
  ].join("\n");
}

function installSingleFileExpression(armored) {
  return [
    "(function () {",
    "  const data = new DataTransfer();",
    "  data.items.add(new File([" +
      JSON.stringify(armored) +
      "], 'single.age', { type: 'application/octet-stream' }));",
    "  const input = document.getElementById('file-input');",
    "  input.files = data.files;",
    "  input.dispatchEvent(new Event('change', { bubbles: true }));",
    "  return input.files.length;",
    "})()",
  ].join("\n");
}

test(
  "testShouldRunTheHeadlessBrowserSmokeChecks",
  { skip: skipReason(), timeout: PAGE_TIMEOUT_MS },
  async function (t) {
    const browser = await launchChromium({ bin: CHROMIUM_BIN });
    let client = null;
    let sample = null;
    let initialABytes = null;
    let initialBBytes = null;

    function evaluate(expression) {
      return client.evaluate(expression);
    }

    function textContent(id) {
      return evaluate(
        "document.getElementById(" + JSON.stringify(id) + ").textContent",
      );
    }

    function snapshot() {
      return evaluate("window.__txtVaultSmoke.snapshot()");
    }

    function otherSnapshot() {
      return evaluate("window.__txtVaultSmoke.otherSnapshot()");
    }

    function checkNoConsoleErrors() {
      const records = client.errors();
      assert.deepEqual(
        records,
        [],
        "console errors: " +
          records
            .map(function (record) {
              return record.kind + ": " + record.text;
            })
            .join(" | "),
      );
    }

    try {
      client = await connect(browser.wsUrl);
      await attachPage(client);
      await client.send("Page.navigate", { url: INDEX_URL });
      await client.waitFor(
        "location.href === " +
          JSON.stringify(INDEX_URL) +
          " && document.readyState === 'complete'",
      );
      await client.waitFor("typeof window.txtVaultApp === 'object'");

      await t.test("testShouldLoadWithoutConsoleErrors", async function () {
        checkNoConsoleErrors();
      });

      await t.test("testShouldExposeASecureContext", async function () {
        assert.equal(await evaluate("window.isSecureContext"), true);
        assert.equal(await evaluate("location.protocol"), "file:");
        const csp = await evaluate([
          "(function () {",
          "  const meta = document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]');",
          "  return meta ? meta.getAttribute('content') : '';",
          "})()",
        ].join("\n"));
        assert.match(csp, /default-src 'self'/);
        assert.match(csp, /connect-src 'none'/);
      });

      await t.test("testShouldLoadTheVendoredLibrary", async function () {
        assert.equal(await evaluate("typeof window.age"), "object");
        assert.equal(await evaluate("typeof age.Encrypter"), "function");
        assert.equal(await evaluate("typeof txtVaultAge.encrypt"), "function");
        assert.equal(await evaluate("typeof txtVaultApp.openFolder"), "function");
      });

      await t.test("testShouldRoundTripThroughThePage", async function () {
        sample = await evaluate([
          "(async function () {",
          "  const armored = await txtVaultAge.encrypt(" +
            JSON.stringify(SAMPLE_TEXT) +
            ", " +
            JSON.stringify(PASSPHRASE) +
            ");",
          "  const plaintext = await txtVaultAge.decrypt(armored, " +
            JSON.stringify(PASSPHRASE) +
            ");",
          "  return { armored: armored, plaintext: plaintext };",
          "})()",
        ].join("\n"));
        assert.equal(typeof sample.armored, "string");
        assert.match(sample.armored, /-----BEGIN AGE ENCRYPTED FILE-----/);
        assert.match(sample.armored, /-----END AGE ENCRYPTED FILE-----/);
        assert.equal(sample.plaintext, SAMPLE_TEXT);
      });

      await t.test(
        "testShouldListAndOpenThroughTheInjectedFolder",
        async function () {
          const dialogsBefore = client.dialogCount();
          assert.equal(await evaluate(injectionExpression()), true);
          const initial = await snapshot();
          initialABytes = initial.files["a.age"];
          initialBBytes = initial.files["b.age"];
          assert.deepEqual(Object.keys(initial.files).sort(), ["a.age", "b.age"]);
          assert.deepEqual(initial.writes, []);
          assert.deepEqual(initial.revisions, []);

          await evaluate("txtVaultApp.openFolder(window.__txtVaultSmoke.folder)");
          const labels = await evaluate(
            "Array.from(document.querySelectorAll('#file-list button'))" +
              ".map(function (button) { return button.textContent; })",
          );
          assert.deepEqual(labels, ["a.age", "b.age"]);
          assert.equal(client.dialogCount(), dialogsBefore);
          assert.equal(
            await textContent("folder-name"),
            "vault",
          );
          assert.match(
            await textContent("folder-help"),
            /will not be remembered/,
          );
          assert.equal(
            await evaluate("document.getElementById('reopen-folder').hidden"),
            true,
          );

          await evaluate(
            "document.getElementById('passphrase').value = " +
              JSON.stringify(PASSPHRASE),
          );
          await evaluate(fileButtonClick("a.age"));
          await client.waitFor(
            "document.getElementById('current-file').textContent === 'a.age'",
          );
          assert.equal(await textContent("editor"), TEXT_A);
          assert.equal(await textContent("save-state"), "Saved");
        },
      );

      await t.test("testShouldFlagUnsavedChanges", async function () {
        await evaluate(setEditorExpression("edited in subtest 6"));
        assert.equal(await textContent("save-state"), "Unsaved changes");
        assert.equal(
          await evaluate("document.getElementById('save-state').dataset.state"),
          "dirty",
        );
        assert.equal(
          await evaluate(
            "window.dispatchEvent(new Event('beforeunload', { cancelable: true }))",
          ),
          false,
        );
      });

      await t.test("testShouldWarnBeforeDiscardingEdits", async function () {
        // (a) create file, declined.
        await evaluate(
          "document.getElementById('new-file-name').value = 'stray.age'",
        );
        const beforeCreate = await snapshot();
        await client.triggerAndAnswerDialog(
          "document.getElementById('create-file').click()",
          { accept: false, expectMessage: DISCARD_MESSAGE },
        );
        assert.equal(await textContent("editor"), "edited in subtest 6");
        const afterCreate = await snapshot();
        assert.equal(
          Object.prototype.hasOwnProperty.call(afterCreate.files, "stray.age"),
          false,
        );
        assert.deepEqual(afterCreate, beforeCreate);

        // (b) lock, declined.
        await client.triggerAndAnswerDialog(
          "document.getElementById('lock-button').click()",
          { accept: false, expectMessage: DISCARD_MESSAGE },
        );
        assert.equal(await textContent("editor"), "edited in subtest 6");
        assert.equal(
          await evaluate("document.getElementById('editor-section').hidden"),
          false,
        );
        assert.equal(await textContent("save-state"), "Unsaved changes");

        // (c) file switch, declined.
        await client.triggerAndAnswerDialog(fileButtonClick("b.age"), {
          accept: false,
          expectMessage: DISCARD_MESSAGE,
        });
        assert.equal(await textContent("editor"), "edited in subtest 6");
        assert.equal(await textContent("current-file"), "a.age");
        assert.deepEqual((await snapshot()).files["b.age"], initialBBytes);

        // (d) file switch, accepted; then dirty the editor again.
        await client.triggerAndAnswerDialog(fileButtonClick("b.age"), {
          accept: true,
          expectMessage: DISCARD_MESSAGE,
        });
        await client.waitFor(
          "document.getElementById('current-file').textContent === 'b.age'",
        );
        assert.equal(await textContent("editor"), TEXT_B);
        assert.equal(await textContent("save-state"), "Saved");
        await evaluate(setEditorExpression("edited after the switch"));

        // (e) single-file decrypt, declined.
        await evaluate(installSingleFileExpression(sample.armored));
        await client.triggerAndAnswerDialog(
          "document.getElementById('decrypt-form').requestSubmit()",
          { accept: false, expectMessage: DISCARD_MESSAGE },
        );
        assert.equal(await textContent("editor"), "edited after the switch");
        assert.equal(await textContent("current-file"), "b.age");
        assert.equal(
          await evaluate("document.getElementById('output').hidden"),
          true,
        );

        // (f) openFolder seam, declined: the folder must not be entered.
        const beforeSeam = await snapshot();
        const beforeOther = await otherSnapshot();
        await client.triggerAndAnswerDialog(
          "txtVaultApp.openFolder(window.__txtVaultSmoke.otherFolder)",
          { accept: false, expectMessage: DISCARD_MESSAGE },
        );
        assert.equal(await textContent("folder-name"), "vault");
        assert.deepEqual(
          await evaluate(
            "Array.from(document.querySelectorAll('#file-list button'))" +
              ".map(function (button) { return button.textContent; })",
          ),
          ["a.age", "b.age"],
        );
        assert.equal(await textContent("editor"), "edited after the switch");
        assert.equal(await textContent("current-file"), "b.age");
        assert.deepEqual(await snapshot(), beforeSeam);
        const afterOther = await otherSnapshot();
        assert.deepEqual(Object.keys(afterOther.files), ["z.age"]);
        assert.deepEqual(afterOther.writes, []);
        assert.deepEqual(afterOther, beforeOther);

        // (g) single-file decrypt, accepted: the editor closes and clears.
        await client.triggerAndAnswerDialog(
          "document.getElementById('decrypt-form').requestSubmit()",
          { accept: true, expectMessage: DISCARD_MESSAGE },
        );
        await client.waitFor(
          "document.getElementById('output').hidden === false",
        );
        assert.equal(
          await evaluate("document.getElementById('editor-section').hidden"),
          true,
        );
        assert.equal(await textContent("editor"), "");
        assert.equal(await textContent("output"), sample.plaintext);
      });

      await t.test("testShouldSaveThroughCtrlS", async function () {
        await evaluate(
          "document.getElementById('passphrase').value = " +
            JSON.stringify(PASSPHRASE),
        );
        await evaluate(fileButtonClick("a.age"));
        await client.waitFor(
          "document.getElementById('current-file').textContent === 'a.age'",
        );
        await evaluate(setEditorExpression(TEXT_A_EDITED));
        assert.equal(await textContent("save-state"), "Unsaved changes");
        assert.equal(
          await evaluate(
            "window.dispatchEvent(new Event('beforeunload', { cancelable: true }))",
          ),
          false,
        );

        await client.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          modifiers: 2,
          key: "s",
          code: "KeyS",
          windowsVirtualKeyCode: 83,
          nativeVirtualKeyCode: 83,
        });
        await client.send("Input.dispatchKeyEvent", {
          type: "keyUp",
          modifiers: 2,
          key: "s",
          code: "KeyS",
          windowsVirtualKeyCode: 83,
          nativeVirtualKeyCode: 83,
        });
        await client.waitFor(
          "document.getElementById('save-state').textContent === 'Saved'",
        );

        const decrypted = await evaluate([
          "(async function () {",
          "  const bytes = window.__txtVaultSmoke.snapshot().files['a.age'];",
          "  const armored = new TextDecoder().decode(Uint8Array.from(bytes));",
          "  return await txtVaultAge.decrypt(armored, " +
            JSON.stringify(PASSPHRASE) +
            ");",
          "})()",
        ].join("\n"));
        assert.equal(decrypted, TEXT_A_EDITED);
        const after = await snapshot();
        assert.equal(after.revisions.length, 1);
        assert.deepEqual(after.revisions[0].bytes, initialABytes);
        assert.equal(
          await evaluate(
            "window.dispatchEvent(new Event('beforeunload', { cancelable: true }))",
          ),
          true,
        );
      });

      await t.test("testShouldSaveThroughTheButton", async function () {
        await evaluate(setEditorExpression(TEXT_A_SECOND));
        assert.equal(await textContent("save-state"), "Unsaved changes");
        await evaluate("document.getElementById('save-button').click()");
        await client.waitFor(
          "document.getElementById('save-state').textContent === 'Saved'",
        );

        const after = await snapshot();
        assert.equal(after.revisions.length, 2);
        assert.notDeepEqual(after.revisions[1].bytes, after.revisions[0].bytes);
        const decrypted = await evaluate([
          "(async function () {",
          "  const bytes = window.__txtVaultSmoke.snapshot().files['a.age'];",
          "  const armored = new TextDecoder().decode(Uint8Array.from(bytes));",
          "  return await txtVaultAge.decrypt(armored, " +
            JSON.stringify(PASSPHRASE) +
            ");",
          "})()",
        ].join("\n"));
        assert.equal(decrypted, TEXT_A_SECOND);
        assert.deepEqual(
          await evaluate(
            "Array.from(document.querySelectorAll('#file-list button'))" +
              ".map(function (button) { return button.textContent; })",
          ),
          ["a.age", "b.age"],
        );
      });

      await t.test("testShouldLockBackToThePassphrase", async function () {
        const before = await snapshot();
        const dialogsBefore = client.dialogCount();
        await evaluate("document.getElementById('lock-button').click()");
        assert.equal(client.dialogCount(), dialogsBefore);
        assert.equal(
          await evaluate(
            "document.activeElement ? document.activeElement.id : null",
          ),
          "passphrase",
        );
        assert.equal(
          await evaluate("document.getElementById('editor-section').hidden"),
          true,
        );
        assert.equal(await textContent("editor"), "");
        assert.equal(
          await evaluate("document.getElementById('passphrase').value"),
          "",
        );
        assert.deepEqual(await snapshot(), before);
        await evaluate(fileButtonClick("a.age"));
        await client.waitFor(
          "document.getElementById('status').textContent === " +
            JSON.stringify(NO_PASSPHRASE_MESSAGE),
        );
      });

      await t.test("testShouldDegradeWithoutTheDirectoryPicker", async function () {
        await client.injectOnNewDocument("window.showDirectoryPicker = undefined;");
        client.resetErrors();
        await client.send("Page.reload", { ignoreCache: true });
        await client.waitFor("document.readyState === 'complete'");
        await client.waitFor("typeof window.txtVaultApp === 'object'");
        checkNoConsoleErrors();

        assert.equal(
          await evaluate("document.getElementById('open-folder').disabled"),
          true,
        );
        assert.equal(
          await evaluate("document.getElementById('create-file').disabled"),
          true,
        );
        assert.equal(
          await evaluate("document.getElementById('new-file-name').disabled"),
          true,
        );
        const help = await textContent("folder-help");
        assert.match(help, /cannot choose a folder/);
        assert.match(help, /create files or save/);
        assert.match(help, /single-file picker/);
        const status = await textContent("status");
        assert.equal(status.includes(help), false);
        assert.equal(status.includes("single-file picker"), false);
        assert.equal(
          await evaluate(
            "getComputedStyle(document.getElementById('folder-help')).fontWeight",
          ),
          "600",
        );
        assert.equal(
          await evaluate(
            "getComputedStyle(document.getElementById('open-folder')).opacity",
          ),
          "0.6",
        );
        assert.equal(
          await evaluate("document.getElementById('reopen-folder').hidden"),
          true,
        );

        await evaluate(installSingleFileExpression(sample.armored));
        await evaluate(
          "document.getElementById('passphrase').value = " +
            JSON.stringify(PASSPHRASE),
        );
        await evaluate("document.getElementById('decrypt-form').requestSubmit()");
        await client.waitFor(
          "document.getElementById('output').textContent === " +
            JSON.stringify(sample.plaintext),
        );
      });

      await t.test("testShouldBlockRemoteRequests", async function () {
        client.resetRequests();
        client.resetErrors();
        const outcome = await evaluate(
          "fetch('https://example.com/').then(function () { return 'allowed'; }, " +
            "function () { return 'blocked'; })",
        );
        assert.equal(outcome, "blocked");
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          const joined = client.requests().filter(function (record) {
            return record.url === "https://example.com/" && record.blockedReason !== null;
          });
          if (joined.length > 0) {
            break;
          }
          await delay(50);
        }
        const mainFrameId = await client.mainFrameId();
        const remote = client.requests().filter(function (record) {
          return /^https?:/.test(record.url) && record.frameId === mainFrameId;
        });
        for (const record of remote) {
          assert.equal(record.url, "https://example.com/");
          assert.equal(
            record.blockedReason,
            "csp",
            "remote request was not blocked by the CSP: " +
              JSON.stringify(record),
          );
        }
        const probeErrors = client.errors();
        assert.ok(
          probeErrors.length >= 1,
          "the CSP block produced no error record",
        );
        // Chromium reports one blocked fetch twice: a security log entry naming
        // the directive and a shorter console line. Both are CSP violations;
        // only the log entry can name connect-src.
        for (const record of probeErrors) {
          assert.match(
            record.text,
            /Content Security Policy/,
            "unexpected error after the probe: " + record.kind + ": " + record.text,
          );
        }
        assert.ok(
          probeErrors.some(function (record) {
            return /connect-src/.test(record.text);
          }),
          "no CSP record named connect-src: " +
            probeErrors
              .map(function (record) {
                return record.text;
              })
              .join(" | "),
        );
      });
    } finally {
      if (client) {
        client.close();
      }
      await browser.close();
    }
  },
);
