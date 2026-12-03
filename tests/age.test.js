"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const ROOT = join(__dirname, "..");
const AGE_BUNDLE = resolve(ROOT, process.env.AGE_BUNDLE || join("vendor", "age-0.3.1.min.js"));
const FIXTURE_PASSPHRASE = "txt-vault-fixture-passphrase";
const FIXTURE_PLAIN = readFileSync(join(__dirname, "fixtures", "plain.txt"), "utf8");
const FIXTURE_CIPHERTEXT = readFileSync(join(__dirname, "fixtures", "cli-1.2.1.age"), "utf8");
const MULTI_BYTE_TEXT = "héllo 秘密\n🎉";
const DECRYPT_ERROR_MESSAGE =
  "Could not decrypt this file: wrong passphrase or damaged ciphertext.";

function createContext() {
  const sandbox = {
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    TransformStream,
    ReadableStream,
    WritableStream,
    Response,
    Request,
    Headers,
    Blob,
    setTimeout,
    queueMicrotask,
    console,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const context = vm.createContext(sandbox);
  const vendor = readFileSync(AGE_BUNDLE, "utf8");
  const wrapper = readFileSync(join(ROOT, "src", "age.js"), "utf8");
  vm.runInContext(vendor, context, { filename: "vendor/age-0.3.1.min.js" });
  vm.runInContext(wrapper, context, { filename: "src/age.js" });
  return context;
}

const context = createContext();
const api = context.txtVaultAge;
const age = context.age;

function tamperPayload(armored) {
  const body = Buffer.from(age.armor.decode(armored));
  const macLine = /\n--- [A-Za-z0-9+/=]+\n/.exec(body.toString("latin1"));
  assert.ok(macLine, "decoded age file has a MAC line");

  const payloadStart = macLine.index + macLine[0].length;
  assert.ok(payloadStart < body.length, "decoded age file has a payload");

  const offset = payloadStart + Math.floor((body.length - payloadStart) / 2);
  body[offset] ^= 0x01;
  return age.armor.encode(new Uint8Array(body));
}

function withScryptWorkFactor(armored, factor) {
  const body = Buffer.from(age.armor.decode(armored)).toString("latin1");
  const rewritten = body.replace(/^(-> scrypt [^ ]+) \d+$/m, `$1 ${factor}`);
  assert.notEqual(rewritten, body, "decoded age file has a scrypt header");
  return age.armor.encode(new TextEncoder().encode(rewritten));
}

test("testShouldRoundTripMultiByteText", async () => {
  const armored = await api.encrypt(MULTI_BYTE_TEXT, FIXTURE_PASSPHRASE);
  const plaintext = await api.decrypt(armored, FIXTURE_PASSPHRASE);
  assert.equal(plaintext, MULTI_BYTE_TEXT);
});

test("testShouldEncryptWithScryptWorkFactor18", async () => {
  const armored = await api.encrypt("work factor", FIXTURE_PASSPHRASE);
  assert.ok(armored.startsWith("-----BEGIN AGE ENCRYPTED FILE-----"));
  assert.ok(armored.trimEnd().endsWith("-----END AGE ENCRYPTED FILE-----"));

  const header = new TextDecoder().decode(age.armor.decode(armored)).split("\n");
  assert.equal(header[0], "age-encryption.org/v1");
  assert.match(header[1], /^-> scrypt [A-Za-z0-9+/]+=* 18$/);
});

test("testShouldDecryptCiphertextFromAgeCli", async () => {
  const plaintext = await api.decrypt(FIXTURE_CIPHERTEXT, FIXTURE_PASSPHRASE);
  assert.equal(plaintext, FIXTURE_PLAIN);
});

test("testShouldDecryptCiphertextWithAnySupportedWorkFactor", async () => {
  const encrypter = new age.Encrypter();
  encrypter.setPassphrase(FIXTURE_PASSPHRASE);
  encrypter.setScryptWorkFactor(10);
  const ciphertext = await encrypter.encrypt(new TextEncoder().encode(MULTI_BYTE_TEXT));
  const armored = age.armor.encode(ciphertext);

  const plaintext = await api.decrypt(armored, FIXTURE_PASSPHRASE);
  assert.equal(plaintext, MULTI_BYTE_TEXT);

  const tooHigh = withScryptWorkFactor(FIXTURE_CIPHERTEXT, 21);
  await assert.rejects(api.decrypt(tooHigh, FIXTURE_PASSPHRASE), (error) => {
    assert.equal(error.name, "AgeDecryptError");
    assert.equal(
      error.message,
      "This file uses a scrypt work factor above the supported maximum (20).",
    );
    assert.equal(error.cause.message, "scrypt work factor is too high");
    return true;
  });
});

test("testShouldRejectTamperedCiphertext", async () => {
  const armored = await api.encrypt(MULTI_BYTE_TEXT, FIXTURE_PASSPHRASE);
  const tampered = tamperPayload(armored);

  await assert.rejects(api.decrypt(tampered, FIXTURE_PASSPHRASE), (error) => {
    assert.equal(error.name, "AgeDecryptError");
    assert.equal(error.message, DECRYPT_ERROR_MESSAGE);
    assert.ok(error.cause && error.cause.message);
    return true;
  });
});

test("testShouldRejectNonArmoredInput", async () => {
  const armored = await api.encrypt("armour", FIXTURE_PASSPHRASE);
  const truncated = armored.slice(0, 100);

  for (const input of ["just some text", truncated]) {
    await assert.rejects(api.decrypt(input, FIXTURE_PASSPHRASE), (error) => {
      assert.equal(error.name, "AgeFormatError");
      assert.equal(error.message, "This file is not an armored age file.");
      return true;
    });
  }
});
