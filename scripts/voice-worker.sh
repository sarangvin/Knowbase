#!/bin/bash
# The laptop half of listening to notes (backend/src/voice/worker.ts).
#   scripts/voice-worker.sh install   keep it running, from login on
#   scripts/voice-worker.sh remove    stop it
#   scripts/voice-worker.sh           run it here, in this window
# Needs BLOB_READ_WRITE_TOKEN and DATABASE_URL in .env.vercel
# (npx vercel env pull .env.vercel), Voicebox, ffmpeg and mlx_whisper.
set -euo pipefail
cd "$(dirname "$0")/.."
label=com.rabbithole.voiceover
plist=~/Library/LaunchAgents/$label.plist
case "${1:-run}" in
run)
  cd backend
  exec node --env-file=../.env.vercel --import tsx src/voice/worker.ts
  ;;
install)
  cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$PWD/scripts/voice-worker.sh</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/rabbithole-voiceover.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/rabbithole-voiceover.log</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$UID/$label" 2>/dev/null || true
  # The old one takes a moment to stop, and until then this is refused.
  for _ in 1 2 3 4 5; do
    launchctl bootstrap "gui/$UID" "$plist" 2>/dev/null && break
    sleep 2
  done
  launchctl print "gui/$UID/$label" >/dev/null
  echo "Running. Log: ~/Library/Logs/rabbithole-voiceover.log"
  ;;
remove)
  launchctl bootout "gui/$UID/$label" 2>/dev/null || true
  rm -f "$plist"
  ;;
*) echo "usage: $0 [install|remove]" >&2; exit 1 ;;
esac
