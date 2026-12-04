"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const { namedError } = require("./support/fake-indexeddb.js");

const ROOT = join(__dirname, "..");
const FILES_SOURCE = readFileSync(join(ROOT, "src", "vault-files.js"), "utf8");
const ARMORED =
  "-----BEGIN AGE ENCRYPTED FILE-----\n" +
  "ciphertext-line\n" +
  "-----END AGE ENCRYPTED FILE-----\n";
const FIXED_DATE = new Date("2026-12-03T12:34:56.789Z");
const FIXED_REVISION = "2026-12-03T12-34-56-789Z.age";

function createApi() {
  const context = vm.createContext({ TextEncoder, TextDecoder });
  vm.runInContext(FILES_SOURCE, context, { filename: "src/vault-files.js" });
  return context.txtVaultFiles;
}

const api = createApi();

function createFakeDirectory(options) {
  const settings = options || {};
  const state = { calls: [], removed: [] };
  const root = makeDirectory("", settings, state);
  return {
    directory: root.handle,
    state,
    addFile(name, bytes) {
      root.addFile(name, bytes);
    },
    addDirectory(name) {
      return root.addDirectory(name);
    },
    readFile(name) {
      return root.readFile(name);
    },
    names() {
      return root.names();
    },
  };
}

function matches(flag, name) {
  if (typeof flag === "function") {
    return flag(name);
  }
  if (typeof flag === "string") {
    return flag === name;
  }
  return flag === true;
}

function makeDirectory(name, settings, state) {
  const files = new Map();
  const directories = new Map();

  function makeWritable(fileName) {
    let staged = null;
    const failWrite = matches(settings.failWriteFor, fileName);
    const failClose = matches(settings.failCloseFor, fileName);
    return {
      async write(bytes) {
        state.calls.push({ type: "write", name: fileName, bytes: Array.from(bytes) });
        if (failWrite) {
          throw namedError("NotAllowedError", "write failed");
        }
        staged = new Uint8Array(bytes);
      },
      async close() {
        state.calls.push({ type: "close", name: fileName });
        if (failClose) {
          throw namedError("NotAllowedError", "close failed");
        }
        files.set(fileName, (staged || new Uint8Array(0)).slice());
      },
      async abort() {
        state.calls.push({ type: "abort", name: fileName });
        staged = null;
        if (settings.rejectAbort) {
          throw namedError("InvalidStateError", "abort failed");
        }
      },
    };
  }

  function makeFileHandle(fileName) {
    return {
      kind: "file",
      name: fileName,
      async getFile() {
        state.calls.push({ type: "getFile", name: fileName });
        const bytes = files.get(fileName);
        if (!bytes) {
          throw namedError("NotFoundError", "no such file: " + fileName);
        }
        const copy = bytes.slice();
        return {
          async arrayBuffer() {
            return copy.buffer;
          },
        };
      },
      async createWritable() {
        state.calls.push({ type: "createWritable", name: fileName });
        return makeWritable(fileName);
      },
    };
  }

  const handle = {
    kind: "directory",
    name,
    async *values() {
      state.calls.push({ type: "values", name });
      for (const fileName of files.keys()) {
        yield makeFileHandle(fileName);
      }
      for (const child of directories.values()) {
        yield child.handle;
      }
    },
    async getFileHandle(fileName, options) {
      const create = Boolean(options && options.create);
      state.calls.push({ type: "getFileHandle", name: fileName, create });
      if (directories.has(fileName)) {
        throw namedError("TypeMismatchError", "a directory has that name: " + fileName);
      }
      if (!files.has(fileName)) {
        if (!create) {
          throw namedError("NotFoundError", "no such file: " + fileName);
        }
        files.set(fileName, new Uint8Array(0));
      }
      return makeFileHandle(fileName);
    },
    async getDirectoryHandle(dirName, options) {
      const create = Boolean(options && options.create);
      state.calls.push({ type: "getDirectoryHandle", name: dirName, create });
      if (files.has(dirName)) {
        throw namedError("TypeMismatchError", "a file has that name: " + dirName);
      }
      if (!directories.has(dirName)) {
        if (!create) {
          throw namedError("NotFoundError", "no such directory: " + dirName);
        }
        directories.set(dirName, makeDirectory(dirName, settings, state));
      }
      return directories.get(dirName).handle;
    },
    async removeEntry(entryName) {
      state.calls.push({ type: "removeEntry", name: entryName });
      if (matches(settings.removeError, entryName)) {
        throw namedError("NotAllowedError", "remove failed");
      }
      if (files.delete(entryName)) {
        state.removed.push(entryName);
        return;
      }
      if (directories.delete(entryName)) {
        state.removed.push(entryName);
        return;
      }
      throw namedError("NotFoundError", "no such entry: " + entryName);
    },
  };

  function addFile(fileName, bytes) {
    files.set(fileName, new Uint8Array(bytes));
  }

  function addDirectory(dirName) {
    if (!directories.has(dirName)) {
      directories.set(dirName, makeDirectory(dirName, settings, state));
    }
    return directories.get(dirName);
  }

  return {
    handle,
    addFile,
    addDirectory,
    readFile(fileName) {
      const bytes = files.get(fileName);
      return bytes ? bytes.slice() : undefined;
    },
    names() {
      return Array.from(directories.keys()).concat(Array.from(files.keys()));
    },
    listFiles() {
      return Array.from(files.keys());
    },
  };
}

