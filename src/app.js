(function () {
  "use strict";

  const NO_FILE_MESSAGE = "Choose an `.age` file first.";
  const FORMAT_MESSAGE =
    "That file is not an armored age file (expected `-----BEGIN AGE ENCRYPTED FILE-----`).";
  const UNEXPECTED_MESSAGE = "Unexpected error while reading this file.";
  const SUCCESS_MESSAGE = "Decrypted in the single-file panel.";
  const NO_PICKER_MESSAGE =
    "This browser cannot choose a folder, create files or save to one; " +
    "the single-file picker still opens and reads one file.";
  const NO_PASSPHRASE_MESSAGE = "Type the passphrase first.";
  const NO_FOLDER_MESSAGE = "Open a folder first.";
  const CANCELLED_MESSAGE = "Folder selection cancelled.";
  const NO_AGE_FILES = "This folder has no `.age` files.";
  const UNSAFE_NAME_MESSAGE = "Use a file name ending in `.age` without slashes or `..`.";
  const NO_STORED_FOLDER_MESSAGE = "There is no remembered folder to reopen.";
  const LOCKED_MESSAGE = "Locked. The editor and passphrase are cleared.";
  const DISCARD_MESSAGE = "Discard unsaved changes?";

  const SAVED = "Saved";
  const UNSAVED = "Unsaved changes";
  const SAVING = "Saving\u2026";
  const NOT_SAVED = "Not saved";
  const BACKUP_SUFFIX = " The previous ciphertext was copied to hist/.";
  const SAVE_FAILED_SUFFIX = " The original file was not changed.";

  const state = {
    folder: null,
    storedHandle: null,
    fileName: null,
    passphrase: "",
    savedText: null,
    editorOpen: false,
    saving: false,
  };

  function elements() {
    return {
      form: document.getElementById("decrypt-form"),
      fileInput: document.getElementById("file-input"),
      fileName: document.getElementById("file-name"),
      passphrase: document.getElementById("passphrase"),
      decryptButton: document.getElementById("decrypt-button"),
      status: document.getElementById("status"),
      output: document.getElementById("output"),
      openFolder: document.getElementById("open-folder"),
      reopenFolder: document.getElementById("reopen-folder"),
      folderName: document.getElementById("folder-name"),
      folderHelp: document.getElementById("folder-help"),
      fileList: document.getElementById("file-list"),
      newFileName: document.getElementById("new-file-name"),
      createFile: document.getElementById("create-file"),
      editorSection: document.getElementById("editor-section"),
      currentFile: document.getElementById("current-file"),
      saveState: document.getElementById("save-state"),
      editor: document.getElementById("editor"),
      saveButton: document.getElementById("save-button"),
      lockButton: document.getElementById("lock-button"),
    };
  }

  async function readFileText(file) {
    const buffer = await file.arrayBuffer();
    return new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  }

  async function decryptFile(file, passphrase) {
    const armored = await readFileText(file);
    return globalThis.txtVaultAge.decrypt(armored, passphrase);
  }

  function setStatus(ui, message) {
    ui.status.textContent = message;
  }

  function showError(ui, message) {
    ui.output.textContent = "";
    ui.output.hidden = true;
    setStatus(ui, message);
  }

  function resetOpenFile(ui) {
    state.fileName = null;
    state.savedText = null;
    state.editorOpen = false;
    ui.editor.textContent = "";
    ui.currentFile.textContent = "";
    ui.editorSection.hidden = true;
  }

  function showPlaintext(ui, plaintext) {
    resetOpenFile(ui);
    ui.output.textContent = plaintext;
    ui.output.hidden = false;
    setStatus(ui, SUCCESS_MESSAGE);
  }

  function resolvePassphrase(ui) {
    return ui.passphrase.value !== "" ? ui.passphrase.value : state.passphrase;
  }

  function capturePassphrase(ui, passphrase) {
    state.passphrase = passphrase;
    ui.passphrase.value = "";
  }

  function isDirty(ui) {
    return (
      state.editorOpen && state.savedText !== null && ui.editor.textContent !== state.savedText
    );
  }

  // One predicate guards every discard: choose folder, reopen last folder, file
  // switch, create file, single-file decrypt and lock. Asking before the editor
  // is wiped is what keeps the visible text and the saved text from drifting
  // apart, and the guard sits before the first mutation of each entry point.
  function confirmDiscard(ui) {
    if (!isDirty(ui)) {
      return true;
    }
    return globalThis.confirm(DISCARD_MESSAGE);
  }

  function applyPickerFallback(ui) {
    ui.openFolder.disabled = true;
    ui.createFile.disabled = true;
    ui.newFileName.disabled = true;
    ui.folderHelp.dataset.state = "unavailable";
    ui.folderHelp.textContent = NO_PICKER_MESSAGE;
  }

  function updateSaveState(ui, forced) {
    if (forced) {
      ui.saveState.dataset.state = forced;
    } else {
      const dirty = isDirty(ui);
      ui.saveState.dataset.state = dirty ? "dirty" : "saved";
    }
    switch (ui.saveState.dataset.state) {
      case "saving":
        ui.saveState.textContent = SAVING;
        break;
      case "error":
        ui.saveState.textContent = NOT_SAVED;
        break;
      case "dirty":
        ui.saveState.textContent = UNSAVED;
        break;
      default:
        ui.saveState.textContent = SAVED;
        break;
    }
  }

  function renderListing(ui, handles) {
    ui.fileList.replaceChildren();
    for (const handle of handles) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = handle.name;
      button.addEventListener("click", function () {
        void openFile(ui, handle);
      });
      item.appendChild(button);
      ui.fileList.appendChild(item);
    }
  }

  async function refreshListing(ui, options) {
    const quiet = Boolean(options && options.quiet);
    if (!state.folder) {
      return false;
    }
    try {
      const handles = await globalThis.txtVaultFiles.listAgeFiles(state.folder);
      renderListing(ui, handles);
      if (handles.length === 0 && !quiet) {
        setStatus(ui, NO_AGE_FILES);
      }
      return true;
    } catch (error) {
      if (!quiet) {
        setStatus(ui, messageFor(error));
      }
      return false;
    }
  }

  async function openFolder(ui, handle) {
    if (!handle) {
      return;
    }
    if (!confirmDiscard(ui)) {
      return;
    }
    state.folder = handle;
    state.storedHandle = null;
    resetOpenFile(ui);
    ui.output.textContent = "";
    ui.output.hidden = true;
    ui.folderName.textContent = handle.name || "Selected folder";
    try {
      await globalThis.txtVaultStore.saveFolderHandle(handle);
      state.storedHandle = handle;
      ui.reopenFolder.textContent = "Reopen last folder (" + (handle.name || "folder") + ")";
      ui.reopenFolder.hidden = false;
      ui.folderHelp.textContent = "";
      delete ui.folderHelp.dataset.state;
    } catch (error) {
      ui.folderHelp.textContent =
        "This folder works for this session but will not be remembered: " + error.message;
      ui.reopenFolder.hidden = true;
    }
    await refreshListing(ui);
  }

  async function loadStoredFolder(ui) {
    if (typeof globalThis.showDirectoryPicker !== "function") {
      return;
    }
    if (!globalThis.txtVaultStore) {
      return;
    }
    try {
      const handle = await globalThis.txtVaultStore.loadFolderHandle();
      if (!handle) {
        ui.reopenFolder.hidden = true;
        return;
      }
      state.storedHandle = handle;
      ui.reopenFolder.textContent = "Reopen last folder (" + (handle.name || "folder") + ")";
      ui.reopenFolder.hidden = false;
    } catch (error) {
      ui.folderHelp.textContent = "The last folder could not be restored: " + error.message;
      ui.reopenFolder.hidden = true;
    }
  }

  async function handleChooseFolder(ui) {
    if (typeof globalThis.showDirectoryPicker !== "function") {
      applyPickerFallback(ui);
      return;
    }
    try {
      const handle = await globalThis.showDirectoryPicker({ mode: "readwrite" });
      await openFolder(ui, handle);
    } catch (error) {
      setStatus(ui, error && error.name === "AbortError" ? CANCELLED_MESSAGE : messageFor(error));
    }
  }

  async function handleReopen(ui) {
    const handle = state.storedHandle;
    if (!handle) {
      ui.reopenFolder.hidden = true;
      setStatus(ui, NO_STORED_FOLDER_MESSAGE);
      return;
    }
    try {
      await globalThis.txtVaultFiles.requestWritePermission(handle);
      await openFolder(ui, handle);
    } catch (error) {
      if (error && error.name === "VaultPermissionError") {
        const name = handle.name || "the last folder";
        const ending = error.permission === "denied" ? "was refused." : "was not granted.";
        setStatus(ui, "Permission to reopen the last folder (" + name + ") " + ending);
      } else {
        setStatus(ui, messageFor(error));
      }
    }
  }

  async function openFile(ui, handle) {
    const passphrase = resolvePassphrase(ui);
    if (!passphrase) {
      setStatus(ui, NO_PASSPHRASE_MESSAGE);
      return;
    }
    try {
      const file = await handle.getFile();
      const armored = await readFileText(file);
      const plaintext = await globalThis.txtVaultAge.decrypt(armored, passphrase);
      if (!confirmDiscard(ui)) {
        return;
      }
      capturePassphrase(ui, passphrase);
      state.fileName = handle.name;
      state.savedText = plaintext;
      state.editorOpen = true;
      ui.currentFile.textContent = handle.name;
      ui.editor.textContent = plaintext;
      ui.editorSection.hidden = false;
      ui.output.textContent = "";
      ui.output.hidden = true;
      updateSaveState(ui);
      setStatus(ui, "");
    } catch (error) {
      setStatus(ui, messageFor(error));
    }
  }

  async function save(ui) {
    if (!state.editorOpen || !state.folder || !state.fileName || state.saving) {
      return;
    }
    if (!state.passphrase) {
      setStatus(ui, NO_PASSPHRASE_MESSAGE);
      return;
    }
    const plaintext = ui.editor.textContent;
    const folder = state.folder;
    const fileName = state.fileName;
    state.saving = true;
    updateSaveState(ui, "saving");
    try {
      const armored = await globalThis.txtVaultAge.encrypt(plaintext, state.passphrase);
      const result = await globalThis.txtVaultFiles.saveFile(
        folder,
        fileName,
        armored,
        new Date(),
      );
      if (state.fileName === fileName) {
        state.savedText = plaintext;
        updateSaveState(ui);
      }
      setStatus(ui, "Saved." + (result.replaced ? BACKUP_SUFFIX : ""));
      await refreshListing(ui, { quiet: true });
    } catch (error) {
      if (state.fileName === fileName) {
        updateSaveState(ui, "error");
      }
      setStatus(ui, messageFor(error) + SAVE_FAILED_SUFFIX);
    } finally {
      state.saving = false;
    }
  }

  async function createFile(ui) {
    if (!state.folder) {
      setStatus(ui, NO_FOLDER_MESSAGE);
      return;
    }
    const name = ui.newFileName.value.trim();
    if (!globalThis.txtVaultFiles.isSafeAgeName(name)) {
      setStatus(ui, UNSAFE_NAME_MESSAGE);
      return;
    }
    const passphrase = resolvePassphrase(ui);
    if (!passphrase) {
      setStatus(ui, NO_PASSPHRASE_MESSAGE);
      return;
    }
    if (!confirmDiscard(ui)) {
      return;
    }
    const folder = state.folder;
    try {
      const armored = await globalThis.txtVaultAge.encrypt("", passphrase);
      const result = await globalThis.txtVaultFiles.saveFile(
        folder,
        name,
        armored,
        new Date(),
      );
      capturePassphrase(ui, passphrase);
      ui.newFileName.value = "";
      state.fileName = name;
      state.savedText = "";
      state.editorOpen = true;
      ui.currentFile.textContent = name;
      ui.editor.textContent = "";
      ui.editorSection.hidden = false;
      ui.output.textContent = "";
      ui.output.hidden = true;
      updateSaveState(ui);
      setStatus(
        ui,
        result.replaced
          ? "Created " + name + " and backed up the previous file."
          : "Created " + name + ".",
      );
      await refreshListing(ui, { quiet: true });
    } catch (error) {
      setStatus(ui, messageFor(error));
    }
  }

  function insertLiteralText(editor, text) {
    const selection =
      typeof globalThis.getSelection === "function" ? globalThis.getSelection() : null;
    if (!selection || selection.rangeCount === 0 || !editor.contains(selection.anchorNode)) {
      editor.appendChild(document.createTextNode(text));
      return;
    }
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function lock(ui) {
    if (!confirmDiscard(ui)) {
      return;
    }
    state.passphrase = "";
    ui.passphrase.value = "";
    ui.output.textContent = "";
    ui.output.hidden = true;
    resetOpenFile(ui);
    updateSaveState(ui);
    setStatus(ui, LOCKED_MESSAGE);
    ui.passphrase.focus();
  }

  function messageFor(error) {
    if (!error) {
      return UNEXPECTED_MESSAGE;
    }
    switch (error.name) {
      case "VaultPermissionError":
        return error.message;
      case "VaultStoreError":
        return error.message;
      case "UnsafeFileNameError":
        return UNSAFE_NAME_MESSAGE;
      case "AgeFormatError":
        return FORMAT_MESSAGE;
      case "AgeDecryptError":
        return error.message;
      case "AbortError":
        return CANCELLED_MESSAGE;
      case "NotAllowedError":
        return "The browser did not allow that action. Grant folder permission and try again.";
      case "NotFoundError":
        return "That file or folder no longer exists.";
      case "TypeMismatchError":
        return "That name is a folder, not a file.";
      case "NoModificationAllowedError":
        return "The file is read-only or in use elsewhere.";
      default:
        return UNEXPECTED_MESSAGE;
    }
  }

  function init() {
    const ui = elements();

    ui.fileInput.addEventListener("change", function () {
      const file = ui.fileInput.files[0];
      ui.fileName.textContent = file ? file.name : "";
      showError(ui, "");
    });

    ui.form.addEventListener("submit", async function (event) {
      event.preventDefault();

      const file = ui.fileInput.files[0];
      if (!file) {
        showError(ui, NO_FILE_MESSAGE);
        return;
      }

      const passphrase = resolvePassphrase(ui);
      if (!passphrase) {
        showError(ui, NO_PASSPHRASE_MESSAGE);
        return;
      }

      showError(ui, "");
      ui.decryptButton.disabled = true;
      try {
        const plaintext = await decryptFile(file, passphrase);
        if (!confirmDiscard(ui)) {
          return;
        }
        capturePassphrase(ui, passphrase);
        showPlaintext(ui, plaintext);
      } catch (error) {
        if (error && error.name === "AgeFormatError") {
          showError(ui, FORMAT_MESSAGE);
        } else if (error && error.name === "AgeDecryptError") {
          showError(ui, error.message);
        } else {
          showError(ui, messageFor(error));
        }
      } finally {
        ui.decryptButton.disabled = false;
      }
    });

    ui.openFolder.addEventListener("click", function () {
      void handleChooseFolder(ui);
    });

    ui.reopenFolder.addEventListener("click", function () {
      void handleReopen(ui);
    });

    ui.createFile.addEventListener("click", function () {
      void createFile(ui);
    });

    ui.newFileName.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        void createFile(ui);
      }
    });

    ui.saveButton.addEventListener("click", function () {
      void save(ui);
    });

    ui.lockButton.addEventListener("click", function () {
      lock(ui);
    });

    ui.editor.addEventListener("input", function () {
      updateSaveState(ui);
    });

    ui.editor.addEventListener("keydown", function (event) {
      if (event.key !== "Enter") {
        return;
      }
      event.preventDefault();
      insertLiteralText(ui.editor, "\n");
      updateSaveState(ui);
    });

    ui.editor.addEventListener("paste", function (event) {
      event.preventDefault();
      const data = event.clipboardData;
      insertLiteralText(ui.editor, data ? data.getData("text/plain") : "");
      updateSaveState(ui);
    });

    document.addEventListener("keydown", function (event) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") {
        return;
      }
      if (!state.editorOpen) {
        return;
      }
      event.preventDefault();
      void save(ui);
    });

    globalThis.addEventListener("beforeunload", function (event) {
      if (!isDirty(ui)) {
        return;
      }
      event.preventDefault();
      event.returnValue = "";
    });

    if (typeof globalThis.showDirectoryPicker !== "function") {
      applyPickerFallback(ui);
    }

    globalThis.txtVaultApp = Object.freeze({
      openFolder: function (handle) {
        return openFolder(ui, handle);
      },
    });

    void loadStoredFolder(ui);
  }

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", init);
  }
})();
