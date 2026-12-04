# Project entrypoint: checks and the distribution build. The host path needs no
# container; .docker/ runs the identical gate when one is available.
SHELL := /bin/bash
.DEFAULT_GOAL := help

# The pinned age bundle. One target owns the URL, the checksum check and the
# idempotency test; the host, the container image and CI all run it. The bundle
# itself is never committed, only the 83-byte pin in vendor/CHECKSUMS is.
AGE_VERSION ?= 0.3.1
AGE_BUNDLE_NAME := age-$(AGE_VERSION).min.js
# Declared after the name so an AGE_VERSION bump moves the default with it.
AGE_BUNDLE ?= vendor/$(AGE_BUNDLE_NAME)
AGE_BUNDLE_URL ?= https://github.com/FiloSottile/typage/releases/download/v$(AGE_VERSION)/$(AGE_BUNDLE_NAME)
# Absolute, so it still resolves after a recipe cd's into the bundle's directory.
CHECKSUMS ?= $(CURDIR)/vendor/CHECKSUMS
# Empty when neither tool exists, so the recipes fail loudly with exit 2, not 127.
SHA256 := $(shell command -v sha256sum >/dev/null 2>&1 && echo sha256sum || { command -v shasum >/dev/null 2>&1 && echo 'shasum -a 256'; })

# The browser for the smoke test. Absent means a reported skip, never a failure;
# present but unable to start is a red run. Exported so node --test sees it.
CHROMIUM_BIN ?= /usr/bin/chromium
export CHROMIUM_BIN

# Tracked and untracked-but-not-ignored paths: the gate must see new files before
# the commit exists, and must never scan ignored build output. Recursive so the
# image's bundle stage, which has neither git nor a repository, never evaluates it.
WORKTREE_PATHS = $(shell git ls-files -c -o --exclude-standard)

help: ## Show this help.
	@echo "  host:      make vendor && make check && make dist"
	@echo "  container: docker compose -f .docker/compose.yaml run --rm cli make check"
	@echo "  first run: make vendor downloads the pinned age bundle, so it needs network once"
	@echo "  the bundle is downloaded by make vendor, never committed - see README.md"
	@awk 'BEGIN {FS = ":.*## "}; /^[A-Za-z0-9_-]+:.*## / {printf "  %-20s %s\n", $$1, $$2}' $(MAKEFILE_LIST)
.PHONY: help

vendor: ## Download the pinned age bundle and verify its checksum.
	@set -u; \
	test -n "$(SHA256)" || { echo "error: neither sha256sum nor shasum is available" >&2; exit 2; }; \
	if [ "$$(basename "$(AGE_BUNDLE)")" != "$(AGE_BUNDLE_NAME)" ]; then \
		echo "error: AGE_BUNDLE must be named $(AGE_BUNDLE_NAME), got $(AGE_BUNDLE)" >&2; \
		exit 2; \
	fi; \
	expected=$$(awk '{print $$1}' "$(CHECKSUMS)"); \
	if [ -f "$(AGE_BUNDLE)" ]; then \
		if ( cd "$(dir $(AGE_BUNDLE))" && $(SHA256) -c "$(CHECKSUMS)" ); then \
			echo "vendor: $(AGE_BUNDLE) matches $(CHECKSUMS)"; \
			exit 0; \
		fi; \
	fi; \
	mkdir -p "$(dir $(AGE_BUNDLE))"; \
	tmp=$$(mktemp "$${TMPDIR:-/tmp}/$(AGE_BUNDLE_NAME).XXXXXX"); \
	trap 'rm -f "$$tmp"' EXIT; \
	echo "vendor: downloading $(AGE_BUNDLE_URL)"; \
	if command -v curl >/dev/null 2>&1; then \
		if ! curl --fail --silent --show-error --location --retry 3 --output "$$tmp" "$(AGE_BUNDLE_URL)"; then \
			echo "error: download failed from $(AGE_BUNDLE_URL)" >&2; \
			echo "  expected sha256 $$expected" >&2; \
			exit 1; \
		fi; \
	elif command -v wget >/dev/null 2>&1; then \
		if ! wget --quiet --output-document="$$tmp" "$(AGE_BUNDLE_URL)"; then \
			echo "error: download failed from $(AGE_BUNDLE_URL)" >&2; \
			echo "  expected sha256 $$expected" >&2; \
			exit 1; \
		fi; \
	else \
		echo "error: neither curl nor wget is available to download $(AGE_BUNDLE_URL)" >&2; \
		exit 2; \
	fi; \
	actual=$$($(SHA256) "$$tmp" | awk '{print $$1}'); \
	if [ "$$actual" != "$$expected" ]; then \
		echo "error: checksum mismatch for $(AGE_BUNDLE_URL)" >&2; \
		echo "  expected sha256 $$expected" >&2; \
		echo "  actual sha256 $$actual" >&2; \
		exit 1; \
	fi; \
	if ! mv "$$tmp" "$(AGE_BUNDLE)"; then \
		echo "error: cannot write $(AGE_BUNDLE)" >&2; \
		exit 1; \
	fi; \
	echo "vendor: wrote $(AGE_BUNDLE) (sha256 $$actual)"
