"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const { createFakeIndexedDB, namedError } = require("./support/fake-indexeddb.js");

const ROOT = join(__dirname, "..");
const STORE_SOURCE = readFileSync(join(ROOT, "src", "vault-store.js"), "utf8");

function createApi(indexedDB) {
  const sandbox = {};
  if (indexedDB !== undefined) {
    sandbox.indexedDB = indexedDB;
  }
  const context = vm.createContext(sandbox);
  vm.runInContext(STORE_SOURCE, context, { filename: "src/vault-store.js" });
  return context.txtVaultStore;
}

test("testShouldSaveAndLoadFolderHandle", async () => {
  const fake = createFakeIndexedDB();
  const api = createApi(fake.factory);
  const handle = { name: "vault", kind: "directory" };

  await api.saveFolderHandle(handle);
  const loaded = await api.loadFolderHandle();

  assert.equal(loaded.name, "vault");
  assert.equal(fake.state.calls.open, 1, "the open promise is cached");
  assert.deepEqual(
    fake.state.calls.transactions.map((transaction) => transaction.mode),
    ["readwrite", "readonly"],
  );
});

test("testShouldLoadNullWhenNoHandleIsStored", async () => {
  const fake = createFakeIndexedDB();
  const api = createApi(fake.factory);

  assert.equal(await api.loadFolderHandle(), null);
});

test("testShouldRejectWhenIndexedDbIsMissing", async () => {
  const api = createApi(undefined);

  await assert.rejects(api.loadFolderHandle(), (error) => {
    assert.equal(error.name, "VaultStoreError");
    assert.match(error.message, /storage is unavailable/i);
    return true;
  });
});

test("testShouldRejectWhenTheOpenRequestErrors", async () => {
  const fake = createFakeIndexedDB({
    openError: namedError("InvalidStateError", "open failed"),
  });
  const api = createApi(fake.factory);

  await assert.rejects(api.saveFolderHandle({ name: "vault" }), (error) => {
    assert.equal(error.name, "VaultStoreError");
    assert.match(error.message, /could not be opened/i);
    assert.equal(error.cause.name, "InvalidStateError");
    return true;
  });
});
