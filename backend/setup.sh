#!/bin/sh
set -eu
cd "$(dirname "$0")"

is_313() {
    .venv/bin/python -c 'import sys; sys.exit(sys.version_info[:2] != (3, 13))'
}

if [ -f .venv/pyvenv.cfg ] && ! is_313; then
    backup=$(mktemp -d .venv-backup.XXXXXXXX)
    mv .venv "$backup/"
    echo "Previous environment preserved in $backup/.venv"
fi
if [ ! -d .venv ]; then
    if command -v python3.13 >/dev/null && python3.13 -c 'import ensurepip' 2>/dev/null; then
        python3.13 -m venv .venv
    elif command -v uv >/dev/null; then
        uv venv --no-cache --seed --python 3.13 .venv
    else
        echo "Install Python 3.13 with venv support or install uv." >&2
        exit 1
    fi
fi
is_313
.venv/bin/python -m pip install -r requirements.txt
