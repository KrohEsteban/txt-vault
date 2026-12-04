"use strict";

// A self-contained stand-in for a File System Access directory handle. The
// browser smoke test injects this function's source into the page with
// Runtime.evaluate, so it must not reference module scope: everything it needs
// is nested inside it. It installs no global itself and returns the handle plus
// a snapshot accessor that yields plain JSON.

function installFakeFolder(options) {
  const settings = options || {};
  const rootName = settings.name || "folder";
  const seed = settings.files || {};
  const files = new Map();
  const history = new Map();
  const writes = [];
  const revisions = [];
  let historyCreated = false;

  function notFound(name) {
    return new DOMException("The entry " + name + " was not found.", "NotFoundError");
  }

  function stamp() {
    return new Date().toISOString();
  }

  function record(message) {
    writes.push(stamp() + " " + message);
  }

  function bytesOf(value) {
    if (typeof value === "string") {
      return new TextEncoder().encode(value);
    }
    return Uint8Array.from(value);
  }

  function createFileHandle(name, read, commit) {
    return {
      kind: "file",
      name: name,
      getFile: async function () {
        return new File([Uint8Array.from(read())], name, {
          type: "application/octet-stream",
        });
      },
      createWritable: async function () {
        let staged = null;
        return {
          write: async function (data) {
            staged = bytesOf(data);
          },
          close: async function () {
            commit(staged === null ? new Uint8Array(0) : staged);
          },
          abort: async function () {
            staged = null;
          },
        };
      },
    };
  }

  function rootFile(name) {
    return createFileHandle(
      name,
      function () {
        return files.get(name) || new Uint8Array(0);
      },
      function (bytes) {
        files.set(name, Uint8Array.from(bytes));
        record("write " + name);
      },
    );
  }

  function revisionFile(name) {
    return createFileHandle(
      name,
      function () {
        return history.get(name) || new Uint8Array(0);
      },
      function (bytes) {
        const copy = Uint8Array.from(bytes);
        history.set(name, copy);
        record("write hist/" + name);
        const existing = revisions.find(function (entry) {
          return entry.name === name;
        });
        if (existing) {
          existing.bytes = copy;
        } else {
          revisions.push({ name: name, bytes: copy });
        }
      },
    );
  }

  function iterate(entries) {
    let index = 0;
    return {
      [Symbol.asyncIterator]: function () {
        return {
          next: async function () {
            if (index >= entries.length) {
              return { done: true, value: undefined };
            }
            const value = entries[index];
            index += 1;
            return { done: false, value: value };
          },
        };
      },
    };
  }

  const historyHandle = {
    kind: "directory",
    name: "hist",
    values: function () {
      const entries = Array.from(history.keys())
        .sort()
        .map(function (name) {
          return revisionFile(name);
        });
      return iterate(entries);
    },
    getFileHandle: async function (name, opts) {
      if (history.has(name)) {
        return revisionFile(name);
      }
      if (opts && opts.create) {
        history.set(name, new Uint8Array(0));
        record("create hist/" + name);
        return revisionFile(name);
      }
      throw notFound(name);
    },
    removeEntry: async function (name) {
      if (!history.has(name)) {
        throw notFound(name);
      }
      history.delete(name);
      record("remove hist/" + name);
      const index = revisions.findIndex(function (entry) {
        return entry.name === name;
      });
      if (index >= 0) {
        revisions.splice(index, 1);
      }
    },
  };

  const rootHandle = {
    kind: "directory",
    name: rootName,
    values: function () {
      const entries = Array.from(files.keys())
        .sort()
        .map(function (name) {
          return rootFile(name);
        });
      if (historyCreated) {
        entries.push(historyHandle);
      }
      return iterate(entries);
    },
    getFileHandle: async function (name, opts) {
      if (files.has(name)) {
        return rootFile(name);
      }
      if (opts && opts.create) {
        files.set(name, new Uint8Array(0));
        record("create " + name);
        return rootFile(name);
      }
      throw notFound(name);
    },
    getDirectoryHandle: async function (name, opts) {
      if (name !== "hist") {
        throw notFound(name);
      }
      if (!historyCreated) {
        if (!(opts && opts.create)) {
          throw notFound(name);
        }
        historyCreated = true;
        record("mkdir hist");
      }
      return historyHandle;
    },
    removeEntry: async function (name) {
      if (!files.has(name)) {
        throw notFound(name);
      }
      files.delete(name);
      record("remove " + name);
    },
  };

  function snapshot() {
    const fileObject = {};
    for (const name of Array.from(files.keys()).sort()) {
      fileObject[name] = Array.from(files.get(name));
    }
    return {
      files: fileObject,
      writes: writes.slice(),
      revisions: revisions.map(function (entry) {
        return { name: entry.name, bytes: Array.from(entry.bytes) };
      }),
    };
  }

  for (const name of Object.keys(seed)) {
    files.set(name, Uint8Array.from(seed[name]));
  }

  return { handle: rootHandle, snapshot: snapshot };
}

module.exports = { installFakeFolder };
