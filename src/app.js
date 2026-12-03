(function () {
  "use strict";

  const NO_FILE_MESSAGE = "Choose an `.age` file first.";
  const FORMAT_MESSAGE =
    "That file is not an armored age file (expected `-----BEGIN AGE ENCRYPTED FILE-----`).";
  const UNEXPECTED_MESSAGE = "Unexpected error while reading this file.";
  const SUCCESS_MESSAGE = "Decrypted. The text below is read-only.";

  function elements() {
    return {
      form: document.getElementById("decrypt-form"),
      fileInput: document.getElementById("file-input"),
      fileName: document.getElementById("file-name"),
      passphrase: document.getElementById("passphrase"),
      button: document.getElementById("decrypt-button"),
      status: document.getElementById("status"),
      output: document.getElementById("output"),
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

  function showError(ui, message) {
    ui.output.textContent = "";
    ui.output.hidden = true;
    ui.status.textContent = message;
  }

  function showPlaintext(ui, plaintext) {
    ui.output.textContent = plaintext;
    ui.output.hidden = false;
    ui.status.textContent = SUCCESS_MESSAGE;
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

      showError(ui, "");
      ui.button.disabled = true;
      try {
        const plaintext = await decryptFile(file, ui.passphrase.value);
        showPlaintext(ui, plaintext);
      } catch (error) {
        if (error && error.name === "AgeFormatError") {
          showError(ui, FORMAT_MESSAGE);
        } else if (error && error.name === "AgeDecryptError") {
          showError(ui, error.message);
        } else {
          showError(ui, UNEXPECTED_MESSAGE);
        }
      } finally {
        ui.button.disabled = false;
      }
    });
  }

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", init);
  }
})();
