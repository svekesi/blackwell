#!/usr/bin/env bash
# Einrichten: Python-Umgebung (.venv) mit PyMuPDF, Pillow, NumPy, PyYAML; prüft Chrome und Node.
#   ./setup.sh            Umgebung anlegen
#   ./setup.sh --skill    zusätzlich den Claude-Skill global verfügbar machen (~/.claude/skills/blackwell), damit „neues Buch“ in jedem Ordner geht
set -euo pipefail
cd "$(dirname "$0")"
python3 -m venv .venv
.venv/bin/pip install -q --upgrade pip
.venv/bin/pip install -q -r requirements.txt
found=""
for c in "/Applications/Google Chrome.app" "/Applications/Google Chrome Canary.app" "/Applications/Chromium.app"; do [ -d "$c" ] && { found="$c"; break; }; done
[ -z "$found" ] && command -v google-chrome >/dev/null && found="google-chrome"
[ -n "$found" ] && echo "Chrome: $found" || echo "Chrome fehlt: bitte Google Chrome installieren (druckt die PDFs und rendert das Vorschaubild)"
command -v node >/dev/null && echo "Node: $(node --version) (nur für tools/golden.mjs)" || echo "Node fehlt (nur für tools/golden.mjs nötig)"
if [ "${1:-}" = "--skill" ]; then
  mkdir -p "$HOME/.claude/skills/blackwell"
  sed "s|BLACKWELL_HOME|$(pwd)|g" .claude/skills/blackwell/SKILL.md > "$HOME/.claude/skills/blackwell/SKILL.md"
  echo "Skill: ~/.claude/skills/blackwell (zeigt auf $(pwd))"
fi
echo "fertig. Beispiel: ./blackwell bauen books/beispiel && ./blackwell zeigen books/beispiel"
