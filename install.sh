#!/usr/bin/env bash
# solo-crew installer
# Installs role agents + slash commands into Claude Code, and creates the
# private company brain (never overwriting files that already exist).
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRAIN="${SOLO_CREW_HOME:-$HOME/.solo-crew}"
TARGET="$HOME/.claude"
ROLES=""
DRY_RUN=0
UNINSTALL=0

usage() {
  cat <<EOF
Usage: ./install.sh [options]

  --brain PATH      Where the company brain lives (default: ~/.solo-crew)
  --project DIR     Install agents/commands into DIR/.claude (one repo only)
                    instead of ~/.claude (all repos)
  --roles "a b c"   Only install these roles (chief-of-staff is always included)
  --dry-run         Show what would happen
  --uninstall       Remove solo-crew agents/commands (keeps your brain)
  -h, --help        Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --brain)    BRAIN="$2"; shift 2 ;;
    --project)  TARGET="$(cd "$2" && pwd)/.claude"; shift 2 ;;
    --roles)    ROLES="$2"; shift 2 ;;
    --dry-run)  DRY_RUN=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help)  usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

# Expand ~ and make absolute
BRAIN="${BRAIN/#\~/$HOME}"
mkdir -p "$BRAIN" 2>/dev/null || true
BRAIN="$(cd "$BRAIN" && pwd)"

ALL_ROLES=$(cd "$REPO_DIR/agents" && ls *.md | grep -v '^_' | sed 's/\.md$//')
if [[ -z "$ROLES" ]]; then
  ROLES="$ALL_ROLES"
else
  ROLES="chief-of-staff $ROLES"
fi

run() { if [[ $DRY_RUN -eq 1 ]]; then echo "[dry-run] $*"; else "$@"; fi; }

# --- uninstall -------------------------------------------------------------
if [[ $UNINSTALL -eq 1 ]]; then
  for r in $ALL_ROLES; do
    f="$TARGET/agents/$r.md"
    if [[ -f "$f" ]] && grep -q "solo-crew" "$f"; then run rm "$f"; echo "removed $f"; fi
  done
  for c in "$REPO_DIR"/commands/*.md; do
    f="$TARGET/commands/$(basename "$c")"
    [[ -f "$f" ]] && { run rm "$f"; echo "removed $f"; }
  done
  echo "Done. Your brain at $BRAIN was kept."
  exit 0
fi

# Escape a string for use as a sed replacement
sed_escape() { printf '%s' "$1" | sed -e 's/[&|\\]/\\&/g'; }
BRAIN_ESC="$(sed_escape "$BRAIN")"

render() {  # render <template> <role>
  local tmpl="$1" role="$2"
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" == "{{PROTOCOL}}" ]]; then
      cat "$REPO_DIR/agents/_protocol.md"
    else
      printf '%s\n' "$line"
    fi
  done < "$tmpl" \
  | sed -e "s|{{CREW_HOME}}|$BRAIN_ESC|g" -e "s|{{ROLE}}|$role|g"
  printf '\n<!-- installed by solo-crew -->\n'
}

echo "solo-crew"
echo "  agents/commands → $TARGET"
echo "  company brain   → $BRAIN"
echo

# --- agents ----------------------------------------------------------------
run mkdir -p "$TARGET/agents" "$TARGET/commands"
for r in $ROLES; do
  src="$REPO_DIR/agents/$r.md"
  [[ -f "$src" ]] || { echo "  ! unknown role: $r (skipped)"; continue; }
  if [[ $DRY_RUN -eq 1 ]]; then echo "[dry-run] agent $r"; else render "$src" "$r" > "$TARGET/agents/$r.md"; fi
  echo "  ✓ agent   $r"
done

# --- commands --------------------------------------------------------------
for c in "$REPO_DIR"/commands/*.md; do
  name="$(basename "$c")"
  if [[ $DRY_RUN -eq 1 ]]; then echo "[dry-run] command $name"; else
    sed -e "s|{{CREW_HOME}}|$BRAIN_ESC|g" "$c" > "$TARGET/commands/$name"
  fi
  echo "  ✓ command /${name%.md}"
done

# --- brain (never overwrite) ------------------------------------------------
created=0
while IFS= read -r -d '' f; do
  rel="${f#"$REPO_DIR/templates/company/"}"
  role="$(basename "$rel" .md)"
  # only seed role/inbox files for installed roles
  if [[ "$rel" == roles/* || "$rel" == inbox/* ]] && ! grep -qw -- "$role" <<<"$ROLES"; then continue; fi
  dest="$BRAIN/$rel"
  if [[ ! -e "$dest" ]]; then
    run mkdir -p "$(dirname "$dest")"
    run cp "$f" "$dest"
    created=$((created+1))
  fi
done < <(find "$REPO_DIR/templates/company" -type f -print0)
echo "  ✓ brain   $created new file(s), existing files untouched"

echo
echo "Next: open Claude Code and run /crew-onboard"
echo "Tip:  'cd $BRAIN && git init' to version your company brain (keep it private)."
