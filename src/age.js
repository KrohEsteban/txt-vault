(function () {
  "use strict";

  const ARMOR_BEGIN = "-----BEGIN AGE ENCRYPTED FILE-----";
  const ARMOR_END = "-----END AGE ENCRYPTED FILE-----";
  const SCRYPT_WORK_FACTOR = 18;
  const MAX_SCRYPT_WORK_FACTOR = 20;

  const FORMAT_MESSAGE = "This file is not an armored age file.";
  const DECRYPT_MESSAGE =
    "Could not decrypt this file: wrong passphrase or damaged ciphertext.";
  const WORK_FACTOR_MESSAGE =
    "This file uses a scrypt work factor above the supported maximum (" +
    MAX_SCRYPT_WORK_FACTOR +
    ").";
  const LIBRARY_MISSING_MESSAGE =
    "The age library is not loaded; the page cannot encrypt or decrypt.";

  class AgeFormatError extends Error {
    constructor() {
      super(FORMAT_MESSAGE);
      this.name = "AgeFormatError";
    }
  }

  class AgeDecryptError extends Error {
    constructor(message, cause) {
      super(message, { cause });
      this.name = "AgeDecryptError";
    }
  }

  function library() {
    const lib = globalThis.age;
    if (!lib) {
      throw new Error(LIBRARY_MISSING_MESSAGE);
    }
    return lib;
  }

  async function encrypt(text, passphrase) {
    const lib = library();
    const encrypter = new lib.Encrypter();
    encrypter.setPassphrase(passphrase);
    encrypter.setScryptWorkFactor(SCRYPT_WORK_FACTOR);
    const ciphertext = await encrypter.encrypt(new TextEncoder().encode(text));
    return lib.armor.encode(ciphertext);
  }

  async function decrypt(armored, passphrase) {
    const input = String(armored).trim();
    if (!input.startsWith(ARMOR_BEGIN) || !input.endsWith(ARMOR_END)) {
      throw new AgeFormatError();
    }

    const lib = library();
    try {
      const decrypter = new lib.Decrypter();
      decrypter.addPassphrase(passphrase);
      const plaintext = await decrypter.decrypt(lib.armor.decode(input));
      return new TextDecoder().decode(plaintext);
    } catch (error) {
      if (error instanceof AgeDecryptError) {
        throw error;
      }
      const message =
        error && error.message === "scrypt work factor is too high"
          ? WORK_FACTOR_MESSAGE
          : DECRYPT_MESSAGE;
      throw new AgeDecryptError(message, error);
    }
  }

  globalThis.txtVaultAge = Object.freeze({ encrypt, decrypt });
})();