function revisionNames(count) {
  const names = [];
  for (let index = 0; index < count; index += 1) {
    names.push("2026-12-03T00-00-00-" + String(index).padStart(3, "0") + "Z.age");
  }
  return names;
}

test("testShouldListSortedAgeFilesAndExcludeHistory", async () => {
  const fake = createFakeDirectory();
  fake.addFile("b.age", [1]);
  fake.addFile("a.age", [1]);
  fake.addFile("notes.txt", [1]);
  fake.addFile(".age", [1]);
  fake.addDirectory("hist").addFile(FIXED_REVISION, [1]);
  fake.addDirectory("sub").addFile("z.age", [1]);

  const files = await api.listAgeFiles(fake.directory);
  assert.deepEqual(Array.from(files, (file) => file.name), ["a.age", "b.age"]);
  assert.equal(files[0].kind, "file");
});

test("testShouldCopyPreviousCiphertextByteForByte", async () => {
  const fake = createFakeDirectory();
  const previous = new Uint8Array([0xff, 0x00, 0x41, 0x80, 0x0a]);
  fake.addFile("notes.age", previous);

  const result = await api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE);
  const history = fake.addDirectory("hist");

  assert.equal(result.replaced, true);
  assert.deepEqual(Array.from(history.readFile(FIXED_REVISION)), Array.from(previous));
  assert.deepEqual(
    Array.from(fake.readFile("notes.age")),
    Array.from(new TextEncoder().encode(ARMORED)),
  );
});

test("testShouldWriteTheTargetLastAfterTheHistoryCopy", async () => {
  const fake = createFakeDirectory();
  fake.addFile("notes.age", [1, 2, 3]);

  await api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE);

  const writes = fake.state.calls.filter((call) => call.type === "write");
  assert.equal(writes[writes.length - 1].name, "notes.age");
  assert.equal(writes[0].name, FIXED_REVISION);
});

test("testShouldNameRevisionsWithUtcAndATildeSuffixOnCollision", async () => {
  const fake = createFakeDirectory();
  fake.addFile("notes.age", [1]);
  const history = fake.addDirectory("hist");
  history.addFile(FIXED_REVISION, [9]);

  await api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE);

  const collision = FIXED_REVISION.replace(/\.age$/, "~001.age");
  assert.deepEqual(history.listFiles().sort(), [FIXED_REVISION, collision].sort());
  assert.ok(FIXED_REVISION < collision, "the collision suffix sorts after the base name");
  assert.deepEqual(Array.from(history.readFile(collision)), [1]);
});

test("testShouldKeepTwentyNewestAppRevisions", async () => {
  const fake = createFakeDirectory();
  fake.addFile("notes.age", [1]);
  const history = fake.addDirectory("hist");
  const seeded = revisionNames(25);
  seeded.forEach((name, index) => history.addFile(name, [index]));

  await api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE);

  assert.equal(history.listFiles().length, 20);
  assert.ok(history.listFiles().includes(FIXED_REVISION));
  for (const removed of fake.state.removed) {
    assert.ok(!removed.endsWith(FIXED_REVISION), "the newest revision is never removed");
  }
  assert.deepEqual(fake.state.removed, seeded.slice(0, 6));
});

test("testShouldNeverRemoveForeignFilesInHistory", async () => {
  const fake = createFakeDirectory();
  fake.addFile("notes.age", [1]);
  const history = fake.addDirectory("hist");
  revisionNames(25).forEach((name, index) => history.addFile(name, [index]));
  history.addFile("notes.age", [42]);

  await api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE);

  assert.deepEqual(Array.from(history.readFile("notes.age")), [42]);
  assert.ok(!fake.state.removed.includes("notes.age"));
});

test("testShouldAbortTheSaveWhenTheHistoryWriteFails", async () => {
  const previous = new Uint8Array([7, 8, 9]);
  const fake = createFakeDirectory({ failWriteFor: FIXED_REVISION });
  fake.addFile("notes.age", previous);

  await assert.rejects(api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE), (error) => {
    assert.equal(error.message, "write failed");
    return true;
  });

  assert.deepEqual(Array.from(fake.readFile("notes.age")), Array.from(previous));
  assert.ok(fake.state.calls.some((call) => call.type === "abort" && call.name === FIXED_REVISION));
  assert.ok(!fake.state.calls.some((call) => call.type === "createWritable" && call.name === "notes.age"));
});

