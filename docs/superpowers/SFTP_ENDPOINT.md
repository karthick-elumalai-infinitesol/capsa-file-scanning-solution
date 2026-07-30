# SFTP Endpoint

CAPSA accepts partner file uploads over SFTP via SFTPGo, running as an ECS
Fargate service (`capsa-prod-sftpgo-service`) in the `capsa-prod-clamav-cluster`
cluster.

## Connection details

| Setting | Value |
|---|---|
| Protocol | SFTP (SSH) |
| Port | `2022` |
| Public host | task's public IP (see [Finding the current endpoint](#finding-the-current-endpoint)) |
| Internal DNS | `sftpgo.capsa.internal` (Cloud Map, VPC-internal only — not reachable from outside the VPC) |
| Admin REST API | port `8080`, internal only — restricted by security group to the Lambda/dashboard security group, not exposed to the internet |

The SFTPGo task runs in a public subnet with `assign_public_ip = true` and no
load balancer or Elastic IP in front of it, so **the public IP changes any
time the ECS task restarts or redeploys** (new task, new deployment, etc.).
Always re-check the current IP before connecting — see below.

### Finding the current endpoint

```bash
# 1. Get the running task ARN
aws ecs list-tasks --cluster capsa-prod-clamav-cluster \
  --service-name capsa-prod-sftpgo-service --query "taskArns[0]" --output text

# 2. Get its ENI id
aws ecs describe-tasks --cluster capsa-prod-clamav-cluster --tasks <task-arn> \
  --query "tasks[0].attachments[0].details[?name=='networkInterfaceId'].value" --output text

# 3. Get the public IP from the ENI
aws ec2 describe-network-interfaces --network-interface-ids <eni-id> \
  --query "NetworkInterfaces[0].Association.PublicIp" --output text
```

> Windows/Git Bash note: the AWS CLI arguments above that start with `/`
> (e.g. log group names elsewhere in this doc) get mangled by MSYS path
> conversion in Git Bash. Prefix commands with `export MSYS_NO_PATHCONV=1`
> if you hit `InvalidParameterException` on a path-looking argument.

## Creating an SFTP user ("partner")

SFTPGo distinguishes **admin** accounts (management/REST API only, not valid
for SFTP login) from **user** accounts (SFTP/FTP/WebDAV login). The admin
account created at deploy time (`SFTPGO_DEFAULT_ADMIN_USERNAME=admin`,
password in Secrets Manager at `capsa/sftpgo-admin-password`) **cannot** be
used to SFTP in — you must create a regular user first.

SFTPGo's admin REST API (port 8080) is not reachable from outside the VPC,
and there is no dashboard proxy for it — the dashboard is now a static React
SPA served from S3 (`dashboard_frontend_url` Terraform output) with no
backend. Creating an account means calling the SFTPGo admin API directly
from inside the VPC (bastion host, VPN, or temporarily allowing your IP on
`sg-05cea4aae05842497` port 8080, reverting afterward):

```bash
# Get an admin token (password from Secrets Manager: capsa/sftpgo-admin-password)
TOKEN=$(curl -s -u "admin:<admin_password>" \
  http://<sftpgo_host>:8080/api/v2/token | python3 -c "import sys,json;print(json.load(sys.stdin)['access_token'])")

# Create the user
curl -X POST "http://<sftpgo_host>:8080/api/v2/users" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"username":"<partner_username>","password":"<partner_password>","status":1,"home_dir":"/srv/sftpgo/data/<company>/<partner_username>","permissions":{"/":["*"]}}'
```

On success this returns the created user object (HTTP 201).

The user is created with:
- `home_dir`: `/srv/sftpgo/data/<company>/<username>` — the `<company>`
  segment is required and determines the folder every upload from this
  account lands under in S3 (staging, then clean/quarantine after
  scanning — see "Uploading a file" below). The dashboard's
  `POST /api/sftp/users` proxy takes `company` as a required field and
  builds this path for you.
