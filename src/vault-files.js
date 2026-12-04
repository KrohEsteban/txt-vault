(function () {
  "use strict";

  const HISTORY_DIR = "hist";
  const HISTORY_LIMIT = 20;
  const REVISION_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(~\d+)?\.age$/;
  const AGE_SUFFIX = ".age";

  const UNSAFE_NAME_MESSAGE =
    "Use a file name ending in `.age` without slashes, `..` or control characters.";
  const PERMISSION_MESSAGES = {
    denied: "Permission to use this folder was refused.",
    prompt: "Permission to use this folder was not granted.",
    unsupported: "This browser cannot ask for write permission on a folder.",
  };
  const PERMISSION_FALLBACK = "Permission to use this folder was not granted.";

  class UnsafeFileNameError extends Error {
    constructor() {
      super(UNSAFE_NAME_MESSAGE);
      this.name = "UnsafeFileNameError";
    }
  }

  class VaultPermissionError extends Error {
    constructor(message, permission, cause) {
      super(message, { cause });
      this.name = "VaultPermissionError";
      this.permission = permission;
    }
  }

  function isSafeAgeName(name) {
    if (typeof name !== "string" || name.length === 0) {
      return false;
    }
    if (name === "." || name === ".." || name === AGE_SUFFIX) {
      return false;
    }
    if (!name.endsWith(AGE_SUFFIX)) {
      return false;
    }
    if (name.includes("/") || name.includes("\\") || name.includes("..")) {
      return false;
    }
    if (/[\u0000-\u001f\u007f]/.test(name)) {
      return false;
    }
    return true;
  }

  function compareNames(left, right) {
    if (left < right) {
      return -1;
    }
    if (left > right) {
      return 1;
    }
    return 0;
  }

  async function listAgeFiles(directory) {
    const files = [];
    for await (const entry of directory.values()) {
      if (entry.kind !== "file") {
        continue;
      }
      if (entry.name === HISTORY_DIR) {
        continue;
      }
      if (!entry.name.endsWith(AGE_SUFFIX)) {
        continue;
      }
      if (!isSafeAgeName(entry.name)) {
        continue;
      }
      files.push(entry);
    }
    files.sort(function (left, right) {
      return compareNames(left.name, right.name);
    });
    return files;
  }

  async function requestWritePermission(handle) {
    if (!handle || typeof handle.requestPermission !== "function") {
      throw new VaultPermissionError(PERMISSION_MESSAGES.unsupported, "unsupported");
    }
    const permission = await handle.requestPermission({ mode: "readwrite" });
    if (permission !== "granted") {
      throw new VaultPermissionError(
        PERMISSION_MESSAGES[permission] || PERMISSION_FALLBACK,
        permission,
      );
    }
    return permission;
  }

  async function findFile(directory, name) {
    try {
      return await directory.getFileHandle(name);
    } catch (error) {
      if (error && error.name === "NotFoundError") {
        return null;
      }
      throw error;
    }
  }

  async function readCiphertext(handle) {
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async function writeBytes(handle, bytes) {
    const writable = await handle.createWritable();
    try {
      await writable.write(bytes);
      await writable.close();
    } catch (error) {
      try {
        await writable.abort();
      } catch (abortError) {
        // The abort failure must never mask the write or close failure.
      }
      throw error;
    }
  }

  function historyName(now) {
    return now.toISOString().replace(/[:.]/g, "-") + AGE_SUFFIX;
  }

  async function exists(directory, name) {
    return (await findFile(directory, name)) !== null;
  }

  async function uniqueRevisionName(directory, base) {
    if (!(await exists(directory, base))) {
      return base;
    }
    const stem = base.slice(0, base.length - AGE_SUFFIX.length);
    for (let index = 1; ; index += 1) {
      const candidate = stem + "~" + String(index).padStart(3, "0") + AGE_SUFFIX;
      if (!(await exists(directory, candidate))) {
        return candidate;
      }
    }
  }

  async function trimHistory(directory, protectedName) {
    const revisions = [];
    for await (const entry of directory.values()) {
      if (entry.kind !== "file") {
        continue;
      }
      if (!REVISION_PATTERN.test(entry.name)) {
        continue;
      }
      revisions.push(entry.name);
    }
    revisions.sort(compareNames);
    const excess = revisions.length - HISTORY_LIMIT;
    for (let index = 0; index < excess; index += 1) {
      const name = revisions[index];
      if (name === protectedName) {
        continue;
      }
      if (index >= revisions.length - 1) {
        break;
      }
      await directory.removeEntry(name);
    }
  }

  async function saveFile(directory, name, armored, now) {
    if (!isSafeAgeName(name)) {
      throw new UnsafeFileNameError();
    }
    if (!directory) {
      throw new Error("No folder is open.");
    }
    const when = now === undefined ? new Date() : now;
    const bytes = new TextEncoder().encode(armored);
    const existing = await findFile(directory, name);

    if (!existing) {
      const created = await directory.getFileHandle(name, { create: true });
      await writeBytes(created, bytes);
      return { handle: created, replaced: false };
    }

    const previous = await readCiphertext(existing);
    const history = await directory.getDirectoryHandle(HISTORY_DIR, { create: true });
    const revisionName = await uniqueRevisionName(history, historyName(when));
    const revisionHandle = await history.getFileHandle(revisionName, { create: true });
    await writeBytes(revisionHandle, previous);
    await trimHistory(history, revisionName);

    const target = await directory.getFileHandle(name);
    await writeBytes(target, bytes);
    return { handle: target, replaced: true };
  }

  globalThis.txtVaultFiles = Object.freeze({
    HISTORY_DIR,
    HISTORY_LIMIT,
    REVISION_PATTERN,
    UnsafeFileNameError,
    VaultPermissionError,
    isSafeAgeName,
    listAgeFiles,
    requestWritePermission,
    saveFile,
  });
})();
