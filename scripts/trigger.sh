#!/bin/sh
# Asks GitHub to run the Publish workflow now. A launchd job on Joe's Mac runs
# this every 15 minutes, because GitHub's own schedule starts late or not at
# all on new repos. Running Publish more often is harmless: it only posts
# what is due.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
echo "$(date '+%Y-%m-%d %H:%M:%S') $(gh workflow run publish.yml -R torin4/social-queue 2>&1 | tail -1)"
