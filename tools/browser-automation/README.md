# Browser automation tooling

This directory contains an isolated Python environment for browser automation experiments and development verification.

## Requirements

- Python 3.10+ (use a currently supported Python release)
- `venv` support

## Install

From the repository root:

```bash
bash tools/browser-automation/setup.sh
```

Or install manually:

```bash
cd tools/browser-automation
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python -m pip show browser-use
```

Activate the environment in a new shell with:

```bash
source tools/browser-automation/.venv/bin/activate
```

The virtual environment is intentionally excluded from Git. Do not commit browser profiles, cookies, credentials, or other session data.

This dependency is a development tool only; it is not part of the NOVA BUILDER production runtime or browser bundle.
