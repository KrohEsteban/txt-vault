(function () {
  "use strict";

  const DB_NAME = "txt-vault";
  const DB_VERSION = 1;
  const STORE_NAME = "handles";
  const LAST_FOLDER_KEY = "last-folder";

  const MISSING_MESSAGE =
    "Browser storage is unavailable; this folder can still be used until the page is closed.";
  const OPEN_MESSAGE =
    "Browser storage could not be opened; this folder will not be remembered.";
  const TRANSACTION_MESSAGE =
    "Browser storage could not be updated; this folder will not be remembered.";
  const HANDLE_MESSAGE = "There is no folder handle to remember.";

  class VaultStoreError extends Error {
    constructor(message, cause) {
      super(message, { cause });
      this.name = "VaultStoreError";
    }
  }

  let openPromise = null;

  function openDatabase() {
    if (openPromise) {
      return openPromise;
    }
    const promise = new Promise(function (resolve, reject) {
      let request;
      try {
        request = globalThis.indexedDB.open(DB_NAME, DB_VERSION); // lint-privacy-allow: indexedDB
      } catch (error) {
        reject(new VaultStoreError(MISSING_MESSAGE, error));
        return;
      }
      request.onupgradeneeded = function () {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          database.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = function () {
        const database = request.result;
        database.onversionchange = function () {
          database.close();
        };
        resolve(database);
      };
      request.onerror = function () {
        reject(new VaultStoreError(OPEN_MESSAGE, request.error));
      };
    });
    openPromise = promise.catch(function (error) {
      openPromise = null;
      throw error;
    });
    return openPromise;
  }

  async function withStore(mode, operation) {
    const database = await openDatabase();
    return new Promise(function (resolve, reject) {
      let transaction;
      try {
        transaction = database.transaction(STORE_NAME, mode);
      } catch (error) {
        reject(new VaultStoreError(TRANSACTION_MESSAGE, error));
        return;
      }
      let request;
      try {
        request = operation(transaction.objectStore(STORE_NAME));
      } catch (error) {
        reject(new VaultStoreError(TRANSACTION_MESSAGE, error));
        return;
      }
      let result;
      request.onsuccess = function () {
        result = request.result;
      };
      request.onerror = function () {
        reject(new VaultStoreError(TRANSACTION_MESSAGE, request.error));
      };
      transaction.oncomplete = function () {
        resolve(result);
      };
      transaction.onerror = function () {
        reject(new VaultStoreError(TRANSACTION_MESSAGE, transaction.error));
      };
      transaction.onabort = function () {
        reject(new VaultStoreError(TRANSACTION_MESSAGE, transaction.error));
      };
    });
  }

  async function saveFolderHandle(handle) {
    if (!handle) {
      throw new VaultStoreError(HANDLE_MESSAGE);
    }
    await withStore("readwrite", function (store) {
      return store.put(handle, LAST_FOLDER_KEY);
    });
  }

  async function loadFolderHandle() {
    const value = await withStore("readonly", function (store) {
      return store.get(LAST_FOLDER_KEY);
    });
    return value === undefined ? null : value;
  }

  globalThis.txtVaultStore = Object.freeze({ VaultStoreError, saveFolderHandle, loadFolderHandle });
})();