.PHONY: vendor

test: vendor ## Run the node test suite (node >= 20 required).
	@command -v node >/dev/null 2>&1 || { echo "error: node >= 20 is required (node not found on PATH)" >&2; exit 2; }
	@major=$$(node -p 'process.versions.node.split(".")[0]'); \
	if [ "$$major" -lt 20 ]; then \
		echo "error: node >= 20 is required (found $$major)" >&2; \
		exit 2; \
	fi
	@node --test tests/*.test.js
.PHONY: test

smoke: vendor ## Run the headless browser smoke test (skips without chromium, the vendor bundle, or node >= 22).
	@node --test tests/browser-smoke.test.js
.PHONY: smoke

lint-file-hygiene: ## Check EOF, LF, whitespace, file names and file modes.
	@set -u; \
	status=0; \
	scanned=0; \
	for path in $(WORKTREE_PATHS); do \
		case "$$path" in \
			tests/fixtures/*.age) continue;; \
		esac; \
		if [ ! -e "$$path" ]; then \
			echo "error: missing worktree file: $$path" >&2; \
			status=1; \
			continue; \
		fi; \
		scanned=$$((scanned + 1)); \
		printf '  %s\n' "$$path"; \
		case "$$path" in \
			*[!A-Za-z0-9._/-]*) echo "error: invalid character in file name: $$path" >&2; status=1;; \
		esac; \
		if [ -x "$$path" ]; then \
			echo "error: unexpected executable bit: $$path" >&2; \
			status=1; \
		fi; \
		if grep -q $$'\r' "$$path"; then \
			echo "error: carriage return in $$path" >&2; \
			status=1; \
		fi; \
		if grep -nE '[[:blank:]]+$$' "$$path"; then \
			echo "error: trailing whitespace in $$path" >&2; \
			status=1; \
		fi; \
		if [ "$$path" != "Makefile" ] && grep -q $$'\t' "$$path"; then \
			echo "error: tab character outside the Makefile: $$path" >&2; \
			status=1; \
		fi; \
		last=$$(tail -c 1 "$$path" | od -An -tuC | tr -d ' \n'); \
		if [ "$$last" != "10" ]; then \
			echo "error: missing final newline: $$path" >&2; \
			status=1; \
		fi; \
	done; \
	echo "lint-file-hygiene: scanned $$scanned files"; \
	exit $$status
.PHONY: lint-file-hygiene

lint-offline: ## Reject network-capable code and verify the vendored bundle is self-contained.
	@set -u; \
	status=0; \
	for path in $(WORKTREE_PATHS); do \
		case "$$path" in \
			index.html|src/*) \
				if grep -nE 'https?://|fetch\(|XMLHttpRequest|WebSocket|navigator\.sendBeacon|import\(' "$$path"; then \
					echo "error: offline violation in $$path" >&2; \
					status=1; \
				fi;; \
		esac; \
	done; \
	test -f "$(AGE_BUNDLE)" || { echo "error: missing bundle $(AGE_BUNDLE); run make vendor" >&2; exit 1; }; \
	if grep -nE 'WebAssembly|\.wasm|instantiateStreaming|fetch\(|XMLHttpRequest' "$(AGE_BUNDLE)"; then \
		echo "error: vendored bundle is not self-contained" >&2; \
		status=1; \
	fi; \
	exit $$status
.PHONY: lint-offline

lint-privacy: ## Reject console output and browser storage or markup injection sinks.
	@set -u; \
	status=0; \
	for path in $(WORKTREE_PATHS); do \
		case "$$path" in \
			src/vault-store.js) \
				if grep -nE 'console\.|localStorage|sessionStorage|innerHTML|document\.write|<textarea' "$$path"; then \
					echo "error: privacy violation in $$path" >&2; \
					status=1; \
				fi; \
				offenders=$$(grep -n 'indexedDB' "$$path" | grep -v 'lint-privacy-allow: indexedDB' || true); \
				if [ -n "$$offenders" ]; then \
					printf '%s\n' "$$offenders" >&2; \
					echo "error: unmarked indexedDB use in $$path" >&2; \
					status=1; \
				fi;; \
			index.html|src/*) \
				if grep -nE 'console\.|localStorage|sessionStorage|indexedDB|innerHTML|document\.write|<textarea' "$$path"; then \
					echo "error: privacy violation in $$path" >&2; \
					status=1; \
				fi;; \
		esac; \
	done; \
	if [ -f src/vault-store.js ]; then \
		markers=$$(grep -c 'lint-privacy-allow: indexedDB' src/vault-store.js || true); \
		if [ "$$markers" != "1" ]; then \
			echo "error: src/vault-store.js must contain exactly one marked indexedDB call" >&2; \
			status=1; \
		fi; \
	fi; \
	exit $$status
.PHONY: lint-privacy

lint-secrets: ## Reject age keys, private keys, tokens, AWS keys and tracked env files.
	@set -u; \
	status=0; \
	for path in $(WORKTREE_PATHS); do \
		if grep -nE 'AGE-SECRET-KEY-1[0-9A-Za-z]+|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}' "$$path"; then \
			echo "error: possible secret in $$path" >&2; \
			status=1; \
		fi; \
	done; \
	for path in $$(git ls-files -c -o --exclude-standard | grep -E '(^|/)\.env($$|\.)' || true); do \
		case "$$path" in \
			*.dist) continue;; \
		esac; \
		echo "error: environment file is not allowed: $$path" >&2; \
		status=1; \
	done; \
	exit $$status
.PHONY: lint-secrets

lint-vendor: ## Verify the vendored bundle against vendor/CHECKSUMS.
	@set -u; \
	test -n "$(SHA256)" || { echo "error: neither sha256sum nor shasum is available" >&2; exit 2; }; \
	test -f "$(AGE_BUNDLE)" || { echo "error: missing bundle $(AGE_BUNDLE); run make vendor" >&2; exit 1; }; \
	( cd "$(dir $(AGE_BUNDLE))" && $(SHA256) -c "$(CHECKSUMS)" )
.PHONY: lint-vendor

lint-licenses: ## Verify the project license is present and recognised.
	@test -f LICENSE || { echo "error: LICENSE is missing" >&2; exit 1; }
	@grep -q 'MIT' LICENSE || { echo "error: LICENSE does not name MIT" >&2; exit 1; }
	@grep -q 'Copyright (c) 2026' LICENSE || { echo "error: LICENSE has no 2026 copyright holder" >&2; exit 1; }
.PHONY: lint-licenses

check: vendor ## Run every local check.
	@$(MAKE) --no-print-directory -k test lint-file-hygiene lint-offline lint-privacy lint-secrets lint-vendor lint-licenses
.PHONY: check

dist: vendor ## Build the single-file distribution at dist/txt-vault.html.
	@node scripts/build-dist.mjs
.PHONY: dist
