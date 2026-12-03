# Test fixtures

`cli-1.2.1.age` is an armored `age` v1 passphrase file produced by the real
`age` CLI, version 1.2.1. It decrypts to `plain.txt`.

The passphrase is **public**: `txt-vault-fixture-passphrase`. It protects a
throwaway test vector committed to this repository on purpose, so it is not a
secret and must not be treated as one. No real data is encrypted with it.

## Provenance

Generated on 2026-12-03 on this host (`uname -m` → `aarch64`, so the release
asset used was `linux-arm64`; use `linux-amd64` on an x86-64 machine).

```sh
TMP_DIR="$(mktemp -d)"
ASSET=age-v1.2.1-linux-arm64.tar.gz
curl -sSL --fail -o "$TMP_DIR/$ASSET" \
  "https://github.com/FiloSottile/age/releases/download/v1.2.1/$ASSET"
curl -sSL --fail -o "$TMP_DIR/$ASSET.proof" \
  "https://github.com/FiloSottile/age/releases/download/v1.2.1/$ASSET.proof"
tar -xzf "$TMP_DIR/$ASSET" -C "$TMP_DIR"
"$TMP_DIR/age/age" --version   # v1.2.1

PASS=txt-vault-fixture-passphrase
printf '%s\n' "$PASS" "$PASS" | script -qec \
  "$TMP_DIR/age/age -p -a \
   -o tests/fixtures/cli-1.2.1.age tests/fixtures/plain.txt" /dev/null
```

The downloaded archive was
`sha256:57fd79a7ece5fe501f351b9dd51a82fbee1ea8db65a8839db17f5c080245e99f`.
The release publishes no checksums file; every asset has a sibling cryptographic
proof (`*.proof`), which was downloaded and recorded but not verified by tooling
available here. The fixture itself can be checked at any time by decrypting it
with the public passphrase.

The CLI binary lived in a temporary directory and was deleted after generating
the fixture; it is not committed.

## Verification

The wrapper in `src/age.js` decrypts `cli-1.2.1.age` with the public passphrase
to exactly the bytes of `plain.txt`:

```sh
node --test tests/
```

`tests/fixtures/*.age` is marked `-text` in `.gitattributes`, so no checkout
rewrites its line endings.
