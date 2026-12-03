PYTHON ?= python3

.PHONY: all install build check start release

all: install build

install:
	chmod +x scripts/start.sh
	@if command -v uv >/dev/null 2>&1; then uv pip install --system -r backend/requirements.txt; else $(PYTHON) -m pip install -r backend/requirements.txt; fi
	npm --prefix frontend ci

build:
	npm --prefix frontend run build

check:
	$(PYTHON) -m compileall -q backend/app
	npm --prefix frontend run build

start:
	bash scripts/start.sh

release: all
	$(PYTHON) scripts/package-release.py