- `permissions`: full access under its home directory

List existing users: `GET http://<sftpgo_host>:8080/api/v2/users` (with the
same `Authorization: Bearer $TOKEN` header). Full walkthrough, including
password resets for existing accounts, is in
[`SFTP_ACCOUNT_SETUP.md`](./SFTP_ACCOUNT_SETUP.md).

## Uploading a file

Standard SFTP clients work (`sftp`, WinSCP, FileZilla, etc.), connecting to
`<public_ip>:2022` with the username/password created above. Example with the
OpenSSH `sftp` CLI:

```bash
sftp -oPort=2022 <tamil2005>@<18.188.94.222>
sftp> put local_file.txt
sftp> bye
```

Or non-interactively with `curl` (supports `sftp://` via libssh2, useful when
`sshpass`/`expect` aren't available, e.g. in Git Bash on Windows):

```bash
curl --insecure --user "<partner_username>:<partner_password>" \
  -T local_file.txt "sftp://<public_ip>:2022/local_file.txt"
```

`--insecure` skips host-key verification, which is acceptable for one-off
testing but should not be relied on for production integrations — pin the
host key instead.

## What happens after upload

1. SFTPGo writes the file to local task storage, then its `upload` action
   hook (`docker/hooks/s3_upload_hook.py`) pushes it to the **staging** S3
   bucket (`capsa-staging-<account_id>`) using the task's IAM role. The S3
   key is `<company>/<username>/<path-partner-uploaded-to>` — derived from
   the user's `home_dir` (`/srv/sftpgo/data/<company>/<username>`), not just
   the path they typed — so every partner's files are grouped under a
   folder named for their company, consistently across staging, clean, and
   quarantine (the routing step below copies the key unchanged).
2. The `capsa-prod-file-scan-trigger` Lambda fires off the S3 `ObjectCreated`
   event and enqueues a ClamAV scan.
3. The ECS queue-worker service scans the file; the routing engine moves it
   to the **clean** (`capsa-clean-<account_id>`) or **quarantine**
   (`capsa-quarantine-<account_id>`) bucket based on the scan verdict.

## Verifying an upload end-to-end

```bash
# Staging bucket (transient — file usually leaves quickly once scanned)
aws s3 ls s3://capsa-staging-<account_id>/ --recursive

# Final destination
aws s3 ls s3://capsa-clean-<account_id>/ --recursive
aws s3 ls s3://capsa-quarantine-<account_id>/ --recursive

# SFTPGo login/upload/hook activity
export MSYS_NO_PATHCONV=1   # Git Bash on Windows only
aws logs describe-log-streams --log-group-name "/ecs/capsa-prod-sftpgo" \
  --order-by LastEventTime --descending --max-items 1 \
  --query "logStreams[0].logStreamName" --output text

aws logs get-log-events --log-group-name "/ecs/capsa-prod-sftpgo" \
  --log-stream-name "<stream_name>" --limit 200 \
  --query "events[*].message" --output text

# Scan-trigger Lambda activity
aws logs describe-log-streams --log-group-name "/aws/lambda/capsa-prod-file-scan-trigger" \
  --order-by LastEventTime --descending --max-items 1 \
  --query "logStreams[0].logStreamName" --output text
```

In the SFTPGo logs, a successful run shows, in order: a `login` event for
the username, an `atomic upload completed` debug message, an `Upload` info
event with `size_bytes`, and an `executed command
"/usr/local/bin/s3_upload_hook.py" ... error: <nil>` line. `error: <nil>`
confirms the S3 upload hook exited cleanly.

## Security group notes

- Port `2022` (SFTP): open to `0.0.0.0/0` — intentional, this is the public
  partner-facing upload endpoint.
- Port `8080` (REST API): restricted to the Lambda security group only
  (`SFTPGo REST API from Lambda SG`) — do not open this to the internet;
  access it via bastion/VPN, or by temporarily allowing your IP on
  `sg-05cea4aae05842497` and reverting afterward (see above).
