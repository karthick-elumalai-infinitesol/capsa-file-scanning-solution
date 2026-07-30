#!/usr/bin/env python3
"""SFTPGo fs_actions hook: push a completed SFTP upload to S3 via boto3.

SFTPGo invokes this script as its "common.actions" hook after a file
operation and passes event data as SFTPGO_ACTION_* environment variables
(see internal/common/actions.go: notificationAsEnvVars). It is only wired
up for the "upload" action (see docker/sftpgo.json).
"""
import logging
import os
import sys
from logging.handlers import RotatingFileHandler

import boto3
from botocore.exceptions import BotoCoreError, ClientError

# SFTPGo discards the hook's stdout/stderr (see internal/common/actions.go:
# handleCommand), so log to a file on the persisted volume instead of relying
# on `docker logs`.
LOG_PATH = os.environ.get("S3_UPLOAD_HOOK_LOG", "/srv/sftpgo/logs/s3_upload_hook.log")

# Users are provisioned with home_dir = f"{SFTPGO_DATA_ROOT}/<company>/<username>"
# (see dashboard_ui/app.py create_sftp_user). SFTPGO_ACTION_VIRTUAL_PATH is
# relative to the user's own home_dir, so it can't carry the company segment
# on its own — the local on-disk path can, since it's home_dir + virtual_path.
SFTPGO_DATA_ROOT = os.environ.get("SFTPGO_DATA_ROOT", "/srv/sftpgo/data")
os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)

logger = logging.getLogger("s3_upload_hook")
logger.setLevel(os.environ.get("LOG_LEVEL", "INFO"))
_handler = RotatingFileHandler(LOG_PATH, maxBytes=5 * 1024 * 1024, backupCount=3)
_handler.setFormatter(logging.Formatter("%(asctime)s s3_upload_hook %(levelname)s %(message)s"))
logger.addHandler(_handler)


def main() -> int:
    action = os.environ.get("SFTPGO_ACTION", "")
    if action != "upload":
        return 0

    status = os.environ.get("SFTPGO_ACTION_STATUS", "0")
    virtual_path = os.environ.get("SFTPGO_ACTION_VIRTUAL_PATH", "")
    if status != "1":
        logger.warning("skipping failed upload status=%s path=%s", status, virtual_path)
        return 0

    local_path = os.environ.get("SFTPGO_ACTION_PATH", "")
    username = os.environ.get("SFTPGO_ACTION_USERNAME", "")
    bucket = os.environ.get("AWS_STAGING_BUCKET", "")

    if not local_path or not os.path.isfile(local_path):
        logger.error("local file not found: %s", local_path)
        return 1
    if not bucket:
        logger.error("AWS_STAGING_BUCKET is not set, cannot upload %s", virtual_path)
        return 1

    # Derive the key from the local path (home_dir + virtual_path) rather than
    # virtual_path alone, so the S3 key is prefixed with <company>/<username>
    # (the home_dir the user was provisioned with), not just their upload path.
    key = os.path.relpath(local_path, SFTPGO_DATA_ROOT).replace(os.sep, "/")

    s3 = boto3.client(
        "s3",
        region_name=os.environ.get("AWS_REGION"),
        aws_access_key_id=os.environ.get("AWS_ACCESS_KEY_ID") or None,
        aws_secret_access_key=os.environ.get("AWS_SECRET_ACCESS_KEY") or None,
        aws_session_token=os.environ.get("AWS_SESSION_TOKEN") or None,
    )

    try:
        s3.upload_file(local_path, bucket, key)
    except (ClientError, BotoCoreError):
        logger.exception("failed to upload %s to s3://%s/%s (user=%s)", local_path, bucket, key, username)
        return 1

    logger.info("uploaded %s to s3://%s/%s (user=%s)", local_path, bucket, key, username)
    return 0


if __name__ == "__main__":
    sys.exit(main())
