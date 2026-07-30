curl -X POST "https://t4tfepmta0.execute-api.us-east-2.amazonaws.com/api/sftp/users"   -H "Content-Type: application/json"   -d '{"username":"<username>","password":"","company":"Infinitesol"}'

sftp -P 2022 <Username>@16.59.125.18

put <file path>

# SFTP Account Setup & Upload Guide

Step-by-step guide for provisioning a partner SFTP account, connecting to
the endpoint, uploading files, and managing passwords. For endpoint
reference details (host discovery, security groups, pipeline internals),
see [`SFTP_ENDPOINT.md`](./SFTP_ENDPOINT.md).

## Who this is for

Whoever is onboarding a new partner/uploader to CAPSA — creating their SFTP
login and handing them connection instructions.

## Prerequisites

- **Network access to the SFTPGo admin API (port 8080).** The dashboard is
  now a static React SPA served from S3 (see `dashboard_frontend_url` in
  Terraform output) with no backend — there is no proxy endpoint that can
  reach SFTPGo on your behalf anymore. Port 8080 is VPC-internal only, so
  you need one of:
  - A bastion host or VPN into the VPC, or
  - Temporary access via the SFTPGo task's security group,
    `sg-05cea4aae05842497` (allow your IP on port 8080, then **revert the
    change afterward**).
- The SFTPGo host/IP to hit on port 8080 — see [`SFTP_ENDPOINT.md`](./SFTP_ENDPOINT.md#finding-the-current-endpoint)
  for how to look up the current task's IP (or use the internal Cloud Map
  DNS name `sftpgo.capsa.internal` if calling from inside the VPC).
- The SFTPGo admin password, from Secrets Manager at
  `capsa/sftpgo-admin-password` (ARN in the `sftpgo_admin_secret_arn`
  Terraform output).
- `curl` (or any HTTP client) to call the SFTPGo admin REST API directly.

## Step 1 — Create the account (and set its initial password)

SFTPGo has two kinds of accounts: **admin** (management API only, can't log
in over SFTP) and **user** (SFTP/FTP/WebDAV login). Partners always get a
**user** account. The password is set as part of account creation — there
is no separate "set password" step for a brand-new account.

There is no dashboard proxy anymore, so account creation calls SFTPGo's
admin REST API directly. This requires the VPC access described in
Prerequisites above:

```bash
# Get an admin token
TOKEN=$(curl -s -u "admin:<admin_password_from_secrets_manager>" \
  http://<sftpgo_host>:8080/api/v2/token | python3 -c "import sys,json;print(json.load(sys.stdin)['access_token'])")

# Create the user (username "acme-uploader" under company "AcmeCorp")
curl -X POST "http://<sftpgo_host>:8080/api/v2/users" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"username":"acme-uploader","password":"<choose-a-strong-password>","status":1,"home_dir":"/srv/sftpgo/data/AcmeCorp/acme-uploader","permissions":{"/":["*"]}}'
```

Successful response is the created user object (HTTP 201), including the
username you posted.

Notes:
- `username`/`password` are both required. `status: 1` means the account is
  enabled. `home_dir` must be `/srv/sftpgo/data/<company>/<username>` — the
  `<company>` segment is what groups this partner's uploads into a
  company-named folder in S3 (staging/clean/quarantine all mirror it, since
  the upload hook derives the S3 key from this path — see
  [`SFTP_ENDPOINT.md`](./SFTP_ENDPOINT.md)). `permissions: {"/": ["*"]}`
  grants full read/write under that directory — this keeps partners scoped
  to their own directory and unable to see or access other partners' data.
  (The dashboard's `POST /api/sftp/users` proxy, shown above, builds this
  same `home_dir` pattern automatically from a required `company` field —
  use it instead of calling SFTPGo directly when possible.)
- SFTPGo does not enforce a password-complexity policy by default — pick a
  strong, unique password per partner yourself (12+ characters, generated
  randomly, not reused across partners).
- Usernames must be unique. Re-running the create call with an existing
  username returns an error from SFTPGo (HTTP 4xx with an error body).
- The admin password lives in Secrets Manager at
  `capsa/sftpgo-admin-password` (ARN in the `sftpgo_admin_secret_arn`
  Terraform output).

### Confirm the account exists

