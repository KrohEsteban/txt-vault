"use strict";

function namedError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function createFakeIndexedDB(options) {
  const settings = options || {};
  const data = new Map();
  const calls = { open: 0, transactions: [], closed: 0 };

  function schedule(callback) {
    queueMicrotask(callback);
  }

  function createDatabase() {
    const names = new Set();
    for (const name of data.keys()) {
      names.add(name);
    }

    function ensureStore(name) {
      if (!data.has(name)) {
        data.set(name, new Map());
      }
      names.add(name);
      return data.get(name);
    }

    return {
      objectStoreNames: {
        contains(name) {
          return names.has(name);
        },
      },
      createObjectStore(name) {
        ensureStore(name);
      },
      transaction(storeName, mode) {
        if (!names.has(storeName)) {
          throw namedError("NotFoundError", "no such object store: " + storeName);
        }
        calls.transactions.push({ store: storeName, mode });
        return createTransaction(ensureStore(storeName));
      },
      close() {
        calls.closed += 1;
      },
      onversionchange: null,
    };
  }

  function createTransaction(storeData) {
    const transaction = {
      error: null,
      oncomplete: null,
      onerror: null,
      onabort: null,
    };

    function finish(ok) {
      schedule(function () {
        if (ok) {
          if (transaction.oncomplete) {
            transaction.oncomplete();
          }
        } else if (transaction.onabort) {
          transaction.onabort();
        }
      });
    }

    function request(run) {
      const handle = { result: undefined, error: null, onsuccess: null, onerror: null };
      schedule(function () {
        let result;
        try {
          result = run();
        } catch (error) {
          handle.error = error;
          if (handle.onerror) {
            handle.onerror();
          }
          finish(false);
          return;
        }
        handle.result = result;
        if (handle.onsuccess) {
          handle.onsuccess();
        }
        finish(true);
      });
      return handle;
    }

    return {
      error: transaction.error,
      get oncomplete() {
        return transaction.oncomplete;
      },
      set oncomplete(handler) {
        transaction.oncomplete = handler;
      },
      get onerror() {
        return transaction.onerror;
      },
      set onerror(handler) {
        transaction.onerror = handler;
      },
      get onabort() {
        return transaction.onabort;
      },
      set onabort(handler) {
        transaction.onabort = handler;
      },
      objectStore() {
        return {
          put(value, key) {
            return request(function () {
              if (settings.putError) {
                throw settings.putError;
              }
              storeData.set(key, value);
              return key;
            });
          },
          get(key) {
            return request(function () {
              if (settings.getError) {
                throw settings.getError;
              }
              return storeData.get(key);
            });
          },
        };
      },
    };
  }

  const factory = {
    open(name, version) {
      calls.open += 1;
      const request = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      };
      schedule(function () {
        if (settings.openError) {
          request.error = settings.openError;
          if (request.onerror) {
            request.onerror();
          }
          return;
        }
        const database = createDatabase();
        request.result = database;
        if (request.onupgradeneeded) {
          request.onupgradeneeded();
        }
        if (request.onsuccess) {
          request.onsuccess();
        }
      });
      return request;
    },
  };

  return { factory, state: { data, calls } };
}

module.exports = { createFakeIndexedDB, namedError };
