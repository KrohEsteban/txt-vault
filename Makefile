# Project entrypoint: checks and the distribution build. No container toolchain.
SHELL := /bin/bash
.DEFAULT_GOAL := help

# Tracked and untracked-but-not-ignored paths: the gate must see new files before
# the commit exists, and must never scan ignored build output.
WORKTREE_PATHS := $(shell git ls-files -c -o --exclude-standard)

help: ## Show this help.
	@awk 'BEGIN {FS = ":.*## "}; /^[A-Za-z0-9_-]+:.*## / {printf "  %-20s %s\n", $$1, $$2}' $(MAKEFILE_LIST)
.PHONY: help

test: ## Run the node test suite (node >= 20 required).
	@command -v node >/dev/null 2>&1 || { echo "error: node >= 20 is required (node not found on PATH)" >&2; exit 2; }
	@major=$$(node -p 'process.versions.node.split(".")[0]'); \
	if [ "$$major" -lt 20 ]; then \
		echo "error: node >= 20 is required (found $$major)" >&2; \
		exit 2; \
	fi
	@node --test tests/*.test.js
.PHONY: test

lint-file-hygiene: ## Check EOF, LF, whitespace, file names and file modes.
	@set -u; \
	status=0; \
	scanned=0; \
	for path in $(WORKTREE_PATHS); do \
		case "$$path" in \
			vendor/age-0.3.1.min.js|tests/fixtures/*.age) continue;; \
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
	if [ -f vendor/age-0.3.1.min.js ]; then \
		if grep -nE 'WebAssembly|\.wasm|instantiateStreaming|fetch\(|XMLHttpRequest' vendor/age-0.3.1.min.js; then \
			echo "error: vendored bundle is not self-contained" >&2; \
			status=1; \
		fi; \
	fi; \
	exit $$status
.PHONY: lint-offline

lint-privacy: ## Reject console output and browser storage or markup injection sinks.
	@set -u; \
	status=0; \
	for path in $(WORKTREE_PATHS); do \
		case "$$path" in \
			index.html|src/*) \
				if grep -nE 'console\.|localStorage|sessionStorage|indexedDB|innerHTML|document\.write|<textarea' "$$path"; then \
					echo "error: privacy violation in $$path" >&2; \
					status=1; \
				fi;; \
		esac; \
	done; \
	exit $$status
.PHONY: lint-privacy

lint-secrets: ## Reject age keys, private keys, tokens, AWS keys and tracked env files.
	@set -u; \
	status=0; \
	for path in $(WORKTREE_PATHS); do \
		if [ "$$path" = "vendor/age-0.3.1.min.js" ]; then \
			continue; \
		fi; \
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
	@if command -v sha256sum >/dev/null 2>&1; then \
		sha256sum -c vendor/CHECKSUMS; \
	elif command -v shasum >/dev/null 2>&1; then \
		shasum -a 256 -c vendor/CHECKSUMS; \
	else \
		echo "error: neither sha256sum nor shasum is available" >&2; \
		exit 2; \
	fi
.PHONY: lint-vendor

lint-licenses: ## Verify the project license is present and recognised.
	@test -f LICENSE || { echo "error: LICENSE is missing" >&2; exit 1; }
	@grep -q 'MIT' LICENSE || { echo "error: LICENSE does not name MIT" >&2; exit 1; }
	@grep -q 'Copyright (c) 2026' LICENSE || { echo "error: LICENSE has no 2026 copyright holder" >&2; exit 1; }
.PHONY: lint-licenses

check: ## Run every local check.
	@$(MAKE) --no-print-directory -k test lint-file-hygiene lint-offline lint-privacy lint-secrets lint-vendor lint-licenses
.PHONY: check

dist: ## Build the single-file distribution at dist/txt-vault.html.
	@node scripts/build-dist.mjs
.PHONY: dist