Using the same `$TOKEN` from above:

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  http://<sftpgo_host>:8080/api/v2/users | python3 -m json.tool
```
Look for your username in the returned list.

## Step 2 — Changing an existing account's password

Resetting a partner's password also requires calling SFTPGo's admin REST
API directly — the same VPC access described in Prerequisites. Practical
options, in order of preference:

1. **Delete and recreate the account** using the same username after
   removing the old one — calling `DELETE /api/v2/users/{username}` then
   the create call from Step 1.
2. **Update the existing user in place** from inside the VPC. If you have a
   way in (bastion host, VPN, or by temporarily allowing your IP on
   `sg-05cea4aae05842497` port 8080 — remember to revert the security-group
   change afterward), the flow is:
   ```bash
   # Get an admin token
   TOKEN=$(curl -s -u "admin:<admin_password_from_secrets_manager>" \
     http://<sftpgo_host>:8080/api/v2/token | python3 -c "import sys,json;print(json.load(sys.stdin)['access_token'])")

   # Update the user's password — home_dir MUST match the company/username
   # the account was originally created with (check the existing user via
   # GET /api/v2/users first if unsure), or the partner's folder in S3 will
   # silently change on their next upload.
   curl -X PUT "http://<sftpgo_host>:8080/api/v2/users/<username>" \
     -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"username":"<username>","password":"<new-password>","status":1,"home_dir":"/srv/sftpgo/data/<company>/<username>","permissions":{"/":["*"]}}'
   ```
   The admin password lives in Secrets Manager at
   `capsa/sftpgo-admin-password` (ARN in the `sftpgo_admin_secret_arn`
   Terraform output).

## Step 3 — Set up the SFTP client

Find the current public endpoint (the IP is **not static** — it can change
if the ECS task restarts, since there's no load balancer or Elastic IP in
front of SFTPGo):

```bash
export MSYS_NO_PATHCONV=1   # Git Bash on Windows only, avoids path-mangling on AWS CLI args
TASK=$(aws ecs list-tasks --cluster capsa-prod-clamav-cluster \
  --service-name capsa-prod-sftpgo-service --query "taskArns[0]" --output text)
ENI=$(aws ecs describe-tasks --cluster capsa-prod-clamav-cluster --tasks "$TASK" \
  --query "tasks[0].attachments[0].details[?name=='networkInterfaceId'].value" --output text)
aws ec2 describe-network-interfaces --network-interface-ids "$ENI" \
  --query "NetworkInterfaces[0].Association.PublicIp" --output text
```

Connection settings for any SFTP client:

| Field | Value |
|---|---|
| Host | the public IP from above |
| Port | `2022` |
| Protocol | SFTP (SSH File Transfer) |
| Auth | Username + password (no key-based auth configured) |
| Username | the partner username from Step 1 |
| Password | the password set in Step 1 (or Step 2, if reset) |

**GUI clients (WinSCP, FileZilla, Cyberduck):** set File protocol to SFTP,
enter the host/port/username/password above, and accept the host key
prompt on first connect (it's a fresh server, so there's no previously
trusted key to compare against).

**Command line (OpenSSH `sftp`):**
```bash
sftp -oPort=2022 acme-corp@<18.188.94.222>
```
Accept the host key fingerprint prompt on first connect.

## Step 4 — Upload a file

**Interactive (`sftp` CLI):**
```bash
sftp -oPort=2022 acme-corp@<18.188.94.222>
sftp> put local_file.txt
sftp> bye
```

**Non-interactive (`curl`, useful for scripts/automation or when
`sshpass`/`expect` aren't available):**
```bash
curl --insecure --user "acme-corp:<password>" \
  -T local_file.txt "sftp://<public_ip>:2022/local_file.txt"
```
`--insecure` skips host-key verification — fine for scripted/one-off
uploads, but pin the host key for anything production-facing.

**GUI clients:** connect as in Step 3, then drag-and-drop the file into the
remote pane, or use the client's upload button.

## Step 5 — Verify the upload was received and scanned

After upload, the file is pushed to the S3 staging bucket, scanned by
ClamAV, and routed to either the clean or quarantine bucket — usually
within a few seconds. Check where it landed:

```bash
aws s3 ls s3://capsa-staging-<account_id>/ --recursive     # transient
aws s3 ls s3://capsa-clean-<account_id>/ --recursive       # scanned clean
aws s3 ls s3://capsa-quarantine-<account_id>/ --recursive  # threat detected
```

For deeper verification (SFTPGo login/upload logs, scan-trigger Lambda
activity), see the "Verifying an upload end-to-end" section in
[`SFTP_ENDPOINT.md`](./SFTP_ENDPOINT.md#verifying-an-upload-end-to-end).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `Connection refused` / timeout on port 2022 | Public IP changed since you last checked (task restarted) — re-run the endpoint lookup in Step 3 |
| `Permission denied` on login | Wrong username/password, or the account doesn't exist yet — confirm via `GET http://<sftpgo_host>:8080/api/v2/users` (with admin `$TOKEN`, see Step 1) |
| `curl: (60) SSL peer certificate or SSH remote key was not OK` | Host-key verification failure — add `--insecure` (curl) or accept the fingerprint prompt (interactive clients) |
| Upload succeeds but file never appears in clean/quarantine bucket | Check the SFTPGo CloudWatch logs (`/ecs/capsa-prod-sftpgo`) for the `s3_upload_hook.py` execution result, and the scan-trigger Lambda logs (`/aws/lambda/capsa-prod-file-scan-trigger`) — see [`SFTP_ENDPOINT.md`](./SFTP_ENDPOINT.md) |
| Error response from account creation | Username likely already exists, or password didn't meet an SFTPGo-side constraint — check the error message text |

## Security notes

- Generate a unique, random password per partner — do not reuse passwords
  across accounts.
- The admin account/password (`capsa/sftpgo-admin-password` in Secrets
  Manager) is for management only; never hand it to a partner.
- Port `2022` is intentionally open to `0.0.0.0/0` (it's the public
  upload endpoint). Port `8080` (admin API) must stay restricted to
  internal callers — do not open it to the internet even temporarily
  without reverting immediately afterward.