test("testShouldAbortTheSaveWhenRemovingAnOldRevisionFails", async () => {
  const previous = new Uint8Array([4, 5, 6]);
  const fake = createFakeDirectory({ removeError: true });
  fake.addFile("notes.age", previous);
  const history = fake.addDirectory("hist");
  revisionNames(25).forEach((name, index) => history.addFile(name, [index]));

  await assert.rejects(api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE), (error) => {
    assert.equal(error.message, "remove failed");
    return true;
  });

  assert.deepEqual(Array.from(fake.readFile("notes.age")), Array.from(previous));
  assert.ok(!fake.state.calls.some((call) => call.type === "createWritable" && call.name === "notes.age"));
});

test("testShouldCreateANewFileWithoutHistory", async () => {
  const fake = createFakeDirectory();

  const result = await api.saveFile(fake.directory, "new.age", ARMORED, FIXED_DATE);

  assert.equal(result.replaced, false);
  assert.deepEqual(
    Array.from(fake.readFile("new.age")),
    Array.from(new TextEncoder().encode(ARMORED)),
  );
  assert.ok(fake.state.calls.some((call) => call.type === "getFileHandle" && call.create === true));
  assert.ok(!fake.state.calls.some((call) => call.type === "getDirectoryHandle"));
});

test("testShouldBackUpAnExistingNameWhenCreating", async () => {
  const fake = createFakeDirectory();
  const previous = new Uint8Array([3, 2, 1]);
  fake.addFile("existing.age", previous);

  const result = await api.saveFile(fake.directory, "existing.age", ARMORED, FIXED_DATE);

  assert.equal(result.replaced, true);
  assert.deepEqual(
    Array.from(fake.addDirectory("hist").readFile(FIXED_REVISION)),
    Array.from(previous),
  );
});

test("testShouldLeaveTheOriginalWhenWriteOrCloseFails", async () => {
  const cases = [
    { failWriteFor: "notes.age" },
    { failCloseFor: "notes.age" },
    { failCloseFor: "notes.age", rejectAbort: true },
  ];

  for (const options of cases) {
    const previous = new Uint8Array([11, 12, 13]);
    const fake = createFakeDirectory(options);
    fake.addFile("notes.age", previous);

    await assert.rejects(api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE));

    assert.deepEqual(
      Array.from(fake.readFile("notes.age")),
      Array.from(previous),
      "the original stays intact for " + JSON.stringify(options),
    );
    assert.ok(fake.state.calls.some((call) => call.type === "abort" && call.name === "notes.age"));
  }
});

test("testShouldNotMaskTheOriginalErrorWithAFailingAbort", async () => {
  const fake = createFakeDirectory({ failWriteFor: "notes.age", rejectAbort: true });
  fake.addFile("notes.age", [1]);

  await assert.rejects(api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE), (error) => {
    assert.equal(error.message, "write failed");
    assert.equal(error.name, "NotAllowedError");
    return true;
  });
});

test("testShouldWriteOnlyTheArmoredText", async () => {
  const fake = createFakeDirectory();
  fake.addFile("notes.age", [1]);

  await api.saveFile(fake.directory, "notes.age", ARMORED, FIXED_DATE);

  const targetWrite = fake.state.calls.find(
    (call) => call.type === "write" && call.name === "notes.age",
  );
  assert.equal(new TextDecoder().decode(new Uint8Array(targetWrite.bytes)), ARMORED);
});

test("testShouldValidateAgeNames", async () => {
  const safe = ["notes.age", "a.age", "with space.age", "ümlaut.age"];
  const unsafe = ["", ".", "..", ".age", "notes.txt", "../x.age", "sub/x.age", "a\\b.age", "a..age"];

  for (const name of safe) {
    assert.equal(api.isSafeAgeName(name), true, name);
  }
  for (const name of unsafe) {
    assert.equal(api.isSafeAgeName(name), false, name);
  }

  const fake = createFakeDirectory();
  await assert.rejects(
    api.saveFile(fake.directory, "../x.age", ARMORED, FIXED_DATE),
    (error) => {
      assert.equal(error.name, "UnsafeFileNameError");
      return true;
    },
  );
  assert.equal(fake.state.calls.length, 0, "an unsafe name touches no handle");
});

test("testShouldReportPermissionOutcomes", async () => {
  const outcomes = ["denied", "prompt"];
  const granted = {
    async requestPermission() {
      return "granted";
    },
  };
  assert.equal(await api.requestWritePermission(granted), "granted");

  for (const outcome of outcomes) {
    const handle = {
      async requestPermission() {
        return outcome;
      },
    };
    await assert.rejects(api.requestWritePermission(handle), (error) => {
      assert.equal(error.name, "VaultPermissionError");
      assert.equal(error.permission, outcome);
      return true;
    });
  }

  await assert.rejects(api.requestWritePermission({}), (error) => {
    assert.equal(error.name, "VaultPermissionError");
    assert.equal(error.permission, "unsupported");
    return true;
  });
});
