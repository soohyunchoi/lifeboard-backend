.DEFAULT_GOAL := help
.PHONY: help install test lint fmt dev dev-live seed run mockups synth diff deploy bootstrap-ci clean

PYTHON   ?= .venv/bin/python
CDK      := npx --no-install cdk
RENDERER := renderer
FN       ?= render
SPEED    ?= 1

# synth does not deploy anything, so a placeholder device key is fine there.
SYNTH_DEVICE_KEY := $(or $(LIFEBOARD_DEVICE_KEY),synth-only-placeholder-key)

help: ## Show available targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  %-13s %s\n", $$1, $$2}'

install: ## Create .venv and install Python, CDK CLI, and renderer dependencies
	test -d .venv || python3 -m venv .venv
	$(PYTHON) -m pip install -e ".[dev]"
	npm ci
	npm ci --prefix $(RENDERER)

test: ## Run Python and renderer tests, and typecheck the renderer
	$(PYTHON) -m pytest
	npm --prefix $(RENDERER) run --silent build
	npm --prefix $(RENDERER) test

lint: ## Lint and check formatting
	$(PYTHON) -m ruff check .
	$(PYTHON) -m ruff format --check .

fmt: ## Auto-fix lint issues and format
	$(PYTHON) -m ruff check --fix .
	$(PYTHON) -m ruff format .

dev: ## Dev loop on fixture data, offline; frames at http://localhost:8787 (SPEED=10 to speed up)
	$(PYTHON) -m devtools serve --fixtures --speed $(SPEED)

dev-live: ## Dev loop calling real data sources
	$(PYTHON) -m devtools serve --speed $(SPEED)

seed: ## Write fixture payloads into the local store
	$(PYTHON) -m devtools seed

run: ## Invoke one function once, e.g. make run FN=subway
	$(PYTHON) -m devtools run $(FN)

mockups: ## Render design mockups to renderer/out/mockups (ARGS="--themes main --battery 50")
	npm --prefix $(RENDERER) run --silent mockups -- $(ARGS)

synth: ## Synthesize CloudFormation, including Lambda bundling
	LIFEBOARD_DEVICE_KEY=$(SYNTH_DEVICE_KEY) $(CDK) synth --quiet

diff: _require-device-key ## Diff against the deployed stack
	$(CDK) diff Lifeboard

deploy: _require-device-key ## Deploy from this machine (CI normally does this)
	$(CDK) deploy Lifeboard

bootstrap-ci: ## One-time: CDK bootstrap + GitHub OIDC deploy role (admin credentials)
	$(CDK) bootstrap
	$(CDK) --app "$(PYTHON) ci_app.py" deploy LifeboardCi

clean: ## Remove local frames and build output
	rm -rf .local cdk.out

_require-device-key:
	@test -n "$(LIFEBOARD_DEVICE_KEY)" || (echo "LIFEBOARD_DEVICE_KEY must be set" >&2; exit 1)
