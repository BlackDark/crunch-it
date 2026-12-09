#!/usr/bin/env bash
# Saves or restores the volumes of the compose `gitlab` container as one archive per mount, so a CI
# shard starts GitLab on an instance that is already set up (about 45 s) instead of booting it for the
# first time (about 150 s). `save` needs the container stopped, `restore` needs it created but never started.
set -euo pipefail
action=$1
dir=$2
id=$(docker compose --profile gitlab ps --all --quiet gitlab)
for mount in $(docker inspect --format '{{range .Mounts}}{{.Source}}={{.Destination}} {{end}}' "$id"); do
  source=${mount%%=*}
  archive="$dir/$(tr / _ <<< "${mount#*=}").tgz"
  case $action in
    save) sudo tar --create --gzip --numeric-owner --file "$archive" --directory "$source" . ;;
    restore)
      sudo find "$source" -mindepth 1 -delete
      sudo tar --extract --gzip --numeric-owner --same-permissions --file "$archive" --directory "$source"
      ;;
    *) echo "usage: $0 save|restore DIR" >&2; exit 2 ;;
  esac
done
