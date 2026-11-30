#!/bin/bash
# Stops the Enrus proxy-browser and removes it from login startup.
# Your files in ~/enrus-proxy are left alone — delete that folder yourself if you want.
LABEL="com.enrus.proxy-browser"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
rm -f "$PLIST"
echo "Stopped, and it won't start at login any more."
echo "To delete the files too:  rm -rf ~/enrus-proxy"
