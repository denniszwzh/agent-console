#!/usr/bin/env bash
# Agent Console client setup for Ubuntu (Chrome and Chromium).
#
# Checks that cert.pem next to this script has the expected SHA-256 fingerprint, then adds it to the
# current user's NSS certificate database(s) used by Chrome and Chromium. No sudo is used.
# Not verified on a physical Ubuntu desktop. Firefox is not handled.
#
#   bash setup-client.sh               add the certificate
#   bash setup-client.sh --remove      remove it again
#   bash setup-client.sh --check-only  only check the fingerprint
#
# Exit code: 0 on success, 1 on failure. The script never asks for input.
set -euo pipefail

EXPECTED='__AC_FINGERPRINT__'
LABEL='__AC_LABEL__'
URLS='__AC_URLS__'
NICK="agent-console-$LABEL"

remove=0
check_only=0
for arg in "$@"; do
  case "$arg" in
    --remove) remove=1 ;;
    --check-only) check_only=1 ;;
    *) echo "Unknown option: $arg (use --remove or --check-only)"; exit 1 ;;
  esac
done

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cert="$dir/cert.pem"
if [ ! -f "$cert" ]; then
  echo "cert.pem was not found next to this script ($cert)."
  exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl is needed to check the certificate. Install it with:"
  echo "  sudo apt install openssl"
  exit 1
fi

# Split at "=": OpenSSL 1.1 prints "SHA256 Fingerprint=", OpenSSL 3 "sha256 Fingerprint=".
if ! actual="$(openssl x509 -in "$cert" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr 'a-f' 'A-F')"; then
  echo "cert.pem cannot be read."
  exit 1
fi
wanted="$(printf '%s' "$EXPECTED" | tr -d ': ' | tr 'a-f' 'A-F')"
if [ "$actual" != "$wanted" ]; then
  echo "The certificate in cert.pem does not match this kit. Do not use it."
  echo "  expected SHA-256: $wanted"
  echo "  cert.pem SHA-256: $actual"
  echo "Make a new kit on the Agent Console computer with \"agent-console client-kit\" and copy it again."
  exit 1
fi
if [ "$check_only" = 1 ]; then
  echo "Fingerprint OK"
  exit 0
fi

if ! command -v certutil >/dev/null 2>&1; then
  echo "certutil is needed. Install it with:"
  echo "  sudo apt install libnss3-tools"
  echo "then run this script again."
  exit 1
fi

# Chrome / Chromium read the user's NSS database; the Chromium snap keeps its own copy.
dbs=("$HOME/.pki/nssdb")
if [ -d "$HOME/snap/chromium" ]; then
  dbs+=("$HOME/snap/chromium/current/.pki/nssdb")
fi

has_nick() {
  certutil -L -d "sql:$1" -n "$NICK" >/dev/null 2>&1
}

# Deletes every certificate stored under our nickname; certutil -D removes one per call.
remove_nick() {
  while has_nick "$1"; do
    if ! certutil -D -d "sql:$1" -n "$NICK"; then
      echo "Could not remove $NICK from $1."
      return 1
    fi
  done
}

status=0
for db in "${dbs[@]}"; do
  if [ "$remove" = 1 ]; then
    if [ -f "$db/cert9.db" ] && has_nick "$db"; then
      if remove_nick "$db"; then echo "Removed $NICK from $db."; else status=1; fi
    else
      echo "$NICK is not in $db; nothing to remove."
    fi
    continue
  fi
  if [ ! -f "$db/cert9.db" ]; then
    if ! { mkdir -p "$db" && certutil -N -d "sql:$db" --empty-password; }; then
      echo "Could not create the certificate database $db."
      status=1
      continue
    fi
  fi
  if ! remove_nick "$db"; then
    status=1
    continue
  fi
  # "P,," marks the certificate as a trusted peer for TLS servers.
  if certutil -A -d "sql:$db" -n "$NICK" -t "P,," -i "$cert" && has_nick "$db"; then
    echo "Trusted $NICK in $db."
  else
    echo "Could not add the certificate to $db."
    status=1
  fi
done

if [ "$status" != 0 ]; then
  exit 1
fi
if [ "$remove" = 1 ]; then
  exit 0
fi

echo
echo "Quit Chrome / Chromium completely (check that no window or background process is left), then open:"
read -r -a url_list <<< "$URLS"
for u in "${url_list[@]}"; do
  echo "  $u"
done
exit 0
