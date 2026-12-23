#!/bin/bash
# .githooks/private-names.sh — private-name check for the clowder-ai-plugins
# git guards (pre-commit, pre-push).
#
# This repository is public. Real names of people, their account names and
# home-directory paths must not reach it, whether in file content, file paths
# or commit messages. The names cannot be listed in a public repository, so
# each clone points at a list kept outside it:
#
#   git config clowder.guard.privateNamesFile <file outside the repository>
#
# One entry per line, matched as a case-insensitive substring; blank lines and
# lines starting with # are ignored. Use distinctive strings: a short entry
# matches inside other words. Findings show only the location and the list
# line, never the entry itself, so the output is safe to paste anywhere.
#
# Without a configured, readable, non-empty list the hooks still run and say
# "NOT CHECKED" — never a pass.
#
# Sourced by the hooks; it only defines names. Written for bash 3.2 (the
# macOS /bin/bash) as well as current bash.

# Reads, from stdin, either `git diff -U0` output (mode "diff") or
# `git log -p -U0 --format='commit %H%n%w(0,4,4)%B'` output (mode "log"), and
# reports every added line, new file path and commit message line that
# contains a list entry. Exit status: 0 clean, 1 found, 3 no usable entries.
# Runs under LC_ALL=C: entries and text are compared as bytes, ASCII letters
# case-folded, which also matches UTF-8 entries exactly.
_PRIVATE_NAMES_AWK='
function entries(text,   t, i, ids) {
  t = tolower(text); ids = ""
  for (i = 1; i <= n; i++) if (index(t, pat[i])) ids = ids (ids == "" ? "" : ", ") src[i]
  return ids
}
function mask(text,   t, i, k, p, l, stars) {
  t = tolower(text)
  for (i = 1; i <= n; i++) {
    l = length(pat[i]); stars = ""
    for (k = 0; k < l; k++) stars = stars "*"
    while ((p = index(t, pat[i])) > 0) {
      text = substr(text, 1, p - 1) stars substr(text, p + l)
      t = substr(t, 1, p - 1) stars substr(t, p + l)
    }
  }
  return text
}
function report(where, ids) {
  hits++
  if (hits == 1) printf "%s: refusing: private names from the list (shown: where, and which list line):\n", hook > "/dev/stderr"
  if (hits <= 40) printf "  %s: list line %s\n", where, ids > "/dev/stderr"
}
function end_header(   s, l, lp, ids) {
  if (!inheader) return
  inheader = 0
  if (newpath == "") {
    # "diff --git a/<p> b/<p>" for a file that keeps its path.
    s = substr(hdr, 12); l = length(s)
    if ((l - 5) % 2 == 0) {
      lp = (l - 5) / 2
      if (substr(s, 1, 2) == "a/" && substr(s, lp + 3, 3) == " b/" && substr(s, 3, lp) == substr(s, lp + 6, lp)) newpath = substr(s, 3, lp)
    }
    if (newpath == "") newpath = s
  }
  path = mask(newpath)
  if (!deleted && (ids = entries(newpath)) != "") report(prefix "file path " path, ids)
}
BEGIN {
  hook = ENVIRON["PRIVATE_NAMES_HOOK"]; mode = ENVIRON["PRIVATE_NAMES_MODE"]
  list = ENVIRON["PRIVATE_NAMES_LIST"]
  while ((r = (getline line < list)) > 0) {
    lineno++
    sub(/^[ \t\r]+/, "", line); sub(/[ \t\r]+$/, "", line)
    if (line == "" || substr(line, 1, 1) == "#") continue
    n++; pat[n] = tolower(line); src[n] = lineno
  }
  close(list)
  if (r < 0 || n == 0) { unusable = 1; exit 3 }
}
mode == "log" && /^commit [0-9a-f]+$/ {
  end_header(); prefix = "commit " substr($0, 8, 12) " "; inmsg = 1; msgline = 0; next
}
inmsg && /^diff --git / { inmsg = 0 }
inmsg {
  msgline++; line = $0; sub(/^    /, "", line)
  if ((ids = entries(line)) != "") report(prefix "message line " msgline, ids)
  next
}
/^diff --git / { end_header(); inheader = 1; hdr = $0; newpath = ""; deleted = 0; next }
inheader && /^@@ / { end_header() }
inheader {
  if ($0 ~ /^deleted file mode /) deleted = 1
  else if ($0 ~ /^rename to /) newpath = substr($0, 11)
  else if ($0 ~ /^copy to /) newpath = substr($0, 9)
  else if ($0 ~ /^\+\+\+ b\//) newpath = substr($0, 7)
  next
}
/^@@ / { if (match($0, / \+[0-9]+/)) newline = substr($0, RSTART + 2, RLENGTH - 2) + 0; next }
/^\+/ {
  if ((ids = entries(substr($0, 2))) != "") report(prefix path ":" newline, ids)
  newline++; next
}
/^ / { newline++ }
END {
  if (unusable) exit 3
  end_header()
  if (hits > 40) printf "  ... and %d more\n", hits - 40 > "/dev/stderr"
  exit (hits > 0 ? 1 : 0)
}
'

# private_names_check HOOK staged
# private_names_check HOOK commits <git log revisions...>
#   Checks what the staged changes add, or what the given commits add
#   (messages, new paths, added lines). Returns 1 when listed names are found
#   or the changes cannot be read; otherwise returns 0, saying "clean" or
#   "NOT CHECKED".
private_names_check() {
  local hook="$1" what="$2" raw list codes
  shift 2
  raw=$(git config --get clowder.guard.privateNamesFile 2>/dev/null || true)
  list=$(git config --type=path --get clowder.guard.privateNamesFile 2>/dev/null || true)
  if [ -z "$list" ]; then
    echo "${hook}: private-name check NOT CHECKED: this clone has no list (git config clowder.guard.privateNamesFile <file outside the repository>)." >&2
    return 0
  fi
  if [ ! -f "$list" ] || [ ! -r "$list" ]; then
    echo "${hook}: private-name check NOT CHECKED: cannot read the configured list '${raw}'." >&2
    return 0
  fi
  # The flags fix the output shape whatever the user's diff/log settings are.
  if [ "$what" = staged ]; then
    git -c core.quotePath=false diff --cached -U0 --no-color --no-ext-diff --no-textconv \
      --src-prefix=a/ --dst-prefix=b/ \
      | PRIVATE_NAMES_HOOK="$hook" PRIVATE_NAMES_MODE=diff PRIVATE_NAMES_LIST="$list" LC_ALL=C awk "$_PRIVATE_NAMES_AWK"
    codes="${PIPESTATUS[0]} ${PIPESTATUS[1]}"
  else
    git -c core.quotePath=false log -p -U0 --no-color --no-ext-diff --no-textconv --no-show-signature \
      --src-prefix=a/ --dst-prefix=b/ --format='commit %H%n%w(0,4,4)%B' "$@" \
      | PRIVATE_NAMES_HOOK="$hook" PRIVATE_NAMES_MODE=log PRIVATE_NAMES_LIST="$list" LC_ALL=C awk "$_PRIVATE_NAMES_AWK"
    codes="${PIPESTATUS[0]} ${PIPESTATUS[1]}"
  fi
  case "$codes" in
    *" 3")
      echo "${hook}: private-name check NOT CHECKED: the configured list '${raw}' has no entries." >&2
      return 0
      ;;
    *" 1")
      echo "  This repository is public: write a role or a placeholder instead (\"the owner\", a made-up name, ~ for a home directory)." >&2
      return 1
      ;;
    "0 0")
      echo "${hook}: private-name check clean." >&2
      return 0
      ;;
    *)
      echo "${hook}: private-name check could not read the changes (exit codes: ${codes}); refusing." >&2
      return 1
      ;;
  esac
}
