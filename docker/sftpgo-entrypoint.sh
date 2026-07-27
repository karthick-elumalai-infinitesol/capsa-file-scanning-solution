#!/bin/sh
# SFTPGo's external-command hooks only receive SFTPGO_ACTION_* env vars plus
# whatever is listed in "command.env" in sftpgo.json (see
# internal/command/command.go: GetConfig) — the hook process does NOT
# inherit the container's environment. sftpgo.json can't do env expansion
# itself, so render the template (baked into the image, or bind-mounted over
# it in docker-compose for local dev) with envsubst before starting. On ECS
# this also forwards the Fargate task-role credential endpoint so the hook
# can authenticate via the task IAM role instead of static keys.
set -eu

if [ -f /etc/sftpgo/sftpgo.json.tmpl ]; then
  envsubst '${AWS_STAGING_BUCKET} ${AWS_REGION} ${AWS_ACCESS_KEY_ID} ${AWS_SECRET_ACCESS_KEY} ${AWS_SESSION_TOKEN} ${AWS_CONTAINER_CREDENTIALS_RELATIVE_URI} ${AWS_CONTAINER_AUTHORIZATION_TOKEN}' \
    < /etc/sftpgo/sftpgo.json.tmpl > /etc/sftpgo/sftpgo.json
fi

exec sftpgo serve
